import { loadSignal } from '../signals.js';
import { allWords, loadTranscript, splitUnits } from '../transcript.js';
import { OUT_H, OUT_W, type Reframer } from './base.js';
import { motionConfig, punchSegments, zoomExpr, type ZoomSegment } from './motion.js';

const FPS = 30;
const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

export interface BlurPadOptions {
  blur?: number;
  /** Source size, needed to size the zoomable foreground. */
  srcW: number;
  srcH: number;
  /** zoompan `z` expression; omitted = static foreground. */
  zoom?: string;
}

/**
 * Full frame centred over a blurred, zoomed copy of itself. The background is blurred at quarter
 * resolution and scaled back up (much cheaper than blurring 1080x1920). With `zoom`, the
 * foreground goes through zoompan on a 2x upscale, which avoids the usual sub-pixel zoom jitter.
 */
export function blurPadGraph(o: BlurPadOptions): string {
  const blur = o.blur ?? 8;
  const bw = OUT_W / 4;
  const bh = OUT_H / 4;
  // Foreground: fit inside 1080x1920 keeping the source aspect.
  const fw = even(Math.min(OUT_W, (OUT_H * o.srcW) / o.srcH));
  const fh = even((fw * o.srcH) / o.srcW);
  const fg = o.zoom
    ? `[fgsrc]scale=${fw * 2}:${fh * 2}:flags=lanczos,zoompan=z='${o.zoom}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${fw}x${fh}:fps=${FPS},setsar=1[fg]`
    : `[fgsrc]scale=${fw}:${fh}:flags=lanczos,setsar=1[fg]`;
  return [
    `[0:v]fps=${FPS},split=2[bgsrc][fgsrc]`,
    `[bgsrc]scale=${bw}:${bh}:force_original_aspect_ratio=increase,crop=${bw}:${bh},boxblur=${blur}:2,scale=${OUT_W}:${OUT_H},setsar=1[bg]`,
    fg,
    `[bg][fg]overlay=(W-w)/2:(H-h)/2,format=yuv420p[v]`,
  ].join(';');
}

/** Clip-relative points where a punch-in may happen: sentence starts, else scene cuts, else every 5 s. */
function changePoints(workDir: string, start: number, end: number): number[] {
  const t = loadTranscript(workDir);
  if (t) {
    const starts = splitUnits(allWords(t)).map((u) => u.start).filter((s) => s > start && s < end);
    if (starts.length) return starts.map((s) => s - start);
  }
  const cuts = loadSignal(workDir, 'scene_cuts')?.timeline.events.map((e) => e.t).filter((c) => c > start && c < end) ?? [];
  if (cuts.length) return cuts.map((c) => c - start);
  return Array.from({ length: Math.floor((end - start) / 5) }, (_, i) => (i + 1) * 5);
}

export const blurPad: Reframer = {
  name: 'blur_pad',
  async plan(ctx, clip, cfg) {
    const blur = typeof cfg.blur === 'number' ? cfg.blur : 8;
    const motion = motionConfig(cfg.motion);
    const base = { blur, srcW: ctx.video.width, srcH: ctx.video.height };
    if (!motion.enabled) return { kind: 'filter', strategy: 'blur_pad', filtergraph: blurPadGraph(base) };
    const segments: ZoomSegment[] = punchSegments(changePoints(ctx.workDir, clip.start, clip.end), clip.end - clip.start, motion);
    return {
      kind: 'filter',
      strategy: 'blur_pad',
      filtergraph: blurPadGraph({ ...base, zoom: zoomExpr(segments, motion, FPS) }),
      motion: { ...motion, segments },
    };
  },
};
