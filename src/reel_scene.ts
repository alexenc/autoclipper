import fs from 'node:fs';
import { GlobalFonts, type SKRSContext2D } from '@napi-rs/canvas';
import { IllustrationScene, type Illustration } from './intro_illustration.js';
import { bannerParts } from './layout.js';
import { MascotDrawer, type MState } from './overlays.js';
import { OUT_H, OUT_W } from './reframe/base.js';
import type { ReelCard, ReelScript, ReelStyle, ReelTimeline, TimedLine } from './reel.js';

/**
 * The frames of an explainer reel (src/reel.ts), any frame as a pure function of time:
 *
 *   page      flat background; loose "?" marks on doubt lines
 *   caption   top-left, the spoken line building word by word, key words in the accent, the next
 *             word already there in a muted tone (read-ahead)
 *   big       bold centred title words under the caption, popping in with an accent underline
 *   cards     UI mock-ups in the middle band, popping or sliding in; their parts appear one after
 *             another (~0.3 s apart) so something changes on screen several times a second
 *   mascot    the brand mascot at the bottom-left, cut off by the frame edge, one pose per line
 *   flash     a full dark frame for a moment before a line (`flash: true`, e.g. the CTA)
 */

// ---------------------------------------------------------------- fonts

const FONT_FILES: Array<[string, string[]]> = [
  ['Reel Display', ['C:/Windows/Fonts/seguibl.ttf', 'C:/Windows/Fonts/ariblk.ttf']],
  ['Reel Bold', ['C:/Windows/Fonts/segoeuib.ttf', 'C:/Windows/Fonts/arialbd.ttf']],
  ['Reel Mono', ['C:/Windows/Fonts/consolab.ttf', 'C:/Windows/Fonts/consola.ttf']],
];
let fontsReady = false;
/** Segoe UI Black / Bold and Consolas when the system has them (Windows); else the CSS fallbacks. */
function registerFonts(): void {
  if (fontsReady) return;
  fontsReady = true;
  for (const [alias, files] of FONT_FILES) {
    const f = files.find((x) => fs.existsSync(x));
    if (f) GlobalFonts.registerFromPath(f, alias);
  }
}
const FONT = {
  display: (px: number) => `${Math.round(px)}px "Reel Display", "Arial Black", sans-serif`,
  bold: (px: number) => `bold ${Math.round(px)}px "Reel Bold", Arial, sans-serif`,
  mono: (px: number) => `bold ${Math.round(px)}px "Reel Mono", Consolas, monospace`,
};

// ---------------------------------------------------------------- layout constants

/** Caption block: top-left. */
const CAP = { x: 80, y: 200, w: 900, maxLines: 3, fonts: [68, 64, 60, 56, 52, 48] };
/** Cards live between the caption (or the big words) and the mascot's head. */
const ZONE_BOTTOM = 1250;
const ZONE_X = { left: 60, right: OUT_W - 60 };
/** Mascot: feet below the frame's bottom edge, so it reads as a narrator cut off at the waist. */
const MASCOT = { size: 820, x: 270, y: OUT_H + 70 };
const ENTER_S = 0.28;
/**
 * The first line's big words and cards are already in place on frame 0 (played this far ahead):
 * viewers decide in the first second (ins_0b6f7cda), and frame 0 is the thumbnail.
 */
const HOOK_PREROLL = 0.7;
const MOVE_S = 0.3;

const TAU = Math.PI * 2;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const seg = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const easeOut = (k: number) => 1 - Math.pow(1 - k, 3);
const backOut = (k: number) => 1 + 2.70158 * Math.pow(k - 1, 3) + 1.70158 * Math.pow(k - 1, 2);
const hash01 = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** A card on stage: when it appears (absolute seconds) and which scene it belongs to. */
interface Placed {
  card: ReelCard;
  at: number;
  /** Order inside its scene. */
  slot: number;
  enter: 'pop' | 'slideL' | 'slideR' | 'drop';
}

interface Scene {
  from: number;
  to: number;
  cards: Placed[];
}

interface CapWord {
  text: string;
  hi: boolean;
  x: number;
  y: number;
  start: number;
}

interface CapLayout {
  font: number;
  words: CapWord[];
  bottom: number;
}

/**
 * Width of each card type: its natural width (the look without a `w`) and the narrowest it can be
 * drawn before its parts collide. A card is never wider than the card zone (CARD_MAX_W), so a
 * full-width card lines up whatever side the layout puts it on.
 */
export const CARD_WIDTH: Record<ReelCard['type'], { natural: number; min: number }> = {
  stat: { natural: 700, min: 460 },
  bubble: { natural: 780, min: 440 },
  phone: { natural: 330, min: 240 },
  chat: { natural: 920, min: 520 },
  checklist: { natural: 820, min: 400 },
  timeline: { natural: 920, min: 440 },
  comment: { natural: 920, min: 560 },
};
export const CARD_MAX_W = ZONE_X.right - ZONE_X.left;

/** The card's width: its own `w` within the type's range, else the natural width. */
export function cardWidth(c: Pick<ReelCard, 'type' | 'w'>): number {
  const r = CARD_WIDTH[c.type];
  return c.w === undefined ? r.natural : Math.round(Math.min(CARD_MAX_W, Math.max(r.min, c.w)));
}

/**
 * Size of a card (drawn at that size, scaled down evenly when a scene is too tall). Its parts are
 * laid out from the width, so a wider card holds longer text; the phone keeps its 330:620 shape
 * (its height follows the width) so it never looks stretched.
 */
export function cardSize(c: ReelCard): { w: number; h: number } {
  const w = cardWidth(c);
  switch (c.type) {
    case 'stat':
      return { w, h: 250 + (c.chart !== 'none' ? 110 : 0) };
    case 'bubble':
      return { w, h: 230 };
    case 'phone':
      return { w, h: Math.round((620 * w) / 330) };
    case 'chat':
      return { w, h: 330 };
    case 'checklist':
      return { w, h: 120 + Math.max(1, c.items.length) * 84 };
    case 'timeline':
      return { w, h: 330 };
    case 'comment':
      return { w, h: 110 + 40 + 90 + Math.max(1, c.items.length) * 80 };
  }
}

/**
 * The mascot as the narrator of the voice (the narrated mascot intro, src/narrated_intro.ts): while
 * a line is spoken it plays its talk pose with the loop advanced one mouth open-close per syllable
 * (so the mouth moves with the words and rests in the pauses), bounces and stretches with the
 * voice's loudness, gestures with the line's pose between lines, and holds the hand-over pose
 * (pointing at the clip) once the voice is over.
 */
