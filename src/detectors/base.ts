import type { VideoEntry } from '../catalog.js';
import type { Profile } from '../config.js';

/** A discrete moment a detector is confident about (e.g. a score change). */
export interface PointEvent {
  t: number;
  label: string;
  confidence: number;
  meta?: Record<string, unknown>;
}

/** One value per second of source video, normalised to [0, 1]. */
export interface ScoreTimeline {
  scores: Float32Array;
  events: PointEvent[];
  /** Optional numbers worth logging (baseline levels, counts...). */
  stats?: Record<string, number>;
}

export interface VideoContext {
  video: VideoEntry;
  profile: Profile;
  /** work/<video_id>/ */
  workDir: string;
  /** Analysis inputs produced by ingest. */
  proxyPath: string;
  audioPath: string;
}

/**
 * Every detector returns a per-second timeline. Detectors are independent:
 * none may read another detector's output.
 */
export interface Detector {
  readonly name: string;
  /** Bump when the algorithm changes so cached signals are recomputed. */
  readonly version: number;
  run(ctx: VideoContext, cfg: Record<string, unknown>): Promise<ScoreTimeline>;
  /** Set by the pipeline before run() so long detectors can report 0..1 progress. */
  progress?: (fraction: number) => void;
}

/** Read a numeric option from a detector config, with a default. */
export function num(cfg: Record<string, unknown>, key: string, fallback: number): number {
  const v = cfg[key];
  if (v === undefined || v === null) return fallback;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`detector option "${key}" must be a number, got ${JSON.stringify(v)}`);
  return v;
}
