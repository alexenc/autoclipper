import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, GlobalFonts, type Canvas, type SKRSContext2D } from '@napi-rs/canvas';
import type { IntroAnimPreset, Profile } from './config.js';
import { BUILTIN_TOPICS } from './interests.js';
import { CARD_STYLES, SPLIT, splitBannerBox, STRONG } from './layout.js';
import { encodeAlphaMov, OVERLAY_SAFE, sparkle, type Box } from './overlays.js';
import type { ProjectSettings } from './projects.js';
import { OUT_H, OUT_W, type ReframePlan } from './reframe/base.js';
import { normalizeWord, splitUnits, type Word } from './transcript.js';
import { sha1, stableStringify } from './util.js';

/**
 * Clip intro presets (Animations studio / clip panel): an alpha layer over the clip's first 1-4 s,
 * on top of the speaker who is already talking from frame 0. No title card, no fade-in, no delay.
 *
 *   retencion  "Intro retención": the first spoken line as kinetic typography. Each chunk of the
 *              line slams in big as it is said (already moving and readable on frame 0, which is the
 *              thumbnail), numbers and money on an accent block, places with a map pin, key words in
 *              the accent colour; earlier chunks shrink and stack above. A punch-in on the video at
 *              frame 0 and on every stressed word. The project's mandatory items (mentions, YouTube
 *              channel) sit in small chips under the words: legible but secondary.
 *
 * Everything stays in the band the layout leaves free (below the video and its brand line in the
 * card and split layouts, the lower part in full-frame ones), inside the platform safe zone
 * (OVERLAY_SAFE: clear of the button rail and the caption/description area), so it never covers
 * the face. The intro ends at the first sentence end (1-4 s); the normal captions start exactly
 * there (captions drop the words before it), so there are never two captions at once.
 */

export const INTRO_ANIM_VERSION = 1;

export const INTRO_ANIM_LABELS: Record<IntroAnimPreset, { label: string; hint: string }> = {
  retencion: {
    label: 'Intro retención',
    hint: 'First spoken line as big kinetic text (numbers, money, places stressed) + punch-in zoom + the project mentions and YouTube channel, 1-4 s over the speaker',
  },
};

export type IntroAnimConfig = Profile['intro_anim'];
export type WordKind = 'money' | 'number' | 'place' | 'key' | 'plain';

/** One chunk of the line on screen: 1-3 plain words, or a single stressed word/phrase. */
export interface IntroBeat {
  text: string;
  kind: WordKind;
  /** Clip-relative seconds; the first beat starts at 0 (on screen from frame 0). */
  start: number;
  end: number;
}

export interface IntroItem {
  kind: 'mention' | 'youtube' | 'brand';
  text: string;
}

export interface IntroAnimSpec {
  preset: IntroAnimPreset;
  /** Seconds from the clip start; captions start here. */
  duration: number;
  /** The words of the intro as spoken (plain text), for the review UI. */
  line: string;
  beats: IntroBeat[];
  items: IntroItem[];
  /** Where the kinetic words live (1080x1920 pixels). */
  zone: Box;
  /** Top of the chip row (mentions, channel). */
  itemsY: number;
  /** Highlight colour (the project's banner colour). */
  accent: string;
  /** Punch-in on the video under the layer, around (cx, cy); null = none. */
  zoom: { peak: number; cx: number; cy: number; bumps: number[] } | null;
}

// ---------------------------------------------------------------- planning (pure)

const r2 = (v: number) => Math.round(v * 100) / 100;
const floor20 = (v: number) => Math.floor(v * 20 + 1e-6) / 20;

/**
 * Where the intro ends (clip-relative seconds): a fixed `duration_s`, else the end of the first
 * sentence (or pause) that ends between min_s and max_s, held until just before the next word
 * (at most 0.3 s); else after the last word that ends by max_s. Never longer than the clip minus 1 s.
 */