export interface Narrator {
  /** Talk-pose loop phase at t (0..n, one syllable = one mouth open-close). */
  talkPhase(t: number): number;
  /** Voice loudness at t, 0..1. */
  level(t: number): number;
  /** From here the voice is over: the mascot hands over to the clip. */
  handoverAt: number;
  handoverPose: string;
}

export interface ReelSceneOptions {
  /**
   * 'word' (default): the caption builds word by word with the next word muted. 'line': the whole
   * line is on screen from its start (muted), each word lighting up as it is spoken, so the hook
   * can be read from frame 0.
   */
  readAhead?: 'word' | 'line';
  narrator?: Narrator | null;
  /**
   * A cartoon in the empty middle of the page (src/intro_illustration.ts, the narrated intro):
   * between the caption (and its big words) and the mascot's head, from frame 0 until the first card
   * shows up, timed to end its burst before the narrator's voice does.
   */
  illustration?: Illustration | null;
}

/** The illustration's stage is never shorter than this (else it's left out); its bills fall down to ART_BOTTOM, behind the mascot. */
const ART_MIN_H = 380;
const ART_BOTTOM = 1640;

/** The narrator rises in over this long (already well in frame on frame 0). */
const NARRATOR_ENTER_S = 0.3;

export class ReelScene {
  readonly notes: string[] = [];
  private readonly m: MascotDrawer | null;
  private readonly scenes: Scene[];
  private readonly caps = new Map<number, CapLayout>();
  private readonly S: ReelStyle;
  /** The illustration's scene, or null (none asked, the first card comes too early, or no room under the caption). */
  readonly art: IllustrationScene | null;

  constructor(
    readonly script: ReelScript,
    readonly tl: ReelTimeline,
    mascotCode: string | null,
    measure: SKRSContext2D,
    readonly opts: ReelSceneOptions = {},
  ) {
    registerFonts();
    this.S = script.style;
    this.m = mascotCode ? new MascotDrawer(mascotCode) : null;
    if (this.m) {
      const missing = [...new Set(script.lines.map((l) => l.pose).filter((p) => !this.m!.has(p)))];
      if (missing.length) this.notes.push(`mascot has no pose ${missing.join(', ')}: talk/idle used instead`);
    }
    this.scenes = this.buildScenes();
    for (const l of tl.lines) this.caps.set(l.i, this.captionLayout(measure, l));
    this.art = opts.illustration ? this.planArt(opts.illustration) : null;
  }

  private planArt(ill: Illustration): IllustrationScene | null {
    const firstCard = Math.min(Infinity, ...this.scenes.flatMap((s) => s.cards.map((p) => p.at)));
    const until = Math.min(this.tl.duration, firstCard);
    const lines = this.tl.lines.filter((l) => l.i === 0 || (l.flashAt ?? l.start) < until);
    const top = Math.max(...lines.map((l) => this.zoneTop(l))) + 10;
    const stage = { x: ZONE_X.left, y: top, w: ZONE_X.right - ZONE_X.left, h: ZONE_BOTTOM - top };
    if (until < 1.5 || stage.h < ART_MIN_H) {
      this.notes.push(`illustration left out: ${until < 1.5 ? `a card shows up at ${until.toFixed(1)} s` : 'no room under the caption'}`);
      return null;
    }
    const voiceEnd = this.opts.narrator?.handoverAt ?? until;
    return new IllustrationScene(ill, { stage, bottom: ART_BOTTOM }, { span: Math.max(1.5, Math.min(until, voiceEnd)), until, fade: until < this.tl.duration }, this.S);
  }

  // -------------------------------------------------------------- planning

  /** A line without `keep` starts a new scene; kept lines add their cards to the current one. */
  private buildScenes(): Scene[] {
    const scenes: Scene[] = [];
    for (const l of this.tl.lines) {
      const from = l.flashAt ?? l.start;
      let sc = scenes[scenes.length - 1];
      if (!sc || !l.line.keep) {
        if (sc) sc.to = from;
        sc = { from: l.i === 0 ? 0 : from, to: this.tl.duration, cards: [] };
        scenes.push(sc);
      }
      l.line.cards.forEach((card, j) => {
        const at = card.at !== undefined ? l.words[Math.min(card.at, l.words.length - 1)]!.start : l.start + j * 0.3;
        const slot = sc!.cards.length;
        const kinds: Placed['enter'][] = ['pop', 'slideR', 'drop', 'slideL'];
        const enter = card.type === 'phone' ? 'slideR' : kinds[Math.floor(hash01(l.i * 7 + j * 3 + 1) * kinds.length)]!;
        sc!.cards.push({ card, at: Math.max(sc!.from, at), slot, enter });
      });
    }
    return scenes;
  }

  /** Times of the pops (cards, big words) and thuds (flashes), for the sound. */
  sfxEvents(): Array<{ t: number; kind: 'pop' | 'thud' }> {
    const ev: Array<{ t: number; kind: 'pop' | 'thud' }> = [];
    for (const sc of this.scenes) for (const p of sc.cards) ev.push({ t: p.at, kind: 'pop' });
    for (const l of this.tl.lines) {
      if (l.line.big) ev.push({ t: l.start, kind: 'pop' });
      if (l.flashAt !== null) ev.push({ t: l.flashAt, kind: 'thud' });
    }
    if (this.art) ev.push(...this.art.sfx());
    return ev.sort((a, b) => a.t - b.t);
  }

  /** A good still for the poster: the first line with its cards in. */
  posterTime(): number {
    return Math.min(this.tl.duration - 0.05, (this.tl.lines[0]?.start ?? 0) + 1.2);
  }

  private lineAt(t: number): TimedLine {
    const ls = this.tl.lines;
    let cur = ls[0]!;
    for (const l of ls) if ((l.flashAt ?? l.start) <= t) cur = l;
    return cur;
  }

  // -------------------------------------------------------------- frame

  draw(ctx: SKRSContext2D, t: number): void {
    const S = this.S;
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = 1;
    ctx.fillStyle = S.background;
    ctx.fillRect(0, 0, OUT_W, OUT_H);
    const line = this.lineAt(t);
    if (line.flashAt !== null && t >= line.flashAt && t < line.start) {
      ctx.fillStyle = S.ink;
      ctx.fillRect(0, 0, OUT_W, OUT_H);
      ctx.restore();
      return;
    }
    const cap = this.caps.get(line.i)!;
    const bigY = cap.bottom + 115;
    // The illustration has the page's middle while it's up (no "?" marks on it), under the mascot and the caption.
    const artUp = this.art !== null && t < this.art.when.until;
    if (line.line.qmarks && !artUp) this.drawQmarks(ctx, t - line.start);
    if (artUp) this.art!.draw(ctx, t);
    this.drawMascot(ctx, t, line);
    this.drawCards(ctx, t, this.zoneTop(line));
    this.drawCaption(ctx, t, line, cap);
    if (line.line.big) this.drawBig(ctx, line.line.big, t - line.start + (line.i === 0 ? HOOK_PREROLL : 0), bigY);
    ctx.restore();
  }

