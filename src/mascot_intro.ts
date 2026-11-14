import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, type Canvas, type SKRSContext2D } from '@napi-rs/canvas';
import { INTRO_TRANSITIONS, type Profile } from './config.js';
import { bannerParts, filterPath } from './layout.js';
import { BRANDS_DIR, mascotPaths } from './mascot.js';
import { drawEmitter, dust, encodeAlphaMov, MascotDrawer, PALETTE, rays, ring, sparkle, type MState } from './overlays.js';
import { OUT_H, OUT_W } from './reframe/base.js';
import { sha1, stableStringify } from './util.js';

/**
 * Mascot intro: a short pre-roll (1.5-3 s) before the clip, in three beats:
 *   1. the brand mascot flies in (on screen, mid-flight, from frame 0);
 *   2. it presents the hook: a big centred sticker panel pops out towards it (whole text at once,
 *      [bracketed] words highlighted and stamped), fully readable by ~0.5 s, then lands with "¡Ding!";
 *   3. a punchy hand-over into the clip (default `punchslide`: the intro zooms in and the clip pushes
 *      it off with a whip blur, a white flash and a whoosh; PUNCH_FX), or a soft ffmpeg xfade.
 * The clip itself starts `lead` seconds later (duration minus the transition).
 *
 * Viewers decide in the first 1-3 s (ins_0b6f7cda): no typewriter, the hook appears whole and big.
 * Behind mascot and text: the clip's first frame, blurred and darkened, or the brand colour.
 *
 * The layer (mascot + text) is drawn with @napi-rs/canvas as a pure function of time and encoded as
 * an alpha .mov, like the overlays (src/overlays.ts); src/render.ts puts it over the background and
 * transitions into the clip. Colours and font come from the brand's design tokens
 * (brands/<brand>/tokens.json, optional) over the brand.md palette.
 */

export type IntroConfig = Profile['mascot_intro'];

export { INTRO_TRANSITIONS };

/** Bump when the drawing changes: cached intro files (sticker and narrated, src/narrated_intro.ts) are re-rendered. */
export const INTRO_VERSION = 3;

/**
 * The punchy hand-overs: the intro zooms in (to `zoom`) over its last ~0.25 s, then an xfade
 * pushes it off, blurred along the push (`blur`) mid-way, with a white flash on the seam (`flash`,
 * eq brightness at its peak) and a whoosh (when the intro has sound).
 */
export const PUNCH_FX: Record<string, { xfade: string; blur: 'x' | 'y' | null; zoom: number; flash: number }> = {
  punchslide: { xfade: 'slideleft', blur: 'x', zoom: 1.12, flash: 0.5 },
  whipup: { xfade: 'slideup', blur: 'y', zoom: 1.12, flash: 0.45 },
  flashzoom: { xfade: 'zoomin', blur: null, zoom: 1.22, flash: 0.75 },
};
export const isPunch = (transition: string) => Object.prototype.hasOwnProperty.call(PUNCH_FX, transition);

/** Short labels for the review UI's menu. */
export const INTRO_TRANSITION_LABELS: Record<(typeof INTRO_TRANSITIONS)[number], string> = {
  punchslide: 'Punch slide (zoom, push left, flash, whoosh)',
  whipup: 'Whip up (zoom, push up, flash, whoosh)',
  flashzoom: 'Flash zoom (zoom through a flash, whoosh)',
  zoomin: 'Zoom in (soft)',
  fade: 'Crossfade',
  fadeblack: 'Fade through black',
  circleopen: 'Circle open',
  wipeup: 'Wipe up',
  slideup: 'Slide up (no flash)',
  smoothup: 'Smooth up',
  pixelize: 'Pixelize',
};

/** Design tokens the intro uses. brands/<brand>/tokens.json may set any of them (same keys). */
export interface IntroTokens {
  colors: {
    /** Text panel fill. */
    panel: string;
    /** Panel text. */
    text: string;
    /** [bracketed] words: fill, drawn with an ink outline. */
    highlight: string;
    /** Outlines and the panel's hard shadow. */
    ink: string;
    /** Full-screen background when `background: brand`. */
    background: string;
    /** Sparkles and accents. */
    accent: string;
  };
  font: string;
}

export const DEFAULT_TOKENS: IntroTokens = {
  colors: { panel: PALETTE.yellow, text: PALETTE.ink, highlight: PALETTE.white, ink: PALETTE.ink, background: PALETTE.yellow, accent: PALETTE.orange },
  font: 'Arial Black',
};