export function introWindow(words: Array<Pick<Word, 'w' | 'start' | 'end'>>, clipLen: number, o: { min_s: number; max_s: number; duration_s: number | null }): number {
  const lo = Math.min(o.min_s, o.max_s);
  const hi = Math.max(lo, Math.min(o.max_s, clipLen - 1));
  if (o.duration_s !== null) return floor20(Math.min(hi, Math.max(lo, o.duration_s)));
  const ws = words.map((w) => ({ w: w.w, start: w.start, end: w.end, p: 1 }));
  for (const u of splitUnits(ws)) {
    if (u.end > hi) break;
    if (u.end < lo) continue;
    const next = ws.find((w) => w.start >= u.end && !u.words.includes(w));
    const until = next ? Math.max(u.end, Math.min(next.start, u.end + 0.3)) : u.end + 0.3;
    return Math.max(lo, floor20(Math.min(hi, until)));
  }
  const last = ws.filter((w) => w.end <= hi).pop();
  return floor20(last && last.end >= lo ? last.end : hi);
}

const fold = (s: string) => normalizeWord(s);
const NUMBER_WORDS = new Set(
  'dos tres cuatro cinco seis siete ocho nueve diez once doce quince veinte treinta cuarenta cincuenta sesenta setenta ochenta noventa cien ciento doscientos trescientos cuatrocientos quinientos seiscientos setecientos ochocientos novecientos mil millon millones billon billones two three four five six seven eight nine ten twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million millions billion billions'.split(' '),
);
const CURRENCY = new Set('euro euros eur dolar dolares dollar dollars pesos libras pounds bucks pavos'.split(' '));
const phraseSet = (list: string[]) => new Set(list.map(fold));
const PLACES = phraseSet(BUILTIN_TOPICS.places!.keywords);
const ECONOMY = phraseSet(BUILTIN_TOPICS.economy!.keywords);
const STRONG_F = phraseSet([...STRONG]);
/** Words never shown alone in the accent colour. */
const STOP = new Set('a al de del el la las los lo en y o u que se te me mi tu su un una uno con por para es son no si ya muy mas pero como the a an of to in and or is are it that this'.split(' '));

/** What a token is on its own: a number, money (a currency symbol or word), or plain. */
function tokenKind(raw: string): 'number' | 'money' | null {
  const f = fold(raw);
  if (/[€$£]/.test(raw) || (/\d/.test(raw) && /\dk\b/i.test(raw))) return 'money';
  if (/\d/.test(raw)) return 'number';
  if (CURRENCY.has(f)) return 'money';
  if (NUMBER_WORDS.has(f)) return 'number';
  return null;
}

