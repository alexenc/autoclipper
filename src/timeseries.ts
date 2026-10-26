/** Centred moving average with window `w` samples (w <= 1 returns a copy). Edges use the available samples. */
export function movingAverage(x: ArrayLike<number>, w: number): Float64Array {
  const n = x.length;
  const out = new Float64Array(n);
  const half = Math.floor(Math.max(1, Math.round(w)) / 2);
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i]! + x[i]!;
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - half);
    const hi = Math.min(n, i + half + 1);
    out[i] = (prefix[hi]! - prefix[lo]!) / (hi - lo);
  }
  return out;
}

function median(sorted: Float64Array): number {
  const n = sorted.length;
  const mid = n >> 1;
  return n % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Robust z-score of each sample against a centred rolling window:
 * (x - median) / (1.4826 * MAD + floor). Peaks don't inflate the baseline the way a mean/std would.
 */
export function rollingRobustZ(x: ArrayLike<number>, windowLen: number, floor: number): Float64Array {
  const n = x.length;
  const out = new Float64Array(n);
  const half = Math.max(1, Math.floor(windowLen / 2));
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - half);
    const hi = Math.min(n, i + half + 1);
    const win = Float64Array.from({ length: hi - lo }, (_, k) => x[lo + k]!).sort();
    const med = median(win);
    const dev = win.map((v) => Math.abs(v - med)).sort();
    const mad = median(dev);
    out[i] = (x[i]! - med) / (1.4826 * mad + floor);
  }
  return out;
}

export function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}
