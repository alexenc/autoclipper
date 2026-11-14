import fs from 'node:fs';
import { actionArea, areaMask, estimateShift, integral, isJump, rectPx, residualEnergy, streamGrayFrames, windowSum, type ActionArea } from '../action.js';
import { loadSignal } from '../signals.js';
import { findBinary } from '../tools.js';
import { OUT_H, OUT_W, type Reframer } from './base.js';

const FPS_OUT = 30;
const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

export interface ActionTrackConfig {
  /** Analysis frame rate and frame width (height follows the source aspect). */
  fps: number;
  width: number;
  /** Residual below this (gray levels) is noise, not action. */
  threshold: number;
  /** Largest camera pan between two analysis frames, as a share of the frame width. */
  max_shift: number;
  /** Mean residual above this after the best shift = camera jump / cut. */
  jump_cost: number;
  /** 1 = the crop is as tall as the game area; > 1 zooms in (and tracks vertically too). */
  zoom: number;
  /** Video box aspect (width / height) inside the card layout: 1 = square. */
  aspect: number;
  /** Action heat memory (zero-phase), seconds. */
  decay_s: number;
  /** A new spot must have this many times the heat of the current one to take the camera. */
  hold: number;
  /** Camera ignores target moves smaller than this share of the crop width. */
  deadzone: number;
  /** Fastest pan, crop widths per second. */
  max_speed: number;
  /** Final smoothing of the camera path, seconds. */
  smooth_s: number;
  /** Pull toward the middle of the game area (0 = none, 1 = edges count half): broadcast observers keep fights near the centre. */
  centre_bias: number;
  /** Mean window heat below this = nothing happening: the camera holds. */
  min_heat: number;
}

export const DEFAULT_ACTION_TRACK: ActionTrackConfig = {
  fps: 6,
  width: 256,
  threshold: 14,
  max_shift: 0.15,
  jump_cost: 22,
  zoom: 1,
  aspect: 1,
  decay_s: 0.8,
  hold: 1.15,
  deadzone: 0.07,
  max_speed: 1.2,
  smooth_s: 0.6,
  min_heat: 0.15,
  centre_bias: 0.35,
};

export function actionTrackConfig(raw: unknown): ActionTrackConfig {
  const m = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Record<keyof ActionTrackConfig, unknown>>;
  const n = (k: keyof ActionTrackConfig, lo: number, hi: number) => {
    const v = m[k];
    return typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : DEFAULT_ACTION_TRACK[k];
  };
  return {
    fps: n('fps', 2, 15),
    width: Math.round(n('width', 96, 640)),
    threshold: n('threshold', 0, 80),
    max_shift: n('max_shift', 0.02, 0.4),
    jump_cost: n('jump_cost', 2, 120),
    zoom: n('zoom', 1, 3),
    aspect: n('aspect', 0.5, 1.8),
    decay_s: n('decay_s', 0.1, 5),
    hold: n('hold', 1, 4),
    deadzone: n('deadzone', 0, 0.5),
    max_speed: n('max_speed', 0.1, 5),
    smooth_s: n('smooth_s', 0, 3),
    min_heat: n('min_heat', 0, 50),
    centre_bias: n('centre_bias', 0, 1),
  };
}

/** Where the video sits in the card layout (banner above, brand below), for a box of `aspect` (w/h). */
export function actionBox(aspect: number): { x: number; y: number; w: number; h: number } {
  const w = OUT_W;
  const h = even(Math.min(OUT_H * 0.56, w / aspect));
  const y = even(Math.max(OUT_H * 0.24, (OUT_H - h) / 2 - 70));
  return { x: 0, y, w, h };
}

/** Crop size in source pixels: game-area height / zoom at the box aspect, capped at the game width. */
export function cropSize(srcW: number, srcH: number, area: ActionArea, boxAspect: number, zoom: number): { cw: number; ch: number } {
  const gw = (area.game[2] - area.game[0]) * srcW;
  const gh = (area.game[3] - area.game[1]) * srcH;
  let ch = gh / zoom;
  let cw = ch * boxAspect;
  if (cw > gw) {
    cw = gw;
    ch = cw / boxAspect;
  }
  return { cw: Math.min(even(cw), srcW - (srcW % 2)), ch: Math.min(even(ch), srcH - (srcH % 2)) };
}

/**
 * Heat per frame: action energy blurred over time within each shot, forwards and backwards (zero
 * phase, so the camera doesn't lag behind the fight). Never crosses a camera jump.
 */