/** Punctuation that stays on screen: opening ¿¡ and closing ?! (commas and full stops go). */
const display = (raw: string) => raw.replace(/[.,;:…"«»“”()]+$/g, '').replace(/^["«“(]+/, '');

interface Chunk {
  words: Array<{ w: string; start: number; end: number }>;
  kind: WordKind;
}

/**
 * The intro's words in chunks: numbers with their unit/currency ("80.000 euros", "cien mil"),
 * places ("Estados Unidos"), economy and strong words alone and stressed; plain words in groups of
 * up to 3 (14 letters). A line with nothing stressed gets its longest word as the key word.
 */
export function introBeats(words: Array<Pick<Word, 'w' | 'start' | 'end'>>, duration: number): IntroBeat[] {
  const ws = words.filter((w) => w.start < duration && display(w.w).replace(/[¿?¡!]/g, '').trim());
  const chunks: Chunk[] = [];
  for (let i = 0; i < ws.length; ) {
    const w = ws[i]!;
    const tk = tokenKind(w.w);
    if (tk) {
      // A run of number words / digits, then a currency word: one chunk.
      let j = i + 1;
      let kind: WordKind = tk;
      while (j < ws.length && tokenKind(ws[j]!.w) && !/[.,;:?!]$/.test(ws[j - 1]!.w)) {
        if (tokenKind(ws[j]!.w) === 'money') kind = 'money';
        j++;
      }
      // "100 dólares" yes; a lone currency word ("euros") is money too.
      chunks.push({ words: ws.slice(i, j), kind });
      i = j;
      continue;
    }
    let matched = false;
    for (let n = 3; n >= 1 && !matched; n--) {
      if (i + n > ws.length) continue;
      const span = ws.slice(i, i + n);
      if (span.slice(0, -1).some((x) => /[.,;:?!]$/.test(x.w))) continue;
      const key = fold(span.map((x) => x.w).join(' '));
      const kind: WordKind | null = PLACES.has(key) ? 'place' : ECONOMY.has(key) || (n === 1 && STRONG_F.has(key)) ? 'key' : null;
      if (kind) {
        chunks.push({ words: span, kind });
        i += n;
        matched = true;
      }
    }
    if (matched) continue;
    chunks.push({ words: [w], kind: 'plain' });
    i++;
  }
  // Two key words in a row ("inversión inmobiliaria") read as one stressed phrase.
  for (let k = chunks.length - 1; k > 0; k--) {
    const a = chunks[k - 1]!;
    const b = chunks[k]!;
    if (a.kind === 'key' && b.kind === 'key' && !/[.,;:?!]$/.test(a.words[a.words.length - 1]!.w)) chunks.splice(k - 1, 2, { words: [...a.words, ...b.words], kind: 'key' });
  }
  if (chunks.length && !chunks.some((c) => c.kind !== 'plain')) {
    const best = chunks.filter((c) => !STOP.has(fold(c.words[0]!.w))).sort((x, y) => fold(y.words[0]!.w).length - fold(x.words[0]!.w).length)[0];
    if (best) best.kind = 'key';
  }
  // Plain words grouped (3 words / 14 letters at most, a group ends at punctuation).
  const groups: Chunk[] = [];
  for (const c of chunks) {
    const g = groups[groups.length - 1];
    const letters = (x: Chunk) => x.words.map((w) => display(w.w)).join(' ').length;
    if (c.kind === 'plain' && g && g.kind === 'plain' && g.words.length < 3 && letters(g) + 1 + letters(c) <= 14 && !/[.,;:?!]$/.test(g.words[g.words.length - 1]!.w)) g.words.push(...c.words);
    else groups.push({ words: [...c.words], kind: c.kind });
  }
  return groups.map((g, i) => ({
    text: g.words.map((w) => display(w.w)).join(' ').replace(/\s+/g, ' ').trim(),
    kind: g.kind,
    start: i === 0 ? 0 : r2(Math.max(0, g.words[0]!.start)),
    end: i < groups.length - 1 ? r2(Math.max(0, groups[i + 1]!.words[0]!.start)) : r2(duration),
  }));
}

/**
 * The project's mandatory on-screen items: every mention, the YouTube channel, and the brand name
 * when the layout doesn't already draw it under the video. Empty fields are skipped.
 */
export function mandatoryItems(s: Pick<ProjectSettings, 'mentions' | 'youtubeChannel' | 'brandName'>, brandShown: boolean): IntroItem[] {
  const channel = (s.youtubeChannel ?? '').trim();
  const out: IntroItem[] = s.mentions.filter((m) => m && m.toLowerCase() !== channel.toLowerCase()).map((m) => ({ kind: 'mention', text: `@${m}` }));
  if (channel) out.push({ kind: 'youtube', text: `@${channel}` });
  if (!brandShown && s.brandName.trim()) out.push({ kind: 'brand', text: s.brandName.trim() });
  return out;
}

const CHIP_H = 64;
const BRAND_LINE_H = Math.round(CARD_STYLES.brand.size * 1.2);

/**
 * The free band for the words and the chip row, from the clip's layout: below the split banner
 * and brand line, below the card's video and brand line, or the lower part of a full-frame clip
 * (where its captions would be). Always inside OVERLAY_SAFE.
 */
export function introLayout(plan: ReframePlan, o: { banner: string; brandName: string; captionMarginV: number }): { zone: Box; itemsY: number; brandShown: boolean; focus: { x: number; y: number } } {
  const brand = o.brandName.trim() ? BRAND_LINE_H + 22 : 0;
  let top: number;
  let focus: { x: number; y: number };
  let brandShown = false;
  if (plan.kind === 'filter' && plan.split) {
    const b = splitBannerBox(o.banner);
    top = (b ? b.y + b.h : SPLIT.seam) + brand + 24;
    focus = { x: OUT_W / 2, y: Math.round(SPLIT.seam * 0.4) };
    brandShown = true;
  } else if (plan.kind === 'filter' && plan.card) {
    top = plan.card.y + plan.card.h + (brand ? brand + 22 : 0) + 24;
    focus = { x: Math.round(plan.card.x + plan.card.w / 2), y: Math.round(plan.card.y + plan.card.h * 0.42) };
    brandShown = true;
  } else {
    top = Math.max(960, OUT_H - o.captionMarginV - 300);
    focus = { x: OUT_W / 2, y: Math.round(OUT_H * 0.36) };
  }
  const itemsY = OVERLAY_SAFE.bottom - CHIP_H;
  top = Math.round(Math.min(top, itemsY - 20 - 240));
  return { zone: { x: OVERLAY_SAFE.left, y: top, w: OVERLAY_SAFE.right - OVERLAY_SAFE.left, h: itemsY - 20 - top }, itemsY, brandShown, focus };
}

export interface IntroAnimInput {
  preset: IntroAnimPreset;
  /** Words around the clip start, clip-relative times. */
  words: Array<Pick<Word, 'w' | 'start' | 'end'>>;
  clipLen: number;
  cfg: Pick<IntroAnimConfig, 'min_s' | 'max_s' | 'duration_s' | 'zoom' | 'items'>;
  plan: ReframePlan;
  /** The clip's banner (split/card layouts place the band under it). */
  banner: string;
  settings: Pick<ProjectSettings, 'mentions' | 'youtubeChannel' | 'brandName' | 'bannerColor'>;
  captionMarginV: number;
}

/** The whole intro for a clip, or null when the clip has no words in its first seconds. */
export function planIntroAnim(o: IntroAnimInput): IntroAnimSpec | null {
  const words = o.words.filter((w) => w.end > 0).sort((a, b) => a.start - b.start);
  const duration = introWindow(words, o.clipLen, o.cfg);
  const beats = introBeats(words, duration);
  if (!beats.length) return null;
  const lay = introLayout(o.plan, { banner: o.banner, brandName: o.settings.brandName, captionMarginV: o.captionMarginV });
  // The blurred-background layout already opens with its own hook zoom (reframe.motion).
  const ownZoom = o.plan.kind === 'filter' && o.plan.motion?.enabled;
  const bumps = beats.filter((b) => b.kind !== 'plain' && b.start > 0.5 && b.start < duration - 0.35).map((b) => b.start).slice(0, 3);
  return {
    preset: o.preset,
    duration,
    line: words.filter((w) => w.start < duration).map((w) => w.w).join(' ').replace(/\s+/g, ' ').trim(),
    beats,
    items: o.cfg.items ? mandatoryItems(o.settings, lay.brandShown) : [],
    zone: lay.zone,
    itemsY: lay.itemsY,
    accent: /^#[0-9a-fA-F]{6}$/.test(o.settings.bannerColor) ? o.settings.bannerColor.toUpperCase() : '#FFD400',
    zoom: o.cfg.zoom > 1 && !ownZoom ? { peak: o.cfg.zoom, cx: lay.focus.x, cy: lay.focus.y, bumps } : null,
  };
}

/** What a render used, for clips/<id>.meta.json and the review UI (stale check). */
export const introAnimSummary = (s: IntroAnimSpec | null) => (s ? { preset: s.preset, duration: s.duration, line: s.line, items: s.items.map((i) => i.text) } : null);

// ---------------------------------------------------------------- video punch-in

/** zoompan `z` for the intro: starts at `peak` on frame 0 and eases out, a smaller punch on each stressed word, back to 1 by the end. */
export function introZoomExpr(z: NonNullable<IntroAnimSpec['zoom']>, duration: number, fps: number): string {
  const T = `(on/${fps})`;
  const a = (z.peak - 1).toFixed(3);
  const terms = [`${a}*pow(max(0,1-${T}/0.7),2)`, ...z.bumps.map((b) => `if(gte(${T},${b}),${((z.peak - 1) * 0.6).toFixed(3)}*exp(-(${T}-${b})*6),0)`)];
  const fade = `min(1,max(0,(${duration}-${T})/0.3))`;
  return `if(lt(${T},${duration}),1+(${terms.join('+')})*${fade},1)`;
}

/** Add the intro's punch-in to a graph ending in `[v]` (before captions and overlays, so they don't move). */
export function withIntroZoom(filtergraph: string, z: NonNullable<IntroAnimSpec['zoom']>, duration: number, fps: number): string {
  if (!/\[v\]$/.test(filtergraph)) throw new Error('render: filtergraph must end with [v]');
  const x = `${z.cx}-${z.cx}/zoom`;
  const y = `${z.cy}-${z.cy}/zoom`;
  return `${filtergraph.replace(/\[v\]$/, '[vzi]')};[vzi]zoompan=z='${introZoomExpr(z, duration, fps)}':x='${x}':y='${y}':d=1:s=${OUT_W}x${OUT_H}:fps=${fps},setsar=1[v]`;
}

// ---------------------------------------------------------------- drawing

let fontsReady = false;
/** Arial Black / Segoe UI Black when the system has them; else the CSS fallbacks. */
function registerFonts(): void {
  if (fontsReady) return;
  fontsReady = true;
  for (const f of ['C:/Windows/Fonts/ariblk.ttf', 'C:/Windows/Fonts/seguibl.ttf']) {
    if (fs.existsSync(f)) {
      GlobalFonts.registerFromPath(f, 'Intro Display');
      break;
    }
  }
}
const DISPLAY = (px: number) => `${Math.round(px)}px "Intro Display", "Arial Black", Arial, sans-serif`;
const CHIP_FONT = (px: number) => `bold ${Math.round(px)}px Arial, sans-serif`;

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const seg = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const easeOut = (k: number) => 1 - Math.pow(1 - k, 3);
const easeIn = (k: number) => k * k * k;
const backOut = (k: number) => 1 + 2.70158 * Math.pow(k - 1, 3) + 1.70158 * Math.pow(k - 1, 2);
const hash01 = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};

