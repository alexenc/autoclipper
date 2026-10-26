import fs from 'node:fs';
import path from 'node:path';
import { runFfmpeg } from '../ffmpeg.js';
import { findBinary } from '../tools.js';
import { clamp01 } from '../timeseries.js';
import { num, type Detector, type PointEvent, type ScoreTimeline } from './base.js';

/** Parse ffmpeg `metadata=print` output: "frame:.. pts:.. pts_time:12.3" followed by "lavfi.scene_score=0.51". */
export function parseSceneMetadata(text: string): Array<{ t: number; score: number }> {
  const cuts: Array<{ t: number; score: number }> = [];
  let t: number | null = null;
  for (const line of text.split(/\r?\n/)) {
    const time = /pts_time:([\d.]+)/.exec(line);
    if (time) {
      t = Number(time[1]);
      continue;
    }
    const score = /lavfi\.scene_score=([\d.]+)/.exec(line);
    if (score && t !== null) {
      cuts.push({ t, score: Number(score[1]) });
      t = null;
    }
  }
  return cuts;
}

/**
 * Camera cuts from ffmpeg's scene-change score on the proxy (downscaled; cheap to decode).
 * Score per second: bursts of >= `min_cuts` cuts inside a `replay_window_s` window (replays after a
 * goal; rapid back-and-forth between speakers). Every cut is emitted as an event so boundaries
 * can align with them.
 */
export const sceneCuts: Detector = {
  name: 'scene_cuts',
  version: 1,
  async run(ctx, cfg): Promise<ScoreTimeline> {
    const threshold = num(cfg, 'threshold', 0.3);
    const windowS = num(cfg, 'replay_window_s', 20);
    const minCuts = num(cfg, 'min_cuts', 3);
    const minGapS = num(cfg, 'min_gap_s', 0.5);

    const ffmpeg = findBinary('ffmpeg');
    if (!ffmpeg) throw new Error('scene_cuts: ffmpeg not found');
    const outName = 'scene_cuts.txt';
    const dir = path.join(ctx.workDir, 'signals');
    fs.mkdirSync(dir, { recursive: true });
    const out = path.join(dir, outName);
    fs.rmSync(out, { force: true });
    // ffmpeg runs in signals/ so the metadata file needs no Windows path escaping inside the filtergraph.
    await runFfmpeg(
      ffmpeg,
      ['-y', '-i', path.resolve(ctx.proxyPath), '-an', '-vf', `scale=-2:180,select='gt(scene,${threshold})',metadata=print:file=${outName}`, '-f', 'null', '-'],
      { durationS: ctx.video.durationS, onProgress: this.progress, cwd: dir },
    );
    const raw = fs.existsSync(out) ? fs.readFileSync(out, 'utf8') : '';

    // Drop flicker: cuts closer than min_gap_s to the previous kept cut.
    const cuts: Array<{ t: number; score: number }> = [];
    for (const c of parseSceneMetadata(raw)) {
      if (!cuts.length || c.t - cuts[cuts.length - 1]!.t >= minGapS) cuts.push(c);
    }

    const n = Math.ceil(ctx.video.durationS);
    const perSec = new Float64Array(n);
    for (const c of cuts) {
      const s = Math.min(n - 1, Math.floor(c.t));
      perSec[s] = perSec[s]! + 1;
    }
    // Cuts within a centred window via prefix sums.
    const prefix = new Float64Array(n + 1);
    for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i]! + perSec[i]!;
    const half = Math.max(1, Math.floor(windowS / 2));
    const scores = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const count = prefix[Math.min(n, i + half + 1)]! - prefix[Math.max(0, i - half)]!;
      scores[i] = clamp01((count - (minCuts - 1)) / minCuts);
    }

    const events: PointEvent[] = cuts.map((c) => ({ t: c.t, label: 'cut', confidence: Math.min(1, c.score) }));
    const minutes = ctx.video.durationS / 60;
    return {
      scores,
      events,
      stats: { cuts: cuts.length, cutsPerMin: cuts.length / Math.max(1e-9, minutes), burstSeconds: scores.filter((v) => v > 0).length },
    };
  },
};
