import fs from 'node:fs';
import path from 'node:path';
import { clamp01, movingAverage, rollingRobustZ } from '../timeseries.js';
import type { TopicConfig } from '../interests.js';
import { allWords, findKeywords, transcriptPath, type Transcript, type Word } from '../transcript.js';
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
    const kwWindow = num(cfg, 'keyword_window_s', 3);
    const kwWeight = num(cfg, 'keyword_weight', 0.7);
    const baselineS = num(cfg, 'baseline_s', 300);
    const rateWeight = num(cfg, 'rate_weight', 1);
    // Project interests: weighted topics; without them, the profile's keyword list at weight 1.
    const topics = topicList(cfg) ?? [{ name: 'hooks', weight: 1, keywords: stringList(cfg, 'keywords') }];

    const t = await ensureTranscript(ctx, this.progress);
    const words = allWords(t);
    const n = Math.ceil(ctx.video.durationS);

    const hits = topics.flatMap((topic) => topicHits(words, topic).map((h) => ({ ...h, topic: topic.name, weight: topic.weight })));
    const kw = new Float64Array(n);
    for (const h of hits) {
      const s = Math.min(n - 1, Math.floor(h.t));
      for (let k = Math.max(0, s - kwWindow); k <= Math.min(n - 1, s + kwWindow); k++) kw[k] = kw[k]! + h.weight;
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
      scores[i] = clamp01(kwWeight * kwScore + (1 - kwWeight) * rateWeight * rateScore);
    }

    const events: PointEvent[] = hits
      .sort((a, b) => a.t - b.t)
      .map((h) => ({ t: h.t, label: 'keyword', confidence: Math.min(1, h.weight), meta: { keyword: h.keyword, topic: h.topic, word: words[h.index]!.w } }));
    const perTopic = Object.fromEntries(topics.map((tp) => [`hits_${tp.name}`, hits.filter((h) => h.topic === tp.name).length]));
    return {
      scores,
      events,
      stats: { words: words.length, keywordHits: hits.length, wordsPerMin: (words.length / ctx.video.durationS) * 60, ...perTopic },
    };
  },
};

function topicList(cfg: Record<string, unknown>): TopicConfig[] | null {
  const v = cfg.topics;
  if (v === undefined) return null;
  if (!Array.isArray(v)) throw new Error('detector option "topics" must be a list');
  return v as TopicConfig[];
}

/** Numbers, amounts and percentages as whisper writes them ("15%", "3.000", "2024", "1,5"). */
const NUMBER = /\d/;

/** A topic's hits: its keywords (exact for place names) plus numbers when the topic counts them. */
export function topicHits(words: Word[], topic: Pick<TopicConfig, 'keywords' | 'exact' | 'numbers'>): Array<{ index: number; t: number; keyword: string }> {
  const hits = findKeywords(words, topic.keywords, !topic.exact);
  if (topic.numbers) {
    const taken = new Set(hits.map((h) => h.index));
    words.forEach((w, index) => {
      if (!taken.has(index) && NUMBER.test(w.w)) hits.push({ index, t: w.start, keyword: w.w.replace(/[^\d%.,€$]/g, '') || w.w });
    });
  }
  return hits;
}
