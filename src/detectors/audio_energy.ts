import { clamp01, movingAverage, rollingRobustZ } from '../timeseries.js';
import { rmsWindows } from '../wav.js';
import { num, type Detector, type ScoreTimeline } from './base.js';

const SILENCE_DB = -90;

/**
 * Loudness excitement. RMS per 0.5 s -> per-second level (max of the two halves, so
 * short bursts survive) in dBFS -> smoothed over `smooth_s` -> robust z-score against a
 * rolling `baseline_s` window (crowd/room noise drifts over a long video) -> z / z_max in [0, 1].
 */
export const audioEnergy: Detector = {
  name: 'audio_energy',
  version: 1,
  async run(ctx, cfg): Promise<ScoreTimeline> {
    const windowS = num(cfg, 'window_s', 0.5);
    const smoothS = num(cfg, 'smooth_s', 2);
    const baselineS = num(cfg, 'baseline_s', 300);
    const zMax = num(cfg, 'z_max', 3);
    const dbFloor = num(cfg, 'mad_floor_db', 0.5);

    const { rms } = await rmsWindows(ctx.audioPath, windowS);
    const perSec = Math.max(1, Math.round(1 / windowS));
    const n = Math.ceil(ctx.video.durationS);

    const db = new Float64Array(n);
    for (let s = 0; s < n; s++) {
      let peak = 0;
      for (let k = s * perSec; k < Math.min(rms.length, (s + 1) * perSec); k++) peak = Math.max(peak, rms[k]!);
      db[s] = peak > 0 ? Math.max(SILENCE_DB, 20 * Math.log10(peak)) : SILENCE_DB;
    }

    const smooth = movingAverage(db, smoothS);
    const z = rollingRobustZ(smooth, baselineS, dbFloor);
    const scores = new Float32Array(n);
    let maxZ = -Infinity;
    for (let i = 0; i < n; i++) {
      scores[i] = clamp01(z[i]! / zMax);
      maxZ = Math.max(maxZ, z[i]!);
    }

    const sortedDb = Float64Array.from(db).sort();
    return {
      scores,
      events: [],
      stats: {
        medianDb: sortedDb[n >> 1] ?? SILENCE_DB,
        p95Db: sortedDb[Math.floor(n * 0.95)] ?? SILENCE_DB,
        maxZ,
        secondsAtMax: scores.filter((v) => v >= 1).length,
      },
    };
  },
};
