import fs from 'node:fs';
import path from 'node:path';
import { contextBoundaries } from './boundaries.js';
import type { Profile } from './config.js';
import { cachedVectors, dot, findEmbedModel, loadE5Embedder, type Embedder } from './embed.js';
import { CONCEPTS, FILLER_QUESTIONS, NUMBER_WORDS, PROMPT_STARTS, QUERY_STOPWORDS, QUESTION_STARTS_EN, QUESTION_STARTS_ES } from './search_lexicon.js';
import { allWords, loadTranscript, normalizeWord, splitUnits, transcriptPath, type Transcript, type Unit, type Word } from './transcript.js';

/**
 * Search inside one video's transcript, for the review UI. Three ways in, one search box:
 *  - words: exact words or "quoted phrases" (accents/case ignored, `invers*` = prefix), every hit highlighted;
 *  - meaning: passages ranked by what they are about. With the local embedding model (src/embed.ts)
 *    that's semantic similarity plus a keyword share; without it, stemmed keywords expanded with
 *    related words (src/search_lexicon.ts), BM25-ranked;
 *  - quick filters: questions (punctuation, question words, interview prompts; "¿no?" tags left out)
 *    and numbers (figures, amounts, percentages).
 * Sentences come from the same splitter the cut stage uses, so a result maps onto clip boundaries.
 */

export type SearchMode = 'meaning' | 'words';
export type SearchFilter = 'questions' | 'numbers';

export interface QuestionInfo {
  kind: 'question' | 'prompt' | 'tag';
  /** 0..1, how clearly this is a real question worth hearing. */
  score: number;
  /** Word range (global indices) of the asking part. */
  from: number;
  to: number;
}

export interface SearchSentence {
  start: number;
  end: number;
  /** Word range [w0, w1) in index.words. */
  w0: number;
  w1: number;
  question: QuestionInfo | null;
  /** Words with figures/amounts (global indices). */
  numbers: number[];
}

/** A few sentences together (~20 words): the unit "meaning" search ranks and embeds. */
export interface SearchPassage {
  s0: number;
  s1: number;
  w0: number;
  w1: number;
  start: number;
  end: number;
  text: string;
}

export interface SearchIndex {
  durationS: number;
  words: Word[];
  sentences: SearchSentence[];
  passages: SearchPassage[];
  /** Flat token stream (a word like "100.000" is two tokens) with each token's word. */
  tokens: string[];
  stems: string[];
  tokenWord: Int32Array;
  wordSentence: Int32Array;
  sentencePassage: Int32Array;
  byToken: Map<string, number[]>;
  byStem: Map<string, number[]>;
  avgPassageTokens: number;
  passageTokens: number[];
}

export interface SearchHit {
  /** Range shown in the snippet (source seconds). */
  start: number;
  end: number;
  /** Where the player jumps. */
  at: number;
  /** 0..1 */
  score: number;
  kind: 'words' | 'meaning' | 'question' | 'numbers';
  question?: QuestionInfo['kind'];
  /** Snippet words and the ones to highlight (indices into `words`). */
  words: string[];
  hits: number[];
  /** The snippet starts / ends mid-passage. */
  cutHead: boolean;
  cutTail: boolean;
  /** Not known yet: transcripts have no speaker labels. */
  speaker: string | null;
}

/** Result order: best match first, or in video order. Unset: words/filters by time, meaning by score. */
export type SearchSort = 'score' | 'time';

export interface SearchQuery {
  q: string;
  mode: SearchMode;
  filter: SearchFilter | null;
  sort?: SearchSort | null;
}

/** Semantic side of a search: the query vector and the passages' (same order as index.passages). */
export interface SemanticInput {
  query: Float32Array;
  passages: Float32Array[];
}

// ---------------------------------------------------------------- text helpers

