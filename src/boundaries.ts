import type { IllustrationChoice, IntroAnimPreset, IntroStyle, IntroTransition, Profile } from './config.js';
import { DETECTOR_LABELS } from './detectors/index.js';
import type { Candidate } from './fusion.js';
import type { FramingOverride } from './reframe/base.js';
import { endsSentence, normalizeWord, type Unit } from './transcript.js';
import { formatDuration } from './util.js';

export type ClipStatus = 'pending' | 'approved' | 'rejected';

export interface Clip {
  /** Stable across re-cuts as long as the peak second doesn't move: c<peak second>. */
  id: string;
  start: number;
  end: number;
  peak: number;
  score: number;
  reasons: string[];
  contributions: Record<string, number>;
  title: string;
  status: ClipStatus;
  /** Set when a human changed start/end/title in the review UI. */
  edited?: boolean;
  /** Per-clip reframe strategy override (review UI). */
  reframe?: string;
  /** Per-clip captions on/off override (review UI). */
  captions?: boolean;
  /** Per-clip background music override: a file from music/tracks.json, "auto" or "none". */
  music?: string;
  /** Per-clip music level in dB on top of the profile and project level (review UI slider). */
  musicLevel?: number;
  /** Human framing overrides for face_track (review UI person/range selector). */
  framing?: FramingOverride[];
  /** Per-clip stock B-roll switch (review UI); undefined = profile default. */
  broll?: boolean;
  /** Per-clip B-roll density: how many noun-timed cutaways at most (overrides broll.max_inserts). */
  brollDensity?: number;
  /** Per-clip switch for the 2-3 s retention cutaway (overrides broll.hook.enabled). */
  brollHook?: boolean;
  /** Top banner text in the card layout (overrides the project template); [brackets] are highlighted. */
  banner?: string;
  /** Full-frame layouts: a boxed headline on top for the whole clip, so a muted scroller sees why to stay; [brackets] are highlighted. */
  headline?: string;
  /** Split layout: the stock image picked for the bottom half (stock/images id). */
  splitImage?: string;
  /** Split layout: a looping motion graphic for the bottom half (motion/<id>), or 'none' for the image. */
  splitMotion?: string;
  /** Mascot overlays for this clip (review UI); unset keys follow the profile's `overlays`. */
  overlays?: ClipOverlays;
  /** Mascot intro before the clip (review UI); unset keys follow the profile's `mascot_intro`. */
  mascotIntro?: ClipIntro;
  /** Animated intro over the first 1-4 s (Animations studio / clip panel); unset keys follow the profile's `intro_anim`. */
  introAnim?: ClipIntroAnim;
}

/** Per-clip animated intro: a preset (or 'none') and a fixed length in seconds (default: the first sentence end). */
export interface ClipIntroAnim {
  preset?: 'none' | IntroAnimPreset;
  duration?: number;
}

/** Per-clip mascot intro: on/off, its own topic text (default: the clip's hook/banner) and hand-over (default: the profile's). */
export interface ClipIntro {
  enabled?: boolean;
  text?: string;
  transition?: IntroTransition;
  /** sticker | narrated (default: the profile's `mascot_intro.style`). */
  style?: IntroStyle;
  /** Narrated intro: what the mascot says after the hook, one line per line break (max 2; default: a draft from the transcript). */
  context?: string;
  /** Narrated intro: true = no context lines at all (the hook alone); `context` is kept so switching back on restores it. */
  contextOff?: boolean;
  /** Narrated intro: its illustration (auto, none or a kind; default: the profile's `mascot_intro.narrated.illustration`). */
  illustration?: IllustrationChoice;
}

/** Per-clip mascot overlay choices: a variation name, 'rotate' or 'none' per moment, and its own texts. */
export interface ClipOverlays {
  enabled?: boolean;
  intro?: string;
  mid?: string;
  outro?: string;
  /** Speech bubble at second 0 (default: the clip's banner/hook). */
  hookText?: string;
  midText?: string;
  ctaText?: string;
}