  /** Top of the card band for a line: under its caption, or under its big words. */
  private zoneTop(line: TimedLine): number {
    const cap = this.caps.get(line.i)!;
    return line.line.big ? cap.bottom + 115 + 105 : cap.bottom + 70;
  }

  /** Where the cards on screen at t sit once they have settled (1080x1920 px; k = the scene's even scale-down). */
  cardBoxes(t: number): Array<Box & { k: number; type: ReelCard['type'] }> {
    const sc = this.scenes.find((s) => t >= s.from && t < s.to);
    if (!sc) return [];
    const visible = sc.cards.filter((p) => p.at <= t);
    const boxes = this.layout(visible, this.zoneTop(this.lineAt(t)));
    return visible.map((p) => ({ ...boxes.get(p)!, type: p.card.type }));
  }

  // -------------------------------------------------------------- caption

  private captionLayout(ctx: SKRSContext2D, l: TimedLine): CapLayout {
    for (const font of CAP.fonts) {
      ctx.font = FONT.bold(font);
      const space = ctx.measureText(' ').width;
      const lineH = Math.round(font * 1.2);
      const words: CapWord[] = [];
      let x = CAP.x;
      let row = 0;
      for (const w of l.words) {
        const ww = ctx.measureText(w.text).width;
        if (x > CAP.x && x + ww > CAP.x + CAP.w) {
          row++;
          x = CAP.x;
        }
        words.push({ text: w.text, hi: w.hi, x, y: CAP.y + font * 0.95 + row * lineH, start: w.start });
        x += ww + space;
      }
      if (row < CAP.maxLines || font === CAP.fonts[CAP.fonts.length - 1]) return { font, words, bottom: CAP.y + (row + 1) * lineH };
    }
    throw new Error('unreachable');
  }

  private drawCaption(ctx: SKRSContext2D, t: number, l: TimedLine, cap: CapLayout): void {
    const S = this.S;
    ctx.font = FONT.bold(cap.font);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    let readAhead = true;
    const wholeLine = this.opts.readAhead === 'line';
    for (const w of cap.words) {
      if (t < w.start) {
        // Read-ahead: the next word (or the whole line) is already there, muted.
        if (!readAhead) break;
        readAhead = wholeLine;
        ctx.fillStyle = S.muted;
        ctx.fillText(w.text, w.x, w.y);
        continue;
      }
      // A new word lands: drops in from a few pixels above (no scaling, so it never overlaps the next one).
      const lift = 14 * (1 - easeOut(seg(t, w.start, w.start + 0.12)));
      ctx.fillStyle = w.hi ? S.accent : S.ink;
      ctx.fillText(w.text, w.x, w.y - lift);
    }
  }

  // -------------------------------------------------------------- big words

  private drawBig(ctx: SKRSContext2D, text: string, lt: number, cy: number): void {
    if (lt < 0) return;
    const S = this.S;
    const parts = bannerParts(text);
    let font = 150;
    let widths: number[] = [];
    for (; font >= 64; font -= 6) {
      ctx.font = FONT.display(font);
      widths = parts.map((p) => ctx.measureText(p.text).width);
      if (widths.reduce((s, w) => s + w, 0) <= 940) break;
    }
    const total = widths.reduce((s, w) => s + w, 0);
    const k = lt < 0.3 ? 0.55 + 0.45 * backOut(seg(lt, 0, 0.3)) : 1;
    ctx.save();
    ctx.translate(OUT_W / 2, cy);
    ctx.scale(k, k);
    ctx.font = FONT.display(font);
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    let x = -total / 2;
    parts.forEach((p, i) => {
      ctx.fillStyle = p.hi ? S.accent : S.ink;
      ctx.fillText(p.text, x, 0);
      if (p.hi) {
        // Hand-drawn underline under the key part.
        const u = easeOut(seg(lt, 0.15, 0.45));
        if (u > 0) {
          ctx.beginPath();
          ctx.moveTo(x + 4, font * 0.52);
          ctx.quadraticCurveTo(x + widths[i]! * 0.5 * u, font * 0.6, x + widths[i]! * u - 4, font * 0.5);
          ctx.lineWidth = Math.max(6, font * 0.07);
          ctx.lineCap = 'round';
          ctx.strokeStyle = S.ink;
          ctx.stroke();
        }
      }
      x += widths[i]!;
    });
    ctx.restore();
  }

  // -------------------------------------------------------------- page decoration

  private drawQmarks(ctx: SKRSContext2D, lt: number): void {
    const spots = [
      { x: 975, y: 640, s: 120 },
      { x: 110, y: 1010, s: 84 },
      { x: 1000, y: 1150, s: 96 },
      { x: 700, y: 1420, s: 76 },
      { x: 905, y: 1600, s: 108 },
    ];
    ctx.save();
    ctx.font = FONT.display(100);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = this.S.decor;
    spots.forEach((p, i) => {
      const k = backOut(seg(lt, 0.1 + i * 0.15, 0.35 + i * 0.15));
      if (k <= 0.01) return;
      ctx.save();
      ctx.translate(p.x, p.y);
      ctx.rotate(0.18 * Math.sin(lt * 3 + i * 1.7) + (i % 2 ? 0.2 : -0.2));
      ctx.scale((k * p.s) / 100, (k * p.s) / 100);
      ctx.fillText('?', 0, 0);
      ctx.restore();
    });
    ctx.restore();
  }

  // -------------------------------------------------------------- mascot

  private drawMascot(ctx: SKRSContext2D, t: number, l: TimedLine): void {
    if (!this.m) return;
    if (this.opts.narrator) return this.drawNarrator(ctx, t, l, this.opts.narrator);
    const pose = this.m.pick(l.line.pose, 'talk', 'idle');
    const since = t - l.start;
    // Pose change: a little hop and squash as the new line starts.
    const hop = since >= 0 ? Math.sin(Math.PI * seg(since, 0, 0.22)) : 0;
    const q = since >= 0 ? 1 - 0.06 * Math.exp(-since * 10) * Math.cos(since * 30) : 1;
    const s: MState = { x: MASCOT.x, y: MASCOT.y - 26 * hop, size: MASCOT.size, scale: 1, rot: 0, sx: 2 - q, sy: q, mirror: false, pose, t: Math.max(0, since) / this.m.seconds(pose) };
    this.m.draw(ctx, s);
  }

