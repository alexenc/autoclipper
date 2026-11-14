import path from 'node:path';
import type { Profile } from './config.js';
import { DETAIL_STEP_S, MIN_DETAIL, STOCK_DIR, type StockClip } from './stock.js';
import { normalizeWord, wordsInRange, type Word } from './transcript.js';
import { sha1 } from './util.js';

type BrollConfig = Profile['broll'];

/** One stock cutaway inside a clip (clip-relative seconds). */
export interface BrollInsert {
  start: number;
  end: number;
  /** Topic of the stock clip picked. */
  topic: string;
  /** The verb or noun the clip was picked for, as spoken. */
  word: string;
  /** Whether that word was a verb (verbs lead, nouns follow). */
  kind: 'verb' | 'noun';
  /** Its concept in broll.concepts (e.g. "mortgage" for "hipoteca" or "hipotecar"). */
  concept: string;
  stockId: string;
  /** Path relative to stock/. */
  file: string;
  /** Where to start inside the stock clip. */
  offsetS: number;
  /** The retention cutaway at 2-3 s (broll.hook), not timed to its word. */
  hook?: true;
}

const r2 = (v: number) => Math.round(v * 100) / 100;

/** "houses" -> ["houses", "house"]: plural forms of a tag or spoken word, for matching. */
function forms(w: string): string[] {
  const out = [w];
  if (w.length > 4 && w.endsWith('es')) out.push(w.slice(0, -2));
  if (w.length > 3 && w.endsWith('s')) out.push(w.slice(0, -1));
  return out;
}

// Regular Spanish endings (accents stripped, as normalizeWord does): present, preterite, imperfect,
// gerund, participle, subjunctive, imperfect subjunctive.
const ES_ENDINGS: Record<'ar' | 'er' | 'ir', string[]> = {
  ar: ['o', 'as', 'a', 'amos', 'ais', 'an', 'e', 'aste', 'aron', 'aba', 'abas', 'abamos', 'aban', 'ando', 'ado', 'ada', 'ados', 'adas', 'es', 'emos', 'en', 'ara', 'aras', 'aramos', 'aran'],
  er: ['o', 'es', 'e', 'emos', 'en', 'i', 'iste', 'io', 'ieron', 'ia', 'ias', 'iamos', 'ian', 'iendo', 'ido', 'ida', 'idos', 'idas', 'a', 'as', 'amos', 'an', 'iera', 'ieras', 'ieramos', 'ieran'],
  ir: ['o', 'es', 'e', 'imos', 'en', 'i', 'iste', 'io', 'ieron', 'ia', 'ias', 'iamos', 'ian', 'iendo', 'ido', 'ida', 'idos', 'idas', 'a', 'as', 'amos', 'an', 'iera', 'ieras', 'ieramos', 'ieran'],
};
const ES_FUTURE = ['', 'e', 'as', 'a', 'emos', 'an', 'ia', 'ias', 'iamos', 'ian'];
const CLITICS = ['lo', 'la', 'los', 'las', 'le', 'les', 'se', 'me', 'te', 'nos'];
/** Generated forms that are everyday words, never a verb trigger ("con ganas", "entre", "page"). */
const NOT_VERBS = new Set(['ganas', 'entre', 'page', 'mudo', 'cobra', 'como', 'para', 'sobre']);

/**
 * Forms a verb entry matches, normalized. Spanish infinitives ("invertir", "mudarse") expand to their
 * regular conjugations, future/conditional and infinitive + clitic ("comprarla"); irregular forms
 * are listed in the config as they are. Every entry also gets English -s/-ed/-ing forms.
 */
export function verbForms(entry: string): string[] {
  const raw = normalizeWord(entry);
  const v = /(ar|er|ir)se$/.test(raw) ? raw.slice(0, -2) : raw; // "mudarse" -> "mudar"
  const out = new Set([v]);
  const m = /^(.+)(ar|er|ir)$/.exec(v);
  if (m && !v.includes(' ')) {
    const [, stem, kind] = m as unknown as [string, string, 'ar' | 'er' | 'ir'];
    for (const e of ES_ENDINGS[kind]) out.add(stem + e);
    for (const e of ES_FUTURE) out.add(v + e);
    for (const c of CLITICS) out.add(v + c);
  }
  // English: save -> saves/saved/saving, buy -> buys/buying, win -> wins/winning.
  const base = v.endsWith('e') ? v.slice(0, -1) : v;
  out.add(`${v}s`).add(`${base}ed`).add(`${base}ing`);
  if (/^[^aeiou]*[aeiou][^aeiouwy]$/.test(v)) out.add(`${v}${v.at(-1)}ing`).add(`${v}${v.at(-1)}ed`);
  if (/[^aeiou]y$/.test(v)) out.add(`${v.slice(0, -1)}ies`).add(`${v.slice(0, -1)}ied`);
  return [...out].filter((f) => !NOT_VERBS.has(f));
}

