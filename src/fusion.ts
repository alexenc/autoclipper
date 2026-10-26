import { movingAverage } from './timeseries.js';

export interface FusionConfig {
  window_s: number;
  min_peak_distance_s: number;
}

export interface Candidate {
  /** Peak second. */
  t: number;
  /** Fused score at the peak, in [0, 1]. */
  score: number;
  /** Per-detector share of `score` (normalised weight x smoothed signal); sums to `score`. */
  contributions: Record<string, number>;
  /** Unsmoothed detector values at the peak, for explainability. */
  raw: Record<string, number>;
}

export interface FusionResult {
  fused: Float32Array;
  /** Weights after renormalising over the detectors actually present. */
  weights: Record<string, number>;
  candidates: Candidate[];
}

/**
 * Weighted sum of per-second timelines, smoothed over `window_s`, then greedy
 * peak picking: local maxima sorted by score, keeping those at least
 * `min_peak_distance_s` away from every peak already kept.
 */
export function fuse(
  signals: Record<string, Float32Array>,
  weights: Record<string, number>,
  cfg: FusionConfig,
  maxCandidates: number,
): FusionResult {
  const names = Object.keys(signals).filter((n) => (weights[n] ?? 0) > 0);
  if (names.length === 0) throw new Error('fusion: no detector signals with a positive weight');
  const n = Math.max(...names.map((k) => signals[k]!.length));
  const total = names.reduce((s, k) => s + weights[k]!, 0);
  const norm: Record<string, number> = Object.fromEntries(names.map((k) => [k, weights[k]! / total]));

  const parts: Record<string, Float64Array> = {};
  const fused = new Float32Array(n);
  for (const k of names) {
    const sig = signals[k]!;
    const padded = new Float64Array(n);
    padded.set(sig);
    const part = movingAverage(padded, cfg.window_s).map((v) => v * norm[k]!);
    parts[k] = part;
    for (let i = 0; i < n; i++) fused[i] = fused[i]! + part[i]!;
  }

  // Local maxima; a flat top (common once scores clamp at 1) counts once, at its centre.
  const peaks: number[] = [];
  for (let i = 0; i < n; ) {
    let j = i;
    while (j + 1 < n && fused[j + 1] === fused[i]) j++;
    const v = fused[i]!;
    const left = i > 0 ? fused[i - 1]! : -Infinity;
    const right = j < n - 1 ? fused[j + 1]! : -Infinity;
    if (v > 0 && v > left && v > right) peaks.push((i + j) >> 1);
    i = j + 1;
  }
  peaks.sort((a, b) => fused[b]! - fused[a]! || a - b);

  const kept: number[] = [];
  for (const p of peaks) {
    if (kept.length >= maxCandidates) break;
    if (kept.every((q) => Math.abs(q - p) >= cfg.min_peak_distance_s)) kept.push(p);
  }

  const candidates = kept.map((t) => ({
    t,
    score: fused[t]!,
    contributions: Object.fromEntries(names.map((k) => [k, parts[k]![t]!])),
    raw: Object.fromEntries(names.map((k) => [k, signals[k]![t] ?? 0])),
  }));
  return { fused, weights: norm, candidates };
}
