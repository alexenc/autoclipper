import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { OVERLAY_VARIANTS, ProfileSchema, type OverlayMoment } from '../src/config.js';
import { ensureOverlay, loadMascotCode, OverlayScene, overlayZone, planOverlays, type OverlaySpec } from '../src/overlays.js';
import type { ReframePlan } from '../src/reframe/base.js';
import { withOverlays } from '../src/render.js';
import { exec, findBinary } from '../src/tools.js';
import { ROOT } from '../src/paths.js';

/**
 * Sample renders for the human (skipped in the normal run): vitest run
 * tests/overlay_samples.test.ts --mode samples. Lays each intro variation (plus a mid and an outro one) over
 * real rendered clips from work/ (read only) and writes the results, and a contact sheet per
 * variation, to <tmp>/clipper-overlay-samples/.
 */
const OUT = path.join(os.tmpdir(), 'clipper-overlay-samples');
const ffmpeg = findBinary('ffmpeg');
const SAMPLES = [
  { video: '9ae0f42a2f90', clip: 'c00851', intros: [...OVERLAY_VARIANTS.intro] }, // card layout
  { video: 'd2b80aec843b', clip: 'c00063', intros: ['cometa'] }, // split layout (lavanderías)
];

function load(video: string, clipId: string) {
  const dir = path.join(ROOT, 'work', video);
  const clip = (JSON.parse(fs.readFileSync(path.join(dir, 'clips.json'), 'utf8')) as { clips: Array<{ id: string; start: number; end: number; peak: number }> }).clips.find((c) => c.id === clipId)!;
  const { plan } = JSON.parse(fs.readFileSync(path.join(dir, 'reframe', `${clipId}.json`), 'utf8')) as { plan: ReframePlan };
  const meta = JSON.parse(fs.readFileSync(path.join(dir, 'clips', `${clipId}.meta.json`), 'utf8')) as { start: number; end: number; card?: { banner: string } };
  return { dir, clip: { ...clip, start: meta.start, end: meta.end }, plan, banner: meta.card?.banner ?? clip.id, mp4: path.join(dir, 'clips', `${clipId}.mp4`) };
}

/** `vitest run tests/overlay_samples.test.ts --mode samples` (or `--mode sheets`: contact sheets only). */
const MODE = (import.meta as unknown as { env?: Record<string, string> }).env?.MODE ?? process.env.OVERLAY_SAMPLES ?? '';
const enabled = (MODE === 'samples' || MODE === 'sheets') && Boolean(ffmpeg) && fs.existsSync(path.join(ROOT, 'work', SAMPLES[0]!.video));

describe.skipIf(!enabled)('overlay samples on real clips', () => {
  it('renders every intro variation over a real clip, plus contact sheets', async () => {
    fs.mkdirSync(OUT, { recursive: true });
    const code = loadMascotCode('ingenio-empresario-v2b')!;
    expect(code).toBeTruthy();
    const cfg = ProfileSchema.parse({ name: 't', detectors: { a: { weight: 1 } }, overlays: { enabled: true } }).overlays;
    const written: string[] = [];
    for (const [si, s] of SAMPLES.entries()) {
      const c = load(s.video, s.clip);
      const zone = overlayZone(c.plan, { banner: c.banner, captionMarginV: 560 });
      const cache = path.join(OUT, 'cache');
      for (const [i, intro] of s.intros.entries()) {
        const specs = planOverlays({
          clip: { ...c.clip, overlays: { intro, mid: OVERLAY_VARIANTS.mid[i % 3], outro: OVERLAY_VARIANTS.outro[(i + si) % 3] } },
          seed: s.video,
          cfg,
          hook: c.banner,
          language: 'es',
          zone,
        });
        // --mode sheets: contact sheets only (quick look at the drawing).
        if (MODE !== 'sheets') {
          const files = [];
          for (const sp of specs) files.push({ file: await ensureOverlay(ffmpeg!, cache, `${s.clip}x${i}`, sp, code), at: sp.at });
          const out = path.join(OUT, `${s.clip}-${specs.map((x) => x.variant).join('-')}.mp4`);
          const graph = withOverlays('[0:v]null[v]', files);
          const r = await exec(ffmpeg!, ['-v', 'error', '-y', '-i', c.mp4, '-filter_complex', graph, '-map', '[v]', '-map', '0:a?', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-movflags', '+faststart', out]);
          expect(r.code, r.stderr).toBe(0);
          written.push(out);
        }
        // Contact sheet: the overlay over the clip's own frames at a few moments of each appearance.
        for (const sp of specs) await sheet(c.mp4, sp, code, path.join(OUT, `sheet-${s.clip}-${sp.moment}-${sp.variant}.png`));
      }
    }
    console.log(`overlay samples:\n${written.join('\n')}`);
  }, 900_000);
});

async function sheet(mp4: string, spec: OverlaySpec, code: string, out: string): Promise<void> {
  const times: Record<OverlayMoment, number[]> = { intro: [0, 0.15, 0.3, 0.5, 0.8, 1.6, 2.75], mid: [0.1, 0.25, 0.6, 1.4, 2.45], outro: [0.15, 0.35, 0.7, 1.5, 2.9] };
  const ts = times[spec.moment];
  const cw = 360;
  const ch = 640;
  const canvas = createCanvas(cw * ts.length, ch + 30);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#111';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  const frame = createCanvas(1080, 1920);
  const fctx = frame.getContext('2d');
  const scene = new OverlayScene(spec, code, fctx);
  for (const [i, t] of ts.entries()) {
    const png = path.join(OUT, 'cache', `frame.png`);
    fs.mkdirSync(path.dirname(png), { recursive: true });
    await exec(ffmpeg!, ['-v', 'error', '-y', '-ss', (spec.at + t).toFixed(3), '-i', mp4, '-frames:v', '1', png]);
    ctx.drawImage(await loadImage(fs.readFileSync(png)), i * cw, 30, cw, ch);
    scene.draw(fctx, t);
    ctx.drawImage(frame, i * cw, 30, cw, ch);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 20px Arial';
    ctx.fillText(`${spec.moment} ${spec.variant} t=${t}s`, i * cw + 8, 22);
  }
  fs.writeFileSync(out, await canvas.encode('png'));
}
