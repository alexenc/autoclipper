import type { Profile } from './config.js';
import { pickHighlights, scoreWords } from './highlight.js';
import { OUT_H, OUT_W } from './reframe/base.js';
import type { Word } from './transcript.js';

type CaptionConfig = Profile['captions'];

/** Break before a word when the line is full, after sentence/clause punctuation, or at a pause. */
const LINE_BREAK_AFTER = /[.,;:?!…]["'»)]*$/;
const PAUSE_S = 0.45;
const MAX_LINE_CHARS = 22;

/** Group consecutive words (indexes into `words`) into short caption lines. */
export function groupLines(words: Word[], maxWords: number): number[][] {
  const lines: number[][] = [];
  let cur: number[] = [];
  let chars = 0;
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    if (cur.length && (cur.length >= maxWords || chars + w.w.length + 1 > MAX_LINE_CHARS)) {
      lines.push(cur);
      cur = [];
      chars = 0;
    }
    cur.push(i);
    chars += w.w.length + 1;
    const next = words[i + 1];
    if (LINE_BREAK_AFTER.test(w.w) || (next && next.start - w.end >= PAUSE_S)) {
      lines.push(cur);
      cur = [];
      chars = 0;
    }
  }
  if (cur.length) lines.push(cur);
  return lines;
}

/** #RRGGBB -> ASS &H00BBGGRR& */
export function assColor(hex: string): string {
  const h = hex.replace('#', '');
  return `&H00${h.slice(4, 6)}${h.slice(2, 4)}${h.slice(0, 2)}&`.toUpperCase();
}

function assTime(s: number): string {
  const t = Math.max(0, s);
  const h = Math.floor(t / 3600);
  const m = Math.floor((t % 3600) / 60);
  const sec = t % 60;
  return `${h}:${String(m).padStart(2, '0')}:${sec.toFixed(2).padStart(5, '0')}`;
}

/** Escape text for an ASS Dialogue line. */
function assText(s: string): string {
  return s.replace(/\\/g, '\\\\').replace(/[{}]/g, '').replace(/\n/g, ' ');
}

export interface CaptionInput {
  /** Words overlapping the clip, absolute times in the source. */
  words: Word[];
  clipStart: number;
  clipEnd: number;
  freq: Map<string, number>;
  totalWords: number;
  keywords: string[];
  /** Per-word loudness in dBFS, same order as `words` (optional). */
  loudnessDb?: number[];
  /**
   * Clip-relative windows (e.g. stock cutaways) where captions move to the centre and grow by
   * `scale`, so they stay readable over full-frame B-roll.
   */
  emphasis?: { windows: Array<[number, number]>; scale: number };
}

export interface CaptionResult {
  ass: string;
  lines: number;
  highlighted: string[];
}

/**
 * Build an .ass subtitle file for one clip: white bold words, 2-3 per line, lower-middle of the
 * 1080x1920 frame. Important words are always in `highlight_color`; the word being spoken
 * pops slightly larger. One Dialogue event per spoken word keeps the pop in sync.
 */
export function buildAss(input: CaptionInput, cfg: CaptionConfig): CaptionResult {
  const words = input.words
    .filter((w) => w.end > input.clipStart && w.start < input.clipEnd)
    .map((w) => ({ ...w, start: Math.max(0, w.start - input.clipStart), end: Math.min(input.clipEnd, w.end) - input.clipStart }));
  const clipLen = input.clipEnd - input.clipStart;
  const lines = groupLines(words, cfg.max_words_per_line);
  const loud = input.loudnessDb
    ? input.words.map((w, i) => ({ w, db: input.loudnessDb![i]! })).filter(({ w }) => w.end > input.clipStart && w.start < input.clipEnd).map((x) => x.db)
    : undefined;
  const scores = scoreWords(words, input.freq, input.totalWords, input.keywords, loud);
  const hi = pickHighlights(lines, scores, cfg.highlight_ratio);

  const white = '&H00FFFFFF&';
  const color = assColor(cfg.highlight_color);
  const fmt = (i: number, current: boolean) => {
    const raw = cfg.uppercase ? words[i]!.w.toUpperCase() : words[i]!.w;
    const txt = assText(raw);
    const c = hi.has(i) ? `{\\c${color}}${txt}{\\c${white}}` : txt;
    return current ? `{\\fscx112\\fscy112}${c}{\\fscx100\\fscy100}` : c;
  };

  const events: string[] = [];
  lines.forEach((idxs, li) => {
    const first = words[idxs[0]!]!;
    const last = words[idxs[idxs.length - 1]!]!;
    const nextLine = lines[li + 1];
    const nextStart = nextLine ? words[nextLine[0]!]!.start : clipLen;
    // Hold the line until the next one starts if the gap is short, so captions don't flicker.
    const lineEnd = Math.min(clipLen, nextStart - last.end < 0.6 ? nextStart : last.end + 0.25);
    idxs.forEach((wi, k) => {
      const from = k === 0 ? first.start : words[wi]!.start;
      const to = k === idxs.length - 1 ? lineEnd : words[idxs[k + 1]!]!.start;
      if (to - from < 0.01) return;
      let text = idxs.map((j) => fmt(j, j === wi)).join(' ');
      const big = input.emphasis?.windows.some(([a, b]) => from >= a - 0.01 && from < b);
      if (big) text = `{\\an5\\fs${Math.round(cfg.font_size * input.emphasis!.scale)}\\bord8}${text}`;
      events.push(`Dialogue: 0,${assTime(from)},${assTime(to)},Default,,0,0,0,,${text}`);
    });
  });

  const ass = [
    '[Script Info]',
    'ScriptType: v4.00+',
    `PlayResX: ${OUT_W}`,
    `PlayResY: ${OUT_H}`,
    'WrapStyle: 2',
    'ScaledBorderAndShadow: yes',
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: Default,${cfg.font},${cfg.font_size},${white},${white},&H00000000&,&H80000000&,-1,0,0,0,100,100,0,0,1,6,2,2,70,70,${cfg.margin_v},1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
    ...events,
    '',
  ].join('\n');
  return { ass, lines: lines.length, highlighted: [...hi].map((i) => words[i]!.w) };
}