/** Words right before a form that make it a verb, not a noun: "yo ahorro", "te pago", "se casa". */
const VERB_CUES = new Set(['yo', 'te', 'me', 'se', 'nos', 'os', 'le', 'les', 'lo', 'i', 'we', 'you', 'they', 'to']);

interface TriggerHit {
  /** Clip-relative time of the word. */
  t: number;
  word: string;
  concept: string;
  kind: 'verb' | 'noun';
}

/**
 * Verbs and nouns in the clip that broll.concepts knows (multi-word nouns like "real estate" first).
 * A form that is both ("ahorro", "pago") counts as a verb after a subject/object pronoun
 * ("yo ahorro", "te pago") and as a noun otherwise; adjectives never trigger.
 */
export function findTriggers(words: Word[], concepts: BrollConfig['concepts'], offset = 0): TriggerHit[] {
  const nounLex = new Map<string, string>();
  const verbLex = new Map<string, string>();
  let maxParts = 1;
  for (const [concept, c] of Object.entries(concepts)) {
    for (const raw of c.nouns) {
      const k = normalizeWord(raw);
      if (!k) continue;
      if (!nounLex.has(k)) nounLex.set(k, concept);
      maxParts = Math.max(maxParts, k.split(' ').length);
    }
    for (const raw of c.verbs) for (const f of verbForms(raw)) if (f && !verbLex.has(f)) verbLex.set(f, concept);
  }
  const norm = words.map((w) => normalizeWord(w.w));
  const hits: TriggerHit[] = [];
  const hit = (i: number, n: number, concept: string, kind: TriggerHit['kind']) =>
    hits.push({ t: words[i]!.start - offset, word: words.slice(i, i + n).map((w) => w.w).join(' '), concept, kind });
  for (let i = 0; i < norm.length; i++) {
    let matched = false;
    for (let n = Math.min(maxParts, norm.length - i); n >= 2; n--) {
      const concept = nounLex.get(norm.slice(i, i + n).join(' '));
      if (!concept) continue;
      hit(i, n, concept, 'noun');
      i += n - 1;
      matched = true;
      break;
    }
    if (matched) continue;
    const w = norm[i]!;
    const cued = i > 0 && VERB_CUES.has(norm[i - 1]!);
    if (cued && verbLex.has(w)) hit(i, 1, verbLex.get(w)!, 'verb');
    else if (!cued && nounLex.has(w)) hit(i, 1, nounLex.get(w)!, 'noun');
    else if (verbLex.has(w)) hit(i, 1, verbLex.get(w)!, 'verb');
  }
  return hits;
}

/** Concepts a stock clip shows, from its tags and search query mapped through broll.concepts. */
export function stockConcepts(clip: StockClip, concepts: BrollConfig['concepts']): Set<string> {
  const tags = [...(clip.tags ?? []), ...clip.query.split(/[,\s]+/)].map(normalizeWord).filter(Boolean);
  const tagForms = new Set(tags.flatMap(forms));
  const out = new Set<string>();
  for (const [concept, c] of Object.entries(concepts)) {
    const words = [...c.nouns, ...c.verbs.filter((v) => !/(ar|er|ir)(se)?$/.test(normalizeWord(v)))];
    if (tagForms.has(normalizeWord(concept)) || words.some((w) => forms(normalizeWord(w)).some((f) => tagForms.has(f)))) out.add(concept);
  }
  return out;
}

/**
 * How well a stock clip fits a concept: in the concept's topic (2) and tagged with it (+1.5).
 * Stock tags are noisy (a stressed-office clip tagged "success"), so the topic leads and tags
 * refine the pick within it; a clip of another topic counts only through its tags (1.5).
 */
