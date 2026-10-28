import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mergeHumanEdits, type Clip } from '../src/boundaries.js';
import { probeVideo, scanVideos } from '../src/catalog.js';
import { resolveConfig } from '../src/config.js';
import { RunLogger } from '../src/log.js';
import { PROFILES_DIR } from '../src/paths.js';
import { acquireLock, buildContext, hasStaleLock, readClipsDoc, readLock, runPipeline, writeClipsDoc } from '../src/pipeline.js';
import { Publisher } from '../src/publish/index.js';
import { saveTokens } from '../src/publish/oauth.js';
import { startReviewServer } from '../src/review/server.js';
import { FAKE_ENV, fakePlatforms } from './fake-platforms.js';
import { STAGES } from '../src/status.js';
import { makeSyntheticVideo } from '../src/synth.js';
import { findBinary } from '../src/tools.js';

const clip = (id: string, start: number, end: number, extra: Partial<Clip> = {}): Clip => ({
  id,
  start,
  end,
  peak: (start + end) / 2,
  score: 0.5,
  reasons: ['audio 0.50'],
  contributions: {},
  title: id,
  status: 'pending',
  ...extra,
});

describe('mergeHumanEdits', () => {
  it('keeps human edits and decisions, refreshes scores, forgets untouched clips', () => {
    const previous = [
      clip('c00100', 90, 120, { status: 'approved', title: 'My title', edited: true }),
      clip('c00300', 290, 320, { status: 'rejected' }),
      clip('c00500', 490, 520),
      clip('c00700', 690, 720, { status: 'approved' }), // not in the new cut: kept
      clip('c00900', 890, 920, { status: 'rejected' }), // not in the new cut: forgotten
    ];
    const fresh = [
      clip('c00100', 95, 125, { score: 0.9 }),
      clip('c00300', 290, 320),
      clip('c00500', 480, 515),
      clip('c00705', 700, 730), // overlaps the kept approved clip: dropped
      clip('c01100', 1090, 1120),
    ];
    const merged = mergeHumanEdits(fresh, previous);
    const byId = Object.fromEntries(merged.map((c) => [c.id, c]));
    expect(Object.keys(byId).sort()).toEqual(['c00100', 'c00300', 'c00500', 'c00700', 'c01100']);
    expect(byId.c00100).toMatchObject({ start: 90, end: 120, title: 'My title', status: 'approved', score: 0.9 });
    expect(byId.c00300!.status).toBe('rejected');
    expect(byId.c00500).toMatchObject({ start: 480, end: 515 }); // untouched: takes the new cut
  });
});

describe('replaceFile', () => {
  it('replaces a file another handle still has open once it is released', async () => {
    const { replaceFile } = await import('../src/render.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-replace-'));
    const out = path.join(dir, 'c1.mp4');
    const tmp = path.join(dir, 'c1.part.mp4');
    fs.writeFileSync(out, 'old');
    fs.writeFileSync(tmp, 'new');
    const fd = fs.openSync(out, 'r'); // like a browser still streaming the old clip
    setTimeout(() => fs.closeSync(fd), 400);
    await replaceFile(tmp, out, 20, 100);
    expect(fs.readFileSync(out, 'utf8')).toBe('new');
    expect(fs.existsSync(tmp)).toBe(false);
  });
});

describe('lock', () => {
  it('refuses a second holder, ignores stale locks and reports them as interrupted', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-lock-'));
    const release = acquireLock(dir, 'test');
    expect(readLock(dir)?.kind).toBe('test');
    expect(hasStaleLock(dir)).toBe(false);
    expect(() => acquireLock(dir, 'other')).toThrow(/busy/);
    release();
    expect(readLock(dir)).toBeNull();
    expect(hasStaleLock(dir)).toBe(false);
    fs.writeFileSync(path.join(dir, '.lock'), JSON.stringify({ pid: 999999, kind: 'dead', startedAt: '' }));
    expect(readLock(dir)).toBeNull();
    expect(hasStaleLock(dir)).toBe(true);
    acquireLock(dir, 'resume')(); // a new run takes over the stale lock and clears it
    expect(hasStaleLock(dir)).toBe(false);
  });
});

const ffmpeg = findBinary('ffmpeg');
const ffprobe = findBinary('ffprobe');