export function heatMaps(energy: Float32Array[], shotStart: boolean[], fps: number, decayS: number): Float32Array[] {
  const a = Math.exp(-1 / (fps * decayS));
  const n = energy.length;
  const fwd: Float32Array[] = [];
  for (let i = 0; i < n; i++) {
    const e = energy[i]!;
    const f = new Float32Array(e.length);
    const prev = i > 0 && !shotStart[i] ? fwd[i - 1]! : null;
    for (let k = 0; k < e.length; k++) f[k] = e[k]! + (prev ? a * prev[k]! : 0);
    fwd.push(f);
  }
  let next: Float32Array | null = null;
  const out: Float32Array[] = new Array(n);
  for (let i = n - 1; i >= 0; i--) {
    const e = energy[i]!;
    const b = new Float32Array(e.length);
    for (let k = 0; k < e.length; k++) b[k] = e[k]! + (next ? a * next[k]! : 0);
    const h = new Float32Array(e.length);
    const f = fwd[i]!;
    for (let k = 0; k < e.length; k++) h[k] = f[k]! + b[k]! - e[k]!;
    out[i] = h;
    next = shotStart[i] ? null : b;
  }
  return out;
}

/**
 * Per frame, the crop window (top-left, analysis px) holding the most heat, kept on the current
 * spot unless another one is `hold` times hotter. null = nothing is happening (camera holds).
 */
export function pickTargets(
  heat: Float32Array[],
  shotStart: boolean[],
  w: number,
  h: number,
  bounds: { x1: number; y1: number; x2: number; y2: number },
  cw: number,
  ch: number,
  cfg: Pick<ActionTrackConfig, 'hold' | 'min_heat' | 'centre_bias'>,
  mask?: Uint8Array,
): Array<{ x: number; y: number } | null> {
  const xs: number[] = [];
  const ys: number[] = [];
  const step = Math.max(1, Math.round(cw / 24));
  for (let x = bounds.x1; x <= bounds.x2 - cw; x += step) xs.push(x);
  if (xs[xs.length - 1] !== bounds.x2 - cw) xs.push(Math.max(bounds.x1, bounds.x2 - cw));
  for (let y = bounds.y1; y <= bounds.y2 - ch; y += step) ys.push(y);
  if (ys[ys.length - 1] !== bounds.y2 - ch) ys.push(Math.max(bounds.y1, bounds.y2 - ch));
  // Heat density over the visible game pixels of each window: a window overlapping an excluded
  // overlay (player cam) has less area to collect heat from and would otherwise be avoided.
  const visible = mask ? integral(Float32Array.from(mask), w, h) : null;
  const area = (x: number, y: number) => (visible ? Math.max(1, windowSum(visible, w, x, y, cw, ch)) : cw * ch);
  // Centre prior: 1 in the middle of the game area, 1 - centre_bias at the furthest window position.
  const mid = { x: (bounds.x1 + bounds.x2 - cw) / 2, y: (bounds.y1 + bounds.y2 - ch) / 2 };
  const span = { x: Math.max(1, (bounds.x2 - bounds.x1 - cw) / 2), y: Math.max(1, (bounds.y2 - bounds.y1 - ch) / 2) };
  const prior = (x: number, y: number) => 1 - (cfg.centre_bias * (((x - mid.x) / span.x) ** 2 + ((y - mid.y) / span.y) ** 2)) / 2;
  let cur: { x: number; y: number } | null = null;
  return heat.map((map, i) => {
    if (shotStart[i]) cur = null;
    const s = integral(map, w, h);
    const density = (x: number, y: number) => windowSum(s, w, x, y, cw, ch) / area(x, y);
    let best: { x: number; y: number; v: number; raw: number } | null = null;
    for (const y of ys) for (const x of xs) {
      const raw = density(x, y);
      const v = raw * prior(x, y);
      if (!best || v > best.v) best = { x, y, v, raw };
    }
    if (!best || best.raw < cfg.min_heat) return null;
    if (cur) {
      const c = cur as { x: number; y: number };
      const held = density(c.x, c.y) * prior(c.x, c.y);
      if (held * cfg.hold >= best.v) return { ...c };
    }
    cur = { x: best.x, y: best.y };
    return { ...cur };
  });
}

/**
 * A virtual camera operator per shot: starts on the action, ignores small moves (dead zone),
 * eases toward the target at a capped speed, then a short centred average removes jitter. A
 * camera jump in the footage restarts it (instant cut to the new spot).
 */