const HEX = /^#[0-9a-fA-F]{6}$/;

/**
 * The brand's tokens: brands/<brand>/tokens.json ({ "colors": {...}, "font": "..." }; also accepts
 * the colours at the top level), unknown or malformed values fall back to the defaults.
 */
export function loadTokens(brand: string, dir = BRANDS_DIR): IntroTokens {
  const file = path.join(dir, brand, 'tokens.json');
  if (!fs.existsSync(file)) return DEFAULT_TOKENS;
  let raw: Record<string, unknown>;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return DEFAULT_TOKENS;
  }
  const src = (raw.colors && typeof raw.colors === 'object' ? raw.colors : raw) as Record<string, unknown>;
  const colors = { ...DEFAULT_TOKENS.colors };
  for (const k of Object.keys(colors) as Array<keyof IntroTokens['colors']>) {
    const v = src[k];
    if (typeof v === 'string' && HEX.test(v)) colors[k] = v;
  }
  const font = typeof raw.font === 'string' && /^[\w\s-]{1,40}$/.test(raw.font) ? raw.font : DEFAULT_TOKENS.font;
  return { colors, font };
}

/** The first brand in the list with a mascot (brands/<brand>/mascot/mascot.js), else null. */
export function pickIntroBrand(brands: string[], dir = BRANDS_DIR): string | null {
  return brands.find((b) => fs.existsSync(mascotPaths(b, dir).code)) ?? null;
}

/**
 * The topic line from a hook: hooks are often "claim… and a twist"; in a 2 s intro only the first
 * part reads, so it's cut at the first "…" / "..." when that leaves 3+ words. [brackets] are kept.
 */
export function topicText(hook: string): string {
  const clean = hook.replace(/\s+/g, ' ').trim();
  const m = /^(.*?)\s*(?:…|\.\.\.)/.exec(clean);
  if (m && m[1]!.split(' ').filter(Boolean).length >= 3) return m[1]!.trim();
  return clean;
}

export interface IntroSpec {
  brand: string;
  /** Topic text ([brackets] = highlighted). */
  text: string;
  /** Whole intro, transition included. */
  duration: number;
  /** Pose while presenting the topic (falls back to talk, point, idle). */
  pose: string;
  transition: string;
  transitionS: number;
  background: 'frame' | 'brand';
  sound: 'ding' | 'none';
  tokens: IntroTokens;
}

/** Seconds the clip is pushed back by the intro (its length minus the crossfade). */
export const introLead = (s: Pick<IntroSpec, 'duration' | 'transitionS'>) => Math.round((s.duration - s.transitionS) * 1000) / 1000;

/** When things happen in the intro (seconds), for drawing and for the sound. */
export function introTiming(duration: number, transitionS: number) {
  const arrive = 0.32;
  const landEnd = arrive + 0.5;
  const lead = Math.max(0, duration - transitionS);
  return {
    /** Flight ends here (the land pose's own braking follows). */
    arrive,
    /** The hook panel pops out (as the mascot brakes in front of it)... */
    hookIn: 0.26,
    /** ...and is whole and settled here; the [highlight] stamps right after. */
    hookFull: 0.5,
    /** Feet touch the ground: rays, dust, the "ding". */
    touch: Math.round((arrive + 0.37) * 100) / 100,
    /** Land pose done, talk starts. */
    landEnd,
    /** Mascot leaves (flies off up-right) while a soft transition starts (punchy ones carry it off instead). */
    exit: Math.max(landEnd, duration - transitionS - 0.2),
    /** Middle of the hand-over: the flash peak, the whoosh's loudest point. */
    seam: Math.round((lead + transitionS / 2) * 1000) / 1000,
  };
}

/** Seconds into the output of the intro's sounds: the landing "ding" and the hand-over whoosh; null = none. */
export function introSfx(spec: Pick<IntroSpec, 'duration' | 'transitionS' | 'transition' | 'sound'>): { dingAt: number | null; whooshAt: number | null } {
  if (spec.sound === 'none') return { dingAt: null, whooshAt: null };
  const t = introTiming(spec.duration, spec.transitionS);
  return { dingAt: t.touch, whooshAt: handoverWhooshAt(spec) };
}

