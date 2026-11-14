import { spawn } from 'node:child_process';
import path from 'node:path';

/**
 * Action analysis for gameplay / sports footage: where things move on screen once the camera's own
 * motion is taken out. Works on small gray frames. The camera of a top-down game (League of
 * Legends) or a sports broadcast mostly pans, so a single 2-D shift per frame pair explains the
 * background; what still differs after that shift is action (champions, spell effects, players).
 */

/** Normalised rectangle [x1, y1, x2, y2] in 0..1 of the frame. */
export type Rect = [number, number, number, number];

export interface ActionArea {
  /** Where the game is (inside the broadcast's scoreboard / HUD bars). */
  game: Rect;
  /** Overlays inside `game` to ignore (player cams, chat boxes, sponsor panels...). */
  exclude: Rect[];
}

export const FULL_AREA: ActionArea = { game: [0, 0, 1, 1], exclude: [] };

export function isRect(v: unknown): v is Rect {
  return Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === 'number' && n >= 0 && n <= 1) && v[0] < v[2] && v[1] < v[3];
}

/** Area from profile options (`game: [x1,y1,x2,y2]`, `exclude: [[...], ...]`), full frame by default. */
export function actionArea(cfg: Record<string, unknown>): ActionArea {
  return {
    game: isRect(cfg.game) ? cfg.game : FULL_AREA.game,
    exclude: Array.isArray(cfg.exclude) ? cfg.exclude.filter(isRect) : [],
  };
}

/** Pixel bounds of a rect on a w x h frame. */
export function rectPx(r: Rect, w: number, h: number): { x1: number; y1: number; x2: number; y2: number } {
  return { x1: Math.floor(r[0] * w), y1: Math.floor(r[1] * h), x2: Math.ceil(r[2] * w), y2: Math.ceil(r[3] * h) };
}

/** 1 where the action may be (inside the game, outside every excluded overlay). */
export function areaMask(w: number, h: number, area: ActionArea): Uint8Array {
  const m = new Uint8Array(w * h);
  const g = rectPx(area.game, w, h);
  for (let y = g.y1; y < g.y2; y++) m.fill(1, y * w + g.x1, y * w + g.x2);
  for (const r of area.exclude) {
    const e = rectPx(r, w, h);
    for (let y = Math.max(0, e.y1); y < Math.min(h, e.y2); y++) m.fill(0, y * w + Math.max(0, e.x1), y * w + Math.min(w, e.x2));
  }
  return m;
}

/** Best 1-D offset d (|d| <= max) so that b[i + d] matches a[i], by mean absolute difference over the overlap. */
function bestOffset(a: Float64Array, b: Float64Array, max: number): number {
  let best = 0;
  let bestCost = Infinity;
  for (let d = -max; d <= max; d++) {
    let sum = 0;
    let n = 0;
    for (let i = Math.max(0, -d); i < Math.min(a.length, b.length - d); i++) {
      sum += Math.abs(a[i]! - b[i + d]!);
      n++;
    }
    const cost = n ? sum / n : Infinity;
    if (cost < bestCost - 1e-9 || (Math.abs(cost - bestCost) < 1e-9 && Math.abs(d) < Math.abs(best))) {
      bestCost = cost;
      best = d;
    }
  }
  return best;
}

/**
 * Camera motion between gray frames a and b: the shift (dx, dy) with b(x + dx, y + dy) ~ a(x, y)
 * inside the mask. Column and row means give a fast 1-D estimate per axis (moving objects barely
 * change them), refined by a 2-D search of +-1 px. `cost` is the mean residual at that shift.
 */
export function estimateShift(a: Uint8Array, b: Uint8Array, w: number, h: number, mask: Uint8Array, maxShift: number): { dx: number; dy: number; cost: number } {
  const colA = new Float64Array(w);
  const colB = new Float64Array(w);
  const rowA = new Float64Array(h);
  const rowB = new Float64Array(h);
  const colN = new Float64Array(w);
  const rowN = new Float64Array(h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      colA[x] = colA[x]! + a[i]!;
      colB[x] = colB[x]! + b[i]!;
      colN[x] = colN[x]! + 1;
      rowA[y] = rowA[y]! + a[i]!;
      rowB[y] = rowB[y]! + b[i]!;
      rowN[y] = rowN[y]! + 1;
    }
  }
  // Only rows/columns that are mostly inside the mask (overlays would bias the profile).
  const keep = (sumA: Float64Array, sumB: Float64Array, n: Float64Array, full: number) => {
    const ia: number[] = [];
    const ib: number[] = [];
    n.forEach((c, i) => {
      if (c >= full * 0.5) {
        ia.push(sumA[i]! / c);
        ib.push(sumB[i]! / c);
      }
    });
    return [Float64Array.from(ia), Float64Array.from(ib)] as const;
  };
  const maxCol = Math.max(...colN);
  const maxRow = Math.max(...rowN);
  const [ca, cb] = keep(colA, colB, colN, maxCol);
  const [ra, rb] = keep(rowA, rowB, rowN, maxRow);
  const dx0 = ca.length > 2 * maxShift ? bestOffset(ca, cb, maxShift) : 0;
  const dy0 = ra.length > 2 * maxShift ? bestOffset(ra, rb, maxShift) : 0;

  let best = { dx: dx0, dy: dy0, cost: Infinity };
  for (let ddy = -1; ddy <= 1; ddy++) {
    for (let ddx = -1; ddx <= 1; ddx++) {
      const dx = dx0 + ddx;
      const dy = dy0 + ddy;
      const cost = shiftCost(a, b, w, h, mask, dx, dy, 2);
      if (cost < best.cost) best = { dx, dy, cost };
    }
  }
  return best;
}