const INK = '#111111';
const WHITE = '#FFFFFF';
/** The first beat is this far into its entrance on frame 0: big, moving and already readable. */
const FIRST_LEAD = 0.1;
const SLAM_S = 0.2;
const EXIT_S = 0.22;
const MOVE_S = 0.16;
/** Font sizes of the newest row; older rows are drawn at OLD_SCALE. */
const SIZE = { stressed: 128, plain: 96, min: 54 };
const OLD_SCALE = 0.56;
/** Room left of a place name for its map pin. */
const PIN_ROOM = 96;
const MAX_ROWS = 3;

interface RowGeom {
  size: number;
  /** Text width at `size`. */
  w: number;
  h: number;
}

/** One intro: geometry fixed once, then any frame drawn as a pure function of time. */
export class IntroAnimScene {
  private readonly rows: RowGeom[];
  private readonly chips: Array<IntroItem & { w: number; font: number }>;

  constructor(
    readonly spec: IntroAnimSpec,
    measure: SKRSContext2D,
  ) {
    registerFonts();
    const maxW = spec.zone.w - 40;
    this.rows = spec.beats.map((b) => {
      let size = b.kind === 'plain' ? SIZE.plain : SIZE.stressed;
      const pad = b.kind === 'money' || b.kind === 'number' ? 56 : b.kind === 'place' ? PIN_ROOM : 0;
      measure.font = DISPLAY(size);
      let w = measure.measureText(b.text.toUpperCase()).width;
      while (w + pad > maxW && size > SIZE.min) {
        size -= 4;
        measure.font = DISPLAY(size);
        w = measure.measureText(b.text.toUpperCase()).width;
      }
      return { size, w: w + pad, h: size * 1.18 };
    });
    // Chips: one row, font shrunk to fit; what still doesn't fit is dropped from the end.
    const icon = 44;
    for (let font = 36; font >= 28; font -= 4) {
      measure.font = CHIP_FONT(font);
      const ws = spec.items.map((it) => measure.measureText(it.text).width + icon + 46);
      const total = ws.reduce((s, x) => s + x, 0) + 14 * Math.max(0, ws.length - 1);
      if (total <= spec.zone.w || font === 28) {
        let used = 0;
        this.chips = [];
        spec.items.forEach((it, i) => {
          const w = ws[i]!;
          if (used + w > spec.zone.w) return;
          this.chips.push({ ...it, w, font });
          used += w + 14;
        });
        return;
      }
    }
    this.chips = [];
  }