type BoundaryConfig = Profile['boundaries'];

const isHuman = (c: Clip) =>
  Boolean(c.edited) ||
  c.status !== 'pending' ||
  c.reframe !== undefined ||
  c.captions !== undefined ||
  c.music !== undefined ||
  c.musicLevel !== undefined ||
  c.broll !== undefined ||
  c.brollDensity !== undefined ||
  c.brollHook !== undefined ||
  c.banner !== undefined ||
  c.splitImage !== undefined ||
  c.splitMotion !== undefined ||
  c.overlays !== undefined ||
  c.mascotIntro !== undefined ||
  c.introAnim !== undefined ||
  Boolean(c.framing?.length);

/**
 * Re-cutting must not throw away review work. For each previous clip a human touched:
 *  - same id in the new cut: keep the human version, refresh score/reasons/contributions;
 *  - gone from the new cut: keep it if approved or edited (new clips overlapping it are dropped);
 *    a rejected clip that no longer comes up is simply forgotten.
 */
export function mergeHumanEdits(fresh: Clip[], previous: Clip[]): Clip[] {
  const human = new Map(previous.filter(isHuman).map((c) => [c.id, c]));
  const merged = fresh.map((c) => {
    const h = human.get(c.id);
    if (!h) return c;
    human.delete(c.id);
    return { ...h, score: c.score, reasons: c.reasons, contributions: c.contributions, peak: c.peak };
  });
  const kept = [...human.values()].filter((c) => c.status === 'approved' || c.edited);
  const overlapsKept = (c: Clip) => !isHuman(c) && kept.some((k) => c.start < k.end && c.end > k.start);
  return [...merged.filter((c) => !overlapsKept(c)), ...kept];
}

const SNAP_WINDOW_S = 3;

function nearest(cuts: number[], t: number, within: number): number | null {
  let best: number | null = null;
  for (const c of cuts) {
    if (Math.abs(c - t) <= within && (best === null || Math.abs(c - t) < Math.abs(best - t))) best = c;
  }
  return best;
}

/** Enforce min/max length around the peak, keeping the pre/post ratio, and clamp to [0, duration]. */
function fitLength(start: number, end: number, peak: number, cfg: BoundaryConfig, durationS: number): [number, number] {
  let s = start;
  let e = end;
  const len = e - s;
  const preShare = cfg.pre_s + cfg.post_s > 0 ? cfg.pre_s / (cfg.pre_s + cfg.post_s) : 0.5;
  if (len > cfg.max_len_s) {
    s = peak - cfg.max_len_s * preShare;
    e = s + cfg.max_len_s;
  } else if (len < cfg.min_len_s) {
    const extra = cfg.min_len_s - len;
    s -= extra * preShare;
    e += extra * (1 - preShare);
  }
  if (s < 0) {
    e = Math.min(durationS, e - s);
    s = 0;
  }
  if (e > durationS) {
    s = Math.max(0, s - (e - durationS));
    e = durationS;
  }
  return [round(s), round(e)];
}

const round = (v: number) => Math.round(v * 100) / 100;

function reasonsFor(c: Candidate): string[] {
  return Object.entries(c.raw)
    .filter(([, v]) => v > 0)
    .sort((a, b) => (c.contributions[b[0]] ?? 0) - (c.contributions[a[0]] ?? 0))
    .map(([k, v]) => `${DETECTOR_LABELS[k] ?? k} ${v.toFixed(2)}`);
}

/** Words that continue the previous thought: a clip shouldn't start on them. */
const CONNECTORS = new Set(
  'y e o u pero porque entonces que pues ademas osea sino aunque asi tambien and but so because or then which that also'.split(' '),
);

const startsWithConnector = (u: Unit) => CONNECTORS.has(normalizeWord(u.words[0]?.w ?? '').split(' ')[0] ?? '');

