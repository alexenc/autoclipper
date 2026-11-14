// Samples (skipped in the normal run) of the narrated intro's illustration (src/intro_illustration.ts):
//   vitest run tests/zz_sample_intro_illustration.test.ts --mode illustration-stills
//     stills of every kind (estimated timing, no voice) into <tmp>/clipper-illustration-sample/stills/
//   vitest run tests/zz_sample_intro_illustration.test.ts --mode illustration-<video>-<clip>
//     the clip's narrated intro (its saved hook/context) rendered with the illustration in front of
//     the whole clip, into <tmp>/clipper-illustration-sample/, named like its export ("<n>- <title
//     variation>"; n = the clip's place among the video's approved clips, best score first). Its voice
//     lines come from the video's cache (work/<video>/overlays/narrated/tts, copied): no new
//     ElevenLabs line is ever spoken (the TTS fetch is blocked). Nothing in work/ changes.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { it } from 'vitest';
import { scanVideos } from '../src/catalog.js';
import { resolveConfig } from '../src/config.js';
import { titleFileName } from '../src/export.js';
import { pickIllustration } from '../src/intro_illustration.js';
import { RunLogger } from '../src/log.js';
import { introLead } from '../src/mascot_intro.js';
import { narratedTtsDir } from '../src/narrated_intro.js';
import { loadTracks } from '../src/music.js';
import { loadMascotCode } from '../src/overlays.js';
import { PROFILES_DIR, VIDEOS_DIR, WORK_DIR } from '../src/paths.js';
import { buildContext, captionContext, clipAss, clipBroll, clipMusic, clipNarratedIntro, introRender, readClipsDoc } from '../src/pipeline.js';
import { loadProjects, projectSettings } from '../src/projects.js';
import { exportBaseName } from '../src/publish/rules.js';
import { estimateTimeline, ReelScriptSchema } from '../src/reel.js';
import { ReelScene } from '../src/reel_scene.js';
import type { ReframePlan } from '../src/reframe/base.js';
import { renderClip } from '../src/render.js';
import { exec, findBinary } from '../src/tools.js';
import { loadTranscript } from '../src/transcript.js';

const MODE = (import.meta as unknown as { env?: Record<string, string> }).env?.MODE ?? '';
const OUT = path.join(os.tmpdir(), 'clipper-illustration-sample');

