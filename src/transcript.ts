import fs from 'node:fs';
import path from 'node:path';

export interface Word {
  /** Text as spoken, with punctuation attached (e.g. "dinero,"). */
  w: string;
  start: number;
  end: number;
  /** Token probability (0..1), averaged over the word's tokens. */
  p: number;
}

export interface Segment {
  start: number;
  end: number;
  text: string;
  words: Word[];
}

export interface Transcript {
  language: string;
  model: string;
  durationS: number;
  segments: Segment[];
}

/** A sentence-ish unit: words up to sentence punctuation or a pause. */
export interface Unit {
  start: number;
  end: number;
  text: string;
  words: Word[];
}

export function transcriptPath(workDir: string): string {
  return path.join(workDir, 'transcript.json');
}

export function loadTranscript(workDir: string): Transcript | null {
  const f = transcriptPath(workDir);
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as Transcript) : null;
}

export function allWords(t: Transcript): Word[] {
  return t.segments.flatMap((s) => s.words);
}

export function wordsInRange(words: Word[], start: number, end: number): Word[] {
  return words.filter((w) => w.end > start && w.start < end);
}

/** Lowercase, strip accents and punctuation: "Tokenización," -> "tokenizacion". Keeps digits and %. */
export function normalizeWord(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}%]+/gu, ' ')
    .trim();
}

const SENTENCE_END = /[.?!…]["'»)]*$/;

/** Split words into units at sentence punctuation or pauses >= `pauseS`. */
export function splitUnits(words: Word[], pauseS = 0.6, maxUnitS = 20): Unit[] {
  const units: Unit[] = [];
  let cur: Word[] = [];
  const flush = () => {
    if (!cur.length) return;
    units.push({ start: cur[0]!.start, end: cur[cur.length - 1]!.end, text: cur.map((w) => w.w).join(' '), words: cur });
    cur = [];
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    cur.push(w);
    const next = words[i + 1];
    const gap = next ? next.start - w.end : Infinity;
    const tooLong = w.end - cur[0]!.start >= maxUnitS;
    if (SENTENCE_END.test(w.w) || gap >= pauseS || tooLong) flush();
  }
  flush();
  return units;
}

export function endsSentence(text: string): boolean {
  return SENTENCE_END.test(text.trim());
}

/** Levenshtein distance, capped early at `max + 1`. */
export function editDistance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
      cur.push(v);
      rowMin = Math.min(rowMin, v);
    }
    if (rowMin > max) return max + 1;
    prev = cur;
  }
  return prev[b.length]!;
}

/**
 * Find keyword occurrences in a word list. Keywords may be multi-word ("fuera de juego").
 * Matching is accent/case-insensitive; single words of 5+ chars also match at edit distance 1.
 */
export function findKeywords(words: Word[], keywords: string[], fuzzy = true): Array<{ index: number; t: number; keyword: string }> {
  const norm = words.map((w) => normalizeWord(w.w));
  const kws = keywords.map((k) => ({ raw: k, parts: normalizeWord(k).split(' ').filter(Boolean) })).filter((k) => k.parts.length);
  const hits: Array<{ index: number; t: number; keyword: string }> = [];
  for (let i = 0; i < norm.length; i++) {
    // At most one hit per word: an exact match beats a fuzzy one ("importante" vs "important").
    let best: { keyword: string; exact: boolean } | null = null;
    for (const k of kws) {
      if (i + k.parts.length > norm.length) continue;
      let exact = true;
      const ok = k.parts.every((p, j) => {
        const w = norm[i + j]!;
        if (w === p) return true;
        exact = false;
        return fuzzy && k.parts.length === 1 && p.length >= 5 && editDistance(w, p, 1) <= 1;
      });
      if (ok && (!best || (exact && !best.exact))) best = { keyword: k.raw, exact };
    }
    if (best) hits.push({ index: i, t: words[i]!.start, keyword: best.keyword });
  }
  return hits;
}