/** Seconds into the output where the hand-over whoosh starts (its peak on the seam), or null for the soft hand-overs. */
export function handoverWhooshAt(spec: Pick<IntroSpec, 'duration' | 'transitionS' | 'transition'>): number | null {
  if (!isPunch(spec.transition)) return null;
  const seam = introLead(spec) + spec.transitionS / 2;
  return Math.max(0, Math.round((seam - WHOOSH_PEAK_S) * 1000) / 1000);
}

// ---------------------------------------------------------------- layout

interface Word {
  text: string;
  hi: boolean;
  w: number;
}

export interface IntroLayout {
  panel: { x: number; y: number; w: number; h: number };
  font: number;
  lineH: number;
  lines: Word[][];
  /** Mascot feet (bottom centre) and drawn size. */
  feet: { x: number; y: number };
  size: number;
}

const PANEL_MAX_W = 980;
const PANEL_TOP = 280;
const SAFE_BOTTOM = 1700;
const MASCOT_SIZE_PX = 560;
const FONT_MAX = 132;
const FONT_MIN = 56;
const fontOf = (t: IntroTokens, px: number) => `bold ${px}px "${t.font}", "Arial Black", Arial, sans-serif`;

/** Biggest font (132 down to 56) whose wrapped text fits the panel in at most 4 lines; then the mascot below. */
export function introLayout(ctx: SKRSContext2D, text: string, tokens: IntroTokens): IntroLayout {
  const parts = bannerParts(text).flatMap((p) => p.text.split(/\s+/).filter(Boolean).map((w) => ({ text: w, hi: p.hi })));
  let best: { font: number; lines: Word[][]; w: number; h: number; lineH: number } | null = null;
  for (let f = FONT_MAX; f >= FONT_MIN; f -= 4) {
    ctx.font = fontOf(tokens, f);
    const padX = f * 0.55;
    const innerW = PANEL_MAX_W - 2 * padX;
    const space = ctx.measureText(' ').width;
    const lines: Word[][] = [];
    let cur: Word[] = [];
    let curW = 0;
    let tooWide = false;
    for (const p of parts) {
      const w = ctx.measureText(p.text).width;
      if (w > innerW) tooWide = true;
      if (cur.length && curW + space + w > innerW) {
        lines.push(cur);
        cur = [];
        curW = 0;
      }
      curW += (cur.length ? space : 0) + w;
      cur.push({ ...p, w });
    }
    if (cur.length) lines.push(cur);
    const lineH = Math.round(f * 1.14);
    const textW = Math.max(0, ...lines.map((l) => l.reduce((s, x) => s + x.w, 0) + space * (l.length - 1)));
    best = { font: f, lines, lineH, w: Math.round(textW + 2 * padX), h: Math.round(lines.length * lineH + f * 0.8) };
    if (!tooWide && lines.length <= 4) break;
  }
  const b = best!;
  // Panel + gap + mascot, centred between the top UI and the bottom safe line.
  const size = MASCOT_SIZE_PX;
  const mascotH = size * 0.9;
  const gap = 70;
  const group = b.h + gap + mascotH;
  const top = Math.max(PANEL_TOP, Math.round(PANEL_TOP + (SAFE_BOTTOM - PANEL_TOP - group) * 0.35));
  const panel = { x: Math.round((OUT_W - b.w) / 2), y: top, w: b.w, h: b.h };
  const feet = { x: OUT_W / 2, y: Math.min(SAFE_BOTTOM, Math.round(top + b.h + gap + mascotH)) };
  return { panel, font: b.font, lineH: b.lineH, lines: b.lines, feet, size };
}

// ---------------------------------------------------------------- drawing

const TAU = Math.PI * 2;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const seg = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const easeOut = (k: number) => 1 - Math.pow(1 - k, 3);
const easeIn = (k: number) => k * k * k;
/** Overshoots past 1 and settles: the sticker "pop". */
const backOut = (k: number) => 1 + 2.70158 * Math.pow(k - 1, 3) + 1.70158 * Math.pow(k - 1, 2);
/** The whoosh is loudest this long after it starts (whooshSource's fade-in). */
const WHOOSH_PEAK_S = 0.26;

/** The intro's alpha layer: topic panel + mascot, any frame as a pure function of time. */
export class IntroScene {
  readonly layout: IntroLayout;
  private readonly m: MascotDrawer;
  private readonly timing: ReturnType<typeof introTiming>;