const SUFFIXES = [
  'amientos', 'imientos', 'amiento', 'imiento', 'aciones', 'iciones', 'uciones', 'siones', 'ciones', 'adoras', 'adores', 'mente', 'acion', 'icion',
  'ucion', 'sion', 'cion', 'ables', 'ibles', 'able', 'ible', 'ando', 'iendo', 'adas', 'idas', 'ados', 'idos', 'aron', 'ieron', 'abamos', 'amos',
  'emos', 'imos', 'aban', 'aba', 'ada', 'ida', 'ado', 'ido', 'ing', 'ais', 'eis', 'ar', 'er', 'ir', 'an', 'en', 'as', 'es', 'os', 'ia', 'ed', 'ly',
  'a', 'e', 'o', 's',
].sort((a, b) => b.length - a.length);

/** Light Spanish/English stemmer: "consejos" / "consejo" -> "consej", "empezamos" -> "empez". */
export function stem(token: string): string {
  if (token.length <= 3 || /\d/.test(token)) return token;
  for (const s of SUFFIXES) if (token.endsWith(s) && token.length - s.length >= 3) return token.slice(0, -s.length);
  return token;
}

const tokensOf = (s: string) => normalizeWord(s).split(' ').filter(Boolean);

/** Accented, lowercase, punctuation-free form (keeps "qué" apart from "que"). */
const lowerKeepAccents = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}%\s]+/gu, ' ').replace(/\s+/g, ' ').trim();

const LEADING_FILLERS = new Set(['y', 'e', 'pero', 'entonces', 'oye', 'bueno', 'vale', 'claro', 'and', 'so', 'but', 'okay', 'ok', 'well', 'mira', 'pues']);

const startsWithPhrase = (tokens: string[], phrases: string[]) =>
  phrases.some((p) => {
    const parts = p.split(' ');
    return parts.every((x, i) => tokens[i] === x);
  });

