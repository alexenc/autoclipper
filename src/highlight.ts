import { findKeywords, normalizeWord, type Word } from './transcript.js';

/** Function words that should never be highlighted (Spanish + English). */
const STOPWORDS = new Set(
  (
    'a al algo alguien algun alguna algunas alguno algunos ante antes aqui asi aun aunque bien cada como con contra cual cuales cuando de del desde donde dos el ella ellas ellos en entre era eran es esa esas ese eso esos esta estaba estado estan estar estas este esto estos fue fueron ha habia hace hacer hacia han hasta hay la las le les lo los mas me mi mis mucho muy nada ni no nos nosotros o os otra otras otro otros para pero poco por porque pues que quien se sea ser si sido sin sino sobre solo son su sus tambien tan tanto te tenemos tener tengo ti tiene tienen todo todos tu tus un una unas uno unos vamos y ya yo eh bueno vale osea digamos entonces claro tipo cosa cosas vez veces decir dice digo creo puede pueden hacer hecho mismo misma ' +
    'the a an and or but if of to in on at by for with from as is are was were be been being it its this that these those i you he she we they me my your our their his her them not no so just like really very what which who whom when where why how all any both each more most other some such than too can will would should could do does did have has had about into over then there here also'
  ).split(/\s+/),
);

export interface HighlightOptions {
  keywords: string[];
  /** Share of lines (0..1) that get one highlighted word. */
  ratio: number;
}

/**
 * Per-episode frequency table for "topic word" scoring: words that recur in this
 * episode but aren't function words are what the conversation is about.
 */
export function wordFrequencies(words: Word[]): Map<string, number> {
  const freq = new Map<string, number>();
  for (const w of words) {
    const k = normalizeWord(w.w);
    if (k) freq.set(k, (freq.get(k) ?? 0) + 1);
  }
  return freq;
}

/**
 * Score how worth highlighting each word is. Signals: numbers/amounts/percentages,
 * profile keywords, stressed delivery (louder than the clip's median), and topic words
 * (long, content-bearing, recurring in the episode but not ubiquitous).
 */
export function scoreWords(
  words: Word[],
  freq: Map<string, number>,
  totalWords: number,
  keywords: string[],
  loudnessDb?: number[],
): number[] {
  const kwIdx = new Set(findKeywords(words, keywords).map((h) => h.index));
  const sortedDb = loudnessDb ? [...loudnessDb].sort((a, b) => a - b) : [];
  const medianDb = sortedDb[sortedDb.length >> 1] ?? 0;

  return words.map((w, i) => {
    const k = normalizeWord(w.w);
    if (!k || STOPWORDS.has(k)) return 0;
    let s = 0;
    if (/\d/.test(k) || /^(mil|millon|millones|billon|billones|euros?|dolares?|percent|million|billion|thousand)$/.test(k) || k.includes('%')) s += 3;
    if (kwIdx.has(i)) s += 3;
    if (k.length >= 5) {
      const f = freq.get(k) ?? 1;
      // Recurring topic words score high; one-off words a bit; extremely common ones low.
      const share = f / Math.max(1, totalWords);
      s += Math.min(3, Math.log2(1 + f)) * (share < 0.004 ? 1 : 0.4) + Math.min(1.5, (k.length - 4) * 0.25);
    }
    if (loudnessDb && loudnessDb[i] !== undefined && loudnessDb[i]! > medianDb + 4) s += 1.5;
    if (w.p < 0.4) s *= 0.5; // unsure transcription: don't shout it
    return s;
  });
}

/** Pick at most one word per line; only the strongest `ratio` share of lines get a highlight. */
export function pickHighlights(lines: number[][], scores: number[], ratio: number): Set<number> {
  const best = lines
    .map((idxs) => {
      let bi = -1;
      for (const i of idxs) if (scores[i]! > 0 && (bi < 0 || scores[i]! > scores[bi]!)) bi = i;
      return bi;
    })
    .filter((i) => i >= 0);
  const keep = Math.round(lines.length * ratio);
  return new Set([...best].sort((a, b) => scores[b]! - scores[a]!).slice(0, keep));
}