it.skipIf(MODE !== 'illustration-stills')('illustration stills', async () => {
  const dir = path.join(OUT, 'stills');
  fs.mkdirSync(dir, { recursive: true });
  const brand = 'ingenio-empresario-anime';
  const titles: Record<string, string> = {
    tree: '1500 millones vendiendo pistachos? asi lo tiene pensado conseguir nacho',
    house: 'Cómo invertir en [vivienda] desde cero',
    chart: 'El gran negocio de las churrerías',
    money: 'Así gana más de 700k desde Andorra',
    bag: 'Lo que nadie te cuenta de este tema y por qué importa',
  };
  for (const [name, text] of Object.entries(titles)) {
    const script = ReelScriptSchema.parse({ id: 'intro', titles: ['t'], brand, tail: 0.45, wpm: 190, lines: [{ text, pose: 'hook', big: /\[/.test(text) ? '[vivienda]' : undefined }] });
    const tl = estimateTimeline(script);
    const ctx = createCanvas(1080, 1920).getContext('2d');
    const scene = new ReelScene(script, tl, loadMascotCode(brand), ctx, { readAhead: 'line', illustration: pickIllustration([text]) });
    const T = scene.art!.timing;
    const times = [0, ...T.chops.map((c) => c - 0.03), ...T.chops.slice(0, 1).map((c) => c + 0.05), (T.fallStart + T.climax) / 2, T.climax + 0.08, T.climax + 0.35, T.climax + 0.9, tl.duration - 0.05];
    for (const t of times) {
      scene.draw(ctx, t);
      fs.writeFileSync(path.join(dir, `${name}-${t.toFixed(2)}.png`), await ctx.canvas.encode('png'));
    }
    console.log(`${name}: ${scene.art!.ill.kind}/${scene.art!.ill.fruit} ${tl.duration}s climax ${T.climax}`);
  }
  console.log(`STILLS ${dir}`);
}, 300_000);

const pick = /^illustration-([0-9a-f]{12})-(c\d+)$/.exec(MODE)?.slice(1) ?? null;

it.skipIf(!pick)('narrated intro with its illustration, in front of the clip', async () => {
  const [VIDEO, CLIP] = pick as [string, string];
  const ffmpeg = findBinary('ffmpeg')!;
  fs.mkdirSync(OUT, { recursive: true });
  const scanDir = fs.mkdtempSync(path.join(OUT, 'scan-'));
  fs.copyFileSync(path.join(WORK_DIR, 'catalog.json'), path.join(scanDir, 'catalog.json'));
  const video = (await scanVideos({ videosDir: VIDEOS_DIR, workDir: scanDir, ffprobe: findBinary('ffprobe')! })).entries.find((e) => e.videoId === VIDEO)!;
  const work = path.join(WORK_DIR, VIDEO);
  const cfg = resolveConfig({ profilesDir: PROFILES_DIR, sidecarPath: video.sidecarPath });
  const ctx = buildContext(video, cfg, work, ffmpeg, new RunLogger(path.join(OUT, 'run.log')));
  // Voice lines only from the cache: any line not in it fails here instead of spending credits.
  ctx.tts = { fetch: (async () => { throw new Error('sample: voice line not in the cache (no new ElevenLabs lines)'); }) as typeof fetch, env: { ELEVENLABS_API_KEY: 'blocked' } };
  const layers = path.join(OUT, 'layers');
  const cache = narratedTtsDir(path.join(work, 'overlays'));
  fs.mkdirSync(narratedTtsDir(layers), { recursive: true });
  if (fs.existsSync(cache)) for (const f of fs.readdirSync(cache)) fs.copyFileSync(path.join(cache, f), path.join(narratedTtsDir(layers), f));

  const doc = readClipsDoc(work);
  const clip = doc.clips.find((c) => c.id === CLIP)!;
  const { plan } = JSON.parse(fs.readFileSync(path.join(work, 'reframe', `${CLIP}.json`), 'utf8')) as { plan: ReframePlan };
  const spec = clipNarratedIntro(ctx, clip, { ...clip.mascotIntro, enabled: true, style: 'narrated' })!;
  const intro = (await introRender(ctx, CLIP, spec, layers))!;
  const t = loadTranscript(work);
  const inserts = clipBroll(ctx, clip);
  const ass = clipAss(ctx, clip, t ? captionContext(ctx, t) : null, inserts);
  const assFile = ass ? path.join(OUT, `${CLIP}.ass`) : undefined;
  if (assFile) fs.writeFileSync(assFile, ass!.ass);
  const project = video.project ? loadProjects().find((p) => p.id === video.project) ?? null : null;
  const approved = doc.clips.filter((c) => c.status === 'approved').sort((a, b) => b.score - a.score);
  const n = approved.findIndex((c) => c.id === CLIP) + 1 || 1;
  const name = titleFileName(exportBaseName(projectSettings(project), { n, title: clip.title, project: project?.name ?? null, video: video.stem }), 120);
  const mp4 = path.join(OUT, `${name}.mp4`);
  await renderClip(ffmpeg, video.path, clip, plan, mp4, undefined, assFile, {
    music: clipMusic(ctx, clip, loadTracks()),
    voiceChannels: ctx.video.audioChannels,
    sourceOffsetS: ctx.video.sourceOffsetS,
    broll: inserts,
    intro,
  });
  const lead = introLead(intro);
  const stills = path.join(OUT, 'frames');
  fs.mkdirSync(stills, { recursive: true });
  for (let s = 0; s <= intro.duration + 0.5; s += 0.5) {
    await exec(ffmpeg, ['-v', 'error', '-y', '-ss', s.toFixed(3), '-i', mp4, '-frames:v', '1', '-vf', 'scale=540:-2', path.join(stills, `frame-${s.toFixed(2)}.png`)]);
  }
  console.log(['ILLUSTRATED', mp4, `intro alone: ${intro.file}`, `illustration ${spec.illustration?.kind}/${spec.illustration?.fruit} from ${spec.illustration?.why.join(', ')}`, `intro ${intro.duration}s, clip from ${lead}s`, `frames ${stills}`].join('\n'));
}, 900_000);