  constructor(
    readonly spec: IntroSpec,
    mascotCode: string,
    measure: SKRSContext2D = createCanvas(8, 8).getContext('2d'),
  ) {
    this.m = new MascotDrawer(mascotCode);
    this.layout = introLayout(measure, spec.text, spec.tokens);
    this.timing = introTiming(spec.duration, spec.transitionS);
  }

  draw(ctx: SKRSContext2D, τ: number): void {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, OUT_W, OUT_H);
    ctx.restore();
    ctx.save();
    try {
      // The panel last: nothing ever covers the topic text.
      this.drawMascot(ctx, τ);
      this.drawPanel(ctx, τ);
      this.drawCorners(ctx, τ);
    } finally {
      ctx.restore();
    }
  }

  /**
   * Sticker panel: pops out of the mascot's side at hookIn (whole text at once, scale 0.25 -> 1.1 -> 1,
   * pivoting on its tail), settled at hookFull; the [highlighted] words then stamp (scale pulse).
   */
  private drawPanel(ctx: SKRSContext2D, τ: number): void {
    const T = this.timing;
    if (τ < T.hookIn) return;
    const L = this.layout;
    const c = this.spec.tokens.colors;
    const { x, y, w, h } = L.panel;
    const p = seg(τ, T.hookIn, T.hookFull);
    const k = lerp(0.25, 1, backOut(p));
    const cx = x + w / 2;
    const cy = y + h / 2;
    // Pivot: the tail's tip, so the panel grows out of the mascot.
    const px = L.feet.x + 24;
    const py = y + h + 52;
    ctx.save();
    ctx.globalAlpha = seg(τ, T.hookIn, T.hookIn + 0.05);
    ctx.translate(px, py);
    ctx.rotate(lerp(-0.09, -0.025, easeOut(p)));
    ctx.scale(k, k);
    ctx.translate(-px, -py);
    const shape = () => {
      ctx.beginPath();
      ctx.roundRect(x, y, w, h, 36);
      // Tail towards the mascot's head below.
      ctx.moveTo(cx - 46, y + h - 4);
      ctx.lineTo(L.feet.x + 24, y + h + 52);
      ctx.lineTo(cx + 46, y + h - 4);
      ctx.closePath();
    };
    ctx.save();
    ctx.translate(12, 14);
    shape();
    ctx.fillStyle = c.ink;
    ctx.fill();
    ctx.lineWidth = 18;
    ctx.strokeStyle = c.ink;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.restore();
    shape();
    ctx.lineWidth = 18;
    ctx.strokeStyle = c.ink;
    ctx.lineJoin = 'round';
    ctx.stroke();
    ctx.fillStyle = c.panel;
    ctx.fill();

    const f = L.font;
    ctx.font = fontOf(this.spec.tokens, f);
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const space = ctx.measureText(' ').width;
    const top = y + (h - L.lines.length * L.lineH) / 2;
    // The stamp: highlighted words punch to 1.3x and back right after the panel settles.
    const sk = seg(τ, T.hookFull, T.hookFull + 0.24);
    const stamp = 1 + 0.3 * Math.sin(Math.PI * sk) * (1 - 0.4 * sk);
    const stamps: Array<{ x: number; y: number }> = [];
    L.lines.forEach((line, i) => {
      const lw = line.reduce((s, wd) => s + wd.w, 0) + space * (line.length - 1);
      let wx = cx - lw / 2;
      const base = top + i * L.lineH + f * 0.86;
      for (const word of line) {
        if (word.hi) {
          const mx = wx + word.w / 2;
          const my = base - f * 0.36;
          ctx.save();
          ctx.translate(mx, my);
          ctx.scale(stamp, stamp);
          ctx.translate(-mx, -my);
          ctx.lineWidth = f * 0.2;
          ctx.strokeStyle = c.ink;
          ctx.lineJoin = 'round';
          ctx.strokeText(word.text, wx, base);
          ctx.fillStyle = c.highlight;
          ctx.fillText(word.text, wx, base);
          ctx.restore();
          stamps.push({ x: mx, y: my });
        } else {
          ctx.fillStyle = c.text;
          ctx.fillText(word.text, wx, base);
        }
        wx += word.w + space;
      }
    });
    ctx.restore();
    // Sparks off the stamped words (outside the panel's transform: they fly free).
    if (sk > 0 && sk < 1) {
      stamps.slice(0, 3).forEach((s, j) => {
        for (let r = 0; r < 6; r++) {
          const a = (r / 6) * TAU + j;
          const d = 40 + 150 * easeOut(sk);
          sparkle(ctx, s.x + Math.cos(a) * d * 1.6, s.y + Math.sin(a) * d * 0.7, 22 * (1 - sk) + 4, sk * 4 + r, r % 2 ? PALETTE.white : this.spec.tokens.colors.accent);
        }
      });
    }
  }

  /** Flies in from the left (on screen from frame 0), lands with "¡Ding!", talks, flies off up-right. */
  private drawMascot(ctx: SKRSContext2D, τ: number): void {
    const L = this.layout;
    const T = this.timing;
    const F = L.feet;
    const S = L.size;
    const accent = this.spec.tokens.colors.accent;
    const s: MState = { x: F.x, y: F.y, size: S, scale: 1, rot: 0, sx: 1, sy: 1, mirror: false, pose: this.m.pick('idle'), t: 0 };
    // From the left edge (half in frame on frame 0), a low hop under the panel to its spot.
    const P0 = { x: S * 0.05, y: F.y + 30 };
    const flight = (t: number) => {
      const u = easeOut(seg(t, 0, T.arrive));
      return { x: lerp(P0.x, F.x, u), y: lerp(P0.y, F.y, u) - 90 * Math.sin(Math.PI * u) };
    };
    const fly = this.m.has('fly') ? 'fly' : this.m.pick('celebrate', 'surprised', 'idle');
    if (τ < T.arrive) {
      const p = flight(τ);
      Object.assign(s, { x: p.x, y: p.y, rot: 0.25 * (1 - seg(τ, 0, T.arrive)), scale: 0.85 + 0.15 * seg(τ, 0, T.arrive), pose: fly, t: fly === 'fly' ? τ / this.m.seconds('fly') : 0.28 });
    } else if (τ < T.landEnd) {
      // The land pose's first 1.08 s (brake, fall, touchdown) played ~2x; else the surprised "¡Ding!".
      const land = this.m.has('land') ? 'land' : this.m.pick('surprised', 'idle');
      const k = seg(τ, T.arrive, T.landEnd);
      s.pose = land;
      s.t = land === 'land' ? (k * 1.08) / this.m.seconds('land') : 0.07 + 0.6 * k;
    } else {
      // Presenting the hook: the configured pose, else present > point > talk > idle.
      const talk = this.m.pick(this.spec.pose, 'present', 'point', 'talk', 'idle');
      s.pose = talk;
      s.t = (τ - T.landEnd) / this.m.seconds(talk);
    }
    if (τ >= T.touch) {
      const q = 1 - 0.22 * Math.exp(-(τ - T.touch) * 9) * Math.cos((τ - T.touch) * 26);
      Object.assign(s, { sy: q, sx: 1 + (1 - q) * 0.6 });
    }
    // Exit (soft transitions): a hop and away to the upper right, back in the flying pose. A punchy
    // hand-over pushes the mascot off with the whole frame instead.
    if (τ > T.exit && !isPunch(this.spec.transition)) {
      const e = easeIn(seg(τ, T.exit, this.spec.duration));
      Object.assign(s, { x: F.x + 900 * e, y: F.y - 1100 * e, rot: 0.5 * e, pose: fly, t: fly === 'fly' ? τ / this.m.seconds('fly') : 0.28 });
    }

    ring(ctx, F, seg(τ, T.touch, T.touch + 0.4), S * 1.1);
    dust(ctx, F, seg(τ, T.touch, T.touch + 0.5), S);
    this.m.draw(ctx, s);
    const head = { x: s.x, y: s.y - S * s.scale * 0.62 };
    rays(ctx, head, S * 0.36, seg(τ, T.touch, T.touch + 0.45));
    drawEmitter(ctx, τ, { from: 0, to: T.arrive, rate: 80, at: (te) => ({ x: flight(te).x - S * 0.15, y: flight(te).y - S * 0.35 }), life: 0.5, speed: 300, gravity: 800, size: 22, kinds: ['sparkle', 'dot'], colors: [PALETTE.yellow, PALETTE.white, accent], seed: 41 });
    drawEmitter(ctx, τ, { from: T.touch, count: 18, at: () => ({ x: F.x, y: F.y - 30 }), life: 0.7, speed: 1100, spread: [-Math.PI * 0.95, -Math.PI * 0.05], gravity: 2200, drag: 2.5, size: 24, kinds: ['sparkle', 'dot'], colors: [PALETTE.yellow, PALETTE.white, accent], seed: 42 });
  }

  /** Two sparkles twinkling on the panel's corners. */
  private drawCorners(ctx: SKRSContext2D, τ: number): void {
    if (τ < this.timing.hookFull) return;
    const accent = this.spec.tokens.colors.accent;
    const p = this.layout.panel;
    for (const [i, cx, cy] of [
      [0, p.x + 10, p.y + 6],
      [1, p.x + p.w - 10, p.y + p.h - 6],
    ] as const) {
      const ph = (τ * 1.7 + i * 0.5) % 1;
      sparkle(ctx, cx, cy, 30 * Math.sin(Math.PI * ph), ph * TAU * 0.25, i ? PALETTE.white : accent);
    }
  }
}

