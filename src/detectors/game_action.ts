import { actionArea, areaMask, estimateShift, isJump, isRect, rectPx, residualEnergy, streamGrayFrames, type Rect } from '../action.js';
import { clamp01, movingAverage, rollingRobustZ } from '../timeseries.js';
import { findBinary } from '../tools.js';
import { num, type Detector, type ScoreTimeline } from './base.js';

/** HUD signature: mean gray of a grid of cells over the HUD rect. */
export function hudSignature(frame: Uint8Array, w: number, h: number, hud: Rect, cols = 16, rows = 4): Float32Array {
  const r = rectPx(hud, w, h);
  const sig = new Float32Array(cols * rows);
  const cw = (r.x2 - r.x1) / cols;
  const ch = (r.y2 - r.y1) / rows;
  for (let gy = 0; gy < rows; gy++) {
    for (let gx = 0; gx < cols; gx++) {
      let sum = 0;
      let n = 0;
      for (let y = Math.floor(r.y1 + gy * ch); y < Math.floor(r.y1 + (gy + 1) * ch); y++) {
        for (let x = Math.floor(r.x1 + gx * cw); x < Math.floor(r.x1 + (gx + 1) * cw); x++) {
          sum += frame[y * w + x]!;
          n++;
        }
      }
      sig[gy * cols + gx] = n ? sum / n : 0;
    }
  }
  return sig;
}

/**
 * Which samples show gameplay: the in-game HUD looks the same all game long (numbers change, the
 * layout doesn't), while the caster desk, the draft, replays without HUD and ads look different.
 * Reference = per-cell median over the whole video (most of a broadcast is gameplay); a sample
 * is gameplay when it stays within `factor` x the median distance (at least `floor`).
 */
export function gameplayMask(sigs: Float32Array[], factor = 3, floor = 10): { gameplay: boolean[]; threshold: number } {
  if (!sigs.length) return { gameplay: [], threshold: 0 };
  const len = sigs[0]!.length;
  const ref = new Float32Array(len);
  const col = new Float32Array(sigs.length);
  for (let k = 0; k < len; k++) {
    sigs.forEach((s, i) => (col[i] = s[k]!));
    col.sort();
    ref[k] = col[col.length >> 1]!;
  }
  const dist = sigs.map((s) => s.reduce((acc, v, k) => acc + Math.abs(v - ref[k]!), 0) / len);
  const sorted = [...dist].sort((a, b) => a - b);
  const threshold = Math.max(floor, factor * sorted[sorted.length >> 1]!);
  return { gameplay: dist.map((d) => d <= threshold), threshold };
}

/**
 * On-screen action, per second: pairs of frames 1/(2*pairs_per_s) s apart, the camera's pan
 * removed, then how much still moves inside the game area (fights, spell effects, players around
 * the ball). Seconds outside gameplay (caster desk, draft, ads: see `hud`) score 0. The level is a
 * robust z-score against a rolling baseline, like audio_energy, so a calm laning phase and a late
 * game full of effects each find their own peaks.
 *
 * Options: `game` / `exclude` rects (see action.ts), `hud` rect for the gameplay check (omit to
 * treat everything as gameplay), `pairs_per_s`, `width`, `threshold`, `smooth_s`, `baseline_s`, `z_max`.
 */
export const gameAction: Detector = {
  name: 'game_action',
  version: 1,
  async run(ctx, cfg): Promise<ScoreTimeline> {
    const pairsPerS = Math.max(1, Math.round(num(cfg, 'pairs_per_s', 2)));
    const w = Math.round(num(cfg, 'width', 192) / 2) * 2;
    const h = Math.max(2, Math.round((w * ctx.video.height) / ctx.video.width / 2) * 2);
    const threshold = num(cfg, 'threshold', 14);
    const jumpCost = num(cfg, 'jump_cost', 22);
    const smoothS = num(cfg, 'smooth_s', 3);
    const baselineS = num(cfg, 'baseline_s', 600);
    const zMax = num(cfg, 'z_max', 3);
    const hud = isRect(cfg.hud) ? cfg.hud : null;

    const ffmpeg = findBinary('ffmpeg');
    if (!ffmpeg) throw new Error('game_action: ffmpeg not found');
    const area = actionArea(cfg);
    const mask = areaMask(w, h, area);
    const maxShift = Math.round(0.2 * w);
    const fps = pairsPerS * 2;
    const n = Math.ceil(ctx.video.durationS);

    // Per pair (frames 2k, 2k+1): energy (NaN on a camera jump) and the HUD signature.
    const energy: number[] = [];
    const sigs: Float32Array[] = [];
    let prev: Uint8Array | null = null;
    await streamGrayFrames(ffmpeg, ctx.proxyPath, {
      fps,
      w,
      h,
      totalS: ctx.video.durationS,
      onProgress: this.progress,
      onFrame: (f, i) => {
        if (i % 2 === 0) {
          prev = f;
          if (hud) sigs.push(hudSignature(f, w, h, hud));
          return;
        }
        if (!prev) return;
        const shift = estimateShift(prev, f, w, h, mask, maxShift);
        energy.push(isJump(shift, maxShift, jumpCost) ? NaN : residualEnergy(prev, f, w, h, mask, shift.dx, shift.dy, threshold));
        prev = null;
      },
    });

    const { gameplay, threshold: hudThreshold } = hud ? gameplayMask(sigs) : { gameplay: energy.map(() => true), threshold: 0 };
    // Per second: the busier pair (short bursts count), only over gameplay pairs.
    const raw = new Float64Array(n).fill(NaN);
    const game = new Uint8Array(n);
    energy.forEach((e, k) => {
      const s = Math.floor(k / pairsPerS);
      if (s >= n || !gameplay[k]) return;
      game[s] = 1;
      if (Number.isFinite(e) && !(raw[s]! >= e)) raw[s] = e;
    });
    // Gaps (non-gameplay, jumps) take the typical gameplay level so they neither spike nor drag the baseline.
    const vals = [...raw].filter(Number.isFinite).sort((a, b) => a - b);
    const typical = vals.length ? vals[vals.length >> 1]! : 0;
    for (let s = 0; s < n; s++) if (!Number.isFinite(raw[s]!)) raw[s] = typical;

    const smooth = movingAverage(raw, smoothS);
    const z = rollingRobustZ(smooth, baselineS, Math.max(0.01, typical * 0.1));
    const scores = new Float32Array(n);
    for (let s = 0; s < n; s++) scores[s] = game[s] ? clamp01(z[s]! / zMax) : 0;

    return {
      scores,
      events: [],
      stats: {
        pairs: energy.length,
        gameplaySeconds: game.reduce((a, b) => a + b, 0),
        jumps: energy.filter((e) => Number.isNaN(e)).length,
        medianEnergy: typical,
        p95Energy: vals[Math.floor(vals.length * 0.95)] ?? 0,
        hudThreshold,
        secondsAtMax: scores.filter((v) => v >= 1).length,
      },
    };
  },
};
