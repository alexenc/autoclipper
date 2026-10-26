import fs from 'node:fs';
import path from 'node:path';
import { runFfmpeg } from '../ffmpeg.js';
import { createOcr, type Ocr } from '../ocr.js';
import { clamp01 } from '../timeseries.js';
import { findBinary } from '../tools.js';
import { rmsWindows } from '../wav.js';
import { num, type Detector, type PointEvent, type ScoreTimeline } from './base.js';

/** Region as fractions of the frame: x, y, w, h in 0..1. */
type Roi = [number, number, number, number];

/** Where score bugs usually live: top-left and top-right. */
const AUTO_ROIS: Record<string, Roi> = {
  top_left: [0, 0, 0.45, 0.15],
  top_right: [0.55, 0, 0.45, 0.15],
};

export interface Score {
  home: number;
  away: number;
}

/** "MAD 1 - 0 BAR" / "1:0" / "2–1" -> {home, away}. */
export function parseScore(text: string): Score | null {
  const m = /(\d{1,2})\s*[-–—:]\s*(\d{1,2})/.exec(text);
  return m ? { home: Number(m[1]), away: Number(m[2]) } : null;
}

export interface ScoreChange {
  /** Time the new score first appeared on screen. */
  t: number;
  from: Score;
  to: Score;
  /** true when exactly one side went up by one. */
  goal: boolean;
}

/**
 * Confirm score changes from noisy per-sample readings: a new score must be read `stable`
 * times in a row. A +1 for one side is a goal; other changes (corrections, VAR) need
 * 3x the stability to filter OCR misreads.
 */
export function detectScoreChanges(readings: Array<{ t: number; score: Score | null }>, stable: number): { initial: Score | null; changes: ScoreChange[] } {
  const key = (s: Score) => `${s.home}-${s.away}`;
  let confirmed: Score | null = null;
  let run: { score: Score; t: number; count: number } | null = null;
  const changes: ScoreChange[] = [];
  let initial: Score | null = null;

  for (const r of readings) {
    if (!r.score) continue;
    if (run && key(run.score) === key(r.score)) run.count++;
    else run = { score: r.score, t: r.t, count: 1 };
    if (confirmed && key(confirmed) === key(run.score)) continue;

    if (!confirmed) {
      if (run.count >= stable) {
        confirmed = run.score;
        initial = run.score;
      }
      continue;
    }
    const dh = run.score.home - confirmed.home;
    const da = run.score.away - confirmed.away;
    const goal = (dh === 1 && da === 0) || (dh === 0 && da === 1);
    if (run.count >= (goal ? stable : stable * 3)) {
      changes.push({ t: run.t, from: confirmed, to: run.score, goal });
      confirmed = run.score;
    }
  }
  return { initial, changes };
}

function parseRoiOption(v: unknown, srcW: number, srcH: number): Roi | 'auto' {
  if (v === undefined || v === 'auto') return 'auto';
  if (Array.isArray(v) && v.length === 4 && v.every((x) => typeof x === 'number')) {
    const [x, y, w, h] = v as number[];
    return [x! / srcW, y! / srcH, w! / srcW, h! / srcH];
  }
  throw new Error('scoreboard_ocr: roi must be "auto" or [x, y, w, h] in source pixels');
}

/** Extract upscaled grayscale crops of `roi` every `everyS` seconds; returns [{t, file}]. */
async function extractCrops(ffmpeg: string, video: string, dir: string, roi: Roi, everyS: number, durationS: number, tag: string, onProgress?: (f: number) => void) {
  fs.mkdirSync(dir, { recursive: true });
  const [x, y, w, h] = roi;
  await runFfmpeg(
    ffmpeg,
    ['-y', '-i', path.resolve(video), '-an', '-vf', `fps=1/${everyS},crop=iw*${w}:ih*${h}:iw*${x}:ih*${y},scale=iw*3:ih*3:flags=bicubic,format=gray`, path.join(dir, `${tag}_%06d.png`)],
    { durationS, onProgress },
  );
  return fs
    .readdirSync(dir)
    .filter((f) => f.startsWith(`${tag}_`) && f.endsWith('.png'))
    .sort()
    .map((f, i) => ({ t: i * everyS, file: path.join(dir, f) }));
}

async function readAll(ocr: Ocr, frames: Array<{ t: number; file: string }>, onProgress?: (f: number) => void) {
  let done = 0;
  return Promise.all(
    frames.map(async (fr) => {
      const r = await ocr.recognize(fr.file);
      onProgress?.(++done / frames.length);
      return { t: fr.t, score: parseScore(r.text), text: r.text };
    }),
  );
}

