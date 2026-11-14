import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Clip } from '../src/boundaries.js';
import { scanVideos, probeVideo, type VideoEntry } from '../src/catalog.js';
import { resolveConfig, type ResolvedConfig } from '../src/config.js';
import { audioEnergy } from '../src/detectors/audio_energy.js';
import { RunLogger } from '../src/log.js';
import { PROFILES_DIR } from '../src/paths.js';
import { buildContext, readStageRecords, runPipeline, type PipelineContext } from '../src/pipeline.js';
import { STAGES } from '../src/status.js';
import { makeSyntheticVideo } from '../src/synth.js';
import { findBinary } from '../src/tools.js';

const ffmpeg = findBinary('ffmpeg');
const ffprobe = findBinary('ffprobe');

describe.skipIf(!ffmpeg || !ffprobe)('pipeline on a synthetic 60 s video with a beep at 30 s', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-pipe-'));
  const videosDir = path.join(root, 'videos');
  const workRoot = path.join(root, 'work');
  let video: VideoEntry;
  let cfg: ResolvedConfig;
  let ctx: PipelineContext;

  beforeAll(async () => {
    await makeSyntheticVideo(ffmpeg!, path.join(videosDir, 'beep.mp4'), { durationS: 60, beepAtS: 30, beepLenS: 0.5 });
    video = (await scanVideos({ videosDir, workDir: workRoot, ffprobe: ffprobe! })).entries[0]!;
    cfg = resolveConfig({ profilesDir: PROFILES_DIR, profileFlag: 'generic' });
    // The synthetic video is a tone with no speech: keep this run whisper-free and deterministic.
    cfg.profile.detectors = { audio_energy: cfg.profile.detectors.audio_energy! };
    cfg.profile.boundaries.mode = 'fixed';
    cfg.profile.captions.enabled = false;
    cfg.profile.boundaries.top_n = 1;
    const dir = path.join(workRoot, video.videoId);
    ctx = buildContext(video, cfg, dir, ffmpeg!, new RunLogger(path.join(dir, 'run.log')));
    await runPipeline(ctx, { stages: [...STAGES], force: [] });
  }, 120_000);

  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('ingest writes a proxy and a 16 kHz mono wav', async () => {
    const proxy = await probeVideo(ffprobe!, ctx.proxyPath);
    expect(proxy).toMatchObject({ height: 720, audioCodec: null });
    expect(fs.existsSync(ctx.audioPath)).toBe(true);
    const meta = JSON.parse(fs.readFileSync(path.join(ctx.workDir, 'meta.json'), 'utf8'));
    expect(meta.audio).toMatchObject({ sampleRate: 16000, channels: 1 });
  });

  it('audio_energy peaks at the beep', async () => {
    const tl = await audioEnergy.run(ctx, { smooth_s: 2 });
    expect(tl.scores).toHaveLength(60);
    const peak = tl.scores.indexOf(Math.max(...tl.scores));
    expect(Math.abs(peak - 30)).toBeLessThanOrEqual(1);
    expect(tl.scores[10]).toBeLessThan(0.1);
  });

  it('cuts one clip around the beep and renders 1080x1920 @ 30 fps with audio', async () => {
    const { clips } = JSON.parse(fs.readFileSync(path.join(ctx.workDir, 'clips.json'), 'utf8')) as { clips: Clip[] };
    expect(clips).toHaveLength(1);
    const clip = clips[0]!;
    expect(Math.abs(clip.peak - 30)).toBeLessThanOrEqual(1);
    expect(clip.start).toBeLessThan(30);
    expect(clip.end).toBeGreaterThan(30.5);
    expect(clip.reasons[0]).toMatch(/^audio /);

    const out = path.join(ctx.workDir, 'clips', `${clip.id}.mp4`);
    const info = await probeVideo(ffprobe!, out);
    expect(info).toMatchObject({ width: 1080, height: 1920, fps: 30, audioCodec: 'aac' });
    expect(info.durationS).toBeCloseTo(clip.end - clip.start, 0);
    expect(fs.existsSync(path.join(ctx.workDir, 'clips', `${clip.id}.jpg`))).toBe(true);
  });

  it('a second run reuses every stage', async () => {
    const before = readStageRecords(ctx.workDir);
    const after = await runPipeline(ctx, { stages: [...STAGES], force: [] });
    for (const s of ['ingest', 'detect', 'fuse', 'cut', 'reframe', 'render'] as const) {
      expect(after[s]?.completedAt).toBe(before[s]?.completedAt);
    }
  });

  it('a boundary change re-runs cut and everything after it, but not ingest/detect', async () => {
    const before = readStageRecords(ctx.workDir);
    cfg.profile.boundaries.post_s += 2;
    const after = await runPipeline(ctx, { stages: [...STAGES], force: [] });
    cfg.profile.boundaries.post_s -= 2;
    expect(after.ingest?.completedAt).toBe(before.ingest?.completedAt);
    expect(after.detect?.completedAt).toBe(before.detect?.completedAt);
    expect(after.cut?.completedAt).not.toBe(before.cut?.completedAt);
    expect(after.render?.completedAt).not.toBe(before.render?.completedAt);
  }, 60_000);

  it('with a transcript, cuts on sentence boundaries and burns highlighted captions', async () => {
    // A known transcript: four sentences between 18 s and 44 s, with a number to highlight.
    const sentence = (t: number, text: string) =>
      text.split(' ').map((w, i) => ({ w, start: t + i * 0.5, end: t + i * 0.5 + 0.4, p: 0.95 }));
    const ws = [
      ...sentence(18, 'Esto es una prueba de subtitulos.'),
      ...sentence(25, 'Ganamos 3 millones con la tokenizacion.'),
      ...sentence(31, 'La tokenizacion cambia el mercado inmobiliario.'),
      ...sentence(38, 'Eso es todo por hoy.'),
    ];
    const transcript = { language: 'es', model: 'test', durationS: 60, segments: [{ start: 18, end: 41, text: '', words: ws }] };
    fs.writeFileSync(path.join(ctx.workDir, 'transcript.json'), JSON.stringify(transcript));

    cfg.profile.boundaries.mode = 'auto';
    cfg.profile.boundaries.min_len_s = 8;
    cfg.profile.boundaries.max_len_s = 30;
    cfg.profile.boundaries.target_len_s = 15;
    cfg.profile.captions.enabled = true;
    cfg.profile.captions.highlight_ratio = 1;
    cfg.profile.reframe = { ...cfg.profile.reframe, layout: 'blur' }; // coloured highlights belong to the blur layout
    await runPipeline(ctx, { stages: ['cut', 'reframe', 'caption', 'render'], force: ['cut'] });

    const { clips } = JSON.parse(fs.readFileSync(path.join(ctx.workDir, 'clips.json'), 'utf8')) as { clips: Clip[] };
    const clip = clips[0]!;
    const starts = [18, 25, 31, 38];
    expect(starts.some((s) => Math.abs(clip.start - (s - 0.25)) < 0.3)).toBe(true); // opens on a sentence
    expect(clip.start).toBeLessThanOrEqual(30);
    const ass = fs.readFileSync(path.join(ctx.workDir, 'captions', `${clip.id}.ass`), 'utf8');
    expect(ass).toContain('{\\c&H0000E6FF&}');

    // Grab a frame while a highlighted word is on screen and count highlight-yellow pixels.
    const hiLine = ass.split('\n').find((l) => l.startsWith('Dialogue:') && l.includes('&H0000E6FF&'))!;
    const [, from, to] = /^Dialogue: 0,([\d:.]+),([\d:.]+),/.exec(hiLine)!;
    const secs = (s: string) => s.split(':').reduce((a, v) => a * 60 + Number(v), 0);
    const at = (secs(from!) + secs(to!)) / 2;
    const raw = path.join(ctx.workDir, 'frame.rgb');
    const { exec } = await import('../src/tools.js');
    await exec(ffmpeg!, ['-v', 'error', '-y', '-ss', at.toFixed(2), '-i', path.join(ctx.workDir, 'clips', `${clip.id}.mp4`), '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw]);
    const px = fs.readFileSync(raw);
    expect(px.length).toBe(1080 * 1920 * 3);
    let yellow = 0;
    for (let i = 0; i < px.length; i += 3) if (px[i]! > 220 && px[i + 1]! > 190 && px[i + 2]! < 80) yellow++;
    expect(yellow).toBeGreaterThan(500);
  }, 60_000);
});