  /** Index of the newest beat on screen at t. */
  private current(t: number): number {
    let i = 0;
    while (i + 1 < this.spec.beats.length && this.spec.beats[i + 1]!.start <= t) i++;
    return i;
  }

  /** Centre y and scale of each visible row when `newest` is the latest beat (newest at the bottom). */
  private stack(newest: number): Map<number, { cy: number; scale: number }> {
    const z = this.spec.zone;
    const out = new Map<number, { cy: number; scale: number }>();
    let bottom = z.y + z.h - 6;
    for (let j = 0; j < MAX_ROWS && newest - j >= 0; j++) {
      const i = newest - j;
      const scale = j === 0 ? 1 : OLD_SCALE;
      const h = this.rows[i]!.h * scale;
      if (j > 0 && bottom - h < z.y) break;
      out.set(i, { cy: bottom - h / 2, scale });
      bottom -= h + 8;
    }
    return out;
  }

  draw(ctx: SKRSContext2D, t: number): void {
    ctx.clearRect(0, 0, OUT_W, OUT_H);
    const D = this.spec.duration;
    const exit = easeIn(seg(t, D - EXIT_S, D));
    const cur = this.current(t);
    const beat = this.spec.beats[cur]!;
    const local = t - beat.start + (cur === 0 ? FIRST_LEAD : 0);
    const move = easeOut(seg(local, 0, MOVE_S));
    const now = this.stack(cur);
    const before = cur > 0 ? this.stack(cur - 1) : new Map<number, { cy: number; scale: number }>();
    const cx = this.spec.zone.x + this.spec.zone.w / 2;

    ctx.save();
    // Nothing leaves the safe zone (button rail, caption/description area), whatever the effects do.
    ctx.beginPath();
    ctx.rect(OVERLAY_SAFE.left - 20, 0, OVERLAY_SAFE.right - OVERLAY_SAFE.left + 20, OVERLAY_SAFE.bottom);
    ctx.clip();
    // Exit: the words lift and fade into the captions' hand-over.
    ctx.globalAlpha = 1 - exit;
    ctx.translate(0, -70 * exit);
    this.burst(ctx, cur, local, cx, now.get(cur)!.cy);
    for (const [i, pos] of [...now.entries()].reverse()) {
      const prev = before.get(i);
      const cy = prev && i !== cur ? lerp(prev.cy, pos.cy, move) : pos.cy;
      const scale = prev && i !== cur ? lerp(prev.scale, pos.scale, move) : pos.scale;
      const d = i === cur ? local : 9;
      this.row(ctx, i, cx, cy, scale, d, i === cur ? 1 : 0.82);
    }
    // Rows pushed out of the stack fly up and fade.
    for (const [i, p] of before.entries()) {
      if (now.has(i) || move >= 1) continue;
      this.row(ctx, i, cx, p.cy - 60 * move, p.scale * (1 - 0.2 * move), 9, 0.82 * (1 - move));
    }
    ctx.restore();

    this.drawChips(ctx, t, exit);
  }