/** Is this sentence (global word range) a question, an interview prompt, or a tag like "¿no?" */
export function detectQuestion(words: Word[], w0: number, w1: number): QuestionInfo | null {
  if (w1 <= w0) return null;
  const raw = (i: number) => words[i]!.w.trim();
  const last = w1 - 1;
  const endsQ = /\?["'»)]*$/.test(raw(last));
  let open = -1;
  for (let i = w0; i <= last; i++) if (/^["'«(]*¿/.test(raw(i))) open = i;
  const spanInfo = (from: number, to: number, base: number): QuestionInfo => {
    const span = words.slice(from, to + 1).map((w) => normalizeWord(w.w)).join(' ').trim();
    if (FILLER_QUESTIONS.has(span)) return { kind: 'tag', score: 0.2, from, to };
    const n = to - from + 1;
    const lead = lowerKeepAccents(words.slice(from, Math.min(to + 1, from + 3)).map((w) => w.w).join(' ')).split(' ');
    const asks = startsWithPhrase(lead, QUESTION_STARTS_ES) || startsWithPhrase(lead, QUESTION_STARTS_EN);
    return { kind: 'question', score: Math.min(1, n <= 2 && !asks ? base - 0.3 : base + (asks ? 0.05 : 0)), from, to };
  };
  if (endsQ) {
    if (open >= 0) return spanInfo(open, last, 0.95);
    // No "¿": the question is the clause before "?" (after the last comma/full stop).
    let from = w0;
    for (let i = last - 1; i >= w0; i--) {
      if (/[.,;:!]["'»)]*$/.test(raw(i))) {
        from = i + 1;
        break;
      }
    }
    return spanInfo(from, last, 0.9);
  }
  if (open >= 0) return spanInfo(open, last, 0.85);
  // No punctuation: a question word or an interview prompt at the start ("Cuéntanos cómo empezaste").
  let first = w0;
  while (first < last && LEADING_FILLERS.has(normalizeWord(raw(first)))) first++;
  const head = words.slice(first, Math.min(w1, first + 4)).map((w) => w.w).join(' ');
  if (startsWithPhrase(tokensOf(head), PROMPT_STARTS)) return { kind: 'prompt', score: 0.7, from: first, to: last };
  const lead = lowerKeepAccents(head).split(' ');
  if (startsWithPhrase(lead, QUESTION_STARTS_ES) || startsWithPhrase(lead, QUESTION_STARTS_EN)) return { kind: 'question', score: 0.6, from: first, to: last };
  return null;
}

const SMALL_NUMBERS = new Set(['cero', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho', 'nueve', 'diez', 'doce']);

/** Figures in a sentence: digits and amount words; "dos"/"tres" only next to one ("tres mil"). */
function numberWords(words: Word[], w0: number, w1: number): number[] {
  const strong = (i: number) => {
    const t = tokensOf(words[i]?.w ?? '');
    return t.some((x) => /\d/.test(x) || (NUMBER_WORDS.has(x) && !SMALL_NUMBERS.has(x)));
  };
  const out: number[] = [];
  for (let i = w0; i < w1; i++) {
    const t = tokensOf(words[i]!.w);
    if (strong(i) || (t.some((x) => SMALL_NUMBERS.has(x)) && ((i + 1 < w1 && strong(i + 1)) || (i > w0 && strong(i - 1))))) out.push(i);
  }
  return out;
}

// ---------------------------------------------------------------- index

const PASSAGE_WORDS = 20;
const PASSAGE_S = 15;

/** Sentences, passages, token maps and question/number tags for a transcript (fast: ~ms per hour). */
export function buildSearchIndex(t: Transcript): SearchIndex {
  const words = allWords(t);
  const units = splitUnits(words);
  const wordSentence = new Int32Array(words.length);
  const sentences: SearchSentence[] = [];
  let w = 0;
  for (const u of units) {
    const w0 = w;
    const w1 = w + u.words.length;
    w = w1;
    wordSentence.fill(sentences.length, w0, w1);
    sentences.push({ start: u.start, end: u.end, w0, w1, question: detectQuestion(words, w0, w1), numbers: numberWords(words, w0, w1) });
  }
  const passages: SearchPassage[] = [];
  const sentencePassage = new Int32Array(sentences.length);
  for (let i = 0; i < sentences.length; ) {
    let j = i;
    while (j + 1 < sentences.length && sentences[j]!.w1 - sentences[i]!.w0 < PASSAGE_WORDS && sentences[j]!.end - sentences[i]!.start < PASSAGE_S) j++;
    const s0 = sentences[i]!;
    const s1 = sentences[j]!;
    sentencePassage.fill(passages.length, i, j + 1);
    passages.push({ s0: i, s1: j, w0: s0.w0, w1: s1.w1, start: s0.start, end: s1.end, text: words.slice(s0.w0, s1.w1).map((x) => x.w).join(' ') });
    i = j + 1;
  }
  const tokens: string[] = [];
  const tokenWordList: number[] = [];
  words.forEach((x, i) => {
    for (const tk of tokensOf(x.w)) {
      tokens.push(tk);
      tokenWordList.push(i);
    }
  });
  const stems = tokens.map(stem);
  const byToken = new Map<string, number[]>();
  const byStem = new Map<string, number[]>();
  const add = (m: Map<string, number[]>, k: string, i: number) => {
    const l = m.get(k);
    if (l) l.push(i);
    else m.set(k, [i]);
  };
  tokens.forEach((tk, i) => {
    add(byToken, tk, i);
    add(byStem, stems[i]!, i);
  });
  const tokenWord = Int32Array.from(tokenWordList);
  const passageTokens = new Array<number>(passages.length).fill(0);
  for (let i = 0; i < tokens.length; i++) passageTokens[sentencePassage[wordSentence[tokenWord[i]!]!]!]!++;
  return {
    durationS: t.durationS,
    words,
    sentences,
    passages,
    tokens,
    stems,
    tokenWord,
    wordSentence,
    sentencePassage,
    byToken,
    byStem,
    passageTokens,
    avgPassageTokens: passageTokens.reduce((a, b) => a + b, 0) / Math.max(1, passages.length),
  };
}

// ---------------------------------------------------------------- matching

/** Token positions where a sequence starts (`prefix`: the last part may be a word start). */
function matchSeq(map: Map<string, number[]>, stream: string[], seq: string[], prefix = false): number[] {
  if (!seq.length) return [];
  if (seq.length === 1 && prefix) {
    const starts: number[] = [];
    for (const [k, v] of map) if (k.startsWith(seq[0]!)) starts.push(...v);
    return starts.sort((a, b) => a - b);
  }
  const starts = map.get(seq[0]!) ?? [];
  if (seq.length === 1) return starts;
  return starts.filter((p) =>
    seq.every((s, j) => {
      const x = stream[p + j];
      if (x === undefined) return false;
      return j === seq.length - 1 && prefix ? x.startsWith(s) : x === s;
    }),
  );
}

/** Parse a words-mode query: "quoted phrases", plain words, `word*` prefixes. */
export function parseWordsQuery(q: string): Array<{ seq: string[]; prefix: boolean }> {
  const out: Array<{ seq: string[]; prefix: boolean }> = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(q))) {
    const text = m[1] ?? m[2]!;
    const prefix = /\*$/.test(text.trim());
    // A bare "100.000" is one term made of two tokens, like a phrase.
    const seq = tokensOf(text.replace(/\*+$/, ''));
    if (seq.length) out.push({ seq, prefix });
  }
  return out;
}

/** Words mode: sentences containing every term, with the hit words (global word indices). */
function wordsMatches(index: SearchIndex, q: string): Map<number, Set<number>> {
  const terms = parseWordsQuery(q);
  const out = new Map<number, Set<number>>();
  if (!terms.length) return out;
  const perTerm = terms.map((t) => {
    const bySentence = new Map<number, number[]>();
    for (const p of matchSeq(index.byToken, index.tokens, t.seq, t.prefix)) {
      const ws: number[] = [];
      for (let j = 0; j < t.seq.length; j++) ws.push(index.tokenWord[p + j]!);
      const s = index.wordSentence[ws[0]!]!;
      bySentence.set(s, [...(bySentence.get(s) ?? []), ...ws]);
    }
    return bySentence;
  });
  for (const [s, ws] of perTerm[0]!) {
    if (!perTerm.every((m) => m.has(s))) continue;
    out.set(s, new Set([...ws, ...perTerm.slice(1).flatMap((m) => m.get(s)!)]));
  }
  return out;
}

interface MeaningTerm {
  seq: string[];
  weight: number;
  /** Which query word it came from (for coverage). */
  of: number;
}

const conceptSeqs: Array<{ name: string; seqs: string[][] }> = Object.entries(CONCEPTS).map(([name, list]) => ({
  name,
  seqs: list.map((e) => tokensOf(e).map(stem)),
}));

/** Meaning-mode query terms: content words (stemmed) plus related words from the concept lists. */
export function meaningTerms(q: string): MeaningTerm[] {
  const words = tokensOf(q).filter((t) => !QUERY_STOPWORDS.has(t));
  const terms: MeaningTerm[] = [];
  const seen = new Set<string>();
  const push = (seq: string[], weight: number, of: number) => {
    const k = seq.join(' ');
    if (!k || seen.has(k)) return;
    seen.add(k);
    terms.push({ seq, weight, of });
  };
  words.forEach((w, i) => push([stem(w)], 1, i));
  words.forEach((w, i) => {
    const s = stem(w);
    for (const c of conceptSeqs) {
      if (!c.seqs.some((seq) => seq.length === 1 && seq[0] === s)) continue;
      for (const seq of c.seqs) push(seq, 0.45, i);
    }
  });
  // Multi-word concept entries typed as such ("desde cero").
  const stemmed = words.map(stem).join(' ');
  for (const c of conceptSeqs) {
    if (!c.seqs.some((seq) => seq.length > 1 && stemmed.includes(seq.join(' ')))) continue;
    for (const seq of c.seqs) push(seq, 0.45, 0);
  }
  return terms;
}

/** BM25 over passages for the meaning terms; hits are global word indices. */
function lexicalPassages(index: SearchIndex, q: string): Map<number, { score: number; hits: Set<number> }> {
  const terms = meaningTerms(q);
  const nQuery = new Set(terms.map((t) => t.of)).size;
  const N = index.passages.length;
  const k1 = 1.2;
  const b = 0.75;
  const acc = new Map<number, { score: number; hits: Set<number>; covered: Set<number> }>();
  for (const t of terms) {
    const tf = new Map<number, number[]>();
    for (const p of matchSeq(index.byStem, index.stems, t.seq)) {
      const ws: number[] = [];
      for (let j = 0; j < t.seq.length; j++) ws.push(index.tokenWord[p + j]!);
      const pi = index.sentencePassage[index.wordSentence[ws[0]!]!]!;
      tf.set(pi, [...(tf.get(pi) ?? []), ...ws]);
    }
    const df = tf.size;
    if (!df) continue;
    const idf = Math.log(1 + (N - df + 0.5) / (df + 0.5));
    for (const [pi, ws] of tf) {
      const f = ws.length / t.seq.length;
      const len = index.passageTokens[pi]! / Math.max(1, index.avgPassageTokens);
      const s = (t.weight * idf * (f * (k1 + 1))) / (f + k1 * (1 - b + b * len));
      const a = acc.get(pi) ?? { score: 0, hits: new Set<number>(), covered: new Set<number>() };
      a.score += s;
      ws.forEach((x) => a.hits.add(x));
      a.covered.add(t.of);
      acc.set(pi, a);
    }
  }
  const out = new Map<number, { score: number; hits: Set<number> }>();
  // Passages that touch every part of the query ("consejos" AND "empezar") beat ones that repeat one.
  for (const [pi, a] of acc) out.set(pi, { score: a.score * (0.4 + (0.6 * a.covered.size) / Math.max(1, nQuery)), hits: a.hits });
  return out;
}

// ---------------------------------------------------------------- search

const MAX_SNIPPET_WORDS = 40;
const MAX_RESULTS = 60;
const MAX_FILTER_RESULTS = 400;

function snippet(index: SearchIndex, w0: number, w1: number, hits: Set<number>): Pick<SearchHit, 'words' | 'hits' | 'cutHead' | 'cutTail'> {
  let a = w0;
  let b = w1;
  if (b - a > MAX_SNIPPET_WORDS) {
    const first = [...hits].filter((h) => h >= w0 && h < w1).sort((x, y) => x - y)[0] ?? w0;
    a = Math.max(w0, first - 12);
    b = Math.min(w1, a + MAX_SNIPPET_WORDS);
  }
  const words = index.words.slice(a, b).map((x) => x.w);
  return { words, hits: [...hits].filter((h) => h >= a && h < b).map((h) => h - a).sort((x, y) => x - y), cutHead: a > w0, cutTail: b < w1 };
}

const r2 = (v: number) => Math.round(v * 100) / 100;
/** Jump a little before a word so its first syllable is heard. */
const before = (t: number) => Math.max(0, r2(t - 0.3));

/** Semantic scores per passage, rescaled so the video's median passage is 0 and the best is 1. */
function semanticScores(sem: SemanticInput): Float32Array {
  const cos = Float32Array.from(sem.passages, (v) => dot(sem.query, v));
  const sorted = Float32Array.from(cos).sort();
  const lo = sorted[Math.floor(sorted.length * 0.5)] ?? 0;
  const hi = sorted[sorted.length - 1] ?? 1;
  return cos.map((c) => Math.max(0, Math.min(1, (c - lo) / Math.max(1e-6, hi - lo))));
}

/** Run one search over an index (pure: the semantic vectors, when available, come in). */
export function searchIndex(index: SearchIndex, query: SearchQuery, sem?: SemanticInput | null): { total: number; results: SearchHit[] } {
  const q = query.q.trim();
  if (!q && !query.filter) return { total: 0, results: [] };
  const filtered = query.filter ? index.sentences.map((s, i) => ({ s, i })).filter(({ s }) => (query.filter === 'questions' ? (s.question?.score ?? 0) >= 0.5 : s.numbers.length > 0)) : null;
  const filterHits = (s: SearchSentence) => new Set(query.filter === 'questions' && s.question ? range(s.question.from, s.question.to + 1) : s.numbers);
  const filterScore = (s: SearchSentence) => (query.filter === 'questions' ? (s.question?.score ?? 0) : Math.min(1, 0.4 + 0.15 * s.numbers.length));
  const filterKind: SearchHit['kind'] = query.filter === 'questions' ? 'question' : 'numbers';
  const filterAt = (s: SearchSentence) => before(query.filter === 'questions' && s.question ? index.words[s.question.from]!.start : s.start);
  const sentenceHit = (i: number, hits: Set<number>, score: number, kind: SearchHit['kind'], at?: number): SearchHit => {
    const s = index.sentences[i]!;
    const firstHit = Math.min(...[...hits].filter((h) => h >= s.w0 && h < s.w1));
    // Long sentence: start near the hit, otherwise at the sentence.
    const jump = at ?? (Number.isFinite(firstHit) && index.words[firstHit]!.start - s.start > 6 ? before(index.words[firstHit]!.start - 1.5) : before(s.start));
    return { start: s.start, end: s.end, at: jump, score: r2(score), kind, ...(s.question && query.filter === 'questions' ? { question: s.question.kind } : {}), ...snippet(index, s.w0, s.w1, hits), speaker: null };
  };
  // Asked-for order (meaning results are the best MAX_RESULTS either way, then reordered).
  const order = (list: SearchHit[]) =>
    query.sort === 'time' ? [...list].sort((a, b) => a.at - b.at) : query.sort === 'score' ? [...list].sort((a, b) => b.score - a.score || a.at - b.at) : list;

  if (query.mode === 'words') {
    const matches = q ? wordsMatches(index, q) : null;
    const list = filtered
      ? filtered.filter(({ i }) => !matches || matches.has(i)).map(({ s, i }) => sentenceHit(i, matches?.get(i) ?? filterHits(s), filterScore(s), filterKind, matches ? undefined : filterAt(s)))
      : [...(matches ?? new Map<number, Set<number>>())].sort((a, b) => a[0] - b[0]).map(([i, hits]) => sentenceHit(i, hits, Math.min(1, 0.5 + 0.25 * hits.size), 'words'));
    // Exact matches are listed in time order, all of them (up to the cap).
    return { total: list.length, results: order(list).slice(0, MAX_FILTER_RESULTS) };
  }

  // Meaning mode.
  if (!q) {
    const list = filtered!.map(({ s, i }) => sentenceHit(i, filterHits(s), filterScore(s), filterKind, filterAt(s)));
    return { total: list.length, results: order(list).slice(0, MAX_FILTER_RESULTS) };
  }
  const lex = lexicalPassages(index, q);
  const maxLex = Math.max(1e-6, ...[...lex.values()].map((v) => v.score));
  const semScores = sem && sem.passages.length === index.passages.length ? semanticScores(sem) : null;
  const passageScore = (pi: number) => {
    const l = (lex.get(pi)?.score ?? 0) / maxLex;
    return semScores ? 0.7 * semScores[pi]! + 0.3 * l : l;
  };
  if (filtered) {
    const list = filtered
      .map(({ s, i }) => {
        const pi = index.sentencePassage[i]!;
        const rel = passageScore(pi);
        const own = new Set([...(lex.get(pi)?.hits ?? [])].filter((h) => h >= s.w0 && h < s.w1));
        return { s, i, rel, hits: own.size ? own : filterHits(s), score: 0.75 * rel + 0.25 * filterScore(s) };
      })
      .filter((x) => x.rel > (semScores ? 0.35 : 0))
      .sort((a, b) => b.score - a.score);
    return { total: list.length, results: order(list.slice(0, MAX_RESULTS).map((x) => sentenceHit(x.i, x.hits, x.score, filterKind, filterAt(x.s)))) };
  }
  const ranked = index.passages
    .map((p, pi) => ({ p, pi, score: passageScore(pi) }))
    .filter((x) => x.score > (semScores ? 0.35 : 0))
    .sort((a, b) => b.score - a.score);
  const results = ranked.slice(0, MAX_RESULTS).map(({ p, pi, score }): SearchHit => {
    const hits = lex.get(pi)?.hits ?? new Set<number>();
    const first = Math.min(...hits);
    const s = Number.isFinite(first) ? index.sentences[index.wordSentence[first]!]! : index.sentences[p.s0]!;
    return { start: p.start, end: p.end, at: before(s.start), score: r2(score), kind: 'meaning', ...snippet(index, p.w0, p.w1, hits), speaker: null };
  });
  return { total: ranked.length, results: order(results) };
}

const range = (a: number, b: number) => Array.from({ length: Math.max(0, b - a) }, (_, i) => a + i);

// ---------------------------------------------------------------- clips from results

/**
 * A clip that opens on the sentence at `at` (a search result): it ends where the cut stage would end
 * one (sentence end, pauses, near target_len_s, within min/max length). Falls back to target length.
 */
export function clipRangeAt(index: SearchIndex, at: number, cfg: Profile['boundaries']): { start: number; end: number; text: string } {
  const units: Unit[] = index.sentences.map((s) => ({ start: s.start, end: s.end, text: index.words.slice(s.w0, s.w1).map((w) => w.w).join(' '), words: index.words.slice(s.w0, s.w1) }));
  if (!units.length) throw new Error('this video has no transcript sentences');
  let i = units.findIndex((u) => u.end > at + 0.35);
  if (i < 0) i = units.length - 1;
  const dur = index.durationS;
  const prevEnd = i > 0 ? units[i - 1]!.end : 0;
  const b = contextBoundaries(units[i]!.start, units.slice(i), cfg, dur);
  const target = cfg.target_len_s ?? (cfg.min_len_s + cfg.max_len_s) / 2;
  let start = Math.max(prevEnd, b ? b.start : units[i]!.start - 0.25, 0);
  let end = b ? b.end : Math.min(dur, start + target);
  // Near the end of the video: open earlier rather than make a clip under 5 s.
  if (end - start < 5) start = Math.max(0, end - 5);
  return { start: r2(start), end: r2(end), text: units[i]!.text };
}

// ---------------------------------------------------------------- per-video service (review server)

export interface SearchResponse {
  query: SearchQuery;
  total: number;
  results: SearchHit[];
  /** Semantic ranking: ready, still embedding (keyword results meanwhile), not installed, or failed. */
  semantic: 'ready' | 'indexing' | 'off' | 'error';
  progress?: number;
  note?: string;
  sentences: number;
  tookMs: number;
}

interface VideoState {
  stamp: string;
  index: SearchIndex;
  vectors: Float32Array[] | null;
  job: Promise<void> | null;
  progress: number;
  error?: string;
}

/**
 * Keeps each video's index in memory (rebuilt only when transcript.json changes) and embeds its
 * passages once in the background; vectors are cached in work/<id>/search/. Searches never wait for
 * embedding: until it's done they rank by keywords and say so.
 */
export class SearchService {
  private videos = new Map<string, VideoState>();
  private embedder: Promise<Embedder | null> | null = null;
  private embedderError: string | null = null;
  private queryCache = new Map<string, Float32Array>();

  constructor(private readonly loadEmbedder: () => Promise<Embedder | null> = defaultEmbedder) {}

  /** The index for a video's work dir, or null without a transcript. */
  indexFor(workDir: string): SearchIndex | null {
    const f = transcriptPath(workDir);
    if (!fs.existsSync(f)) return null;
    const st = fs.statSync(f);
    const stamp = `${st.size}:${Math.floor(st.mtimeMs)}`;
    const cur = this.videos.get(workDir);
    if (cur && cur.stamp === stamp) return cur.index;
    const t = loadTranscript(workDir);
    if (!t) return null;
    this.videos.set(workDir, { stamp, index: buildSearchIndex(t), vectors: null, job: null, progress: 0 });
    return this.videos.get(workDir)!.index;
  }

  private getEmbedder(): Promise<Embedder | null> {
    this.embedder ??= this.loadEmbedder().catch((err: Error) => {
      this.embedderError = err.message;
      return null;
    });
    return this.embedder;
  }

  /** Start embedding a video's passages (once); resolves when done. */
  private ensureVectors(workDir: string, v: VideoState, embedder: Embedder): void {
    if (v.vectors || v.job || v.error) return;
    v.job = cachedVectors(path.join(workDir, 'search'), embedder, v.index.passages.map((p) => p.text), (f) => (v.progress = f))
      .then((vecs) => {
        v.vectors = vecs;
      })
      .catch((err: Error) => {
        v.error = err.message;
      })
      .finally(() => {
        v.job = null;
      });
  }

  /** Wait for a video's background embedding (tests, CLI). */
  async settle(workDir: string): Promise<void> {
    await this.getEmbedder();
    await this.videos.get(workDir)?.job;
  }

  async search(workDir: string, query: SearchQuery): Promise<SearchResponse> {
    const t0 = Date.now();
    const index = this.indexFor(workDir);
    if (!index) throw new Error('this video has no transcript yet: process it first');
    const v = this.videos.get(workDir)!;
    const embedder = await this.getEmbedder();
    let semantic: SearchResponse['semantic'] = 'off';
    let note: string | undefined;
    let sem: SemanticInput | null = null;
    if (!embedder) {
      note = this.embedderError
        ? `semantic model failed to load (${this.embedderError}); ranking by keywords and related words`
        : 'semantic model not installed (tools/models/multilingual-e5-small); ranking by keywords and related words';
      if (this.embedderError) semantic = 'error';
    } else {
      this.ensureVectors(workDir, v, embedder);
      if (v.error) {
        semantic = 'error';
        note = `semantic index failed (${v.error}); ranking by keywords`;
      } else if (!v.vectors) {
        semantic = 'indexing';
        note = 'building the semantic index (once per video); keyword results meanwhile';
      } else {
        semantic = 'ready';
        if (query.mode === 'meaning' && query.q.trim()) {
          const key = query.q.trim().toLowerCase();
          let qv = this.queryCache.get(key);
          if (!qv) {
            qv = (await embedder.embed([query.q.trim()], 'query'))[0]!;
            this.queryCache.set(key, qv);
            if (this.queryCache.size > 200) this.queryCache.delete(this.queryCache.keys().next().value!);
          }
          sem = { query: qv, passages: v.vectors };
        }
      }
    }
    const { total, results } = searchIndex(index, query, sem);
    return { query, total, results, semantic, ...(semantic === 'indexing' ? { progress: Math.round(v.progress * 100) / 100 } : {}), ...(note ? { note } : {}), sentences: index.sentences.length, tookMs: Date.now() - t0 };
  }
}

/** The local e5 model when its files are in tools/models, else none (keyword ranking). */
async function defaultEmbedder(): Promise<Embedder | null> {
  const files = findEmbedModel();
  return files ? loadE5Embedder(files) : null;
}