/** One frame as a canvas (tests, posters). */
export function introFrame(spec: IntroSpec, mascotCode: string, τ: number): Canvas {
  const canvas = createCanvas(OUT_W, OUT_H);
  const ctx = canvas.getContext('2d');
  new IntroScene(spec, mascotCode, ctx).draw(ctx, τ);
  return canvas;
}

/** Cache key of a rendered intro layer: what it shows + the mascot code + the drawing version. */
export const introKey = (spec: IntroSpec, mascotCode: string) => sha1(stableStringify({ spec, code: sha1(mascotCode), v: INTRO_VERSION })).slice(0, 10);

/** The intro layer for a clip in `dir` (work/<video>/overlays/<clip>-preroll-<key>.mov), rendered when missing. */
export async function ensureIntro(ffmpeg: string, dir: string, clipId: string, spec: IntroSpec, mascotCode: string): Promise<string> {
  const file = path.join(dir, `${clipId}-preroll-${introKey(spec, mascotCode)}.mov`);
  if (fs.existsSync(file)) return file;
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith(`${clipId}-preroll-`) || !f.endsWith('.mov')) continue;
      try {
        fs.rmSync(path.join(dir, f), { force: true });
      } catch {
        /* in use by a running render (Windows): left for the next prune */
      }
    }
  }
  await encodeAlphaMov(ffmpeg, spec.duration, (ctx) => new IntroScene(spec, mascotCode, ctx), file);
  return file;
}