  /** Rays and sparks behind a stressed (or the first) row as it lands. */
  private burst(ctx: SKRSContext2D, i: number, d: number, cx: number, cy: number): void {
    const b = this.spec.beats[i]!;
    if (b.kind === 'plain' && i > 0) return;
    const k = seg(d, 0, 0.5);
    if (k >= 1) return;
    const g = this.rows[i]!;
    ctx.save();
    ctx.globalAlpha *= 0.85 * (1 - k);
    ctx.strokeStyle = this.spec.accent;
    ctx.lineCap = 'round';
    const n = 14;
    for (let r = 0; r < n; r++) {
      const a = (r / n) * Math.PI * 2 + hash01(i * 31 + r) * 0.3;
      const r0 = g.w * 0.32 + 40 + 140 * easeOut(k);
      const len = 70 * (1 - k) + 20;
      ctx.lineWidth = 10 * (1 - k) + 3;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * r0, cy + Math.sin(a) * r0 * 0.45);
      ctx.lineTo(cx + Math.cos(a) * (r0 + len), cy + Math.sin(a) * (r0 + len) * 0.45);
      ctx.stroke();
    }
    for (let s = 0; s < 8; s++) {
      const a = hash01(i * 7 + s) * Math.PI * 2;
      const dist = (g.w * 0.3 + 60) * easeOut(k) + 30;
      sparkle(ctx, cx + Math.cos(a) * dist, cy + Math.sin(a) * dist * 0.5, 18 * (1 - k) + 6, k * 3 + s, s % 2 ? WHITE : this.spec.accent);
    }
    ctx.restore();
  }

  /** One row: slam (scale, tilt, ghost trail, shake), its emphasis decoration, the text. */
  private row(ctx: SKRSContext2D, i: number, cx: number, cy: number, scale: number, d: number, alpha: number): void {
    const b = this.spec.beats[i]!;
    const g = this.rows[i]!;
    const stressed = b.kind !== 'plain';
    const k = seg(d, 0, SLAM_S);
    const slam = k < 1 ? lerp(stressed ? 1.7 : 1.45, 1, backOut(k)) : 1;
    const tilt = ((i % 2 ? 2.2 : -2.2) * (1 + 2 * (1 - k)) * Math.PI) / 180;
    const shake = stressed && d < 0.3 ? 12 * Math.sin(d * 95) * Math.exp(-d * 14) : 0;
    const text = b.text.toUpperCase();
    // A long chunk slams in less: never wider than its band (the safe zone).
    const maxScale = (this.spec.zone.w - 2 * Math.abs(shake) - 24) / g.w;
    const drawAt = (s: number, a: number, ghost: boolean) => {
      const sc = Math.min(s, maxScale);
      ctx.save();
      ctx.globalAlpha *= a;
      ctx.translate(cx + shake, cy);
      ctx.rotate(tilt);
      ctx.scale(sc, sc);
      this.decorate(ctx, b, g, d, ghost);
      ctx.font = DISPLAY(g.size);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const tx = b.kind === 'place' ? PIN_ROOM / 2 : 0;
      ctx.lineJoin = 'round';
      if (!ghost) {
        ctx.fillStyle = 'rgba(0,0,0,0.45)';
        ctx.fillText(text, tx + 6, 8);
      }
      ctx.strokeStyle = INK;
      ctx.lineWidth = Math.max(8, g.size * 0.16);
      if (b.kind !== 'money' && b.kind !== 'number') ctx.strokeText(text, tx, 0);
      ctx.fillStyle = b.kind === 'money' || b.kind === 'number' ? INK : b.kind === 'plain' ? WHITE : this.spec.accent;
      ctx.fillText(text, tx, 0);
      ctx.restore();
    };
    ctx.save();
    ctx.globalAlpha *= alpha;
    // Ghost trail while it slams in: the motion reads even in a still (frame 0 = thumbnail).
    if (k < 1) {
      drawAt(scale * slam * 1.22, 0.22 * (1 - k), true);
      drawAt(scale * slam * 1.45, 0.1 * (1 - k), true);
    }
    drawAt(scale * slam, 1, false);
    ctx.restore();
  }

  /** Accent block (numbers, money), map pin (places) or marker underline (key words). */
  private decorate(ctx: SKRSContext2D, b: IntroBeat, g: RowGeom, d: number, ghost: boolean): void {
    if (ghost) return;
    const w = g.w;
    const h = g.size * 1.12;
    if (b.kind === 'money' || b.kind === 'number') {
      const wipe = easeOut(seg(d, 0, 0.12));
      ctx.save();
      ctx.fillStyle = INK;
      roundRect(ctx, -w / 2 + 8, -h / 2 + 10, w * wipe, h, 18);
      ctx.fill();
      ctx.fillStyle = this.spec.accent;
      roundRect(ctx, -w / 2, -h / 2, w * wipe, h, 18);
      ctx.fill();
      ctx.restore();
    } else if (b.kind === 'key') {
      const wipe = easeOut(seg(d, 0.04, 0.22));
      ctx.save();
      ctx.fillStyle = INK;
      roundRect(ctx, -w / 2 - 10, g.size * 0.36, (w + 20) * wipe, g.size * 0.2, 8);
      ctx.fill();
      ctx.restore();
    } else if (b.kind === 'place') {
      const drop = easeOut(seg(d, 0, 0.25));
      const r = g.size * 0.32;
      const px = -w / 2 + r + 6;
      const py = -g.size * 0.05 - 120 * (1 - drop);
      pin(ctx, px, py, r, this.spec.accent);
    }
  }

  private drawChips(ctx: SKRSContext2D, t: number, exit: number): void {
    if (!this.chips.length) return;
    let x = this.spec.zone.x;
    const y = this.spec.itemsY;
    this.chips.forEach((c, i) => {
      const k = easeOut(seg(t, i * 0.06, i * 0.06 + 0.3));
      ctx.save();
      // Already there on frame 0 (dimmer), settles in; leaves with the words.
      ctx.globalAlpha = (0.65 + 0.35 * k) * (1 - exit);
      ctx.translate(x - 36 * (1 - k) - 60 * exit, y);
      ctx.fillStyle = 'rgba(12,12,12,0.66)';
      roundRect(ctx, 0, 0, c.w, CHIP_H, CHIP_H / 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,0.35)';
      ctx.lineWidth = 2;
      ctx.stroke();
      const icx = 10 + 22;
      const icy = CHIP_H / 2;
      if (c.kind === 'youtube') {
        ctx.fillStyle = '#FF0000';
        roundRect(ctx, icx - 22, icy - 15, 44, 30, 8);
        ctx.fill();
        ctx.fillStyle = WHITE;
        ctx.beginPath();
        ctx.moveTo(icx - 6, icy - 8);
        ctx.lineTo(icx + 9, icy);
        ctx.lineTo(icx - 6, icy + 8);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillStyle = this.spec.accent;
        ctx.beginPath();
        ctx.arc(icx, icy, 22, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = INK;
        ctx.font = CHIP_FONT(28);
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(c.kind === 'mention' ? '@' : c.text.slice(0, 1).toUpperCase(), icx, icy + 1);
      }
      ctx.fillStyle = WHITE;
      ctx.font = CHIP_FONT(c.font);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(c.text, 10 + 44 + 12, icy + 1);
      ctx.restore();
      x += c.w + 14;
    });
  }
}