/**
 * Pick [start, end] on unit (sentence/pause) boundaries around `peak`. Every start/end pair
 * within [min_len_s, max_len_s] that contains the peak is scored:
 *   + pause before the start and after the end (natural cut points, capped at 1.5 s each)
 *   + the clip ends on sentence punctuation; + it opens on a question (a natural hook)
 *   - it opens on a connector ("y", "pero", "porque"...) that depends on what came before
 *   - distance from target_len_s
 * Returns null when no unit-aligned pair fits (e.g. one very long unbroken sentence).
 */
export function contextBoundaries(
  peak: number,
  units: Unit[],
  cfg: BoundaryConfig,
  durationS: number,
  sceneCuts: number[] = [],
): { start: number; end: number; firstUnit: number } | null {
  /** A camera cut close to a boundary makes the cut look intentional (only with snap_to_scene_cut). */
  const nearCut = (t: number) => cfg.snap_to_scene_cut && sceneCuts.some((c) => Math.abs(c - t) <= 0.6);
  const target = cfg.target_len_s ?? (cfg.min_len_s + cfg.max_len_s) / 2;
  const gapBefore = (i: number) => Math.min(1, i > 0 ? units[i]!.start - units[i - 1]!.end : 1);
  const gapAfter = (j: number) => Math.min(1, j < units.length - 1 ? units[j + 1]!.start - units[j]!.end : 1);
  const capitalised = (u: Unit) => /^[¿¡"«(]*\p{Lu}/u.test(u.words[0]?.w ?? '');
  /** A real sentence start: capitalised and right after sentence punctuation (or the very first unit). */
  const sentenceStart = (i: number) => capitalised(units[i]!) && (i === 0 || endsSentence(units[i - 1]!.text));
  /** Whisper often capitalises a new sentence but drops the full stop before it: capital after a pause. */
  const softStart = (i: number) => capitalised(units[i]!) && gapBefore(i) >= 0.3;
  const startScore = (i: number) => (sentenceStart(i) ? 2 : softStart(i) ? 1.2 : capitalised(units[i]!) ? 0.3 : -1);
  const endScore = (j: number) => (endsSentence(units[j]!.text) ? 1.2 : j + 1 < units.length && softStart(j + 1) ? 0.6 : -0.6);

  let best: { start: number; end: number; firstUnit: number; lastUnit: number; score: number } | null = null;
  for (let i = 0; i < units.length; i++) {
    const ui = units[i]!;
    if (ui.start > peak) break;
    if (ui.start < peak - cfg.max_len_s) continue;
    for (let j = i; j < units.length; j++) {
      const uj = units[j]!;
      const len = uj.end - ui.start;
      if (len > cfg.max_len_s) break;
      if (len < cfg.min_len_s || uj.end < peak) continue;
      // Sentence structure dominates; pauses only break ties between equally clean cuts.
      let score = 0.5 * (gapBefore(i) + gapAfter(j)) - 0.03 * Math.abs(len - target);
      score += startScore(i) + endScore(j);
      if (nearCut(ui.start)) score += 0.3;
      if (nearCut(uj.end)) score += 0.3;
      if (/\?["'»)]*$/.test(ui.text.trim())) score += 0.5;
      if (startsWithConnector(ui)) score -= 1;
      if (!best || score > best.score) best = { start: ui.start, end: uj.end, firstUnit: i, lastUnit: j, score };
    }
  }
  if (!best) return null;
  // Small pads so the first syllable isn't clipped and the last word can ring out,
  // without spilling into the neighbouring units.
  const prevEnd = best.firstUnit > 0 ? units[best.firstUnit - 1]!.end : 0;
  const nextStart = units[best.lastUnit + 1]?.start ?? durationS;
  const start = Math.max(0, prevEnd, best.start - 0.25);
  // Never pad into the next unit's first word (sentence splits often have no pause).
  const end = Math.min(durationS, Math.max(best.end, Math.min(best.end + 0.4, nextStart - 0.05)), start + cfg.max_len_s);
  return { start: round(start), end: round(end), firstUnit: best.firstUnit };
}

/**
 * Transcript mode: context-aware boundaries per candidate (best first). A candidate whose clip
 * overlaps an accepted one is dropped rather than merged, since merging would break the
 * sentence alignment; the extra candidates from fusion backfill the top N.
 */
export function cutClipsByContext(candidates: Candidate[], cfg: BoundaryConfig, durationS: number, units: Unit[], sceneCuts: number[] = []): Clip[] {
  const accepted: Clip[] = [];
  for (const c of [...candidates].sort((a, b) => b.score - a.score)) {
    if (accepted.length >= cfg.top_n) break;
    const b = contextBoundaries(c.t, units, cfg, durationS, sceneCuts);
    const [start, end] = b ? [b.start, b.end] : fitLength(c.t - cfg.pre_s, c.t + cfg.post_s, c.t, cfg, durationS);
    if (accepted.some((a) => start < a.end && end > a.start)) continue;
    const firstText = b ? units[b.firstUnit]!.text : '';
    accepted.push({
      id: `c${String(Math.round(c.t)).padStart(5, '0')}`,
      start,
      end,
      peak: c.t,
      score: Math.round(c.score * 1000) / 1000,
      reasons: reasonsFor(c),
      contributions: c.contributions,
      title: firstText ? truncateTitle(firstText) : `Clip @ ${formatDuration(c.t)}`,
      status: 'pending',
    });
  }
  return accepted;
}

export function truncateTitle(text: string, max = 60): string {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length <= max ? t : `${t.slice(0, t.lastIndexOf(' ', max - 1) > 20 ? t.lastIndexOf(' ', max - 1) : max - 1)}…`;
}

/**
 * Candidates -> clips: [peak - pre_s, peak + post_s], snapped to scene cuts within ±3 s
 * (when available), merged when they overlap, length-limited, top N by score.
 */
export function cutClips(candidates: Candidate[], cfg: BoundaryConfig, durationS: number, sceneCuts: number[] = []): Clip[] {
  type Interval = { start: number; end: number; best: Candidate; reasons: Set<string> };
  const intervals: Interval[] = candidates.map((c) => {
    let start = c.t - cfg.pre_s;
    let end = c.t + cfg.post_s;
    if (cfg.snap_to_scene_cut && sceneCuts.length) {
      start = nearest(sceneCuts, start, SNAP_WINDOW_S) ?? start;
      end = nearest(sceneCuts, end, SNAP_WINDOW_S) ?? end;
    }
    [start, end] = fitLength(start, end, c.t, cfg, durationS);
    return { start, end, best: c, reasons: new Set(reasonsFor(c)) };
  });

  intervals.sort((a, b) => a.start - b.start);
  const merged: Interval[] = [];
  for (const iv of intervals) {
    const last = merged[merged.length - 1];
    if (last && iv.start < last.end) {
      last.end = Math.max(last.end, iv.end);
      if (iv.best.score > last.best.score) last.best = iv.best;
      iv.reasons.forEach((r) => last.reasons.add(r));
      [last.start, last.end] = fitLength(last.start, last.end, last.best.t, cfg, durationS);
    } else {
      merged.push(iv);
    }
  }

  return merged
    .sort((a, b) => b.best.score - a.best.score)
    .slice(0, cfg.top_n)
    .map((iv) => ({
      id: `c${String(Math.round(iv.best.t)).padStart(5, '0')}`,
      start: iv.start,
      end: iv.end,
      peak: iv.best.t,
      score: Math.round(iv.best.score * 1000) / 1000,
      reasons: [...iv.reasons],
      contributions: iv.best.contributions,
      title: `Clip @ ${formatDuration(iv.best.t)}`,
      status: 'pending' as const,
    }));
}