  /** What the narrator does at t: talk (in a line), gesture (between lines) or hand over (voice over). */
  narratorPose(t: number, n: Narrator): { pose: string; t: number; state: 'talk' | 'gesture' | 'handover' } {
    const m = this.m!;
    if (t >= n.handoverAt) {
      const pose = m.pick(n.handoverPose, 'point', 'talk', 'idle');
      return { pose, t: (t - n.handoverAt) / m.seconds(pose), state: 'handover' };
    }
    const ls = this.tl.lines;
    const inLine = ls.find((x) => t >= x.start && t < x.end);
    // Before the first word the talk pose waits, mouth closed, at the phase the first syllable starts from.
    if ((inLine || t < (ls[0]?.start ?? 0)) && m.has('talk')) return { pose: 'talk', t: n.talkPhase(t), state: 'talk' };
    // Between lines: the next line's gesture, from its neutral start.
    const prevEnd = ls.filter((x) => x.end <= t).reduce((a, x) => Math.max(a, x.end), 0);
    const next = ls.find((x) => x.start > t) ?? ls[ls.length - 1]!;
    const pose = m.pick(next.line.pose, 'talk', 'idle');
    return { pose, t: (t - prevEnd) / m.seconds(pose), state: 'gesture' };
  }

  /** The narrating mascot: rises in, talks with the voice, gestures between lines, points at the clip at the end. */
  private drawNarrator(ctx: SKRSContext2D, t: number, l: TimedLine, n: Narrator): void {
    const m = this.m!;
    const p = this.narratorPose(t, n);
    const lv = Math.min(1, Math.max(0, n.level(t)));
    // Entrance: up from below the frame edge with a small overshoot (60% in on frame 0).
    const enter = backOut(seg(t, 0, NARRATOR_ENTER_S));
    const rise = 0.4 * MASCOT.size * (1 - lerp(0.6, 1, enter));
    // A hop and squash on each line start, like the reels.
    const since = t - l.start;
    const hop = since >= 0 && p.state !== 'handover' ? Math.sin(Math.PI * seg(since, 0, 0.22)) : 0;
    const q = since >= 0 ? 1 - 0.06 * Math.exp(-since * 10) * Math.cos(since * 30) : 1;
    // Loudness: louder syllables lift and stretch the body; a slight sway while talking.
    const sway = p.state === 'talk' ? 0.035 * lv * Math.sin(t * 7.3) : 0;
    // Hand-over: leans towards the clip coming in from the right and grows a little.
    const ho = p.state === 'handover' ? easeOut(seg(t, n.handoverAt, n.handoverAt + 0.25)) : 0;
    const s: MState = {
      x: MASCOT.x + 40 * ho,
      y: MASCOT.y + rise - 26 * hop - 24 * lv,
      size: MASCOT.size,
      scale: 1 + 0.06 * ho,
      rot: sway + 0.07 * ho,
      sx: (2 - q) * (1 - 0.025 * lv),
      sy: q * (1 + 0.05 * lv),
      mirror: false,
      pose: p.pose,
      t: p.t,
    };
    m.draw(ctx, s);
  }

  // -------------------------------------------------------------- cards

  /** Boxes of the visible cards: stacked top to bottom, alternating left/right, scaled to fit the band. */
  private layout(cards: Placed[], top: number): Map<Placed, Box & { k: number }> {
    const out = new Map<Placed, Box & { k: number }>();
    if (!cards.length) return out;
    const sizes = cards.map((p) => cardSize(p.card));
    const gap = 44;
    // Parts drawn outside the card box: the bubble's tag above, its tail / the timeline badge below.
    const above = cards.map((p) => (p.card.type === 'bubble' && p.card.tag ? 34 : 0));
    const below = cards.map((p) => (p.card.type === 'bubble' ? 40 : p.card.type === 'timeline' && p.card.badge ? 30 : 0));
    const totalH = sizes.reduce((s, z, i) => s + above[i]! + z.h + below[i]!, 0) + gap * (cards.length - 1);
    const zoneH = ZONE_BOTTOM - top;
    const k = Math.min(1, zoneH / totalH, (ZONE_X.right - ZONE_X.left) / Math.max(...sizes.map((z) => z.w)));
    let y = top + Math.max(0, (zoneH - totalH * k) / 2);
    cards.forEach((p, i) => {
      const z = sizes[i]!;
      const w = z.w * k;
      const h = z.h * k;
      y += above[i]! * k;
      const x = cards.length === 1 ? (OUT_W - w) / 2 : i % 2 === 0 ? ZONE_X.left : ZONE_X.right - w;
      out.set(p, { x, y, w, h, k });
      y += h + (below[i]! + gap) * k;
    });
    return out;
  }

  private drawCards(ctx: SKRSContext2D, t: number, top: number): void {
    const sc = this.scenes.find((s) => t >= s.from && t < s.to) ?? (t >= this.tl.duration ? this.scenes[this.scenes.length - 1] : undefined);
    if (!sc) return;
    const visible = sc.cards.filter((p) => p.at <= t);
    if (!visible.length) return;
    const latest = visible.reduce((a, b) => (b.at > a.at ? b : a));
    const cur = this.layout(visible, top);
    const prev = this.layout(
      visible.filter((p) => p !== latest),
      top,
    );
    const mv = easeOut(seg(t, latest.at, latest.at + MOVE_S));
    for (const p of visible) {
      const b = cur.get(p)!;
      const a = prev.get(p) ?? b;
      const box = { x: lerp(a.x, b.x, mv), y: lerp(a.y, b.y, mv), k: lerp(a.k, b.k, mv) };
      const lt = t - p.at + (p.at === 0 ? HOOK_PREROLL : 0);
      const e = seg(lt, 0, ENTER_S);
      const size = cardSize(p.card);
      ctx.save();
      ctx.translate(box.x, box.y);
      if (e < 1) {
        const cx = (size.w * box.k) / 2;
        const cy = (size.h * box.k) / 2;
        if (p.enter === 'pop') {
          const s = 0.5 + 0.5 * backOut(e);
          ctx.translate(cx, cy);
          ctx.rotate(-0.06 * (1 - e));
          ctx.scale(s, s);
          ctx.translate(-cx, -cy);
        } else if (p.enter === 'drop') ctx.translate(0, -280 * (1 - backOut(e)));
        else ctx.translate((p.enter === 'slideR' ? 1 : -1) * 760 * (1 - easeOut(e)), 0);
      }
      ctx.scale(box.k, box.k);
      this.drawCard(ctx, p.card, size.w, size.h, lt);
      ctx.restore();
    }
  }

