import type { Profile } from './config.js';
import { findTriggers } from './broll.js';
import { topicHits } from './detectors/transcript.js';
import { BUILTIN_TOPICS, normalizeInterests, type Interest } from './interests.js';
import {
  analyzeStock,
  fetchPexels,
  fetchPixabay,
  loadLibrary,
  MIN_DETAIL,
  removeStock,
  saveLibrary,
  STOCK_DIR,
  type StockClip,
} from './stock.js';
import { normalizeWord, type Word } from './transcript.js';

/** A word worth searching stock footage for, as suggested for one clip. */
export interface SearchTerm {
  /** The spoken word (normalized); approved clips found for it cut away when it's said. */
  word: string;
  /** What to type into the stock site. */
  query: string;
  /** Search language: Spanish words go to Pixabay as "es"; concepts are English. */
  lang: 'es' | 'en';
  /** Where the suggestion came from: an interest topic ("places", "economy", a custom one) or "broll". */
  from: string;
  /** Times it's said in the clip. */
  count: number;
  /** Approved library clips already found for this word. */
  have: number;
}

/** Interest topics whose words make good footage searches (not hooks, stories or bare numbers). */
const VISUAL_TOPICS = new Set(['places', 'economy']);

/**
 * Place names search better in English with a hint (Spanish "méxico" on Pixabay returns drones);
 * others go as they are, in English (most names are the same).
 */
const PLACE_QUERIES: Record<string, string> = {
  mexico: 'mexico city', espana: 'spain', 'estados unidos': 'usa', eeuu: 'usa', paraguay: 'asuncion paraguay', uruguay: 'montevideo uruguay',
  argentina: 'buenos aires argentina', peru: 'lima peru', colombia: 'bogota colombia', brasil: 'brazil', panama: 'panama city', 'costa rica': 'costa rica',
  'republica dominicana': 'dominican republic', canada: 'canada city', francia: 'paris france', italia: 'italy', alemania: 'germany', 'reino unido': 'london',
  inglaterra: 'london', irlanda: 'ireland', suiza: 'switzerland', emiratos: 'dubai', japon: 'japan', rusia: 'russia', europa: 'europe', latinoamerica: 'latin america',
  latam: 'latin america', america: 'america', valencia: 'valencia spain', sevilla: 'seville', malaga: 'malaga spain', mallorca: 'mallorca', canarias: 'canary islands',
  cataluna: 'catalonia', andalucia: 'andalusia', 'nueva york': 'new york', 'ciudad de mexico': 'mexico city', asuncion: 'asuncion paraguay', bogota: 'bogota',
  medellin: 'medellin', cancun: 'cancun', lisboa: 'lisbon', paris: 'paris', roma: 'rome', berlin: 'berlin', londres: 'london',
};

/**
 * Search suggestions for a clip, best first: places and other interest-topic words said in it
 * (searched in Spanish), then the B-roll concepts its verbs and nouns trigger (in English).
 */
export function suggestTerms(words: Word[], interests: Interest[] | undefined, broll: Profile['broll'], library: StockClip[] = loadLibrary()): SearchTerm[] {
  const have = (w: string) => library.filter((c) => !c.pending && c.terms?.includes(w)).length;
  const out = new Map<string, SearchTerm>();
  const add = (word: string, query: string, lang: SearchTerm['lang'], from: string) => {
    const k = normalizeWord(word);
    if (!k) return;
    const t = out.get(k);
    if (t) t.count++;
    else out.set(k, { word: k, query, lang, from, count: 1, have: have(k) });
  };
  for (const i of normalizeInterests(interests)) {
    if (i.weight <= 0) continue;
    const builtin = BUILTIN_TOPICS[i.topic];
    if (builtin && !VISUAL_TOPICS.has(i.topic)) continue;
    const keywords = [...(builtin?.keywords ?? []), ...(i.keywords ?? [])];
    for (const h of topicHits(words, { keywords, exact: builtin?.exact })) {
      if (i.topic === 'places') add(h.keyword, PLACE_QUERIES[normalizeWord(h.keyword)] ?? normalizeWord(h.keyword), 'en', i.topic);
      else add(h.keyword, h.keyword, 'es', i.topic);
    }
  }
  for (const h of findTriggers(words, broll.concepts)) add(h.concept, h.concept, 'en', 'broll');
  const rank = (t: SearchTerm) => (t.from === 'places' ? 2 : t.from === 'broll' ? 0 : 1);
  return [...out.values()].sort((a, b) => rank(b) - rank(a) || b.count - a.count || a.word.localeCompare(b.word));
}