// ---------------------------------------------------------------- ffmpeg graph pieces

/** What the render needs to put the intro in front of the clip. */
export interface IntroRender {
  /** The alpha layer (.mov). */
  file: string;
  duration: number;
  transition: string;
  transitionS: number;
  background: 'frame' | 'brand';
  /** #RRGGBB for `background: brand`. */
  backgroundColor: string;
  /** Seconds into the intro of the "ding"; null = no sound. */
  dingAt: number | null;
  /** Seconds into the output where the hand-over whoosh starts (introSfx); null/unset = none. */
  whooshAt?: number | null;
  /**
   * The file has its own sound (the narrated intro: the mascot's voice and card pops): mixed in from
   * the start and cut, with a short fade, where the clip starts (introAudioSource).
   */
  audio?: boolean;
}

/** The intro's own sound as an audio source, stereo 48 kHz, faded out and cut at `endS` (the clip's start). */
export function introAudioSource(file: string, endS: number): string {
  const fade = Math.min(0.08, endS);
  return `amovie='${filterPath(file)}',aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,afade=t=out:st=${Math.max(0, endS - fade).toFixed(3)}:d=${fade.toFixed(3)},atrim=0:${endS.toFixed(3)}`;
}

/** Seconds of the zoom punch before the hand-over starts (it keeps going through the push). */
const PUNCH_LEAD_S = 0.25;

/**
 * Video: put the intro in front of a graph that ends in `[v]` (the finished clip) and whose
 * `[ifrz]` label carries the clip's frames before captions/overlays (for the frozen background).
 * Ends in `[v]` again: intro, then the hand-over into the clip at `lead`: a plain xfade, or a
 * punchy one (PUNCH_FX: zoom punch on the intro, push, whip blur, white flash on the seam).
 */