/**
 * Football score bug reader. Finds the bug (auto: the top corner that most often reads "N - N"),
 * OCRs it every `sample_every_s`, confirms changes, and back-dates each goal: the bug updates
 * 20-90 s after the goal, so the score peaks on the loudest second (own RMS from audio.wav,
 * no other detector's output) inside [change - back_max_s, change - back_min_s].
 */
export const scoreboardOcr: Detector = {
  name: 'scoreboard_ocr',
  version: 1,
  async run(ctx, cfg): Promise<ScoreTimeline> {
    const everyS = num(cfg, 'sample_every_s', 2);
    const stable = num(cfg, 'stable_samples', 3);
    const backMin = num(cfg, 'back_min_s', 20);
    const backMax = num(cfg, 'back_max_s', 90);
    const sigma = num(cfg, 'peak_sigma_s', 6);
    const ffmpeg = findBinary('ffmpeg');
    if (!ffmpeg) throw new Error('scoreboard_ocr: ffmpeg not found');

    const n = Math.ceil(ctx.video.durationS);
    const dir = path.join(ctx.workDir, 'signals', 'ocr_frames');
    fs.rmSync(dir, { recursive: true, force: true });
    const ocr = await createOcr({ whitelist: '0123456789-: ' });
    const report = (base: number, span: number) => (f: number) => this.progress?.(base + span * f);
    try {
      // 1. Locate the bug.
      let roi = parseRoiOption(cfg.roi, ctx.video.width, ctx.video.height);
      let roiName = 'manual';
      if (roi === 'auto') {
        const probeEvery = Math.max(everyS, ctx.video.durationS / 40);
        let best: { name: string; hits: number; total: number } | null = null;
        for (const [name, r] of Object.entries(AUTO_ROIS)) {
          const frames = await extractCrops(ffmpeg, ctx.proxyPath, dir, r, probeEvery, ctx.video.durationS, `probe_${name}`);
          const reads = await readAll(ocr, frames);
          const hits = reads.filter((x) => x.score).length;
          if (!best || hits > best.hits) best = { name, hits, total: reads.length };
        }
        if (!best || best.hits < Math.max(2, best.total * 0.3)) {
          return { scores: new Float32Array(n), events: [], stats: { roiFound: 0, probeHits: best?.hits ?? 0, probeSamples: best?.total ?? 0 } };
        }
        roi = AUTO_ROIS[best.name]!;
        roiName = best.name;
      }

      // 2. Read the bug over the whole video.
      const frames = await extractCrops(ffmpeg, ctx.proxyPath, dir, roi, everyS, ctx.video.durationS, 'roi', report(0, 0.3));
      const reads = await readAll(ocr, frames, report(0.3, 0.7));
      const { initial, changes } = detectScoreChanges(reads, stable);

      // 3. Back-date to the loudest second before each confirmed change.
      const { rms } = await rmsWindows(ctx.audioPath, 1);
      const scores = new Float32Array(n);
      const events: PointEvent[] = [];
      for (const ch of changes) {
        const lo = Math.max(0, Math.floor(ch.t - backMax));
        const hi = Math.min(n - 1, Math.floor(ch.t - backMin));
        let peak = Math.max(0, Math.floor(ch.t - (backMin + backMax) / 2));
        if (hi >= lo) {
          peak = lo;
          for (let s = lo; s <= hi; s++) if ((rms[s] ?? 0) > (rms[peak] ?? 0)) peak = s;
          for (let s = lo; s <= hi; s++) scores[s] = Math.max(scores[s]!, ch.goal ? 0.25 : 0.15);
        }
        const amp = ch.goal ? 1 : 0.6;
        for (let s = Math.max(0, peak - 3 * sigma); s <= Math.min(n - 1, peak + 3 * sigma); s++) {
          scores[s] = Math.max(scores[s]!, clamp01(amp * Math.exp(-((s - peak) ** 2) / (2 * sigma * sigma))));
        }
        events.push({
          t: peak,
          label: ch.goal ? 'goal' : 'score_change',
          confidence: ch.goal ? 1 : 0.6,
          meta: { from: `${ch.from.home}-${ch.from.away}`, to: `${ch.to.home}-${ch.to.away}`, bugChangedAt: ch.t },
        });
      }
      return {
        scores,
        events,
        stats: {
          roiFound: 1,
          roi: Object.keys(AUTO_ROIS).indexOf(roiName),
          samples: reads.length,
          readableShare: reads.filter((r) => r.score).length / Math.max(1, reads.length),
          goals: changes.filter((c) => c.goal).length,
          otherChanges: changes.filter((c) => !c.goal).length,
          initialTotal: initial ? initial.home + initial.away : -1,
        },
      };
    } finally {
      await ocr.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  },
};
