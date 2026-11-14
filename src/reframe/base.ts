import type { VideoContext } from '../detectors/base.js';

/** Final output frame: vertical 9:16. */
export const OUT_W = 1080;
export const OUT_H = 1920;

/** Horizontal crop centre over time, in source pixels. Editable from the review UI. */
export interface CropPath {
  sourceWidth: number;
  sourceHeight: number;
  cropWidth: number;
  cropHeight: number;
  /** Keyframes [t seconds relative to clip start, centre x]. */
  keyframes: Array<[number, number]>;
}

/**
 * Human framing override for part of a clip (source time). `face` follows the face nearest to
 * `cx` in each shot (the person picked in the review UI); `fixed` holds that crop centre.
 */
export interface FramingOverride {
  from: number;
  to: number;
  /** Crop centre, 0..1 of the frame width. */
  cx: number;
  mode: 'face' | 'fixed';
}

export interface ClipRange {
  id: string;
  start: number;
  end: number;
  framing?: FramingOverride[];
}

/** `filter` graphs read `[0:v]` and must output `[v]` at OUT_W x OUT_H. */
export type ReframePlan =
  | {
      kind: 'filter';
      strategy: string;
      filtergraph: string;
      motion?: { enabled: boolean; segments: Array<{ t: number; zoom: number }> };
      /** Card layout: where the video sits (banner, captions, brand and B-roll go around / inside it). */
      card?: { x: number; y: number; w: number; h: number };
      /** Split layout: why (burned-in text found, or chosen), the face centre used for the crop and the image below. */
      split?: { reason: string; cx: number; image: string | null; tracked?: boolean };
      stats?: Record<string, number>;
    }
  | {
      kind: 'crop';
      strategy: string;
      path: CropPath;
      /** Clip-relative windows of linear pans (blurred while moving). */
      transitions: Array<{ start: number; end: number }>;
      blurMax: number;
      stats?: Record<string, number>;
    };

export interface Reframer {
  readonly name: string;
  plan(ctx: VideoContext, clip: ClipRange, cfg: Record<string, unknown>): Promise<ReframePlan>;
}