export function introVideoGraph(graph: string, intro: IntroRender, fps: number): string {
  if (!/\[v\]$/.test(graph)) throw new Error('render: filtergraph must end with [v]');
  const lead = introLead(intro);
  const D = intro.duration.toFixed(3);
  const T = intro.transitionS;
  const fx = isPunch(intro.transition) ? PUNCH_FX[intro.transition]! : null;
  const bg =
    intro.background === 'brand'
      ? `[ifrz]trim=end_frame=1,setpts=PTS-STARTPTS,drawbox=c=${intro.backgroundColor.replace('#', '0x')}:t=fill,tpad=stop_mode=clone:stop_duration=${D}[ibg]`
      : `[ifrz]trim=end_frame=1,setpts=PTS-STARTPTS,gblur=sigma=18,eq=brightness=-0.18:saturation=0.85,tpad=stop_mode=clone:stop_duration=${D}[ibg]`;
  // Zoom punch: 1 until PUNCH_LEAD_S before the hand-over, then easing in to fx.zoom by the end of the intro.
  const zs = Math.max(0, lead - PUNCH_LEAD_S);
  const punch = fx
    ? `,zoompan=z='if(lt(on/${fps},${zs.toFixed(3)}),1,1+${(fx.zoom - 1).toFixed(3)}*pow(min(1,(on/${fps}-${zs.toFixed(3)})/${(intro.duration - zs).toFixed(3)}),2))':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=${OUT_W}x${OUT_H}:fps=${fps}`
    : '';
  const parts = [
    graph.replace(/\[v\]$/, '[vbody]'),
    bg,
    `movie='${filterPath(intro.file)}',setpts=PTS-STARTPTS[ilay]`,
    `[ibg][ilay]overlay=0:0:eof_action=pass,trim=duration=${D},fps=${fps}${punch},format=yuv420p,setsar=1,settb=AVTB[iv]`,
    `[vbody]fps=${fps},format=yuv420p,setsar=1,settb=AVTB[bv]`,
  ];
  const xf = `[iv][bv]xfade=transition=${fx ? fx.xfade : intro.transition}:duration=${T.toFixed(3)}:offset=${lead.toFixed(3)}`;
  if (!fx) return [...parts, `${xf}[v]`].join(';');
  const seam = lead + T / 2;
  const f3 = (v: number) => v.toFixed(3);
  // Whip blur on the fastest frames of the push (its middle 60%), along the push.
  const blur = fx.blur ? `,avgblur=sizeX=${fx.blur === 'x' ? 42 : 1}:sizeY=${fx.blur === 'y' ? 42 : 1}:enable='between(t,${f3(lead + T * 0.2)},${f3(lead + T * 0.8)})'` : '';
  // White flash peaking on the seam, gone ~0.25 s later.
  const flash = `,eq=brightness='${fx.flash.toFixed(2)}*exp(-abs(t-${f3(seam)})*16)':eval=frame:enable='between(t,${f3(seam - 0.1)},${f3(seam + 0.28)})'`;
  return [...parts, `${xf}${blur}${flash}[v]`].join(';');
}

/**
 * A short bright "ding" (bell partials, fast decay), stereo 48 kHz, starting `atS` into the output:
 * the mascot's signature "¡Ding!" when it lands.
 */
export function dingSource(atS: number): string {
  const expr = '0.16*(sin(2*PI*1568*t)+0.55*sin(2*PI*2352*t)+0.25*sin(2*PI*3920*t))*exp(-7*t)*min(1\\,t*400)';
  return `aevalsrc=exprs=${expr}|${expr}:s=48000:d=0.9,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=delays=${Math.round(atS * 1000)}:all=1`;
}

/**
 * A whoosh for the punchy hand-over: band-limited pink noise swelling for WHOOSH_PEAK_S, then
 * dying away (0.55 s), stereo 48 kHz, starting `atS` into the output (introSfx puts the peak on the seam).
 */
export function whooshSource(atS: number): string {
  return [
    'anoisesrc=d=0.55:c=pink:r=48000:a=0.6:seed=11',
    'highpass=f=350',
    'lowpass=f=5000',
    `afade=t=in:d=${WHOOSH_PEAK_S}:curve=exp`,
    `afade=t=out:st=${WHOOSH_PEAK_S}:d=${(0.55 - WHOOSH_PEAK_S).toFixed(2)}:curve=exp`,
    'pan=stereo|c0=c0|c1=c0',
    'aformat=sample_fmts=fltp:channel_layouts=stereo',
    `adelay=delays=${Math.round(atS * 1000)}:all=1`,
  ].join(',');
}
