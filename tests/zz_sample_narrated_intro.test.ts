// Sample (skipped in the normal run): renders the narrated mascot intro in front of an approved clip
// (default work/7270fa200582 c04743, "clip #6") into the OS temp folder, named like its export
// ("<n>- <title variation>.mp4"), plus stills. Nothing in work/ changes: the intro, its voice cache
// and the subtitles go to the temp folder. Speaks the uncached lines with ElevenLabs (credits; key in .env).
//   vitest run tests/zz_sample_narrated_intro.test.ts --mode narrated                 (c04743)
//   vitest run tests/zz_sample_narrated_intro.test.ts --mode narrated-<video>-<clip>
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { it } from 'vitest';
import { scanVideos } from '../src/catalog.js';
import { resolveConfig } from '../src/config.js';
import { loadEnv } from '../src/env.js';
import { titleFileName } from '../src/export.js';
import { RunLogger } from '../src/log.js';
import { introLead } from '../src/mascot_intro.js';
import { loadTracks } from '../src/music.js';
import { PROFILES_DIR, VIDEOS_DIR, WORK_DIR } from '../src/paths.js';
import { buildContext, captionContext, clipAss, clipBroll, clipMusic, clipNarratedIntro, introRender, readClipsDoc } from '../src/pipeline.js';
import { loadProjects, projectSettings } from '../src/projects.js';
import { exportBaseName } from '../src/publish/rules.js';
import type { ReframePlan } from '../src/reframe/base.js';
import { renderClip } from '../src/render.js';
import { exec, findBinary } from '../src/tools.js';
import { loadTranscript } from '../src/transcript.js';

const MODE = (import.meta as unknown as { env?: Record<string, string> }).env?.MODE ?? '';
const pick = MODE === 'narrated' ? ['7270fa200582', 'c04743'] : /^narrated-([0-9a-f]{12})-(c\d+)$/.exec(MODE)?.slice(1) ?? null;
/** The clip's number in its project's exports (c04743 is "clip #6" in the office's notes). */
const N = Number(process.env.CLIPPER_SAMPLE_N ?? 6);

it.skipIf(!pick)('narrated intro sample', async () => {
  const [VIDEO, CLIP] = pick as [string, string];
  loadEnv();
  const ffmpeg = findBinary('ffmpeg')!;
  const out = path.join(os.tmpdir(), 'clipper-narrated-sample');
  fs.mkdirSync(out, { recursive: true });
  const scanDir = fs.mkdtempSync(path.join(out, 'scan-'));
  fs.copyFileSync(path.join(WORK_DIR, 'catalog.json'), path.join(scanDir, 'catalog.json'));
  const video = (await scanVideos({ videosDir: VIDEOS_DIR, workDir: scanDir, ffprobe: findBinary('ffprobe')! })).entries.find((e) => e.videoId === VIDEO)!;
  const work = path.join(WORK_DIR, VIDEO);
  const cfg = resolveConfig({ profilesDir: PROFILES_DIR, sidecarPath: video.sidecarPath });
  const ctx = buildContext(video, cfg, work, ffmpeg, new RunLogger(path.join(out, 'run.log')));
  const clip = readClipsDoc(work).clips.find((c) => c.id === CLIP)!;
  const { plan } = JSON.parse(fs.readFileSync(path.join(work, 'reframe', `${CLIP}.json`), 'utf8')) as { plan: ReframePlan };

  const spec = clipNarratedIntro(ctx, clip, { ...clip.mascotIntro, enabled: true, style: 'narrated' })!;
  const layers = path.join(out, 'layers');
  const intro = (await introRender(ctx, CLIP, spec, layers))!;
  const t = loadTranscript(work);
  const inserts = clipBroll(ctx, clip);
  const ass = clipAss(ctx, clip, t ? captionContext(ctx, t) : null, inserts);
  const assFile = ass ? path.join(out, `${CLIP}.ass`) : undefined;
  if (assFile) fs.writeFileSync(assFile, ass!.ass);
  const project = video.project ? loadProjects().find((p) => p.id === video.project) ?? null : null;
  const name = titleFileName(exportBaseName(projectSettings(project), { n: N, title: clip.title, project: project?.name ?? null, video: video.stem }), 120);
  const mp4 = path.join(out, `${name}.mp4`);
  await renderClip(ffmpeg, video.path, clip, plan, mp4, undefined, assFile, {
    music: clipMusic(ctx, clip, loadTracks()),
    voiceChannels: ctx.video.audioChannels,
    sourceOffsetS: ctx.video.sourceOffsetS,
    broll: inserts,
    intro,
  });
  const lead = introLead(intro);
  for (const s of [0, 0.5, 1, 2, 3, lead - 0.2, lead + 0.05, lead + 0.15, lead + 1]) {
    await exec(ffmpeg, ['-v', 'error', '-y', '-ss', Math.max(0, s).toFixed(3), '-i', mp4, '-frames:v', '1', '-vf', 'scale=540:-2', path.join(out, `frame-${s.toFixed(2)}.png`)]);
  }
  const meta = JSON.parse(fs.readFileSync(`${intro.file}.json`, 'utf8')) as { voiceEnd: number; lines: Array<{ start: number; end: number; text: string }> };
  console.log(['NARRATED', mp4, `brand ${spec.brand}`, `voice ${spec.voice.engine} ${spec.voice.voice} x${spec.voice.speed}`, `intro ${intro.duration}s, voice ends ${meta.voiceEnd}s, clip from ${lead}s`, ...meta.lines.map((l) => `[${l.start}-${l.end}] ${l.text}`)].join('\n'));
}, 900_000);
