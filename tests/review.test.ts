import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mergeHumanEdits, type Clip } from '../src/boundaries.js';
import { probeVideo, scanVideos } from '../src/catalog.js';
import { resolveConfig } from '../src/config.js';
import { RunLogger } from '../src/log.js';
import { loadBrandVoice } from '../src/narrated_intro.js';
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
  const genericProfile = 'name: generic\ndetectors:\n  audio_energy: {weight: 1}\nboundaries: {mode: fixed, pre_s: 4, post_s: 4, min_len_s: 6, max_len_s: 20, top_n: 1}\ncaptions: {enabled: false}\n';
  /** Fake ElevenLabs for the Animations studio: 0.4 s of silence per line, one timing per character; voices list. */
  const ttsCalls: Array<{ url: string; body: Record<string, unknown> }> = [];
  const fakeTts = async (url: string, init: { body?: string }) => {
    if (url.endsWith('/v1/voices')) {
      const json = { voices: [{ voice_id: 'voice1', name: 'Narrador', category: 'premade', labels: { accent: 'spanish' }, preview_url: 'https://example.com/v.mp3' }] };
      return { ok: true, status: 200, json: async () => json, text: async () => '' };
    }
    if (url.includes('/v1/shared-voices')) {
      const json = { voices: [{ voice_id: 'libes1', name: 'Lucía', accent: 'peninsular', locale: 'es-ES', gender: 'female' }] };
      return { ok: true, status: 200, json: async () => json, text: async () => '' };
    }
    const body = JSON.parse(init.body ?? '{}') as { text: string };
    ttsCalls.push({ url, body });
    const chars = [...body.text];
    const alignment = { characters: chars, character_start_times_seconds: chars.map((_, i) => (i * 0.4) / chars.length), character_end_times_seconds: chars.map((_, i) => ((i + 1) * 0.4) / chars.length) };
    return { ok: true, status: 200, json: async () => ({ audio_base64: Buffer.alloc(19200).toString('base64'), alignment }), text: async () => '' };
  };

  const viralityCalls: Array<{ mp4: string; platform: string; title: string }> = [];
  let openViralityGate: () => void = () => {};
  const viralityGate = new Promise<void>((r) => (openViralityGate = r));
  /** Scores the fake Virality Predictor gives next (then 71). */
  const viralityScores: number[] = [];
  const editorInputs: Array<{ report: string; history: unknown[]; context: string }> = [];

  beforeAll(async () => {
    // A whisper-free profile so the API test is deterministic on a tone-only video.
    fs.mkdirSync(profilesDir, { recursive: true });
    fs.writeFileSync(path.join(profilesDir, 'generic.yaml'), genericProfile);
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
      analyticsDir: path.join(root, 'analytics'),
      analyticsTokenFile: path.join(root, 'analytics-upload-token.txt'),
      publisher: new Publisher({ fetchImpl: platform.fetchImpl, secretsDir, env: FAKE_ENV }),
      reelsDir: path.join(root, 'reels'),
      tts: { fetch: fakeTts, env: { ELEVENLABS_API_KEY: 'test-key' } },
      // Fake Virality Predictor: scores once the test opens the gate.
      virality: async (mp4, platform, title) => {
        viralityCalls.push({ mp4, platform, title });
        await viralityGate;
        const score = viralityScores.shift() ?? 71;
        return { score, report: `## Virality Score: ${score}/100\n**Platform:** TikTok` };
      },
      // Fake optimize editor: retitles the clip each round.
      optimizeEditor: async (input) => {
        editorInputs.push(input);
        return { reasoning: 'stronger title', start: null, end: null, reframe: null, title: `Round ${editorInputs.length} title`, headline: null, banner: null, introEnabled: null, introText: null, introContext: null, hookText: null, ctaText: null, captions: null, broll: null, brollHook: null };
      },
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

  it('reports install health without probing tools', async () => {
    const h = await call('GET', '/api/health');
    expect(h.status).toBe(200);
    expect(h.body).toMatchObject({ ok: expect.any(Boolean), tools: expect.any(Array), features: expect.any(Array) });
    expect(h.body.tools.find((t: any) => t.name === 'ffmpeg')).toMatchObject({ ok: true, required: true, fix: null });
  });

  it('refuses writes from other websites, keeps reads and its own page working', async () => {
    // A side-effect-free write: refused (403) before routing, or a normal 404 once it gets through.
    const write = (headers: Record<string, string>) =>
      fetch(`${base}/api/exports/open`, { method: 'POST', headers: { 'Content-Type': 'text/plain', ...headers }, body: '{"name":"../.."}' });
    const evil = await write({ Origin: 'https://evil.example' });
    expect(evil.status).toBe(403);
    expect(((await evil.json()) as { error: string }).error).toBe('cross-site request refused');
    expect((await write({ Origin: 'http://127.0.0.1:1' })).status).toBe(403); // another local port
    expect((await write({ 'Sec-Fetch-Site': 'cross-site' })).status).toBe(403);
    expect((await write({ Origin: base })).status).toBe(404);
    expect((await write({ Origin: base.replace('127.0.0.1', 'localhost') })).status).toBe(404);
    expect((await write({ 'Sec-Fetch-Site': 'same-origin' })).status).toBe(404);
    expect((await write({})).status).toBe(404); // no browser headers: CLI / Node callers
    const read = await fetch(`${base}/api/videos`, { headers: { Origin: 'https://evil.example' } });
    expect(read.status).toBe(200);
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

  it('headline: validated, marks the clip stale, drawn by the next render and recorded with it', async () => {
    const dir = path.join(workDir, videoId);
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { headline: 'x'.repeat(81) })).status).toBe(400);
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { headline: '  Un millón en [un año]  ' })).status).toBe(200);
    const find = async () => (await call('GET', `/api/videos/${videoId}/clips`)).body.clips.find((c: { id: string }) => c.id === clipId);
    let c = await find();
    expect(c.headline.text).toBe('Un millón en [un año]');
    if (!c.headline.shown) return; // this profile's layout is the card: the banner is the headline
    expect(c.stale).toBe(true);
    expect((await call('POST', `/api/videos/${videoId}/clips/${clipId}/render`)).status).toBe(202);
    expect((await waitJob()).state).toBe('done');
    expect(fs.readFileSync(path.join(dir, 'captions', `${clipId}.ass`), 'utf8')).toContain('Headline,,0,0,0,,{\\q0}Un millón en');
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'clips', `${clipId}.meta.json`), 'utf8')).headline).toBe('Un millón en [un año]');
    c = await find();
    expect(c.stale).toBe(false);
    // Removed: stale again, the next render drops it.
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { headline: null })).status).toBe(200);
    expect((await find()).stale).toBe(true);
    expect((await call('POST', `/api/videos/${videoId}/clips/${clipId}/render`)).status).toBe(202);
    expect((await waitJob()).state).toBe('done');
    expect((await find()).headline.text).toBeNull();
  }, 60_000);

  it('virality score: validated, scored in the background without blocking edits, saved per render', async () => {
    const dir = path.join(workDir, videoId);
    expect((await call('POST', `/api/videos/${videoId}/clips/${clipId}/virality`, { platform: 'myspace' })).status).toBe(400);
    expect((await call('POST', `/api/videos/${videoId}/clips/c999/virality`, {})).status).toBe(404);
    expect((await call('GET', `/api/videos/${videoId}/clips/${clipId}/virality`)).status).toBe(404);
    const started = await call('POST', `/api/videos/${videoId}/clips/${clipId}/virality`, { platform: 'shorts' });
    expect(started.status).toBe(202);
    expect(started.body.kind).toBe('virality');
    // While it scores: a second request for the clip is refused, editing the clip is not.
    expect((await call('POST', `/api/videos/${videoId}/clips/${clipId}/virality`, {})).status).toBe(409);
    const title = readClipsDoc(dir).clips[0]!.title;
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { title })).status).toBe(200);
    openViralityGate();
    const job = await waitJob();
    expect(job.state).toBe('done');
    expect(job.label).toBe('71/100');
    expect(viralityCalls).toEqual([{ mp4: path.join(dir, 'clips', `${clipId}.mp4`), platform: 'shorts', title }]);
    const clip = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips.find((c: { id: string }) => c.id === clipId);
    expect(clip.virality).toMatchObject({ score: 71, platform: 'shorts', stale: false });
    expect((await call('GET', `/api/videos/${videoId}/clips/${clipId}/virality`)).body.report).toMatch(/71\/100/);
    // A newer render makes the score stale.
    const mp4 = path.join(dir, 'clips', `${clipId}.mp4`);
    const later = new Date(Date.now() + 5000);
    fs.utimesSync(mp4, later, later);
    const again = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips.find((c: { id: string }) => c.id === clipId);
    expect(again.virality.stale).toBe(true);
  }, 30_000);

  it('optimize: scores, edits, re-renders until two scores reach the target; keeps the best version', async () => {
    const dir = path.join(workDir, videoId);
    const clip0 = readClipsDoc(dir).clips.find((c) => c.id === clipId)!;
    expect((await call('POST', `/api/videos/${videoId}/clips/${clipId}/optimize`, {})).status).toBe(409); // no transcript yet
    const tFile = path.join(dir, 'transcript.json');
    const word = (w: string, s: number) => ({ w, start: s, end: s + 0.8, p: 1 });
    const words = Array.from({ length: 40 }, (_, i) => word(i % 4 === 3 ? 'fin.' : 'palabra', i));
    fs.writeFileSync(tFile, JSON.stringify({ language: 'es', model: 'test', durationS: 40, segments: [{ start: 0, end: 40, text: '', words }] }));
    try {
      expect((await call('POST', `/api/videos/${videoId}/clips/${clipId}/optimize`, { target: 101 })).status).toBe(400);
      // Run 1: 60 → edit → 92, confirmed 93: reached.
      viralityScores.push(60, 92, 93);
      const started = await call('POST', `/api/videos/${videoId}/clips/${clipId}/optimize`, { platform: 'tiktok' });
      expect(started.status).toBe(202);
      expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { title: 'mine' })).status).toBe(409);
      expect((await call('POST', `/api/videos/${videoId}/clips/${clipId}/virality`, {})).status).toBe(409);
      let job = await waitJob();
      expect(job.kind).toBe('optimize');
      expect(job.state).toBe('done');
      expect(job.label).toBe('reached · best 92/100 (round 2)');
      expect(editorInputs).toHaveLength(1);
      expect(editorInputs[0]!.report).toMatch(/60\/100/);
      expect(editorInputs[0]!.context).toMatch(/▶ \[/);
      let clips = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips;
      let c = clips.find((x: { id: string }) => x.id === clipId);
      expect(c.title).toBe('Round 1 title');
      expect(c.virality).toMatchObject({ score: 93, stale: false });
      expect(c.optimize).toMatchObject({ running: false, outcome: 'reached', best: { round: 2, score: 92 } });
      expect(c.optimize.rounds.map((r: { score: number }) => r.score)).toEqual([60, 92]);

      // Run 2, one edit round: 80 → edit → 50, out of rounds: round 1's settings come back.
      viralityScores.push(80, 50);
      expect((await call('POST', `/api/videos/${videoId}/clips/${clipId}/optimize`, { rounds: 1 })).status).toBe(202);
      job = await waitJob();
      expect(job.label).toBe('out of rounds · best 80/100 (round 1)');
      const log = (await call('GET', `/api/videos/${videoId}/clips/${clipId}/optimize`)).body;
      expect(log).toMatchObject({ outcome: 'out of rounds', restored: 1, best: { round: 1, score: 80 } });
      clips = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips;
      c = clips.find((x: { id: string }) => x.id === clipId);
      expect(c.title).toBe('Round 1 title');
      expect(c.stale).toBe(false);
      expect(c.virality.score).toBe(80);
      const fb = fs.readFileSync(path.join(dir, 'feedback.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)).filter((r) => r.action === 'optimize');
      expect(fb.map((r) => r.outcome)).toEqual(['reached', 'out of rounds']);
    } finally {
      fs.rmSync(tFile, { force: true });
      await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { title: clip0.title });
    }
  }, 120_000);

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

  it('mascot overlays: off for every clip by default, even one switched on earlier', async () => {
    const url = `/api/videos/${videoId}/clips/${clipId}`;
    expect((await call('PATCH', url, { overlays: { enabled: true }, mascotIntro: { enabled: true } })).status).toBe(200);
    const c = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0];
    expect(c.overlays).toMatchObject({ enabled: false, planned: [] });
    expect(c.mascotIntro).toMatchObject({ enabled: false, planned: null });
    expect((await call('PATCH', url, { overlays: null, mascotIntro: null })).status).toBe(200);
  });

  it('mascot overlays (profile per_clip on): per-clip picks validated, stale when switched on, previewed without touching the clip', async () => {
    // The engine is kept for later: a profile with per_clip lets each clip switch them again.
    fs.writeFileSync(path.join(profilesDir, 'generic.yaml'), `${genericProfile}overlays: {per_clip: true}\nmascot_intro: {per_clip: true}\n`);
    const url = `/api/videos/${videoId}/clips/${clipId}`;
    const before = await call('GET', `/api/videos/${videoId}/clips`);
    const c0 = before.body.clips[0];
    expect(c0.overlays).toMatchObject({ enabled: false, choice: { intro: 'profile', mid: 'profile', outro: 'profile' }, rendered: [], planned: [] });
    expect(before.body.overlayVariants.intro.map((v: { name: string }) => v.name)).toEqual(['cometa', 'meteoro', 'espiral', 'rebote']);
    const wasStale = c0.stale; // (earlier tests may have left it stale)
    for (const bad of [{ intro: 'nope' }, { enabled: 'yes' }, { ctaText: 'x'.repeat(121) }, { colour: 'red' }, ['intro']]) {
      expect((await call('PATCH', url, { overlays: bad })).status).toBe(400);
    }
    expect((await call('PATCH', url, { overlays: { enabled: true, intro: 'meteoro', hookText: 'Así suena un [pitido]' } })).status).toBe(200);
    const on = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0];
    expect(on.stale).toBe(true);
    expect(on.overlays.planned[0]).toMatchObject({ moment: 'intro', variant: 'meteoro', text: 'Así suena un [pitido]', at: 0 });
    const prev = await call('POST', `${url}/overlay-preview`, { moment: 'intro', variant: 'espiral' });
    expect(prev.status).toBe(200);
    expect(prev.body.spec).toMatchObject({ moment: 'intro', variant: 'espiral' });
    expect((await fetch(base + prev.body.url, { method: 'HEAD' })).status).toBe(200);
    expect(readClipsDoc(path.join(workDir, videoId)).clips[0]!.overlays).toEqual({ enabled: true, intro: 'meteoro', hookText: 'Así suena un [pitido]' });
    expect((await call('POST', `${url}/overlay-preview`, { moment: 'mid' })).status).toBe(400); // clip too short
    // Re-render burns them in (the clip is too short for the mid one) and records them.
    expect((await call('POST', `${url}/render`)).status).toBe(202);
    expect((await waitJob()).state).toBe('done');
    const done = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0];
    expect(done.overlays.rendered.map((r: { moment: string; variant: string }) => `${r.moment}:${r.variant}`)).toEqual(['intro:meteoro', expect.stringMatching(/^outro:/)]);
    expect(done.stale).toBe(false);
    // null clears a key, then everything; the render (with overlays) is then out of date.
    expect((await call('PATCH', url, { overlays: { hookText: null } })).status).toBe(200);
    expect(readClipsDoc(path.join(workDir, videoId)).clips[0]!.overlays).toEqual({ enabled: true, intro: 'meteoro' });
    expect((await call('PATCH', url, { overlays: null })).status).toBe(200);
    expect((await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0].stale).toBe(true);
    expect(wasStale).toBeTypeOf('boolean');
  }, 60_000);

  it('mascot intro: switched per clip with its own text, previewed, rendered in front with the playhead lead', async () => {
    const url = `/api/videos/${videoId}/clips/${clipId}`;
    const c0 = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0];
    expect(c0.mascotIntro).toMatchObject({ enabled: false, available: true, brand: 'ingenio-empresario-v2b', text: null, rendered: null, planned: null });
    for (const bad of [{ enabled: 'yes' }, { text: 'x'.repeat(121) }, { colour: 'red' }, ['enabled'], { transition: 'spin' }]) {
      expect((await call('PATCH', url, { mascotIntro: bad })).status).toBe(400);
    }
    const list = (await call('GET', `/api/videos/${videoId}/clips`)).body;
    expect(list.introTransitions[0]).toMatchObject({ name: 'punchslide' });
    expect(list.defaults.mascotIntro).toMatchObject({ transition: 'punchslide', perClip: true });
    expect((await call('PATCH', url, { mascotIntro: { enabled: true, text: 'Cuánto cuesta una [lavandería]', transition: 'whipup' } })).status).toBe(200);
    const on = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0];
    expect(on.stale).toBe(true);
    expect(on.mascotIntro).toMatchObject({ own: true, transition: 'whipup' });
    expect(on.mascotIntro.planned).toMatchObject({ text: 'Cuánto cuesta una [lavandería]', transition: 'whipup' });
    expect((await call('PATCH', url, { mascotIntro: { transition: null } })).status).toBe(200);
    const prev = await call('POST', `${url}/intro-preview`, { text: 'Otro [tema]', transition: 'flashzoom' });
    expect(prev.status).toBe(200);
    expect(prev.body.intro).toMatchObject({ text: 'Otro [tema]', transition: 'flashzoom' });
    expect((await fetch(base + prev.body.url, { method: 'HEAD' })).status).toBe(200);
    expect((await call('POST', `${url}/render`)).status).toBe(202);
    expect((await waitJob()).state).toBe('done');
    const done = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0];
    expect(done.mascotIntro.rendered).toMatchObject({ text: 'Cuánto cuesta una [lavandería]', lead: 1.7, transition: 'punchslide' });
    expect(done.introLead).toBe(1.7);
    expect(done.stale).toBe(false);
    expect((await call('PATCH', url, { mascotIntro: { text: null } })).status).toBe(200);
    expect(readClipsDoc(path.join(workDir, videoId)).clips[0]!.mascotIntro).toEqual({ enabled: true });
    expect((await call('PATCH', url, { mascotIntro: null })).status).toBe(200);
    expect((await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0].stale).toBe(true);
    fs.writeFileSync(path.join(profilesDir, 'generic.yaml'), genericProfile);
  }, 90_000);

  it('narrated mascot intro: look and context per clip, voice per mascot, previewed with sound, rendered with its real length', async () => {
    fs.writeFileSync(path.join(profilesDir, 'generic.yaml'), `${genericProfile}mascot_intro: {per_clip: true, style: narrated}\n`);
    const url = `/api/videos/${videoId}/clips/${clipId}`;
    const c0 = (await call('GET', `/api/videos/${videoId}/clips`)).body;
    expect(c0.defaults.mascotIntro.style).toBe('narrated');
    expect(c0.clips[0].mascotIntro).toMatchObject({ effectiveStyle: 'narrated', style: null, context: null, available: true, brand: 'ingenio-empresario-anime' });
    // No transcript on the beep video: the draft falls back to a stock line.
    // The voice: the mascot's own once the human picked one (brands/<brand>/mascot/voice.json), else the profile's.
    const brandVoice = loadBrandVoice('ingenio-empresario-anime');
    expect(c0.clips[0].mascotIntro.script).toMatchObject({ context: ['Mira lo que viene.'], language: 'es', voice: { engine: 'elevenlabs', voice: brandVoice?.voice ?? '1eHrpOW5l98cxiSRjbzJ' } });
    for (const bad of [{ style: 'cartoon' }, { context: 'a\nb\nc' }, { context: 'x'.repeat(401) }, { context: 3 }, { contextOff: 'yes' }]) {
      expect((await call('PATCH', url, { mascotIntro: bad })).status).toBe(400);
    }
    expect((await call('PUT', '/api/brands/ingenio-empresario-anime/voice', { voice: { engine: 'elevenlabs', voice: 'bad id!' } })).status).toBe(400);
    expect((await call('GET', '/api/brands/no-such-brand/voice')).status).toBe(404);
    expect((await call('PATCH', url, { mascotIntro: { enabled: true, text: 'Cuánto cuesta una [lavandería]', context: ' Las [cuentas] y el [tiempo] \n\n' } })).status).toBe(200);
    expect(readClipsDoc(path.join(workDir, videoId)).clips[0]!.mascotIntro).toEqual({ enabled: true, text: 'Cuánto cuesta una [lavandería]', context: 'Las [cuentas] y el [tiempo]' });
    const on = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0];
    expect(on.stale).toBe(true);
    expect(on.mascotIntro.planned).toMatchObject({ style: 'narrated', text: 'Cuánto cuesta una [lavandería]', context: ['Las [cuentas] y el [tiempo]'], transition: 'punchslide' });
    const before = ttsCalls.length;
    const prev = await call('POST', `${url}/intro-preview`, {});
    expect(prev.status).toBe(200);
    expect(prev.body.intro).toMatchObject({ style: 'narrated', transition: 'punchslide' });
    expect(prev.body.intro.lead).toBeGreaterThan(0.4);
    expect(ttsCalls.slice(before).map((c) => c.body.text)).toEqual(['Cuánto cuesta una LAVANDERÍA', 'Las CUENTAS y el TIEMPO']);
    expect((await fetch(base + prev.body.url, { method: 'HEAD' })).status).toBe(200);
    // The render reuses the lines the preview paid for, and records the intro's real length for the playhead.
    expect((await call('POST', `${url}/render`)).status).toBe(202);
    expect((await waitJob()).state).toBe('done');
    expect(ttsCalls.length).toBe(before + 2);
    const done = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0];
    expect(done.stale).toBe(false);
    expect(done.introLead).toBe(prev.body.intro.lead);
    expect(done.mascotIntro.renderedS).toBe(prev.body.intro.duration);
    // Context off: the hook alone (its line is cached, nothing new spoken), shorter; the custom text is kept.
    expect((await call('PATCH', url, { mascotIntro: { contextOff: true } })).status).toBe(200);
    expect(readClipsDoc(path.join(workDir, videoId)).clips[0]!.mascotIntro).toMatchObject({ context: 'Las [cuentas] y el [tiempo]', contextOff: true });
    const off = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0];
    expect(off).toMatchObject({ stale: true, mascotIntro: { contextOff: true, context: 'Las [cuentas] y el [tiempo]', script: { context: [], contextFrom: 'off' }, planned: { context: [] } } });
    const prevOff = await call('POST', `${url}/intro-preview`, { contextOff: true });
    expect(prevOff.status).toBe(200);
    expect(ttsCalls.length).toBe(before + 2);
    expect(prevOff.body.intro.duration).toBeLessThan(prev.body.intro.duration);
    // The preview follows the UI's switch: on with a new text speaks only that line.
    const prevOn = await call('POST', `${url}/intro-preview`, { contextOff: false, context: 'Otra [línea]' });
    expect(prevOn.status).toBe(200);
    expect(ttsCalls.slice(before + 2).map((c) => c.body.text)).toEqual(['Otra LÍNEA']);
    // Back on: the kept custom text again; emptied: the draft.
    expect((await call('PATCH', url, { mascotIntro: { contextOff: null } })).status).toBe(200);
    expect(readClipsDoc(path.join(workDir, videoId)).clips[0]!.mascotIntro).toEqual({ enabled: true, text: 'Cuánto cuesta una [lavandería]', context: 'Las [cuentas] y el [tiempo]' });
    expect((await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0].mascotIntro).toMatchObject({ contextOff: false, script: { context: ['Las [cuentas] y el [tiempo]'], contextFrom: 'own' } });
    expect((await call('PATCH', url, { mascotIntro: { context: null } })).status).toBe(200);
    expect((await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0].mascotIntro.script).toMatchObject({ context: ['Mira lo que viene.'], contextFrom: 'draft' });
    // Back to the sticker look for this clip: the render is out of date again.
    expect((await call('PATCH', url, { mascotIntro: { style: 'sticker' } })).status).toBe(200);
    expect((await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0]).toMatchObject({ stale: true, mascotIntro: { effectiveStyle: 'sticker', script: null } });
    expect((await call('PATCH', url, { mascotIntro: null })).status).toBe(200);
    fs.writeFileSync(path.join(profilesDir, 'generic.yaml'), genericProfile);
    ttsCalls.length = 0; // the Animations studio test counts its own calls
  }, 120_000);

  it('intro preset: offered, picked per clip with its length, validated and logged; nothing to show without words', async () => {
    const url = `/api/videos/${videoId}/clips/${clipId}`;
    const list = (await call('GET', `/api/videos/${videoId}/clips`)).body;
    expect(list.introAnimPresets.map((p: { name: string; label: string }) => `${p.name}:${p.label}`)).toEqual(['retencion:Intro retención']);
    expect(list.defaults.introAnim.preset).toBe('none');
    expect(list.clips[0].introAnim).toMatchObject({ preset: null, duration: null, effective: 'none', planned: null });
    for (const bad of [{ preset: 'nope' }, { duration: 0.5 }, { duration: 5 }, { colour: 'red' }, ['preset']]) {
      expect((await call('PATCH', url, { introAnim: bad })).status).toBe(400);
    }
    expect((await call('PATCH', url, { introAnim: { preset: 'retencion', duration: 2.5 } })).status).toBe(200);
    expect(readClipsDoc(path.join(workDir, videoId)).clips[0]!.introAnim).toEqual({ preset: 'retencion', duration: 2.5 });
    const on = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0];
    // The test video is a beep with no transcript: the preset is on, but there is nothing to animate.
    expect(on.introAnim).toMatchObject({ preset: 'retencion', duration: 2.5, effective: 'retencion', planned: null });
    expect((await call('POST', `${url}/intro-anim-preview`, {})).status).toBe(409);
    const fb = fs.readFileSync(path.join(workDir, videoId, 'feedback.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(fb[fb.length - 1].changes.introAnim).toEqual([null, { preset: 'retencion', duration: 2.5 }]);
    expect((await call('PATCH', url, { introAnim: { duration: null } })).status).toBe(200);
    expect(readClipsDoc(path.join(workDir, videoId)).clips[0]!.introAnim).toEqual({ preset: 'retencion' });
    expect((await call('PATCH', url, { introAnim: null })).status).toBe(200);
    expect(readClipsDoc(path.join(workDir, videoId)).clips[0]!.introAnim).toBeUndefined();
  });

  it('animations studio: a reel from a clip, edited, previewed, voiced per line, rendered and exported', async () => {
    const waitReel = async (id: string) => {
      for (let i = 0; i < 600; i++) {
        const j = ((await call('GET', '/api/jobs')).body as Array<{ id: string; state: string }>).find((x) => x.id === id) as any;
        if (j && j.state !== 'running' && j.state !== 'queued') return j;
        await new Promise((r) => setTimeout(r, 200));
      }
      throw new Error('reel job did not finish');
    };
    const setup = await call('GET', '/api/reels/setup');
    const anime = setup.body.brands.find((b: { id: string }) => b.id === 'ingenio-empresario-anime');
    expect(anime.poses).toEqual(expect.arrayContaining(['hook', 'thinking', 'cta']));
    expect(anime.palette).toMatchObject({ ink: '#161616', accent: '#F7A21B' });
    expect(setup.body.engines.elevenlabs).toMatchObject({ key: true, keyName: 'ELEVENLABS_API_KEY' });
    expect(JSON.stringify(setup.body)).not.toContain('test-key');
    expect((await call('GET', '/api/reels/voices?engine=elevenlabs')).body[0]).toMatchObject({ id: 'voice1', name: 'Narrador', labels: 'premade · spanish' });
    // Spanish: Spain voices only (a bare "spanish" accent doesn't say Spain; the library's es-ES one does).
    expect((await call('GET', '/api/reels/voices?engine=elevenlabs&lang=es')).body).toEqual([expect.objectContaining({ id: 'libes1', source: 'library' })]);
    expect((await call('GET', '/api/reels/voices?engine=elevenlabs&lang=../x')).status).toBe(400);

    // From the clip: its hook opens, a comment CTA closes (this tone-only video has no transcript).
    expect((await call('POST', '/api/reels/draft', { from: 'clip', videoId, clipId })).status).toBe(409);
    const d = await call('POST', '/api/reels/draft', { from: 'clip', videoId, clipId, transcript: false });
    expect(d.status).toBe(201);
    const s = d.body.script;
    expect(s.lines).toHaveLength(2);
    expect(s.lines[1]).toMatchObject({ flash: true, cards: [{ type: 'comment' }] });
    expect(d.body.summary).toMatchObject({ id: s.id, render: null, exported: null });

    // Edited in the panel: a stat card, an ElevenLabs voice, no project (exports to "No project").
    const script = {
      ...s,
      project: null,
      titles: ['Mi [reel] de prueba'],
      tts: { engine: 'elevenlabs', voice: 'voice1', speed: 1 },
      tail: 0.3,
      lines: [{ text: 'Una [lavandería] cuesta 60.000 euros.', pose: 'hook', cards: [{ type: 'stat', value: '60k€', label: '// inversión' }] }, s.lines[1]],
    };
    expect((await call('PUT', `/api/reels/${s.id}`, { script: { ...script, id: 'other' } })).status).toBe(400);
    expect((await call('PUT', `/api/reels/${s.id}`, { script: { ...script, lines: [] } })).status).toBe(400);
    const saved = await call('PUT', `/api/reels/${s.id}`, { script });
    expect(saved.status).toBe(200);
    expect(saved.body.voice).toMatchObject({ engine: 'elevenlabs', lines: [false, false], missing: 2 });
    expect(fs.readFileSync(path.join(root, 'reels', `${s.id}.yaml`), 'utf8')).toContain('60k€');

    // Quick still: free, estimated timing until the voice exists.
    const pv = await call('POST', '/api/reels/preview', { script, t: 0.5 });
    expect(pv.status).toBe(200);
    expect(pv.body.image).toMatch(/^data:image\/jpeg;base64,/);
    expect(pv.body.timeline.source).toBe('estimate');
    expect(pv.body.notes.join(' ')).toMatch(/voice not generated for 2 lines/);
    expect(ttsCalls).toHaveLength(0);

    // Voice job (in /api/jobs): one request per line; then the preview uses the voice's timing.
    const vj = await call('POST', `/api/reels/${s.id}/voice`);
    expect(vj.status).toBe(202);
    expect(vj.body).toMatchObject({ kind: 'reel', stage: 'voice', reelId: s.id, videoId: null });
    expect((await waitReel(vj.body.id)).state).toBe('done');
    expect(ttsCalls).toHaveLength(2);
    expect((await call('POST', '/api/reels/preview', { script, t: 0 })).body.timeline.source).toBe('tts');
    expect((await fetch(`${base}/reel-media/${s.id}/line/0.wav`)).headers.get('content-type')).toBe('audio/wav');
    // One line edited: only that one needs speaking again.
    script.lines[0] = { ...script.lines[0]!, text: 'Una [lavandería] cuesta 80.000 euros.' };
    expect((await call('PUT', `/api/reels/${s.id}`, { script })).body.voice).toMatchObject({ lines: [false, true], missing: 1 });

    // Render job: speaks the edited line, renders, exports with the naming rule ({n}- variation).
    const rj = await call('POST', `/api/reels/${s.id}/render`, {});
    expect(rj.status).toBe(202);
    const done = await waitReel(rj.body.id);
    expect(done.state, done.error).toBe('done');
    expect(ttsCalls).toHaveLength(3);
    expect(done.reel.exported.name).toBe('1- Mi reel de prueba');
    expect(fs.existsSync(path.join(root, 'exports', 'No project', 'reels', '1- Mi reel de prueba.mp4'))).toBe(true);
    expect((await fetch(base + done.reel.mp4, { method: 'HEAD' })).status).toBe(200);
    const row = (await call('GET', '/api/reels')).body.find((r: { id: string }) => r.id === s.id);
    expect(row).toMatchObject({ voice: 'tts', stale: false, exported: { n: 1 }, render: { timing: 'tts' } });

    // Archive: the script leaves the list, nothing is deleted.
    expect((await call('POST', `/api/reels/${s.id}/archive`)).status).toBe(200);
    expect((await call('GET', `/api/reels/${s.id}`)).status).toBe(404);
    expect(fs.existsSync(path.join(root, 'reels', 'archive', `${s.id}.yaml`))).toBe(true);
  }, 180_000);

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

  it('card banner: a hand-written banner is saved as a hook example; the preview shows the highlight', async () => {
    const reframe = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0].reframe ?? null;
    await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { reframe: 'blur_pad' }); // the card layout
    const before = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0];
    expect(before.effective).toMatchObject({ card: true, banner: before.title, bannerColor: '#FFD400' });
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { banner: 'x'.repeat(201) })).status).toBe(400);
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { banner: 'Así suena un pitido de [30 segundos]' })).status).toBe(200);
    const after = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0];
    expect(after).toMatchObject({ banner: 'Así suena un pitido de [30 segundos]', stale: true });
    const ex = (await call('GET', '/api/hook-examples')).body;
    expect(ex[0]).toMatchObject({ videoId, clipId, banner: 'Así suena un pitido de [30 segundos]', clipTitle: after.title });
    expect((await call('GET', `/api/banner-preview?text=${encodeURIComponent('Gané 15.000 dólares en un año')}`)).body).toEqual([
      { text: 'Gané ', hi: false },
      { text: '15.000 dólares', hi: true },
      { text: ' en un año', hi: false },
    ]);
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { banner: null })).status).toBe(200);
    expect((await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0].banner).toBeUndefined();
    await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { reframe });
  });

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

  it('motion studio: jobs list, validation, cancel/delete of unknown ids, media path checks', async () => {
    expect((await call('GET', '/api/motions/jobs')).body).toEqual([]);
    expect((await call('POST', '/api/motions', { prompt: 'hi' })).status).toBe(400);
    expect((await call('POST', '/api/motions/jobs/mnope/cancel')).status).toBe(404);
    expect((await call('DELETE', '/api/motions/no-such-loop')).status).toBe(404);
    expect((await fetch(`${base}/motion-media/..%2F..%2Fpackage.json/loop.mp4`)).status).toBe(404);
    const clipId = (await call('GET', `/api/videos/${videoId}/clips`)).body.clips[0].id;
    expect((await call('PATCH', `/api/videos/${videoId}/clips/${clipId}`, { splitMotion: 'no-such-loop' })).status).toBe(400);
  });
});