function roundRect(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number): void {
  const rr = Math.max(0, Math.min(r, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.lineTo(x + w - rr, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + rr);
  ctx.lineTo(x + w, y + h - rr);
  ctx.quadraticCurveTo(x + w, y + h, x + w - rr, y + h);
  ctx.lineTo(x + rr, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - rr);
  ctx.lineTo(x, y + rr);
  ctx.quadraticCurveTo(x, y, x + rr, y);
  ctx.closePath();
}

/** Map pin: accent drop with an ink outline and a white dot, tip at (x, y + r * 1.3). */
function pin(ctx: SKRSContext2D, x: number, y: number, r: number, fill: string): void {
  ctx.save();
  ctx.beginPath();
  ctx.arc(x, y - r * 0.2, r, Math.PI * 0.85, Math.PI * 0.15);
  ctx.lineTo(x, y + r * 1.3);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.strokeStyle = INK;
  ctx.lineWidth = Math.max(5, r * 0.18);
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y - r * 0.2, r * 0.36, 0, Math.PI * 2);
  ctx.fillStyle = WHITE;
  ctx.fill();
  ctx.restore();
}

// ---------------------------------------------------------------- files

/** One frame as a canvas (tests, previews). */
export function introAnimFrame(spec: IntroAnimSpec, t: number): Canvas {
  const canvas = createCanvas(OUT_W, OUT_H);
  const ctx = canvas.getContext('2d');
  new IntroAnimScene(spec, ctx).draw(ctx, t);
  return canvas;
}

/** Cache key of a rendered intro: what it shows + the drawing version. */
export const introAnimKey = (spec: IntroAnimSpec) => sha1(stableStringify({ spec, v: INTRO_ANIM_VERSION })).slice(0, 10);

/**
 * The intro's alpha .mov for a clip in `dir` (work/<video>/overlays), rendered when missing.
 * Older files of the same clip are removed.
 */
export async function ensureIntroAnim(ffmpeg: string, dir: string, clipId: string, spec: IntroAnimSpec): Promise<string> {
  const file = path.join(dir, `${clipId}-introanim-${introAnimKey(spec)}.mov`);
  if (fs.existsSync(file)) return file;
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith(`${clipId}-introanim-`) || !f.endsWith('.mov')) continue;
      try {
        fs.rmSync(path.join(dir, f), { force: true });
      } catch {
        /* in use by a running render (Windows): left for the next prune */
      }
    }
  }
  await encodeAlphaMov(ffmpeg, spec.duration, (ctx) => new IntroAnimScene(spec, ctx), file);
  return file;
}