/** Mean |a(x,y) - b(x+dx,y+dy)| over masked pixels whose shifted position is also masked (every `step` px). */
function shiftCost(a: Uint8Array, b: Uint8Array, w: number, h: number, mask: Uint8Array, dx: number, dy: number, step: number): number {
  let sum = 0;
  let n = 0;
  for (let y = Math.max(0, -dy); y < Math.min(h, h - dy); y += step) {
    for (let x = Math.max(0, -dx); x < Math.min(w, w - dx); x += step) {
      const i = y * w + x;
      const j = i + dy * w + dx;
      if (!mask[i] || !mask[j]) continue;
      sum += Math.abs(a[i]! - b[j]!);
      n++;
    }
  }
  return n ? sum / n : Infinity;
}

/**
 * Action energy of frame b (in b's coordinates): how much each pixel differs from the
 * camera-compensated previous frame, above a noise floor (compression noise, swaying grass).
 * Writes into `out` (w x h) and returns the mean energy over the mask.
 */
export function residualEnergy(a: Uint8Array, b: Uint8Array, w: number, h: number, mask: Uint8Array, dx: number, dy: number, threshold: number, out?: Float32Array): number {
  let sum = 0;
  let n = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const j = y * w + x;
      if (!mask[j]) continue;
      n++;
      const xa = x - dx;
      const ya = y - dy;
      if (xa < 0 || ya < 0 || xa >= w || ya >= h) continue; // newly revealed edge: unknown, not action
      const i = ya * w + xa;
      if (!mask[i]) continue;
      const e = Math.max(0, Math.abs(a[i]! - b[j]!) - threshold);
      if (out) out[j] = e;
      sum += e;
    }
  }
  return n ? sum / n : 0;
}

/**
 * A pair is a camera jump (cut, minimap click, replay start) when even the best shift leaves a
 * large residual, or the shift hits the search limit.
 */
export function isJump(shift: { dx: number; dy: number; cost: number }, maxShift: number, jumpCost: number): boolean {
  return shift.cost > jumpCost || Math.abs(shift.dx) > maxShift || Math.abs(shift.dy) > maxShift;
}

/**
 * Decode gray frames at `fps`, scaled to w x h, calling `onFrame` for each one as it arrives (the
 * whole video never sits in memory). Returns the number of frames.
 */
export function streamGrayFrames(
  ffmpeg: string,
  video: string,
  o: { start?: number; duration?: number; fps: number; w: number; h: number; onFrame: (frame: Uint8Array, index: number) => void; onProgress?: (fraction: number) => void; totalS?: number },
): Promise<number> {
  return new Promise((resolve, reject) => {
    const args = ['-hide_banner', '-nostats', '-loglevel', 'error'];
    if (o.start) args.push('-ss', o.start.toFixed(3));
    args.push('-i', path.resolve(video));
    if (o.duration) args.push('-t', o.duration.toFixed(3));
    args.push('-an', '-vf', `fps=${o.fps},scale=${o.w}:${o.h}:flags=area`, '-f', 'rawvideo', '-pix_fmt', 'gray', 'pipe:1');
    const child = spawn(ffmpeg, args, { windowsHide: true });
    const size = o.w * o.h;
    let pending = Buffer.alloc(0);
    let index = 0;
    const errLines: string[] = [];
    const total = o.totalS ?? o.duration;
    child.stdout.on('data', (chunk: Buffer) => {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      let off = 0;
      while (pending.length - off >= size) {
        o.onFrame(new Uint8Array(pending.subarray(off, off + size)), index++);
        off += size;
      }
      pending = pending.subarray(off);
      if (total && o.onProgress && index % Math.max(1, Math.round(o.fps * 30)) === 0) o.onProgress(Math.min(1, index / o.fps / total));
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      errLines.push(...d.split(/\r?\n/).filter(Boolean));
      if (errLines.length > 20) errLines.splice(0, errLines.length - 20);
    });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve(index) : reject(new Error(`ffmpeg exited with ${code}:\n${errLines.join('\n')}`))));
  });
}

/** Summed-area table of a w x h map ((w+1) x (h+1), first row/column zero). */
export function integral(map: Float32Array, w: number, h: number): Float64Array {
  const s = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += map[y * w + x]!;
      s[(y + 1) * (w + 1) + x + 1] = s[y * (w + 1) + x + 1]! + row;
    }
  }
  return s;
}

/** Sum of the map inside [x, x+cw) x [y, y+ch) from its summed-area table. */
export function windowSum(s: Float64Array, w: number, x: number, y: number, cw: number, ch: number): number {
  const W = w + 1;
  return s[(y + ch) * W + x + cw]! - s[y * W + x + cw]! - s[(y + ch) * W + x]! + s[y * W + x]!;
}
