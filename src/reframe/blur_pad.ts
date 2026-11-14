import fs from 'node:fs';
import { detectFaces, extractDetFrames, faceCenterX, ULTRAFACE_MODEL } from '../faces.js';
import { cardGeometry, cardGraph, SPLIT, splitGraph } from '../layout.js';
import { detectBurnedText } from '../textdetect.js';
import { findBinary } from '../tools.js';
import type { VideoContext } from '../detectors/base.js';
import { loadSignal } from '../signals.js';
import { allWords, loadTranscript, splitUnits } from '../transcript.js';
import { OUT_H, OUT_W, type ClipRange, type Reframer, type ReframePlan } from './base.js';
import { buildCropPath, faceTrackConfig, faceTurns, linearExpr } from './face_track.js';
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
    // Default: the card layout (whole frame on black, banner above, brand below; no zoom, so
    // nothing is ever cropped). `layout: blur` keeps the older blurred-background version.
    if (cfg.layout !== 'blur') {
      // Burned-in text where the captions would go (lower thirds) switches the clip to the split
      // layout, whose captions sit higher and whose banner covers that band.
      if (cfg.layout === 'split' || (cfg.auto_split !== false && fs.existsSync(ctx.proxyPath))) {
        const text = cfg.layout === 'split' ? null : await detectBurnedText(findBinary('ffmpeg')!, ctx.proxyPath, clip.start, clip.end).catch(() => null); // no OCR: card layout
        if (cfg.layout === 'split' || text?.found) {
          const why = text?.found ? `burned-in text under the captions ("${text.example}", ${text.hits}/${text.samples} frames)` : 'split layout chosen';
          return splitPlan(ctx, clip, cfg, 'blur_pad', why, cfg.split_face === true);
        }
      }
      return { kind: 'filter', strategy: 'blur_pad', filtergraph: cardGraph(ctx.video.width, ctx.video.height, FPS), card: cardGeometry(ctx.video.width, ctx.video.height) };
    }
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

/** Median face centre (0..1 of the width) over a few frames of the clip; 0.5 when none is found. */
async function faceCentre(ctx: VideoContext, clip: ClipRange): Promise<number> {
  const ffmpeg = findBinary('ffmpeg');
  if (!ffmpeg || !fs.existsSync(ULTRAFACE_MODEL) || !fs.existsSync(ctx.proxyPath)) return 0.5;
  const len = clip.end - clip.start;
  try {
    const frames = await extractDetFrames(ffmpeg, ctx.proxyPath, clip.start, len, Math.min(2, 8 / Math.max(1, len)));
    const xs: number[] = [];
    for (const f of frames) for (const face of await detectFaces(f, 0.7)) xs.push(faceCenterX(face));
    if (!xs.length) return 0.5;
    xs.sort((a, b) => a - b);
    return Math.round(xs[xs.length >> 1]! * 1000) / 1000;
  } catch {
    return 0.5;
  }
}

/**
 * The split layout: video on top cropped around the faces, campaign image (or blurred video) below.
 * `track`: the top crop follows whoever speaks (face_track's turns at the top half's aspect), for
 * wide shots where a fixed crop around the middle cuts the people at the edges.
 */
async function splitPlan(ctx: VideoContext, clip: ClipRange, cfg: Record<string, unknown>, strategy: string, reason: string, track = false): Promise<ReframePlan> {
  const found = typeof cfg.split_image === 'function' ? await (cfg.split_image as () => Promise<string | null>)() : cfg.split_image;
  const image = typeof found === 'string' && fs.existsSync(found) ? found : null;
  let cx: number;
  let xExpr: string | undefined;
  let switches: number | undefined;
  if (track) {
    const ft = faceTrackConfig(cfg.face_track);
    const { turns, len } = await faceTurns(ctx, clip, ft);
    const { path } = buildCropPath(turns, ctx.video.width, ctx.video.height, len, ft, SPLIT.video.w / SPLIT.video.h);
    xExpr = linearExpr(path.keyframes.map(([t, x]) => [t, Math.round(x - path.cropWidth / 2)]));
    cx = Math.round((path.keyframes[0]![1] / ctx.video.width) * 1000) / 1000;
    switches = path.keyframes.length > 1 ? (path.keyframes.length - 1) / 2 : 0;
  } else {
    cx = await faceCentre(ctx, clip);
  }
  return {
    kind: 'filter',
    strategy,
    filtergraph: splitGraph(ctx.video.width, ctx.video.height, FPS, cx, image, xExpr),
    // Captions and B-roll stay inside the video (top half).
    card: { ...SPLIT.video },
    split: { reason, cx, image, ...(track ? { tracked: true } : {}) },
    ...(switches !== undefined ? { stats: { switches } } : {}),
  };
}

/** Split layout on demand (review UI "Reframe: split"), whatever is under the captions. */
export const splitScreen: Reframer = {
  name: 'split',
  async plan(ctx, clip, cfg) {
    return splitPlan(ctx, clip, cfg, 'split', 'split layout chosen', cfg.split_face === true);
  },
};

/** Split layout whose top half follows the speaker (wide podcast shots with people at the edges). */
export const splitFace: Reframer = {
  name: 'split_face',
  async plan(ctx, clip, cfg) {
    return splitPlan(ctx, clip, cfg, 'split_face', 'split layout with face tracking chosen', true);
  },
};