  private drawCard(ctx: SKRSContext2D, c: ReelCard, w: number, h: number, lt: number): void {
    switch (c.type) {
      case 'stat':
        return this.stat(ctx, c, w, h, lt);
      case 'bubble':
        return this.bubble(ctx, c, w, h, lt);
      case 'phone': {
        // A resized phone is the same phone, scaled evenly (never stretched).
        const s = w / CARD_WIDTH.phone.natural;
        ctx.save();
        ctx.scale(s, s);
        this.phone(ctx, c, w / s, h / s, lt);
        ctx.restore();
        return;
      }
      case 'chat':
        return this.chat(ctx, c, w, h, lt);
      case 'checklist':
        return this.checklist(ctx, c, w, h, lt);
      case 'timeline':
        return this.timeline(ctx, c, w, h, lt);
      case 'comment':
        return this.comment(ctx, c, w, h, lt);
    }
  }

  // ---- card pieces

  private shadowed(ctx: SKRSContext2D, shape: () => void, fill: string, stroke: string | null): void {
    ctx.save();
    ctx.translate(8, 10);
    shape();
    ctx.fillStyle = this.S.ink;
    ctx.fill();
    ctx.restore();
    shape();
    ctx.fillStyle = fill;
    ctx.fill();
    if (stroke) {
      ctx.lineWidth = 4;
      ctx.strokeStyle = stroke;
      ctx.lineJoin = 'round';
      ctx.stroke();
    }
  }

  private whiteCard(ctx: SKRSContext2D, w: number, h: number): void {
    this.shadowed(ctx, () => rr(ctx, 0, 0, w, h, 28), this.S.card, this.S.ink);
  }

  private panel(ctx: SKRSContext2D, w: number, h: number, label: string, lt: number): void {
    this.shadowed(ctx, () => rr(ctx, 0, 0, w, h, 26), this.S.panel, null);
    for (let i = 0; i < 3; i++) {
      ctx.beginPath();
      ctx.arc(w - 40 - i * 26, 38, 7, 0, TAU);
      ctx.fillStyle = i === 2 ? this.S.accent : '#3A465B';
      ctx.fill();
    }
    if (label) {
      ctx.font = FONT.mono(24);
      ctx.fillStyle = '#8D98AA';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      ctx.fillText(typed(label, lt, 0.1, 70), 32, 48);
    }
  }