export interface SearchResult {
  word: string;
  added: string[];
  /** Downloaded but thrown away (mostly blank inside the 9:16 crop). */
  blank: string[];
  error?: string;
}

/**
 * Search the stock sites for each term and download up to `perTerm` new clips per term as
 * *pending* (kept out of B-roll until approved). Pixabay first (it searches Spanish too), Pexels
 * when Pixabay finds nothing for an English term. Clips that are mostly blank in the 9:16 centre
 * crop are removed and blocked right away.
 */
export async function searchStock(opts: {
  terms: Array<Pick<SearchTerm, 'word' | 'query' | 'lang'>>;
  pixabayKey?: string;
  pexelsKey?: string;
  ffmpeg: string;
  ffprobe: string;
  perTerm?: number;
  dir?: string;
  log?: (m: string) => void;
  onProgress?: (fraction: number) => void;
}): Promise<SearchResult[]> {
  if (!opts.pixabayKey && !opts.pexelsKey) throw new Error('add PIXABAY_API_KEY or PEXELS_API_KEY to .env to search stock');
  const dir = opts.dir ?? STOCK_DIR;
  const perTerm = opts.perTerm ?? 3;
  const results: SearchResult[] = [];
  for (const [i, t] of opts.terms.entries()) {
    const word = normalizeWord(t.word);
    const extra: Partial<StockClip> = { pending: true, terms: [word], tags: [word] };
    const res: SearchResult = { word, added: [], blank: [] };
    try {
      let added: StockClip[] = [];
      if (opts.pixabayKey) {
        added = await fetchPixabay({ apiKey: opts.pixabayKey, topic: 'search', query: t.query, count: perTerm, ffprobe: opts.ffprobe, dir, log: opts.log, lang: t.lang, extra });
      }
      if (!added.length && opts.pexelsKey && t.lang === 'en') {
        added = await fetchPexels({ apiKey: opts.pexelsKey, topic: 'search', query: t.query, count: perTerm, ffprobe: opts.ffprobe, dir, log: opts.log, extra });
      }
      await analyzeStock({ ffmpeg: opts.ffmpeg, dir });
      const lib = new Map(loadLibrary(dir).map((c) => [c.id, c]));
      for (const a of added) {
        const detail = lib.get(a.id)?.detail ?? [];
        const blankShare = detail.filter((d) => d < MIN_DETAIL).length / Math.max(1, detail.length);
        if (blankShare > 0.5) {
          removeStock([a.id], `search "${word}": mostly blank in the 9:16 crop`, dir);
          res.blank.push(a.id);
        } else res.added.push(a.id);
      }
    } catch (err) {
      res.error = (err as Error).message;
    }
    results.push(res);
    opts.onProgress?.((i + 1) / opts.terms.length);
  }
  return results;
}

/** Approve pending clips (they join the B-roll library) or reject them (deleted and blocked). */
export function reviewStock(ids: string[], verdict: 'approve' | 'reject', dir = STOCK_DIR): StockClip[] {
  if (verdict === 'reject') return removeStock(ids, 'rejected in search review', dir);
  const library = loadLibrary(dir);
  const done = library.filter((c) => ids.includes(c.id) && c.pending);
  for (const c of done) delete c.pending;
  if (done.length) saveLibrary(library, dir);
  return done;
}