describe.skipIf(!ffmpeg || !ffprobe)('review API', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-review-'));
  const videosDir = path.join(root, 'videos');
  const workDir = path.join(root, 'work');
  const profilesDir = path.join(root, 'profiles');
  let base = '';
  let close: () => Promise<void>;
  let videoId = '';
  let clipId = '';
  const opened: string[] = [];
  const releases = new Map<string, () => void>();
  const platform = fakePlatforms();
  const secretsDir = path.join(root, 'secrets');
  saveTokens('youtube', { accessToken: 'saved', refreshToken: 'r', expiresAt: Date.now() + 3600_000, scope: '', account: 'Test Channel', connectedAt: '' }, secretsDir);

  beforeAll(async () => {
    // A whisper-free profile so the API test is deterministic on a tone-only video.
    fs.mkdirSync(profilesDir, { recursive: true });
    fs.writeFileSync(
      path.join(profilesDir, 'generic.yaml'),
      'name: generic\ndetectors:\n  audio_energy: {weight: 1}\nboundaries: {mode: fixed, pre_s: 4, post_s: 4, min_len_s: 6, max_len_s: 20, top_n: 1}\ncaptions: {enabled: false}\n',
    );
    await makeSyntheticVideo(ffmpeg!, path.join(videosDir, 'beep.mp4'), { durationS: 40, beepAtS: 20 });
    const video = (await scanVideos({ videosDir, workDir, ffprobe: ffprobe! })).entries[0]!;
    videoId = video.videoId;
    const cfg = resolveConfig({ profilesDir });
    const dir = path.join(workDir, videoId);
    await runPipeline(buildContext(video, cfg, dir, ffmpeg!, new RunLogger(path.join(dir, 'run.log'))), { stages: [...STAGES], force: [] });
    clipId = readClipsDoc(dir).clips[0]!.id;
    const srv = await startReviewServer({
      videosDir,
      workDir,
      profilesDir,
      ffmpeg: ffmpeg!,
      ffprobe: ffprobe!,
      port: 0,
      projectsFile: path.join(root, 'projects.json'),
      exportsDir: path.join(root, 'exports'),
      openFolder: (d) => opened.push(d),
      stockDir: path.join(root, 'stock'),
      publisher: new Publisher({ fetchImpl: platform.fetchImpl, secretsDir, env: FAKE_ENV }),
      // Fake YouTube: "downloads" a copy of the test video once the test releases it.
      downloader: async ({ url, videosDir: dir, onProgress }) => {
        const id = new URL(url).searchParams.get('v')!;
        onProgress?.(0.4, 'downloading video');
        await new Promise<void>((r) => releases.set(id, r));
        const file = path.join(dir, `dl-${id}.mp4`);
        fs.copyFileSync(path.join(dir, 'beep.mp4'), file);
        return { file };
      },
    });
    base = `http://127.0.0.1:${srv.port}`;
    close = srv.close;
  }, 120_000);

  afterAll(async () => {
    await close?.();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(base + url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };
  const waitJob = async () => {
    for (let i = 0; i < 300; i++) {
      const { body } = await call('GET', `/api/jobs/${videoId}`);
      if (body && body.state !== 'running' && body.state !== 'queued') return body;
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error('job did not finish');
  };

  it('serves the UI, the catalog and the clips', async () => {
    const page = await fetch(`${base}/`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain('Clipper');
    const videos = await call('GET', '/api/videos');
    expect(videos.body).toHaveLength(1);
    expect(videos.body[0]).toMatchObject({ videoId, clipCount: 1, busy: null });
    const clips = await call('GET', `/api/videos/${videoId}/clips`);
    expect(clips.body.clips[0]).toMatchObject({ id: clipId, stale: false, status: 'pending' });
    expect(clips.body.timeline.length).toBeGreaterThan(10);
    const media = await fetch(base + clips.body.clips[0].media.mp4, { headers: { Range: 'bytes=0-99' } });
    expect(media.status).toBe(206);
    const source = await fetch(`${base}/source/${videoId}`, { method: 'HEAD' });
    expect(source.status).toBe(200);
  });

  it('approves, edits, logs feedback, and validates input', async () => {
    const dir = path.join(workDir, videoId);
    const ok = await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { status: 'approved', title: 'Beep!' });
    expect(ok.status).toBe(200);
    expect(readClipsDoc(dir).clips[0]).toMatchObject({ status: 'approved', title: 'Beep!', edited: true });

    const before = readClipsDoc(dir).clips[0]!;
    const nudged = await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { start: before.start - 2 });
    expect(nudged.body.start).toBeCloseTo(before.start - 2);
    const clips = await call('GET', `/api/videos/${videoId}/clips`);
    expect(clips.body.clips[0].stale).toBe(true);

    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { end: 99999 })).status).toBe(400);
    // Any length from 5 s up to the whole video.
    const cur = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0];
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { end: cur.start + 4.9 })).body.error).toBe('clip length must be at least 5 s');
    const whole = await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { start: 0, end: 40 });
    expect(whole.body).toMatchObject({ start: 0, end: 40 });
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { start: cur.start, end: cur.end })).status).toBe(200);
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { status: 'maybe' })).status).toBe(400);
    expect((await call('PATCH', `/api/videos/${videoId}/clips/c99999`, { status: 'approved' })).status).toBe(404);

    const feedback = fs.readFileSync(path.join(dir, 'feedback.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(feedback.map((f) => f.action)).toEqual(['approve', 'edit', 'edit', 'edit']); // nudge, whole-video length, back
    expect(feedback[0].changes.status).toEqual(['pending', 'approved']);
  });

  it('re-renders one clip with the new bounds; review edits stay allowed, processing waits', async () => {
    const dir = path.join(workDir, videoId);
    const started = await call('POST', `/api/videos/${videoId}/clips/${clipId}/render`);
    expect(started.status).toBe(202);
    // Approving/editing other clips while one renders is fine (render on approve queues up)...
    const title = readClipsDoc(dir).clips[0]!.title;
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { title })).status).toBe(200);
    // ...but re-processing (which rewrites the clip list) is refused until the render is done.
    expect((await call('POST', `/api/videos/${videoId}/process`)).status).toBe(409);
    const job = await waitJob();
    expect(job.state).toBe('done');
    const c = readClipsDoc(dir).clips[0]!;
    const info = await probeVideo(ffprobe!, path.join(dir, 'clips', `${clipId}.mp4`));
    expect(info.durationS).toBeCloseTo(c.end - c.start, 0);
    const clips = await call('GET', `/api/videos/${videoId}/clips`);
    expect(clips.body.clips[0].stale).toBe(false);
  }, 60_000);

  it('switching a clip to face_track marks it stale and re-renders it as a 9:16 crop', async () => {
    const dir = path.join(workDir, videoId);
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { reframe: 'face_track' })).status).toBe(200);
    let clips = await call('GET', `/api/videos/${videoId}/clips`);
    expect(clips.body.clips[0]).toMatchObject({ stale: true, effective: { reframe: 'face_track' } });
    expect(clips.body.reframeChoices.find((r: { name: string }) => r.name === 'face_track').implemented).toBe(true);

    expect((await call('POST', `/api/videos/${videoId}/clips/${clipId}/render`)).status).toBe(202);
    expect((await waitJob()).state).toBe('done');
    const plan = JSON.parse(fs.readFileSync(path.join(dir, 'reframe', `${clipId}.json`), 'utf8')).plan;
    expect(plan).toMatchObject({ kind: 'crop', strategy: 'face_track' }); // no faces in the test video: centred crop
    const info = await probeVideo(ffprobe!, path.join(dir, 'clips', `${clipId}.mp4`));
    expect(info).toMatchObject({ width: 1080, height: 1920 });
    clips = await call('GET', `/api/videos/${videoId}/clips`);
    expect(clips.body.clips[0].stale).toBe(false);
  }, 60_000);

  it('framing overrides: validated, logged, mark the clip stale, and apply on re-render', async () => {
    const dir = path.join(workDir, videoId);
    const c = readClipsDoc(dir).clips[0]!;
    const mid = (c.start + c.end) / 2;

    const faces = await call('GET', `/api/videos/${videoId}/faces?t=${mid.toFixed(2)}`);
    expect(faces.status).toBe(200);
    expect(faces.body.faces).toEqual([]); // the test video has no people
    expect((await call('GET', `/api/videos/${videoId}/faces?t=-5`)).status).toBe(400);

    const bad = [
      [{ from: c.start, to: c.start + 0.1, cx: 0.5, mode: 'face' }],
      [{ from: c.start - 10, to: c.start + 2, cx: 0.5, mode: 'face' }],
      [{ from: c.start, to: c.start + 2, cx: 1.5, mode: 'face' }],
      [{ from: c.start, to: c.start + 2, cx: 0.5, mode: 'zoom' }],
    ];
    for (const framing of bad) expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { framing })).status).toBe(400);

    const override = { from: Math.round(c.start * 100) / 100, to: Math.round(mid * 100) / 100, cx: 0.8, mode: 'fixed' };
    const ok = await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { framing: [override], reframe: 'face_track' });
    expect(ok.status).toBe(200);
    let clips = await call('GET', `/api/videos/${videoId}/clips`);
    expect(clips.body.clips[0]).toMatchObject({ framing: [override], stale: true });
    const fb = fs.readFileSync(path.join(dir, 'feedback.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(fb[fb.length - 1]).toMatchObject({ action: 'framing', changes: { framing: [null, [override]] } });

    expect((await call('POST', `/api/videos/${videoId}/clips/${clipId}/render`)).status).toBe(202);
    expect((await waitJob()).state).toBe('done');
    const plan = JSON.parse(fs.readFileSync(path.join(dir, 'reframe', `${clipId}.json`), 'utf8')).plan;
    expect(plan.stats.overrides).toBe(1);
    // The override holds 80% of the width for its segment, then auto framing (centre) resumes.
    const cxs = plan.path.keyframes.map(([, x]: [number, number]) => x / plan.path.sourceWidth);
    expect(cxs.some((v: number) => Math.abs(v - 0.8) < 0.05 || v > 0.7)).toBe(true);
    clips = await call('GET', `/api/videos/${videoId}/clips`);
    expect(clips.body.clips[0].stale).toBe(false);
    expect(clips.body.clips[0].autoFraming.length).toBeGreaterThan(0);

    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { framing: [] })).status).toBe(200);
    expect(readClipsDoc(dir).clips[0]!.framing).toBeUndefined();
  }, 60_000);

  it('projects: create, move a video in and out, counts follow', async () => {
    expect((await call('GET', '/api/projects')).body).toEqual({ projects: [], unassigned: 1 });
    const created = await call('POST', '/api/projects', { name: 'Reental' });
    expect(created.status).toBe(201);
    expect(created.body.id).toBe('reental');
    expect((await call('POST', '/api/projects', { name: 'reental' })).status).toBe(400);

    expect((await call('POST', `/api/videos/${videoId}/project`, { project: 'nope' })).status).toBe(400);
    expect((await call('POST', `/api/videos/${videoId}/project`, { project: 'reental' })).status).toBe(200);
    expect(fs.readFileSync(path.join(videosDir, 'beep.yaml'), 'utf8')).toContain('project: reental');
    const videos = await call('GET', '/api/videos');
    expect(videos.body[0].project).toBe('reental');
    expect((await call('GET', '/api/projects')).body).toMatchObject({ projects: [{ id: 'reental', videos: 1 }], unassigned: 0 });

    expect((await call('POST', `/api/videos/${videoId}/project`, { project: null })).status).toBe(200);
    expect((await call('GET', '/api/videos')).body[0].project).toBeNull();
  });

  it('projects: move all videos, then delete a project (videos go where asked, files stay)', async () => {
    const a = (await call('POST', '/api/projects', { name: 'Move From' })).body;
    const b = (await call('POST', '/api/projects', { name: 'Move To' })).body;
    try {
      await call('POST', `/api/videos/${videoId}/project`, { project: a.id });
      expect((await call('POST', `/api/projects/${a.id}/move-videos`, { to: a.id })).status).toBe(400);
      expect((await call('POST', `/api/projects/${a.id}/move-videos`, { to: 'ghost' })).status).toBe(400);
      expect((await call('POST', '/api/projects/ghost/move-videos', { to: b.id })).status).toBe(404);
      expect((await call('POST', `/api/projects/${a.id}/move-videos`, { to: b.id })).body).toEqual({ moved: 1, to: b.id });
      expect((await call('GET', '/api/videos')).body[0].project).toBe(b.id);

      const del = await call('DELETE', `/api/projects/${b.id}`, { moveTo: a.id });
      expect(del.body).toMatchObject({ deleted: b.id, name: 'Move To', moved: 1, to: a.id });
      expect((await call('GET', '/api/videos')).body[0].project).toBe(a.id);
      expect((await call('GET', '/api/projects')).body.projects.map((p: { id: string }) => p.id)).not.toContain(b.id);
      expect((await call('DELETE', `/api/projects/${b.id}`)).status).toBe(404);

      expect((await call('DELETE', `/api/projects/${a.id}`)).body).toMatchObject({ moved: 1, to: null });
      expect((await call('GET', '/api/videos')).body[0].project).toBeNull();
      expect(fs.existsSync(path.join(videosDir, 'beep.mp4'))).toBe(true);
    } finally {
      await call('POST', `/api/videos/${videoId}/project`, { project: null });
    }
  });

  it('download: validates the link, profile and project before touching the network', async () => {
    expect((await call('GET', '/api/profiles')).body).toEqual(['generic']);
    expect((await call('POST', '/api/download', { url: 'https://vimeo.com/1', profile: 'generic' })).status).toBe(400);
    expect((await call('POST', '/api/download', { url: 'https://youtu.be/n9dVlkDB9xo', profile: 'nope' })).status).toBe(400);
    expect((await call('POST', '/api/download', { url: 'https://youtu.be/n9dVlkDB9xo', profile: 'generic', project: 'ghost' })).status).toBe(400);
    expect((await call('GET', '/api/jobs/download')).body).toBeNull();
  });

  it('stock B-roll switch: validated, logged, marks the clip stale, reported with the stock library', async () => {
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { broll: 'yes' })).status).toBe(400);
    const before = await call('GET', `/api/videos/${videoId}/clips`);
    expect(before.body.stock).toMatchObject({ clips: expect.any(Number) });
    expect(before.body.clips[0].effective.broll).toBe(false);
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { broll: true })).status).toBe(200);
    const after = await call('GET', `/api/videos/${videoId}/clips`);
    expect(after.body.clips[0]).toMatchObject({ effective: { broll: true }, stale: true });
    const fb = fs.readFileSync(path.join(workDir, videoId, 'feedback.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(fb[fb.length - 1].changes.broll).toEqual([null, true]);
    // Density and the 2-3 s hook: per clip, validated, profile defaults when unset.
    expect(after.body.clips[0].effective).toMatchObject({ brollDensity: 3, brollHook: true });
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { brollDensity: 9 })).status).toBe(400);
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { brollHook: 'on' })).status).toBe(400);
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { brollDensity: 1, brollHook: false })).status).toBe(200);
    expect((await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0].effective).toMatchObject({ brollDensity: 1, brollHook: false });
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { brollDensity: null, brollHook: null })).status).toBe(200);
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { broll: null })).status).toBe(200);
    expect((await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0].effective.broll).toBe(false);
  });

  it('uploads an approved clip to the connected accounts (fake platform API) and logs it', async () => {
    const accounts = await call('GET', '/api/publish/accounts');
    expect(accounts.body.map((a: { platform: string; connected: boolean }) => [a.platform, a.connected])).toEqual([
      ['youtube', true],
      ['tiktok', false],
    ]);
    const url = `/api/videos/${videoId}/clips/${clipId}/publish`;
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { status: 'pending' })).status).toBe(200);
    expect((await call('POST', url, { targets: [{ platform: 'youtube', privacy: 'private' }] })).body.error).toMatch(/approve the clip/);
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { status: 'approved' })).status).toBe(200);
    // Earlier tests change the clip's settings: uploads need an up-to-date render.
    if ((await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0].stale) {
      expect((await call('POST', url, { targets: [{ platform: 'youtube', privacy: 'private' }] })).body.error).toMatch(/re-render/);
      expect((await call('POST', `/api/videos/${videoId}/clips/${clipId}/render`)).status).toBe(202);
      expect((await waitJob()).state).toBe('done');
    }
    expect((await call('POST', url, { targets: [] })).body).toMatchObject({ error: 'targets must list at least one platform' });
    expect((await call('POST', url, { targets: [{ platform: 'tiktok', privacy: 'SELF_ONLY' }] })).status).toBe(409); // not connected
    expect((await call('POST', url, { targets: [{ platform: 'youtube', privacy: 'public-ish' }] })).status).toBe(400);

    const res = await call('POST', url, { targets: [{ platform: 'youtube', privacy: 'private' }], title: 'Beep!', description: 'Una prueba', tags: ['#test'] });
    expect(res.status).toBe(202);
    let job = res.body;
    for (let i = 0; i < 300 && job.state === 'running'; i++) {
      await new Promise((r) => setTimeout(r, 100));
      job = (await call('GET', '/api/jobs')).body.find((j: { id: string }) => j.id === res.body.id);
    }
    expect(job).toMatchObject({ kind: 'publish', state: 'done', published: [{ platform: 'youtube', ok: true, id: 'yt123', privacy: 'private' }] });
    const upload = platform.calls.find((c) => c.url.includes('/upload/youtube/v3/videos'))!;
    // No project: the default rules ({description} + hashtags, #Shorts added).
    expect(JSON.parse(upload.body).snippet).toMatchObject({ title: 'Beep!', description: 'Una prueba\n\n#test\n\n#Shorts', tags: ['test'] });

    const log = fs.readFileSync(path.join(workDir, videoId, 'publish_log.jsonl'), 'utf8').trim().split('\n');
    expect(JSON.parse(log[0]!)).toMatchObject({ clipId, platform: 'youtube', ok: true, url: 'https://youtube.com/shorts/yt123' });
    const clips = await call('GET', `/api/videos/${videoId}/clips`);
    expect(clips.body.clips[0].published).toMatchObject([{ platform: 'youtube', url: 'https://youtube.com/shorts/yt123' }]);
    // A second copy needs an explicit "again".
    expect((await call('POST', url, { targets: [{ platform: 'youtube', privacy: 'private' }] })).status).toBe(409);
  }, 60_000);

  it('export approved: batch folder, download links, earlier exports, open folder, per-clip download', async () => {
    const res = await call('POST', `/api/videos/${videoId}/export`);
    expect(res.status).toBe(200);
    expect(res.body.exported).toBe(1); // the clip approved earlier
    expect(res.body.path).toBe(path.join(root, 'exports', 'No project', 'approved'));
    expect(res.body.name).toBe('No project/approved');
    expect(res.body.files).toHaveLength(1);
    const f = res.body.files[0];
    expect(f.name).toBe('1- Beep!.mp4'); // numbered; no title variations set, so the clip title
    expect(f.clipTitle).toBe('Beep!');
    expect(f.url).toMatch(/^\/exports\/No%20project\/approved\//);

    const dl = await fetch(base + f.url);
    expect(dl.status).toBe(200);
    expect(dl.headers.get('content-disposition')).toContain(`filename="${f.name}"`);
    expect((await dl.arrayBuffer()).byteLength).toBe(f.sizeBytes);

    const past = await call('GET', `/api/exports?videoId=${videoId}`);
    expect(past.body.map((b: { name: string }) => b.name)).toContain(res.body.name);

    expect((await call('POST', '/api/exports/open', { name: res.body.name })).status).toBe(200);
    expect(opened).toEqual([res.body.path]);
    expect((await call('POST', '/api/exports/open', { name: '../..' })).status).toBe(404);
    expect((await fetch(`${base}/exports/..%2F..%2Fprojects.json/x`)).status).toBe(404);

    const clips = await call('GET', `/api/videos/${videoId}/clips`);
    const one = await fetch(base + clips.body.clips[0].media.download);
    expect(one.status).toBe(200);
    expect(one.headers.get('content-disposition')).toContain('attachment; filename="1- Beep!.mp4"');
    await one.arrayBuffer(); // consume the body so the connection is released
  });

  it('downloads run in parallel, never block renders, and queue their processing', async () => {
    const until = async (cond: () => Promise<boolean>) => {
      for (let i = 0; i < 300 && !(await cond()); i++) await new Promise((r) => setTimeout(r, 100));
      expect(await cond()).toBe(true);
    };
    const jobsList = async () => (await call('GET', '/api/jobs')).body as Array<{ id: string; kind: string; state: string; url?: string; videoId: string | null; label?: string }>;

    const a = await call('POST', '/api/download', { url: 'https://youtu.be/AAAAAAAAAAA', profile: 'generic' });
    const b = await call('POST', '/api/download', { url: 'https://youtu.be/BBBBBBBBBBB', profile: 'generic', process: true });
    expect([a.status, b.status]).toEqual([202, 202]);
    expect((await call('POST', '/api/download', { url: 'https://www.youtube.com/watch?v=AAAAAAAAAAA', profile: 'generic' })).status).toBe(409); // same video
    await call('POST', '/api/download', { url: 'https://youtu.be/CCCCCCCCCCC', profile: 'generic' });
    expect((await call('POST', '/api/download', { url: 'https://youtu.be/DDDDDDDDDDD', profile: 'generic' })).status).toBe(409); // max 3
    await until(async () => releases.size === 3);

    // A heavy job (render) still starts while downloads are running.
    const render = await call('POST', `/api/videos/${videoId}/clips/${clipId}/render`);
    expect(render.status).toBe(202);
    // While it runs, the video is "busy", never "interrupted" (its lock belongs to a live job).
    const during = ((await call('GET', '/api/videos')).body as Array<{ videoId: string; busy: string | null; interrupted: boolean }>).find((v) => v.videoId === videoId)!;
    expect(during.busy).toMatch(/render job (running|queued)/);
    expect(during.interrupted).toBe(false);

    // B finishes downloading while the render holds the processing slot: its processing queues.
    releases.get('BBBBBBBBBBB')!();
    await until(async () => (await jobsList()).some((j) => j.url?.endsWith('BBBBBBBBBBB') && j.videoId !== null));
    // After the render finishes, B gets the slot and processes; A and C complete their downloads.
    releases.get('AAAAAAAAAAA')!();
    releases.get('CCCCCCCCCCC')!();
    await until(async () => (await jobsList()).filter((j) => j.kind === 'download').every((j) => j.state === 'done'));
    const all = await jobsList();
    expect(all.filter((j) => j.kind === 'download')).toHaveLength(3);
    const bJob = all.find((j) => j.url?.endsWith('BBBBBBBBBBB'))!;
    expect(fs.existsSync(path.join(workDir, bJob.videoId!, 'clips.json'))).toBe(true); // processed
    const aJob = all.find((j) => j.url?.endsWith('AAAAAAAAAAA'))!;
    expect(fs.existsSync(path.join(workDir, aJob.videoId!, 'clips.json'))).toBe(false); // download only
    expect(fs.readFileSync(path.join(videosDir, 'dl-AAAAAAAAAAA.yaml'), 'utf8')).toContain('profile: generic');
    // Clean up the extra videos so later tests see one video again.
    for (const id of ['AAAAAAAAAAA', 'BBBBBBBBBBB', 'CCCCCCCCCCC']) {
      fs.rmSync(path.join(videosDir, `dl-${id}.mp4`), { force: true });
      fs.rmSync(path.join(videosDir, `dl-${id}.yaml`), { force: true });
    }
  }, 120_000);

  it('a re-process keeps the human-approved clip', async () => {
    const started = await call('POST', `/api/videos/${videoId}/process`);
    expect(started.status).toBe(202);
    const job = await waitJob();
    expect(job.state).toBe('done');
    const c = readClipsDoc(path.join(workDir, videoId)).clips.find((x) => x.id === clipId)!;
    expect(c).toMatchObject({ status: 'approved', title: 'Beep!' });
  }, 60_000);

  it('stock search: needs a transcript; pending clips are listed, previewable and reviewed', async () => {
    expect((await call('GET', `/api/videos/${videoId}/clips/${clipId}/stock-terms`)).status).toBe(409); // test video: no transcript
    expect((await call('POST', `/api/videos/${videoId}/clips/${clipId}/stock-search`, { terms: [{ word: 'x' }] })).status).toBe(409);

    const dir = path.join(root, 'stock');
    fs.mkdirSync(path.join(dir, 'search'), { recursive: true });
    fs.copyFileSync(path.join(videosDir, 'beep.mp4'), path.join(dir, 'search', 'pixabay-1.mp4'));
    const entry = { id: 'pixabay-1', topic: 'search', file: 'search/pixabay-1.mp4', query: 'paraguay', source: 'pixabay', sourceUrl: 'https://pixabay.com/x', author: 'a', authorUrl: '', license: 'Pixabay', licenseUrl: '', width: 1, height: 1, durationS: 40, bytes: 1, sha256: 'x', downloadedAt: new Date().toISOString(), pending: true, terms: ['paraguay'] };
    fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify([entry]));

    const pending = await call('GET', '/api/stock/pending');
    expect(pending.body).toMatchObject([{ id: 'pixabay-1', terms: ['paraguay'], url: '/stock-media/search/pixabay-1.mp4' }]);
    const media = await fetch(base + pending.body[0].url);
    expect(media.status).toBe(200);
    await media.arrayBuffer();
    expect((await fetch(`${base}/stock-media/..%2Flibrary.json`)).status).toBe(404);

    expect((await call('POST', '/api/stock/review', { ids: ['pixabay-1'], verdict: 'maybe' })).status).toBe(400);
    expect((await call('POST', '/api/stock/review', { ids: ['pixabay-1'], verdict: 'approve' })).body).toEqual({ approved: ['pixabay-1'] });
    expect((await call('GET', '/api/stock/pending')).body).toEqual([]);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'library.json'), 'utf8'))[0].pending).toBeUndefined();
  });

  it('clip sets: a preset finds candidates; approving one adds it to the review list and renders it', async () => {
    expect((await call('GET', `/api/videos/${videoId}/sets`)).body).toEqual({ active: 'default', sets: [{ id: 'default', name: 'Default' }] });
    const first = await call('GET', `/api/videos/${videoId}/clips?set=default`);
    expect(first.status).toBe(200);
    expect(first.body.clips.every((c: { inReview: boolean }) => c.inReview)).toBe(true); // Default = what Process picked
    expect((await call('GET', `/api/videos/${videoId}/clips?set=nope`)).status).toBe(404);

    // Pretend the preset also found a moment the review list doesn't have (same cache key, so it's used as is).
    const setFile = path.join(workDir, videoId, 'sets', 'default.json');
    const set = JSON.parse(fs.readFileSync(setFile, 'utf8'));
    set.clips.push({ ...set.clips[0], id: 'c00002', start: 1, end: 9, peak: 4, title: 'Candidate', status: 'pending', reasons: [] });
    fs.writeFileSync(setFile, JSON.stringify(set));
    const listed = (await call('GET', `/api/videos/${videoId}/clips?set=default`)).body.clips.find((c: { id: string }) => c.id === 'c00002');
    expect(listed).toMatchObject({ inReview: false, media: null, sets: ['Default'], status: 'pending' });
    expect((await call('GET', `/api/videos/${videoId}/clips`)).body.clips.some((c: { id: string }) => c.id === 'c00002')).toBe(false);

    const approved = await call('PATCH', `/api/videos/${videoId}/clips/c00002`, { status: 'approved' });
    expect(approved.status).toBe(200);
    expect(approved.body.renderJob).toBeTruthy();
    expect(readClipsDoc(path.join(workDir, videoId)).clips.find((c) => c.id === 'c00002')).toMatchObject({ status: 'approved', title: 'Candidate' });
    expect((await waitJob()).state).toBe('done');
    const after = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips.find((c: { id: string }) => c.id === 'c00002');
    expect(after).toMatchObject({ inReview: true, stale: false });
    expect(after.media).toBeTruthy();

    // Back to how the other tests expect the review list.
    const doc = readClipsDoc(path.join(workDir, videoId));
    writeClipsDoc(path.join(workDir, videoId), { ...doc, clips: doc.clips.filter((c) => c.id !== 'c00002') });
  }, 60_000);

  it('project rules shape the upload texts; music level per project and per clip', async () => {
    const proj = (await call('POST', '/api/projects', { name: 'Rules Org' })).body;
    expect((await call('POST', `/api/videos/${videoId}/project`, { project: proj.id })).status).toBe(200);
    try {
      const got = await call('GET', `/api/projects/${proj.id}/settings`);
      expect(got.body.settings).toEqual(got.body.defaults);
      expect((await call('PUT', `/api/projects/${proj.id}/settings`, { youtubeTitle: '{nope}' })).status).toBe(400);
      expect((await call('PUT', '/api/projects/ghost/settings', {})).status).toBe(404);
      const put = await call('PUT', `/api/projects/${proj.id}/settings`, { hashtags: 'org', youtubeTitle: '{title} | {project}', tiktokCaption: '{title} · {project} {hashtags}', musicLevelDb: 4 });
      expect(put.body.settings).toMatchObject({ hashtags: ['org'], musicLevelDb: 4 });

      const pv = await call('POST', `/api/videos/${videoId}/clips/${clipId}/publish/preview`, { title: 'Hola', description: 'Texto', tags: ['extra'] });
      expect(pv.body.youtube).toMatchObject({ title: 'Hola | Rules Org', description: 'Texto\n\n#org #extra\n\n#Shorts', tags: ['org', 'extra'] });
      expect(pv.body.tiktok.caption).toBe('Hola · Rules Org #org #extra');

      // Title variations: the not-yet-exported clip gets the number its export will have (1 here).
      await call('PUT', `/api/projects/${proj.id}/settings`, { mentions: '@org.tv', titleVariants: 'Primera idea\nSegunda idea', youtubeTitle: '{variant} {mentions}' });
      const pv2 = await call('POST', `/api/videos/${videoId}/clips/${clipId}/publish/preview`, {});
      expect(pv2.body).toMatchObject({ n: 1, youtube: { title: 'Primera idea @org.tv' } });

      // Music: the project level shows up per clip; a clip slider adds to it and is validated.
      const before = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0];
      expect(before.effective).toMatchObject({ musicLevel: 0, projectMusicDb: 4 });
      expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { musicLevel: 30 })).status).toBe(400);
      expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { musicLevel: 2.5 })).status).toBe(200);
      expect((await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0].effective.musicLevel).toBe(2.5);
      expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { musicLevel: 0 })).status).toBe(200);
      expect(readClipsDoc(path.join(workDir, videoId)).clips[0]!.musicLevel).toBeUndefined();
    } finally {
      await call('POST', `/api/videos/${videoId}/project`, { project: null });
    }
  });
});