function fit(concept: string, lex: BrollConfig['concepts'], clip: StockClip, concepts: Map<string, Set<string>>): number {
  // A word a clip was searched for ("=paraguay") fits only the clips found for exactly that word.
  if (concept.startsWith('=')) return clip.terms?.includes(concept.slice(1)) ? 3.5 : 0;
  return (clip.topic === lex[concept]?.topic ? 2 : 0) + (concepts.get(clip.id)!.has(concept) ? 1.5 : 0);
}

/** Searched clips' words as concepts of their own ("=paraguay": noun "paraguay"), next to broll.concepts. */
export function withSearchedTerms(concepts: BrollConfig['concepts'], stock: StockClip[]): BrollConfig['concepts'] {
  // Searched words first: a word that is also a concept noun ("hipoteca") triggers its own footage.
  const out: BrollConfig['concepts'] = {};
  for (const s of stock) for (const t of s.terms ?? []) out[`=${t}`] ??= { nouns: [t], verbs: [], topic: s.topic };
  return { ...out, ...concepts };
}

/** Specific words someone searched footage for beat generic concepts. */
const SEARCHED_BONUS = 1;

/**
 * Pick cutaway moments for a clip from the verbs and nouns spoken in it. Each is rated by how well the
 * stock library can show it (same topic and tagged > same topic > tagged only), how often the clip repeats
 * its concept, and verbs get broll.verb_bonus on top (verbs first, then nouns);
 * windows go to the best-rated words first, outside the opening hook and the last second, at least
 * min_gap_s apart, at most max_inserts; plus the retention hook at 2-3 s (broll.hook), which keeps
 * the next cutaway at least min_gap_s / 2 away. Within each window the most relevant word spoken while it
 * is on screen picks the stock clip (best fit, unused ones first, deterministic per clip) and a
 * start offset inside it where the 9:16 crop is never near-blank (cleanStarts).
 */
export function planBroll(clip: { id: string; start: number; end: number }, words: Word[], cfg: BrollConfig, stock: StockClip[]): BrollInsert[] {
  if (!stock.length) return [];
  const len = clip.end - clip.start;
  const lex = withSearchedTerms(cfg.concepts, stock);
  const concepts = new Map(stock.map((s) => [s.id, stockConcepts(s, lex)]));
  const bestFit = new Map<string, number>();
  for (const concept of Object.keys(lex)) bestFit.set(concept, Math.max(...stock.map((s) => fit(concept, lex, s, concepts))));

  const hits = findTriggers(wordsInRange(words, clip.start, clip.end), lex, clip.start).filter((h) => bestFit.get(h.concept)! > 0);
  const mentions = new Map<string, number>();
  for (const h of hits) mentions.set(h.concept, (mentions.get(h.concept) ?? 0) + 1);
  const relevance = (h: TriggerHit) =>
    bestFit.get(h.concept)! + 0.3 * Math.min(3, mentions.get(h.concept)! - 1) + (h.word.includes(' ') ? 0.2 : 0) + (h.kind === 'verb' ? cfg.verb_bonus : 0) + (h.concept.startsWith('=') ? SEARCHED_BONUS : 0);

  const byRelevance = (list: TriggerHit[]) => [...list].sort((a, b) => relevance(b) - relevance(a) || a.t - b.t);

  // Retention hook: a fixed cutaway right after the opening line, when the clip has any word to show.
  const windows: Array<{ start: number; end: number; hook?: TriggerHit }> = [];
  const { hook } = cfg;
  if (hook.enabled && hook.end_s > hook.start_s && len >= hook.end_s + 1 && hits.length) {
    const inWindow = hits.filter((h) => h.t >= hook.start_s - 0.3 && h.t < hook.end_s);
    const early = hits.filter((h) => h.t < hook.end_s + 6);
    windows.push({ start: hook.start_s, end: hook.end_s, hook: byRelevance(inWindow.length ? inWindow : early.length ? early : hits)[0]! });
  }
  const regular = () => windows.filter((w) => !w.hook).length;

  // Word-timed windows: best-rated words first (earlier wins a tie).
  for (const h of byRelevance(hits)) {
    if (regular() >= cfg.max_inserts) break;
    const start = Math.max(0, h.t - 0.15);
    const end = start + cfg.duration_s;
    if (start < cfg.skip_start_s || end > len - 1 || windows.some((w) => (w.hook ? start < w.end + cfg.min_gap_s / 2 : Math.abs(w.start - start) < cfg.min_gap_s))) continue;
    windows.push({ start, end });
  }
  windows.sort((a, b) => a.start - b.start);

  const inserts: BrollInsert[] = [];
  const used = new Set<string>();
  for (const win of windows) {
    // The most relevant word spoken while this cutaway is on screen (the hook brought its own).
    const trigger = win.hook ?? byRelevance(hits.filter((h) => h.t >= win.start && h.t < win.end))[0]!;
    const hash = parseInt(sha1(`${clip.id}:${inserts.length}:${trigger.concept}`).slice(0, 8), 16);
    const dur = win.end - win.start;
    // Only clips that fit and have a stretch with real content inside the 9:16 crop (never a blank
    // cutaway); any unused one beats repeating one already shown in this clip.
    const pool = stock.filter((s) => fit(trigger.concept, lex, s, concepts) > 0 && cleanStarts(s, dur).length > 0);
    if (!pool.length) continue;
    const rank = (s: StockClip) => fit(trigger.concept, lex, s, concepts) - (used.has(s.id) ? 4 : 0);
    const top = Math.max(...pool.map(rank));
    const choices = pool.filter((s) => rank(s) === top);
    const pick = choices[hash % choices.length]!;
    used.add(pick.id);
    const starts = cleanStarts(pick, dur);
    inserts.push({
      start: r2(win.start),
      end: r2(win.end),
      topic: pick.topic,
      word: trigger.word,
      kind: trigger.kind,
      concept: trigger.concept,
      stockId: pick.id,
      file: pick.file,
      offsetS: starts[(hash >>> 8) % starts.length]!,
      ...(win.hook ? { hook: true as const } : {}),
    });
  }
  return inserts;
}