export function followTargets(
  targets: Array<{ x: number; y: number } | null>,
  shotStart: boolean[],
  fps: number,
  cw: number,
  ch: number,
  bounds: { x1: number; y1: number; x2: number; y2: number },
  cfg: Pick<ActionTrackConfig, 'deadzone' | 'max_speed' | 'smooth_s'>,
): Array<{ x: number; y: number }> {
  const centre = { x: (bounds.x1 + bounds.x2 - cw) / 2, y: (bounds.y1 + bounds.y2 - ch) / 2 };
  const out: Array<{ x: number; y: number }> = [];
  let pos = { ...centre };
  const maxStep = { x: (cfg.max_speed * cw) / fps, y: (cfg.max_speed * ch) / fps };
  const gain = Math.min(1, 1.8 / fps);
  for (let i = 0; i < targets.length; i++) {
    if (shotStart[i] || i === 0) {
      // First target of the shot (looking ahead past empty frames), else hold.
      const first = targets.slice(i).find((t, k) => t && !(k > 0 && shotStart[i + k]));
      pos = first ? { ...first } : i === 0 ? { ...centre } : pos;
    } else {
      const t = targets[i] ?? pos;
      for (const ax of ['x', 'y'] as const) {
        const err = t[ax] - pos[ax];
        const dead = cfg.deadzone * (ax === 'x' ? cw : ch);
        if (Math.abs(err) <= dead) continue;
        const move = (err - Math.sign(err) * dead) * gain;
        pos[ax] += Math.max(-maxStep[ax], Math.min(maxStep[ax], move));
      }
    }
    out.push({ ...pos });
  }
  // Centred moving average inside each shot.
  const half = Math.round((cfg.smooth_s * fps) / 2);
  const shotOf: number[] = [];
  let shot = 0;
  for (let i = 0; i < out.length; i++) shotOf.push(i > 0 && shotStart[i] ? ++shot : shot);
  const smooth = out.map((_, i) => {
    let sx = 0;
    let sy = 0;
    let n = 0;
    for (let k = i - half; k <= i + half; k++) {
      if (k < 0 || k >= out.length || shotOf[k] !== shotOf[i]) continue;
      sx += out[k]!.x;
      sy += out[k]!.y;
      n++;
    }
    return { x: sx / n, y: sy / n };
  });
  const clampTo = (v: number, lo: number, hi: number) => Math.min(Math.max(lo, hi), Math.max(lo, v));
  return smooth.map((p) => ({ x: clampTo(p.x, bounds.x1, bounds.x2 - cw), y: clampTo(p.y, bounds.y1, bounds.y2 - ch) }));
}

/** Drop keyframes a straight line already explains within `tol` (Ramer-Douglas-Peucker). */
export function simplify(points: Array<[number, number]>, tol: number): Array<[number, number]> {
  if (points.length <= 2) return points;
  const [t0, v0] = points[0]!;
  const [t1, v1] = points[points.length - 1]!;
  let worst = -1;
  let worstD = tol;
  for (let i = 1; i < points.length - 1; i++) {
    const [t, v] = points[i]!;
    const line = t1 > t0 ? v0 + ((v1 - v0) * (t - t0)) / (t1 - t0) : v0;
    const d = Math.abs(v - line);
    if (d > worstD) {
      worstD = d;
      worst = i;
    }
  }
  if (worst < 0) return [points[0]!, points[points.length - 1]!];
  return [...simplify(points.slice(0, worst + 1), tol).slice(0, -1), ...simplify(points.slice(worst), tol)];
}

/**
 * Piecewise-linear expression in `t` through keyframes, as a flat sum of clipped ramps (no nested
 * if(): ffmpeg's expression parser stops at ~100 nesting levels, and a tracked path has many keyframes).
 */
export function rampExpr(keyframes: Array<[number, number]>): string {
  if (!keyframes.length) return '0';
  let expr = `${Math.round(keyframes[0]![1])}`;
  for (let i = 1; i < keyframes.length; i++) {
    const [t0, v0] = keyframes[i - 1]!;
    const [t1, v1] = keyframes[i]!;
    const dv = Math.round(v1) - Math.round(v0);
    if (!dv) continue;
    const dt = Math.max(0.001, t1 - t0);
    expr += `${dv > 0 ? '+' : ''}${dv}*clip((t-${t0.toFixed(3)})/${dt.toFixed(3)},0,1)`;
  }
  return expr;
}

/** Keyframes [t, value] per shot (simplified), with an instant switch at each camera jump. */
export function pathKeyframes(values: number[], shotStart: boolean[], fps: number, tol: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let seg: Array<[number, number]> = [];
  const flush = () => {
    if (!seg.length) return;
    const s = simplify(seg, tol);
    if (out.length) out.push([Math.max(out[out.length - 1]![0], s[0]![0] - 0.01), out[out.length - 1]![1]]);
    out.push(...s);
    seg = [];
  };
  values.forEach((v, i) => {
    if (i > 0 && shotStart[i]) flush();
    seg.push([Math.round((i / fps) * 1000) / 1000, Math.round(v)]);
  });
  flush();
  return out;
}