  private pill(ctx: SKRSContext2D, x: number, y: number, text: string, px: number, fill: string, color: string, center = false): { w: number; h: number } {
    ctx.font = FONT.mono(px);
    const w = ctx.measureText(text).width + px * 1.2;
    const h = px * 1.7;
    const x0 = center ? x - w / 2 : x;
    rr(ctx, x0, y, w, h, h / 2);
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x0 + w / 2, y + h / 2 + 1);
    return { w, h };
  }

  /** A pop-in scale for a part that appears `at` seconds into the card. */
  private popAt(ctx: SKRSContext2D, lt: number, at: number, cx: number, cy: number): boolean {
    if (lt < at) return false;
    const k = 0.4 + 0.6 * backOut(seg(lt, at, at + 0.22));
    ctx.translate(cx, cy);
    ctx.scale(k, k);
    ctx.translate(-cx, -cy);
    return true;
  }

  private stat(ctx: SKRSContext2D, c: ReelCard, w: number, h: number, lt: number): void {
    const S = this.S;
    this.whiteCard(ctx, w, h);
    ctx.font = FONT.mono(24);
    ctx.fillStyle = S.muted;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(typed(c.label, lt, 0.12, 70), 36, 54);
    if (c.badge) {
      ctx.save();
      ctx.font = FONT.mono(22);
      const bw = ctx.measureText(c.badge).width + 26;
      if (this.popAt(ctx, lt, 0.85, w - 30 - bw / 2, 44)) this.pill(ctx, w - 30 - bw, 26, c.badge, 22, S.accent, '#FFFFFF');
      ctx.restore();
    }
    let x = 40;
    if (c.icon !== 'none') {
      ctx.save();
      if (this.popAt(ctx, lt, 0.3, 90, 160)) drawIcon(ctx, c.icon, 90, 160, 48, S);
      ctx.restore();
      x = 162;
    }
    // The number types in, one character at a time; smaller only when it (and its unit) would run past the card's edge.
    ctx.font = FONT.bold(54);
    const unitW = c.unit ? ctx.measureText(c.unit).width + 18 : 0;
    const valuePx = fitFont(ctx, c.value, w - x - 36 - unitW, 118, 56, FONT.display);
    const val = typed(c.value, lt, 0.4, 16);
    ctx.font = FONT.display(valuePx);
    ctx.fillStyle = S.accent;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(val, x, 205);
    if (c.unit && val.length === c.value.length) {
      const vw = ctx.measureText(c.value).width;
      ctx.save();
      if (this.popAt(ctx, lt, 0.4 + c.value.length / 16 + 0.05, x + vw + 60, 185)) {
        ctx.font = FONT.bold(54);
        ctx.fillStyle = S.ink;
        ctx.fillText(c.unit, x + vw + 18, 203);
      }
      ctx.restore();
    }
    const chartTop = 250;
    if (c.chart === 'spark') {
      const p = seg(lt, 0.75, 1.5);
      const n = 40;
      const pts: Array<[number, number]> = [];
      for (let i = 0; i <= n; i++) {
        const u = i / n;
        const base = 0.75 - 0.06 * Math.sin(u * 19) * (1 - u) - 0.55 * Math.pow(u, 3);
        pts.push([40 + u * (w - 80), chartTop + base * 90]);
      }
      const upto = Math.max(1, Math.floor(p * n));
      if (p > 0) {
        ctx.beginPath();
        pts.slice(0, upto + 1).forEach(([px, py], i) => (i ? ctx.lineTo(px, py) : ctx.moveTo(px, py)));
        ctx.lineWidth = 6;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.strokeStyle = S.ink;
        ctx.stroke();
        const [ex, ey] = pts[upto]!;
        ctx.beginPath();
        ctx.arc(ex, ey, 11, 0, TAU);
        ctx.fillStyle = S.accent;
        ctx.fill();
      }
    } else if (c.chart === 'bars') {
      const n = 7;
      const bw = (w - 80) / n - 14;
      for (let i = 0; i < n; i++) {
        const g = easeOut(seg(lt, 0.7 + i * 0.07, 1.0 + i * 0.07));
        const bh = (24 + 66 * ((i + 1) / n)) * g;
        if (bh <= 0.5) continue;
        rr(ctx, 40 + i * (bw + 14), chartTop + 90 - bh, bw, bh, 6);
        ctx.fillStyle = i === n - 1 ? S.accent : S.ink;
        ctx.fill();
      }
    }
  }

  private bubble(ctx: SKRSContext2D, c: ReelCard, w: number, h: number, lt: number): void {
    const S = this.S;
    // One outline (card + tail at the bottom right), so the stroke doesn't cross the tail.
    const r = 28;
    const shape = () => {
      ctx.beginPath();
      ctx.moveTo(r, 0);
      ctx.arcTo(w, 0, w, h, r);
      ctx.arcTo(w, h, 0, h, r);
      ctx.lineTo(w - 140, h);
      ctx.lineTo(w - 150, h + 46);
      ctx.lineTo(w - 205, h);
      ctx.arcTo(0, h, 0, 0, r);
      ctx.arcTo(0, 0, w, 0, r);
      ctx.closePath();
    };
    this.shadowed(ctx, shape, S.card, S.ink);
    if (c.tag) {
      const [num, ...rest] = c.tag.split(/\s+/);
      ctx.save();
      if (this.popAt(ctx, lt, 0.08, 60, -16)) {
        ctx.font = FONT.mono(22);
        const tw = ctx.measureText(rest.join(' ')).width;
        rr(ctx, -6, -34, tw + 74, 40, 8);
        ctx.fillStyle = S.ink;
        ctx.fill();
        rr(ctx, 0, -29, 30, 30, 6);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.fillStyle = S.ink;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(num ?? '', 15, -13);
        ctx.fillStyle = '#FFFFFF';
        ctx.textAlign = 'left';
        ctx.fillText(rest.join(' '), 42, -13);
      }
      ctx.restore();
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    ctx.font = FONT.mono(26);
    ctx.fillStyle = S.muted;
    ctx.fillText(typed(c.label, lt, 0.2, 60), 40, 72);
    ctx.font = FONT.bold(fitFont(ctx, c.text, w - 190, 56, 34, FONT.bold));
    ctx.fillStyle = S.ink;
    ctx.fillText(typed(clip(ctx, c.text, w - 190), lt, 0.35, 32), 40, 150);
    ctx.save();
    if (this.popAt(ctx, lt, 0.6, w - 80, 120)) {
      ctx.translate(w - 80, 120);
      ctx.rotate(0.12 * Math.sin(lt * 4));
      ctx.font = FONT.display(120);
      ctx.fillStyle = S.decor;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('?', 0, 0);
    }
    ctx.restore();
  }

  private phone(ctx: SKRSContext2D, c: ReelCard, w: number, h: number, lt: number): void {
    const S = this.S;
    this.shadowed(ctx, () => rr(ctx, 0, 0, w, h, 50), S.ink, null);
    const screen = c.screen === 'accent' ? S.accent : c.screen === 'dark' ? S.panel : '#FFFFFF';
    const fg = c.screen === 'white' ? S.ink : '#FFFFFF';
    rr(ctx, 14, 14, w - 28, h - 28, 38);
    ctx.fillStyle = screen;
    ctx.fill();
    rr(ctx, w / 2 - 50, 26, 100, 26, 13);
    ctx.fillStyle = S.ink;
    ctx.fill();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    if (c.label) {
      ctx.font = FONT.mono(22);
      ctx.fillStyle = fg;
      ctx.fillText(typed(c.label, lt, 0.15, 50), w / 2, 100);
    }
    if (c.text) {
      ctx.save();
      if (this.popAt(ctx, lt, 0.3, w / 2, h * 0.45)) {
        const lines = wrap(ctx, c.text, w - 70, (px) => FONT.display(px), 70, 36);
        ctx.font = FONT.display(lines.font);
        ctx.fillStyle = fg;
        ctx.textBaseline = 'middle';
        const lh = lines.font * 1.08;
        lines.lines.forEach((ln, i) => ctx.fillText(ln, w / 2, h * 0.45 + (i - (lines.lines.length - 1) / 2) * lh));
      }
      ctx.restore();
    }
    // Fake UI rows at the bottom, one after another.
    for (let i = 0; i < 3; i++) {
      const g = easeOut(seg(lt, 0.5 + i * 0.25, 0.75 + i * 0.25));
      if (g <= 0) continue;
      rr(ctx, 44, h - 170 + i * 42, (w - 88) * (i === 2 ? 0.55 : 1) * g, 22, 11);
      ctx.fillStyle = c.screen === 'white' ? '#E6DFD0' : 'rgba(255,255,255,0.35)';
      ctx.fill();
    }
  }

  private chat(ctx: SKRSContext2D, c: ReelCard, w: number, h: number, lt: number): void {
    const S = this.S;
    this.panel(ctx, w, h, c.label, lt);
    ctx.save();
    if (c.title && this.popAt(ctx, lt, 0.2, w / 2, 125)) {
      ctx.font = FONT.bold(38);
      ctx.fillStyle = S.panelText;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(clip(ctx, c.title, w - 80), w / 2, 125);
      star(ctx, w / 2, 78, 14, S.accent);
    }
    ctx.restore();
    const ix = 36;
    const iy = 190;
    const iw = w - 72;
    rr(ctx, ix, iy, iw, 96, 20);
    ctx.fillStyle = '#2A3549';
    ctx.fill();
    ctx.lineWidth = 3;
    ctx.strokeStyle = S.accent;
    ctx.stroke();
    ctx.font = FONT.bold(fitFont(ctx, c.text, iw - 140, 36, 22, FONT.bold));
    const shown = typed(clip(ctx, c.text, iw - 140), lt, 0.5, 26);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = shown ? S.panelText : '#7C879A';
    ctx.fillText(shown || 'Escribe tu idea…', ix + 28, iy + 48);
    if (Math.floor(lt * 2.5) % 2 === 0) {
      const cw = shown ? ctx.measureText(shown).width : 0;
      ctx.fillStyle = S.accent;
      ctx.fillRect(ix + 32 + cw, iy + 28, 4, 40);
    }
    ctx.beginPath();
    ctx.arc(ix + iw - 50, iy + 48, 30, 0, TAU);
    ctx.fillStyle = S.accent;
    ctx.fill();
    plus(ctx, ix + iw - 50, iy + 48, 13, '#FFFFFF');
    const done = 0.5 + c.text.length / 26 + 0.15;
    if (c.badge) {
      ctx.save();
      if (this.popAt(ctx, lt, done, w - 210, iy - 30)) {
        ctx.translate(w - 210, iy - 30);
        ctx.rotate(-0.08);
        this.pill(ctx, 0, -22, c.badge, 26, S.accent, '#FFFFFF', true);
      }
      ctx.restore();
    }
  }

  private checklist(ctx: SKRSContext2D, c: ReelCard, w: number, _h: number, lt: number): void {
    const S = this.S;
    this.panel(ctx, w, _h, c.label, lt);
    c.items.forEach((item, i) => {
      const at = 0.3 + i * 0.4;
      if (lt < at) return;
      const y = 92 + i * 84;
      const slide = 40 * (1 - easeOut(seg(lt, at, at + 0.2)));
      ctx.save();
      ctx.translate(-slide, 0);
      const last = i === c.items.length - 1 || lt < at + 0.4;
      if (last && lt < at + 0.4 + 0.3) {
        rr(ctx, 20, y, w - 40, 70, 14);
        ctx.lineWidth = 3;
        ctx.strokeStyle = S.accent;
        ctx.stroke();
      }
      const checked = seg(lt, at + 0.22, at + 0.4);
      rr(ctx, 42, y + 18, 34, 34, 8);
      if (checked > 0) {
        ctx.fillStyle = S.accent;
        ctx.fill();
        ctx.beginPath();
        ctx.moveTo(50, y + 35);
        ctx.lineTo(50 + 9 * Math.min(1, checked * 2), y + 35 + 9 * Math.min(1, checked * 2));
        if (checked > 0.5) ctx.lineTo(59 + 12 * (checked - 0.5) * 2, y + 44 - 18 * (checked - 0.5) * 2);
        ctx.lineWidth = 5;
        ctx.lineCap = 'round';
        ctx.strokeStyle = '#FFFFFF';
        ctx.stroke();
      } else {
        ctx.lineWidth = 3;
        ctx.strokeStyle = S.panelText;
        ctx.stroke();
      }
      ctx.font = FONT.bold(fitFont(ctx, item, w - 150, 36, 24, FONT.bold));
      ctx.fillStyle = S.panelText;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(clip(ctx, item, w - 150), 100, y + 36);
      ctx.restore();
    });
  }

  private timeline(ctx: SKRSContext2D, c: ReelCard, w: number, h: number, lt: number): void {
    const S = this.S;
    this.panel(ctx, w, h, c.label, lt);
    const n = Math.max(1, c.items.length);
    const chip = Math.min(96, (w - 80) / n - 16);
    const gap = (w - 80 - n * chip) / Math.max(1, n - 1);
    const y = 92;
    const step = 0.3;
    let head = 40;
    c.items.forEach((it, i) => {
      const at = 0.25 + i * step;
      const x = 40 + i * (chip + gap);
      if (lt >= at) head = x + chip / 2;
      ctx.save();
      if (this.popAt(ctx, lt, at, x + chip / 2, y + chip / 2)) {
        rr(ctx, x, y, chip, chip, 16);
        ctx.fillStyle = i === n - 1 ? S.accent : '#F4EFE4';
        ctx.fill();
        ctx.font = FONT.display(fitFont(ctx, it, chip - 16, 44, 18, FONT.display));
        ctx.fillStyle = i === n - 1 ? '#FFFFFF' : S.ink;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(clip(ctx, it, chip - 8), x + chip / 2, y + chip / 2 + 2);
      }
      ctx.restore();
    });
    // Ruler with a tick per chip and the orange play-head following the chips.
    const ry = y + chip + 60;
    ctx.fillStyle = '#4A566C';
    ctx.fillRect(40, ry, w - 80, 4);
    for (let i = 0; i < n; i++) {
      const x = 40 + i * (chip + gap) + chip / 2;
      ctx.fillRect(x - 2, ry - 12, 4, 28);
    }
    if (lt >= 0.25) {
      ctx.fillStyle = S.accent;
      ctx.fillRect(head - 3, y - 14, 6, ry - y + 40);
      ctx.beginPath();
      ctx.arc(head, y - 14, 10, 0, TAU);
      ctx.fill();
    }
    if (c.badge) {
      const at = 0.25 + n * step + 0.1;
      ctx.save();
      if (this.popAt(ctx, lt, at, w / 2, h)) {
        ctx.translate(w / 2, h);
        ctx.rotate(-0.04);
        this.pill(ctx, 0, -28, c.badge, 32, S.accent, '#FFFFFF', true);
      }
      ctx.restore();
    }
  }

  private comment(ctx: SKRSContext2D, c: ReelCard, w: number, h: number, lt: number): void {
    const S = this.S;
    // Input bar with the keyword in letter tiles.
    this.shadowed(ctx, () => rr(ctx, 0, 0, w, 110, 55), S.card, S.ink);
    ctx.beginPath();
    ctx.arc(58, 55, 28, 0, TAU);
    ctx.fillStyle = S.ink;
    ctx.fill();
    const letters = [...c.value];
    const gapCh = (ch: string) => ch === ' ' || ch === '/';
    // Letter tiles; a space or "/" leaves a gap ("SÍ NO"). Smaller tiles (evenly) when the word
    // would run into the send button.
    const span = letters.reduce((s, ch) => s + (gapCh(ch) ? 34 : 78), 0) - 10;
    const q = Math.min(1, (w - 112 - 100) / Math.max(1, span));
    let next = 112;
    letters.forEach((ch, i) => {
      const at = 0.2 + i * 0.15;
      if (gapCh(ch)) {
        next += 34 * q;
        return;
      }
      const x = next;
      next += 78 * q;
      const tile = 68 * q;
      ctx.save();
      if (this.popAt(ctx, lt, at, x + tile / 2, 55)) {
        rr(ctx, x, 55 - tile / 2, tile, tile, 12 * q);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.lineWidth = 4;
        ctx.strokeStyle = S.ink;
        ctx.stroke();
        ctx.font = FONT.display(46 * q);
        ctx.fillStyle = S.ink;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(ch, x + tile / 2, 55 + 2 * q);
      }
      ctx.restore();
    });
    ctx.beginPath();
    ctx.arc(w - 58, 55, 32, 0, TAU);
    ctx.fillStyle = S.accent;
    ctx.fill();
    plus(ctx, w - 58, 55, 14, '#FFFFFF');
    // Comment list.
    const top = 150;
    const listH = h - top;
    this.shadowed(ctx, () => rr(ctx, 60, top, w - 120, listH, 26), S.card, S.ink);
    ctx.font = FONT.bold(30);
    ctx.fillStyle = S.ink;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('Comentarios', w / 2, top + 42);
    c.items.forEach((it, i) => {
      const at = 0.55 + i * 0.3;
      const y = top + 80 + i * 80;
      ctx.save();
      if (this.popAt(ctx, lt, at, 140, y + 40)) {
        ctx.beginPath();
        ctx.arc(120, y + 40, 24, 0, TAU);
        ctx.fillStyle = i % 2 ? S.ink : S.accent;
        ctx.fill();
        ctx.textAlign = 'left';
        ctx.font = FONT.mono(20);
        ctx.fillStyle = S.muted;
        ctx.fillText(`usuario_${i + 1}`, 162, y + 26);
        ctx.font = FONT.bold(fitFont(ctx, it, w - 340, 32, 20, FONT.bold));
        ctx.fillStyle = S.ink;
        ctx.fillText(clip(ctx, it, w - 340), 162, y + 56);
        heart(ctx, w - 120, y + 40, 16, i === 0 && lt > at + 0.5 ? S.accent : null, S.ink);
      }
      ctx.restore();
    });
  }
}

