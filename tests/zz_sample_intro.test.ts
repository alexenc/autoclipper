// TEMPORARY (delete me): renders the mascot-intro sample of the pistachos clip (work/ea083e2ced67
// c00668) with the punchy hand-over into the OS temp folder, plus stills. Nothing in work/ changes.
// Runs only in vitest's `--mode sample` (or with CLIPPER_INTRO_SAMPLE=1), so the normal suite never runs it.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'vitest';
import { scanVideos } from '../src/catalog.js';
import { resolveConfig } from '../src/config.js';
import { RunLogger } from '../src/log.js';
import { ensureIntro, introFrame, introLead, introSfx, introTiming } from '../src/mascot_intro.js';
import { ensureIntroAnim } from '../src/intro_anim.js';
import { loadTracks } from '../src/music.js';
import { loadMascotCode } from '../src/overlays.js';
import { PROFILES_DIR, VIDEOS_DIR, WORK_DIR } from '../src/paths.js';
import { buildContext, captionContext, clipAss, clipBroll, clipIntro, clipIntroAnim, clipMusic, readClipsDoc } from '../src/pipeline.js';
import type { ReframePlan } from '../src/reframe/base.js';
import { renderClip } from '../src/render.js';
import { exec, findBinary } from '../src/tools.js';
import { loadTranscript } from '../src/transcript.js';

const VIDEO = 'ea083e2ced67';
const CLIP = 'c00668';
const HOOK = 'Esta es la razón por la que los [pistachos] son tan caros';

// `vitest run tests/zz_sample_intro.test.ts --mode sample` (or CLIPPER_INTRO_SAMPLE=1).
const wanted = Boolean(process.env.CLIPPER_INTRO_SAMPLE) || (import.meta as unknown as { env?: { MODE?: string } }).env?.MODE === 'sample';

it.skipIf(!wanted)('sample', async () => {
  const ffmpeg = findBinary('ffmpeg')!;
  const out = path.join(os.tmpdir(), 'clipper-intro-sample');
  fs.mkdirSync(out, { recursive: true });
  // The catalog from a copy of work/catalog.json (scanVideos rewrites its cache file).
  const scanDir = fs.mkdtempSync(path.join(out, 'scan-'));
  fs.copyFileSync(path.join(WORK_DIR, 'catalog.json'), path.join(scanDir, 'catalog.json'));
  const video = (await scanVideos({ videosDir: VIDEOS_DIR, workDir: scanDir, ffprobe: findBinary('ffprobe')! })).entries.find((e) => e.videoId === VIDEO)!;
  const work = path.join(WORK_DIR, VIDEO);
  const cfg = resolveConfig({ profilesDir: PROFILES_DIR, sidecarPath: video.sidecarPath });
  const ctx = buildContext(video, cfg, work, ffmpeg, new RunLogger(path.join(out, 'run.log')));
  const clip = readClipsDoc(work).clips.find((c) => c.id === CLIP)!;
  const { plan } = JSON.parse(fs.readFileSync(path.join(work, 'reframe', `${CLIP}.json`), 'utf8')) as { plan: ReframePlan };

  const spec = clipIntro(ctx, clip, { enabled: true, text: HOOK, style: 'sticker' })!;
  const code = loadMascotCode(spec.brand)!;
  for (const t of [0, 0.15, 0.3, 0.4, 0.5, 0.65, 1.0, 1.6]) fs.writeFileSync(path.join(out, `layer-${t}.png`), await introFrame(spec, code, t).encode('png'));
  const layers = fs.mkdtempSync(path.join(out, 'layers-'));
  const file = await ensureIntro(ffmpeg, layers, CLIP, spec, code);
  // What a render of the clip draws: its intro preset, captions from where it ends, music, B-roll.
  const anim = clipIntroAnim(ctx, clip, plan);
  const t = loadTranscript(work);
  const inserts = clipBroll(ctx, clip);
  const ass = clipAss(ctx, clip, t ? captionContext(ctx, t) : null, inserts);
  const assFile = ass ? path.join(out, `${CLIP}.ass`) : undefined;
  if (assFile) fs.writeFileSync(assFile, ass!.ass);
  const mp4 = path.join(out, `${CLIP}-mascot-intro-${spec.transition}.mp4`);
  await renderClip(ffmpeg, video.path, clip, plan, mp4, undefined, assFile, {
    music: clipMusic(ctx, clip, loadTracks()),
    voiceChannels: ctx.video.audioChannels,
    sourceOffsetS: ctx.video.sourceOffsetS,
    broll: inserts,
    overlays: anim ? [{ file: await ensureIntroAnim(ffmpeg, layers, CLIP, anim), at: 0 }] : [],
    introZoom: anim?.zoom ? { zoom: anim.zoom, duration: anim.duration } : null,
    intro: { file, duration: spec.duration, transition: spec.transition, transitionS: spec.transitionS, background: spec.background, backgroundColor: spec.tokens.colors.background, ...introSfx(spec) },
  });
  const T = introTiming(spec.duration, spec.transitionS);
  for (const s of [0, 0.15, 0.3, 0.45, 0.6, 0.9, 1.4, 1.6, 1.7, 1.78, 1.85, 1.92, 2.0, 2.3, 3.0]) {
    await exec(ffmpeg, ['-v', 'error', '-y', '-ss', s.toFixed(3), '-i', mp4, '-frames:v', '1', '-vf', 'scale=540:-2', path.join(out, `frame-${s}.png`)]);
  }
  console.log('OUT', mp4, spec.brand, spec.text, 'lead', introLead(spec), 'seam', T.seam, 'anim', anim?.duration ?? null);
}, 900_000);