/**
 * Follows the action in gameplay / sports footage: no faces, no words, only where things move once
 * the camera's own pan is removed (champions, spell effects, players, the ball). The crop is a
 * square (by default) cut from the game area and placed in the card layout, so the banner,
 * captions and brand fit around it. Broadcast overlays are left out through `game` / `exclude`.
 */
export function actionTracker(name: string): Reframer {
  return {
    name,
    async plan(ctx, clip, cfg) {
      const at = actionTrackConfig(cfg.action_track);
      const area = actionArea((cfg.action_area ?? {}) as Record<string, unknown>);
      const ffmpeg = findBinary('ffmpeg');
      if (!ffmpeg) throw new Error(`${name}: ffmpeg not found`);
      if (!fs.existsSync(ctx.proxyPath)) throw new Error(`${name}: proxy missing (run ingest)`);
      const srcW = ctx.video.width;
      const srcH = ctx.video.height;
      const len = clip.end - clip.start;
      const box = actionBox(at.aspect);
      const { cw: cwS, ch: chS } = cropSize(srcW, srcH, area, box.w / box.h, at.zoom);

      // Analysis frames.
      const w = even(at.width);
      const h = even((w * srcH) / srcW);
      const frames: Uint8Array[] = [];
      await streamGrayFrames(ffmpeg, ctx.proxyPath, { start: clip.start, duration: len, fps: at.fps, w, h, onFrame: (f) => frames.push(f) });
      if (!frames.length) throw new Error(`${name}: no frames decoded for ${clip.id}`);
      const mask = areaMask(w, h, area);
      const maxShift = Math.round(at.max_shift * w);

      // Camera jumps: this clip's own (big residual after the best pan) plus scene_cuts events.
      const cutFrames = new Set(
        (loadSignal(ctx.workDir, 'scene_cuts')?.timeline.events ?? [])
          .map((e) => Math.round((e.t - clip.start) * at.fps))
          .filter((i) => i > 0 && i < frames.length),
      );
      const energy: Float32Array[] = [new Float32Array(w * h)];
      const shotStart: boolean[] = [true];
      let jumps = 0;
      let meanEnergy = 0;
      for (let i = 1; i < frames.length; i++) {
        const shift = estimateShift(frames[i - 1]!, frames[i]!, w, h, mask, maxShift);
        const map = new Float32Array(w * h);
        const jump = cutFrames.has(i) || isJump(shift, maxShift, at.jump_cost);
        if (jump) jumps++;
        else meanEnergy += residualEnergy(frames[i - 1]!, frames[i]!, w, h, mask, shift.dx, shift.dy, at.threshold, map);
        energy.push(map);
        shotStart.push(jump);
      }

      const heat = heatMaps(energy, shotStart, at.fps, at.decay_s);
      const bounds = rectPx(area.game, w, h);
      const cw = Math.min(bounds.x2 - bounds.x1, Math.round((cwS / srcW) * w));
      const ch = Math.min(bounds.y2 - bounds.y1, Math.round((chS / srcH) * h));
      const targets = pickTargets(heat, shotStart, w, h, bounds, cw, ch, at, mask);
      const cam = followTargets(targets, shotStart, at.fps, cw, ch, bounds, at);

      // Analysis px -> source px of the crop's top-left corner, clamped inside the frame.
      const toX = (x: number) => Math.min(srcW - cwS, Math.max(0, (x / w) * srcW));
      const toY = (y: number) => Math.min(srcH - chS, Math.max(0, (y / h) * srcH));
      const tol = Math.max(2, srcW * 0.004);
      const kx = pathKeyframes(cam.map((p) => toX(p.x)), shotStart, at.fps, tol);
      const ky = pathKeyframes(cam.map((p) => toY(p.y)), shotStart, at.fps, tol);
      const filtergraph =
        `[0:v]fps=${FPS_OUT},crop=${cwS}:${chS}:x='${rampExpr(kx)}':y='${rampExpr(ky)}',` +
        `scale=${box.w}:${box.h}:flags=lanczos,setsar=1,pad=${OUT_W}:${OUT_H}:${box.x}:${box.y}:black,format=yuv420p[v]`;
      return {
        kind: 'filter',
        strategy: name,
        filtergraph,
        card: box,
        stats: {
          frames: frames.length,
          jumps,
          idleFrames: targets.filter((t) => !t).length,
          keyframes: Math.max(kx.length, ky.length),
          meanEnergy: Math.round((meanEnergy / Math.max(1, frames.length - 1 - jumps)) * 1000) / 1000,
          cropW: cwS,
          cropH: chS,
        },
      };
    },
  };
}

export const actionTrack = actionTracker('action_track');
/** Sports profiles name it ball_track: same tracker (the ball and the players around it are the action). */
export const ballTrack = actionTracker('ball_track');
