import fs from 'node:fs';
import path from 'node:path';
import { clamp01, movingAverage, rollingRobustZ } from '../timeseries.js';
import { allWords, findKeywords, transcriptPath, type Transcript } from '../transcript.js';
import { findWhisper, resolvePrompt, transcribe } from '../whisper.js';
import { num, type Detector, type PointEvent, type ScoreTimeline, type VideoContext } from './base.js';

/** Transcript cache key: re-transcribe only when the model, DTW preset or language changes. */
function transcriptKey(ctx: VideoContext): string {
  const w = ctx.profile.whisper;
  return JSON.stringify({
    model: w.model,
    dtw: w.dtw,
    language: ctx.profile.language,
    prompt: resolvePrompt(w.prompt, ctx.profile.language),
    maxContext: w.max_context,
  });
}

/** Load work/<id>/transcript.json if it matches the current settings, otherwise run whisper.cpp. */
export async function ensureTranscript(ctx: VideoContext, onProgress?: (f: number) => void): Promise<Transcript> {
  const file = transcriptPath(ctx.workDir);
  const keyFile = path.join(ctx.workDir, 'transcript.key');
  const key = transcriptKey(ctx);
  if (fs.existsSync(file) && fs.existsSync(keyFile) && fs.readFileSync(keyFile, 'utf8') === key) {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Transcript;
  }
  const setup = findWhisper(ctx.profile.whisper.model);
  if ('missing' in setup) throw new Error(`transcript detector: ${setup.missing}`);
  const t = await transcribe(ctx.audioPath, path.join(ctx.workDir, 'whisper'), {
    setup,
    language: ctx.profile.language,
    dtw: ctx.profile.whisper.dtw,
    prompt: resolvePrompt(ctx.profile.whisper.prompt, ctx.profile.language),
    maxContext: ctx.profile.whisper.max_context,
    durationS: ctx.video.durationS,
    onProgress,
  });
  fs.writeFileSync(file, JSON.stringify(t));
  fs.writeFileSync(keyFile, key);
  return t;
}

function stringList(cfg: Record<string, unknown>, key: string): string[] {
  const v = cfg[key];
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw new Error(`detector option "${key}" must be a list of strings`);
  return v as string[];
}

/**
 * Speech signal: keyword hits (accent-insensitive, fuzzy) spread over ±`keyword_window_s`,
 * blended with speech-rate spikes (words/s, robust z vs a rolling baseline).
 * Emits one event per keyword hit so clips can show why they were picked.
 */
export const transcriptDetector: Detector = {
  name: 'transcript',
  version: 2,
  async run(ctx, cfg): Promise<ScoreTimeline> {
    const keywords = stringList(cfg, 'keywords');
    const kwWindow = num(cfg, 'keyword_window_s', 3);
    const kwWeight = num(cfg, 'keyword_weight', 0.7);
    const baselineS = num(cfg, 'baseline_s', 300);

    const t = await ensureTranscript(ctx, this.progress);
    const words = allWords(t);
    const n = Math.ceil(ctx.video.durationS);

    const hits = findKeywords(words, keywords);
    const kw = new Float64Array(n);
    for (const h of hits) {
      const s = Math.min(n - 1, Math.floor(h.t));
      for (let k = Math.max(0, s - kwWindow); k <= Math.min(n - 1, s + kwWindow); k++) kw[k] = kw[k]! + 1;
    }

    const rate = new Float64Array(n);
    for (const w of words) {
      const s = Math.floor(w.start);
      if (s >= 0 && s < n) rate[s] = rate[s]! + 1;
    }
    const rateZ = rollingRobustZ(movingAverage(rate, 5), baselineS, 0.3);

    const scores = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const kwScore = clamp01(kw[i]! / 2);
      const rateScore = clamp01(rateZ[i]! / 3);
      scores[i] = clamp01(kwWeight * kwScore + (1 - kwWeight) * rateScore);
    }

    const events: PointEvent[] = hits.map((h) => ({ t: h.t, label: 'keyword', confidence: 1, meta: { keyword: h.keyword, word: words[h.index]!.w } }));
    return {
      scores,
      events,
      stats: { words: words.length, keywordHits: hits.length, wordsPerMin: (words.length / ctx.video.durationS) * 60 },
    };
  },
};