/**
 * Offsets (every DETAIL_STEP_S) where a `dur`-second cutaway from this stock clip stays inside the
 * file and shows real content in the 9:16 crop the whole time (every detail sample >= MIN_DETAIL).
 * Clips not analysed yet allow any offset.
 */
export function cleanStarts(clip: StockClip, dur: number): number[] {
  const out: number[] = [];
  const last = clip.durationS - dur - 0.2;
  for (let s = 0; s <= last + 1e-9; s += DETAIL_STEP_S) {
    if (clip.detail) {
      const from = Math.round(s / DETAIL_STEP_S);
      const to = Math.ceil((s + dur) / DETAIL_STEP_S);
      if (to >= clip.detail.length) break;
      let ok = true;
      for (let i = from; i <= to && ok; i++) ok = clip.detail[i]! >= MIN_DETAIL;
      if (!ok) continue;
    }
    out.push(r2(s));
  }
  return out;
}

export function stockPath(file: string): string {
  return path.join(STOCK_DIR, file);
}

/**
 * Overlay full-frame cutaways on a graph that ends in [v]. Stock inputs start at `firstInput`
 * (one per insert, already trimmed with -ss/-t); each is fitted to 1080x1920, shifted to its
 * start time and shown only inside its window.
 */
export function withBroll(graph: string, inserts: BrollInsert[], firstInput: number, outW: number, outH: number, box?: { x: number; y: number; w: number; h: number }): string {
  if (!inserts.length) return graph;
  if (!/\[v\]$/.test(graph)) throw new Error('withBroll: filtergraph must end with [v]');
  // Full frame, or (card layout) just the video box so the banner and brand stay on screen.
  const { x, y, w, h } = box ?? { x: 0, y: 0, w: outW, h: outH };
  const parts = [graph.replace(/\[v\]$/, '[vb0]')];
  let cur = 'vb0';
  inserts.forEach((b, i) => {
    parts.push(
      `[${firstInput + i}:v]fps=30,scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,format=yuv420p,setpts=PTS-STARTPTS+${b.start}/TB[bs${i}]`,
    );
    const out = i === inserts.length - 1 ? 'v' : `vb${i + 1}`;
    parts.push(`[${cur}][bs${i}]overlay=${x}:${y}:eof_action=pass:enable='between(t,${b.start},${b.end})'[${out}]`);
    cur = out;
  });
  return parts.join(';');
}