// ---------------------------------------------------------------- small drawing helpers

function rr(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.min(r, h / 2, w / 2));
}

/** The first characters of `text`, typed at `cps` characters per second from `from`. */
export function typed(text: string, lt: number, from: number, cps: number): string {
  if (lt < from) return '';
  return [...text].slice(0, Math.floor((lt - from) * cps) + 1).join('');
}

function fitFont(ctx: SKRSContext2D, text: string, maxW: number, max: number, min: number, font: (px: number) => string): number {
  for (let px = max; px > min; px -= 2) {
    ctx.font = font(px);
    if (ctx.measureText(text).width <= maxW) return px;
  }
  return min;
}

/**
 * The text as it fits in maxW with the current font: whole when it fits, else cut with "…", so it
 * never runs past its card's edge (widen the card in the studio to show it all).
 */
export function clip(ctx: SKRSContext2D, text: string, maxW: number): string {
  if (ctx.measureText(text).width <= maxW) return text;
  const chars = [...text];
  for (let n = chars.length - 1; n > 0; n--) {
    const cut = `${chars.slice(0, n).join('').trimEnd()}…`;
    if (ctx.measureText(cut).width <= maxW) return cut;
  }
  return '…';
}

function wrap(ctx: SKRSContext2D, text: string, maxW: number, font: (px: number) => string, max: number, min: number): { font: number; lines: string[] } {
  const words = text.split(/\s+/).filter(Boolean);
  let lines: string[] = [];
  for (let px = max; px >= min; px -= 4) {
    ctx.font = font(px);
    lines = [];
    let cur = '';
    let fits = true;
    for (const w of words) {
      if (ctx.measureText(w).width > maxW) fits = false;
      const next = cur ? `${cur} ${w}` : w;
      if (cur && ctx.measureText(next).width > maxW) {
        lines.push(cur);
        cur = w;
      } else cur = next;
    }
    if (cur) lines.push(cur);
    if (fits && lines.length <= 3) return { font: px, lines };
  }
  return { font: min, lines };
}

