/** Zoom level held from `t` (seconds from clip start) until the next segment starts. */
export interface ZoomSegment {
  t: number;
  zoom: number;
}

export interface MotionConfig {
  enabled: boolean;
  /** Opening punch: start at this zoom and ease out to 1.0 over `hook_s`. */
  hook_zoom: number;
  hook_s: number;
  /** Alternate between 1.0 and this zoom at sentence starts (jump-cut style). */
  punch_zoom: number;
  /** Minimum time between punches. */
  punch_min_s: number;
}

export const DEFAULT_MOTION: MotionConfig = { enabled: true, hook_zoom: 1.25, hook_s: 0.8, punch_zoom: 1.12, punch_min_s: 4 };

export function motionConfig(raw: unknown): MotionConfig {
  const m = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Record<keyof MotionConfig, unknown>>;
  const n = (v: unknown, d: number, lo: number, hi: number) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
  return {
    enabled: typeof m.enabled === 'boolean' ? m.enabled : DEFAULT_MOTION.enabled,
    hook_zoom: n(m.hook_zoom, DEFAULT_MOTION.hook_zoom, 1, 2),
    hook_s: n(m.hook_s, DEFAULT_MOTION.hook_s, 0, 5),
    punch_zoom: n(m.punch_zoom, DEFAULT_MOTION.punch_zoom, 1, 2),
    punch_min_s: n(m.punch_min_s, DEFAULT_MOTION.punch_min_s, 1, 60),
  };
}

/**
 * Turn candidate change points (sentence starts or scene cuts, clip-relative seconds) into
 * alternating zoom segments: 1.0, punch, 1.0, ... with at least `punch_min_s` between changes
 * and nothing during the opening hook or the last second.
 */
export function punchSegments(changePoints: number[], clipLen: number, cfg: MotionConfig): ZoomSegment[] {
  const segs: ZoomSegment[] = [{ t: 0, zoom: 1 }];
  // The first punch may come soon after the hook (the opening seconds matter most); later ones need spacing.
  let last = -Infinity;
  let level = 1;
  for (const t of [...changePoints].sort((a, b) => a - b)) {
    if (t < cfg.hook_s + 1 || t > clipLen - 1 || t - last < cfg.punch_min_s) continue;
    level = level === 1 ? cfg.punch_zoom : 1;
    segs.push({ t: Math.round(t * 100) / 100, zoom: level });
    last = t;
  }
  return segs;
}

/**
 * ffmpeg expression for zoompan's `z`, evaluated per output frame (`on` = frame index at `fps`):
 * ease-out-cubic hook from hook_zoom to the first segment's zoom, then piecewise-constant punches.
 */
export function zoomExpr(segs: ZoomSegment[], cfg: MotionConfig, fps: number): string {
  const T = `(on/${fps})`;
  // Innermost = first segment; each later segment wraps the expression so it wins once T passes it.
  const piece = segs
    .slice(1)
    .reduce((acc, s) => `if(gte(${T},${s.t}),${s.zoom},${acc})`, `${segs[0]?.zoom ?? 1}`);
  if (cfg.hook_s <= 0 || cfg.hook_zoom <= 1) return piece;
  const hook = `1+${(cfg.hook_zoom - 1).toFixed(3)}*pow(1-${T}/${cfg.hook_s},3)`;
  return `if(lt(${T},${cfg.hook_s}),${hook},${piece})`;
}
