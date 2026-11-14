import fs from 'node:fs';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { checkAnimation, loadAnimation, MOTION_FPS, renderLoop } from './motion_gfx.js';
import { ROOT } from './paths.js';

/**
 * A brand's mascot: one small JS program (written by the art director, Claude) that draws the
 * character in every pose on a transparent canvas, as a pure function of the loop phase. Each pose
 * renders to a looping VP9 WebM with alpha (to overlay on clips at key moments) and a PNG still,
 * plus a contact sheet of all poses to review the design at a glance.
 *
 *   brands/<brand>/brand.md          identity: palette, personality, rules (written by the art director)
 *   brands/<brand>/logo.png          the brand's logo
 *   brands/<brand>/mascot/mascot.js  the character
 *   brands/<brand>/mascot/poses/<pose>.webm|.png, sheet.png, render.json   rendered by `clipper mascot <brand>`
 */

export const BRANDS_DIR = path.join(ROOT, 'brands');
export const MASCOT_SIZE = { w: 720, h: 720 };
export const POSE_SECONDS = { min: 1, max: 10 };

/** What the mascot code must look like (for the art director's prompt). */
export const MASCOT_CONTRACT = `The mascot is plain JavaScript (no imports, no DOM) in brands/<brand>/mascot/mascot.js:
  const POSES = { idle: 3, wave: 2.5, point: 2, surprised: 1.5, celebrate: 2.5, thinking: 3 }; // pose -> loop seconds (${POSE_SECONDS.min}-${POSE_SECONDS.max})
  function draw(ctx, t, W, H, P) { ... }   // P.pose = which pose; t in [0,1) = loop phase
- Canvas 2D on a ${MASCOT_SIZE.w}x${MASCOT_SIZE.h} TRANSPARENT canvas (already cleared): draw only the character, no background, no text.
- Seamless loops: frame t=0 must equal t=1 (use sin/cos of t*TAU, wave(t), noiseLoop(t)). Every pose starts and ends in the same neutral stance, so poses can follow each other.
- Pure function of t and P: Math.random, Date and performance are disabled; use rand(seed) for fixed randomness.
- Helpers in scope: TAU, lerp(a,b,k), clamp(v,lo,hi), wave(t,cycles,phase) (0..1..0), ease.inOut/out/in/back(k), hash(n), rand(seed), noiseLoop(t,seed,radius).
- Optional poses the clip overlays (src/overlays.ts) use when present: fly (loops while the overlay moves, leans and stretches the whole character along its flight path, so draw it straight up, arms forward or up) and land (played once on touchdown, ~1 s, ending in the neutral stance). Without them the overlays use celebrate and surprised.
- Keep the character centred, about 80% of the canvas height, feet/base near the bottom, a thick dark outline so it reads small on a phone over any video. Each frame must render in well under 100 ms.`;

export interface PoseResult {
  pose: string;
  seconds: number;
  seam: number;
  blank: boolean;
  webm: string;
  png: string;
}

export const mascotPaths = (brand: string, dir = BRANDS_DIR) => {
  if (!/^[a-z0-9-]+$/.test(brand)) throw new Error('a brand id is lowercase letters, digits and dashes');
  const root = path.join(dir, brand, 'mascot');
  return { root, code: path.join(root, 'mascot.js'), poses: path.join(root, 'poses'), sheet: path.join(root, 'sheet.png'), report: path.join(root, 'render.json') };
};

/** Load the mascot once per pose, check every loop, render them and the contact sheet. */
export async function renderMascot(ffmpeg: string, brand: string, opts: { dir?: string; fps?: number; onPose?: (pose: string) => void } = {}): Promise<PoseResult[]> {
  const p = mascotPaths(brand, opts.dir);
  if (!fs.existsSync(p.code)) throw new Error(`no mascot yet: write ${path.relative(ROOT, p.code)}`);
  const code = fs.readFileSync(p.code, 'utf8');
  const poses = loadAnimation(code, { palette: { bg: 'transparent' } }, MASCOT_SIZE).poses;
  if (!poses || !Object.keys(poses).length) throw new Error('the mascot code must define const POSES = { idle: 3, ... }');
  fs.mkdirSync(p.poses, { recursive: true });
  const results: PoseResult[] = [];
  for (const [pose, secs] of Object.entries(poses)) {
    opts.onPose?.(pose);
    const seconds = Math.min(POSE_SECONDS.max, Math.max(POSE_SECONDS.min, Number(secs) || 3));
    const anim = loadAnimation(code, { palette: { bg: 'transparent' }, pose, seconds }, MASCOT_SIZE);
    const { seam, blank } = checkAnimation(anim, MASCOT_SIZE);
    const webm = path.join(p.poses, `${pose}.webm`);
    const png = path.join(p.poses, `${pose}.png`);
    await renderLoop(ffmpeg, anim, webm, { size: MASCOT_SIZE, fps: opts.fps ?? MOTION_FPS, poster: png, posterAt: 0.25, alpha: true });
    results.push({ pose, seconds, seam, blank, webm, png });
  }
  await contactSheet(code, Object.keys(poses), p.sheet);
  fs.writeFileSync(p.report, JSON.stringify({ at: new Date().toISOString(), poses: results.map((r) => ({ ...r, webm: path.basename(r.webm), png: path.basename(r.png) })) }, null, 1));
  return results;
}

/** Every pose at four moments of its loop, on a checkerboard (so transparency shows), labelled. */
async function contactSheet(code: string, poses: string[], out: string): Promise<void> {
  const cell = 220;
  const cols = 4;
  const label = 26;
  const canvas = createCanvas(cols * cell, poses.length * (cell + label));
  const ctx = canvas.getContext('2d');
  for (let y = 0; y < canvas.height; y += 20) for (let x = 0; x < canvas.width; x += 20) {
    ctx.fillStyle = (x + y) % 40 ? '#d9d9d9' : '#f2f2f2';
    ctx.fillRect(x, y, 20, 20);
  }
  const frame = createCanvas(MASCOT_SIZE.w, MASCOT_SIZE.h);
  const fctx = frame.getContext('2d');
  for (const [row, pose] of poses.entries()) {
    const anim = loadAnimation(code, { palette: { bg: 'transparent' }, pose }, MASCOT_SIZE);
    const top = row * (cell + label);
    ctx.fillStyle = '#111';
    ctx.fillRect(0, top, canvas.width, label);
    ctx.fillStyle = '#fff';
    ctx.font = 'bold 16px sans-serif';
    ctx.fillText(`${pose} (${anim.seconds}s)  t = 0 · .25 · .5 · .75`, 8, top + 18);
    for (let c = 0; c < cols; c++) {
      anim.frame(fctx, c / cols);
      ctx.drawImage(frame, c * cell, top + label, cell, cell);
    }
  }
  fs.writeFileSync(out, await canvas.encode('png'));
}