function plus(ctx: SKRSContext2D, x: number, y: number, r: number, color: string): void {
  ctx.beginPath();
  ctx.moveTo(x - r, y);
  ctx.lineTo(x + r, y);
  ctx.moveTo(x, y - r);
  ctx.lineTo(x, y + r);
  ctx.lineWidth = 5;
  ctx.lineCap = 'round';
  ctx.strokeStyle = color;
  ctx.stroke();
}

function star(ctx: SKRSContext2D, x: number, y: number, r: number, color: string): void {
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU - Math.PI / 2;
    const rad = i % 2 ? r * 0.35 : r;
    ctx.lineTo(x + Math.cos(a) * rad, y + Math.sin(a) * rad);
  }
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
}

function heart(ctx: SKRSContext2D, x: number, y: number, r: number, fill: string | null, stroke: string): void {
  ctx.beginPath();
  ctx.moveTo(x, y + r);
  ctx.bezierCurveTo(x - r * 1.8, y - r * 0.2, x - r * 0.6, y - r * 1.5, x, y - r * 0.5);
  ctx.bezierCurveTo(x + r * 0.6, y - r * 1.5, x + r * 1.8, y - r * 0.2, x, y + r);
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  } else {
    ctx.lineWidth = 3;
    ctx.strokeStyle = stroke;
    ctx.stroke();
  }
}

/** Round line icon in the card's ink, with an accent detail. */
function drawIcon(ctx: SKRSContext2D, icon: ReelCard['icon'], cx: number, cy: number, r: number, S: ReelStyle): void {
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = S.ink;
  ctx.fillStyle = S.ink;
  if (icon === 'clock') {
    ctx.beginPath();
    ctx.arc(cx, cy + 4, r * 0.82, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx, cy + 4);
    ctx.lineTo(cx, cy - r * 0.45);
    ctx.moveTo(cx, cy + 4);
    ctx.lineTo(cx + r * 0.35, cy + r * 0.22);
    ctx.stroke();
    ctx.fillRect(cx - 9, cy - r - 4, 18, 10);
  } else if (icon === 'euro') {
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.88, 0, TAU);
    ctx.stroke();
    ctx.font = FONT.display(r * 1.15);
    ctx.fillStyle = S.accent;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('€', cx, cy + 3);
  } else if (icon === 'calendar') {
    rr(ctx, cx - r * 0.85, cy - r * 0.7, r * 1.7, r * 1.55, 10);
    ctx.stroke();
    ctx.fillRect(cx - r * 0.85, cy - r * 0.7, r * 1.7, r * 0.42);
    ctx.fillRect(cx - r * 0.5, cy - r * 0.95, 8, r * 0.45);
    ctx.fillRect(cx + r * 0.5 - 8, cy - r * 0.95, 8, r * 0.45);
    ctx.fillStyle = S.accent;
    ctx.fillRect(cx + r * 0.12, cy + r * 0.12, r * 0.42, r * 0.36);
  } else if (icon === 'chart') {
    for (let i = 0; i < 3; i++) {
      const bh = r * (0.6 + i * 0.45);
      ctx.fillStyle = i === 2 ? S.accent : S.ink;
      ctx.fillRect(cx - r * 0.8 + i * r * 0.58, cy + r * 0.8 - bh, r * 0.42, bh);
    }
  } else if (icon === 'key') {
    ctx.beginPath();
    ctx.arc(cx - r * 0.35, cy, r * 0.42, 0, TAU);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx + r * 0.07, cy);
    ctx.lineTo(cx + r * 0.9, cy);
    ctx.moveTo(cx + r * 0.62, cy);
    ctx.lineTo(cx + r * 0.62, cy + r * 0.3);
    ctx.moveTo(cx + r * 0.85, cy);
    ctx.lineTo(cx + r * 0.85, cy + r * 0.3);
    ctx.stroke();
  }
}
