import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas, type Canvas, type SKRSContext2D } from '@napi-rs/canvas';
import type { ClipOverlays } from './boundaries.js';
import { OVERLAY_VARIANTS, type OverlayMoment, type Profile } from './config.js';
import { bannerParts, SPLIT, splitBannerBox } from './layout.js';
import { BRANDS_DIR, mascotPaths, MASCOT_SIZE } from './mascot.js';
import { loadAnimation, type Animation } from './motion_gfx.js';
import { OUT_H, OUT_W, type ReframePlan } from './reframe/base.js';
import { sha1, stableStringify } from './util.js';

/**
 * Mascot overlays: the brand's character as one more layer of the render, on top of everything
 * (video, B-roll, captions, banner). Three moments per clip, each with several variations:
 *
 *   intro  (second 0)  the mascot flies in with trails, sparks and particles, lands and says the
 *                      clip's hook in a speech bubble (readable by ~0.8 s), then leaves. Against the
 *                      swipe in the first second.
 *   mid    (key moment) it pops in asking for a comment ("¿Sí o no? Coméntalo").
 *   outro  (last ~3 s)  call to action (follow / comment / save) until the clip ends.
 *
 * Everything is drawn with @napi-rs/canvas from the mascot's own code (brands/<brand>/mascot/mascot.js),
 * frame by frame as a pure function of time, so a re-render is identical. The flight is motion
 * (path, lean, spin, squash and stretch) over the existing poses; poses `fly` and `land` are used
 * when the mascot code has them. Mascot and bubble stay in the free band below the video (card and
 * split layouts) or below the captions (full-frame layouts), clear of the platform buttons, so
 * they never cover the speaker's face or the captions. Each overlay is encoded as a lossless
 * alpha .mov (QuickTime Animation) and composited with ffmpeg's overlay filter.
 */

export const OVERLAY_FPS = 30;
/** Bump when the drawing changes: cached overlay files are re-rendered. */
export const OVERLAY_VERSION = 2;
/**
 * Where the mascot's `land` pose is cut to the hold pose: inside its exact neutral stance
 * (1.08-1.65 s of the 3 s pose, brands/ingenio-empresario/brand.md); after 1.65 s it takes off again.
 */
export const LAND_NEUTRAL_S = 1.2;
/** Where mascot and bubble may sit: left of the TikTok/Shorts button rail, above the caption/description area. */
export const OVERLAY_SAFE = { left: 40, right: 940, bottom: 1720, minH: 300 };
/** Drawn canvas size at most: the character is ~60% of its canvas wide, so a third of the frame width at most (brand rule). */
export const MASCOT_MAX = 440;

/** Brand palette (brands/ingenio-empresario/brand.md). */
export const PALETTE = {
  yellow: '#FFE000',
  glass: '#FFF39C',
  cream: '#FFFDEB',
  orange: '#F7A21B',
  green: '#3FCF5A',
  greenDk: '#1F7A36',
  steel: '#AEBDCE',
  navy: '#2C3846',
  ink: '#161616',
  white: '#FFFFFF',
};

export type OverlayConfig = Profile['overlays'];
export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Pt {
  x: number;
  y: number;
}

export interface OverlaySpec {
  moment: OverlayMoment;
  variant: string;
  /** Speech bubble text ([brackets] = highlighted); '' = no bubble. */
  text: string;
  /** Clip-relative start, seconds. */
  at: number;
  duration: number;
  /** The band mascot and bubble live in (1080x1920 pixels). */
  zone: Box;
  brand: string;
}

type Side = 'left' | 'right' | 'center';
type BubbleStyle = 'round' | 'yellow' | 'burst' | 'tag' | 'thought';

/** Placement and look of each variation; `land` = seconds until the mascot is in place. */
interface VariantDef {
  side: Side;
  /** Side used when the band is too short to stack the bubble over the mascot. */
  fallback: 'left' | 'right';
  bubble: BubbleStyle;
  land: number;
}

const VARIANTS: Record<string, VariantDef> = {
  cometa: { side: 'left', fallback: 'left', bubble: 'round', land: 0.55 },
  meteoro: { side: 'center', fallback: 'right', bubble: 'burst', land: 0.42 },
  espiral: { side: 'right', fallback: 'right', bubble: 'tag', land: 0.6 },
  rebote: { side: 'center', fallback: 'left', bubble: 'yellow', land: 0.62 },
  asomo: { side: 'left', fallback: 'left', bubble: 'round', land: 0.32 },
  salto: { side: 'right', fallback: 'right', bubble: 'burst', land: 0.35 },
  pensando: { side: 'center', fallback: 'left', bubble: 'thought', land: 0.45 },
  saludo: { side: 'left', fallback: 'left', bubble: 'round', land: 0.6 },
  fiesta: { side: 'center', fallback: 'right', bubble: 'burst', land: 0.45 },
  senala: { side: 'left', fallback: 'left', bubble: 'tag', land: 0.35 },
};

/** One line per variation, for the review UI. */
export const VARIANT_LABELS: Record<string, string> = {
  cometa: 'Comet: swoops in on a flame trail with sparks, white bubble',
  meteoro: 'Meteor: drops straight down, impact with spark fountain, yellow shout bubble',
  espiral: 'Spiral: loops in spinning with a star trail and confetti, dark bubble',
  rebote: 'Bounce: launches from below with a flip and flying bills, yellow bubble',
  asomo: 'Peek: leans in from the side pointing at the bubble',
  salto: 'Pop-up: jumps up with the "Ding!" rays, shout bubble',
  pensando: 'Thinking: floats down with question marks, thought cloud',
  saludo: 'Wave: hops in and waves',
  fiesta: 'Party: drops in celebrating, confetti and bills',
  senala: 'Point: slides in and points at the follow/save buttons with an arrow',
};

// ---------------------------------------------------------------- planning (pure)

/**
 * The free band for mascot + bubble: below the video in the card and split layouts (the brand line
 * under it is covered while an overlay shows), below the captions in full-frame layouts.
 */
export function overlayZone(plan: ReframePlan, o: { banner: string; captionMarginV: number }): Box {
  let top: number;
  if (plan.kind === 'filter' && plan.split) {
    const b = splitBannerBox(o.banner);
    top = (b ? b.y + b.h : SPLIT.seam) + 24;
  } else if (plan.kind === 'filter' && plan.card) {
    top = plan.card.y + plan.card.h + 16;
  } else {
    top = OUT_H - o.captionMarginV + 40;
  }
  top = Math.round(Math.min(top, OVERLAY_SAFE.bottom - OVERLAY_SAFE.minH));
  return { x: OVERLAY_SAFE.left, y: top, w: OVERLAY_SAFE.right - OVERLAY_SAFE.left, h: OVERLAY_SAFE.bottom - top };
}

const strHash = (s: string) => parseInt(sha1(s).slice(0, 8), 16);

function resolveVariant(moment: OverlayMoment, choice: string, key: string): string | null {
  if (choice === 'none') return null;
  const list = OVERLAY_VARIANTS[moment] as readonly string[];
  if (list.includes(choice)) return choice;
  return list[strHash(`${key}:${moment}`) % list.length]!;
}

function pickText(texts: Record<string, string[]>, language: string | null, key: string): string {
  const lang = (language ?? 'es').slice(0, 2).toLowerCase();
  const list = texts[lang] ?? texts.es ?? Object.values(texts)[0] ?? [];
  return list.length ? list[strHash(key) % list.length]! : '';
}

export interface OverlayPlanInput {
  clip: { id: string; start: number; end: number; peak: number; overlays?: ClipOverlays };
  /** Rotation seed shared by the video's clips (the video id). */
  seed: string;
  cfg: OverlayConfig;
  /** The clip's hook (its banner text); the clip's own hookText wins. */
  hook: string;
  language: string | null;
  zone: Box;
}

/**
 * Which overlays a clip gets, when, and with which variation and text. "rotate" picks a variation
 * from the clip id, so neighbouring clips differ and a clip keeps its look across re-renders.
 * The mid-clip one goes just before the clip's peak when that is in the middle half, else at the
 * centre; it is dropped when the clip is too short to keep 2 s between appearances.
 */
export function planOverlays(o: OverlayPlanInput): OverlaySpec[] {
  const own = o.clip.overlays ?? {};
  if (!(own.enabled ?? o.cfg.enabled)) return [];
  const len = o.clip.end - o.clip.start;
  const key = `${o.seed}:${o.clip.id}`;
  const variantFor = (m: OverlayMoment) => {
    const choice = own[m] ?? (o.cfg[m].enabled ? o.cfg[m].variant : 'none');
    return resolveVariant(m, choice, key);
  };
  const r2 = (v: number) => Math.round(v * 100) / 100;
  const spec = (moment: OverlayMoment, variant: string, text: string, at: number, duration: number): OverlaySpec => ({
    moment,
    variant,
    text: text.replace(/\s+/g, ' ').trim(),
    at: r2(at),
    duration: r2(duration),
    zone: o.zone,
    brand: o.cfg.brand,
  });

  const out: OverlaySpec[] = [];
  const iv = variantFor('intro');
  const introD = o.cfg.intro.duration_s;
  const intro = iv && len >= introD + 1 ? spec('intro', iv, own.hookText ?? o.hook, 0, introD) : null;
  if (intro) out.push(intro);

  const ov = variantFor('outro');
  const outroD = o.cfg.outro.duration_s;
  const outro = ov && len >= outroD + (intro ? introD : 0) + 1 ? spec('outro', ov, own.ctaText ?? pickText(o.cfg.outro.texts, o.language, `${key}:cta`), len - outroD, outroD) : null;

  const mv = variantFor('mid');
  const midD = o.cfg.mid.duration_s;
  if (mv && len >= o.cfg.mid.min_clip_s) {
    const lo = (intro ? intro.duration : 0) + 2;
    const hi = (outro ? outro.at : len) - 2 - midD;
    if (hi >= lo) {
      const peak = o.clip.peak - o.clip.start;
      const want = peak > len * 0.25 && peak < len * 0.75 ? peak - 0.5 : len / 2 - midD / 2;
      out.push(spec('mid', mv, own.midText ?? pickText(o.cfg.mid.texts, o.language, `${key}:mid`), Math.min(hi, Math.max(lo, want)), midD));
    }
  }
  if (outro) out.push(outro);
  return out;
}

/** What a render used, for clips/<id>.meta.json and the review UI (stale check). */
export const overlaySummary = (specs: OverlaySpec[]) => specs.map((s) => ({ moment: s.moment, variant: s.variant, text: s.text, at: s.at, duration: s.duration }));

// ---------------------------------------------------------------- small math

const TAU = Math.PI * 2;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const seg = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const easeOut = (k: number) => 1 - Math.pow(1 - k, 3);
const easeIn = (k: number) => k * k * k;
const easeInOut = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
const backOut = (k: number) => 1 + 2.70158 * Math.pow(k - 1, 3) + 1.70158 * Math.pow(k - 1, 2);
const backIn = (k: number) => 2.70158 * k * k * k - 1.70158 * k * k;
const hash01 = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const qb = (a: Pt, c: Pt, b: Pt, u: number): Pt => ({ x: (1 - u) * (1 - u) * a.x + 2 * (1 - u) * u * c.x + u * u * b.x, y: (1 - u) * (1 - u) * a.y + 2 * (1 - u) * u * c.y + u * u * b.y });
/** Damped wobble after an impact at d = 0: 0.68 -> 1 (vertical squash factor). */
const squash = (d: number, amp: number) => (d < 0 ? 1 : 1 - amp * Math.exp(-d * 9) * Math.cos(d * 26));

// ---------------------------------------------------------------- mascot

/** Draws the brand mascot (its own code, any pose and phase) scaled, rotated and squashed. */
export class MascotDrawer {
  private readonly anims = new Map<string, Animation>();
  private readonly canvas = createCanvas(MASCOT_SIZE.w, MASCOT_SIZE.h);
  private readonly cctx = this.canvas.getContext('2d');
  readonly poses: Record<string, number>;

  constructor(private readonly code: string) {
    this.poses = loadAnimation(code, { palette: { bg: 'transparent' } }, MASCOT_SIZE).poses ?? {};
  }

  has(pose: string): boolean {
    return pose in this.poses;
  }

  /** The first of `names` the mascot has, else its first pose ('' when it has no POSES at all). */
  pick(...names: string[]): string {
    return names.find((n) => this.has(n)) ?? Object.keys(this.poses)[0] ?? '';
  }

  seconds(pose: string): number {
    return Math.max(0.5, this.poses[pose] ?? 2);
  }

  private anim(pose: string): Animation {
    let a = this.anims.get(pose);
    if (!a) {
      a = loadAnimation(this.code, { palette: { bg: 'transparent' }, pose }, MASCOT_SIZE);
      this.anims.set(pose, a);
    }
    return a;
  }

  /** `feet` = bottom centre; squash/stretch about the feet, rotation about the body centre. */
  draw(ctx: SKRSContext2D, s: MState): void {
    const size = s.size * s.scale;
    if (size < 4) return;
    this.anim(s.pose).frame(this.cctx, ((s.t % 1) + 1) % 1);
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.scale(s.sx, s.sy);
    ctx.translate(0, -0.42 * size);
    ctx.rotate(s.rot);
    if (s.mirror) ctx.scale(-1, 1);
    ctx.drawImage(this.canvas, -size / 2, -0.58 * size, size, size);
    ctx.restore();
  }
}

export interface MState {
  x: number;
  y: number;
  size: number;
  scale: number;
  rot: number;
  sx: number;
  sy: number;
  mirror: boolean;
  pose: string;
  t: number;
}

// ---------------------------------------------------------------- bubble layout

type Icon = 'follow' | 'save' | 'comment' | 'share' | 'like';
interface Word {
  text: string;
  hi: boolean;
  w: number;
}
interface BubbleLayout {
  box: Box;
  tail: Pt;
  font: number;
  lineH: number;
  lines: Word[][];
  style: BubbleStyle;
  icon: Icon | null;
  pad: { x: number; y: number };
  iconW: number;
}

export interface Composition {
  /** Mascot feet (bottom centre) and its drawn size. */
  feet: Pt;
  size: number;
  mirror: boolean;
  bubble: BubbleLayout | null;
}

const FONT = (px: number) => `bold ${px}px "Arial Black", Arial, sans-serif`;

/** The CTA icon a text asks for (follow, save, comment, share, like). */
export function iconFor(text: string): Icon | null {
  const t = text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  if (/\bsig|segui|follow|suscrib|subscrib/.test(t)) return 'follow';
  if (/guard|\bsave/.test(t)) return 'save';
  if (/coment|comment|\bdime\b|cuentame|tell me/.test(t)) return 'comment';
  if (/compart|\bshare|envia|pasa(se)?lo/.test(t)) return 'share';
  if (/\blike|me gusta/.test(t)) return 'like';
  return null;
}

/**
 * Shout bubble size vs its text block: the spikes' valleys (box / BURST_SPIKE) form an ellipse
 * through the block's corners (x sqrt 2) with a margin.
 */
const BURST_SPIKE = { x: 1.06, y: 1.14 };
const BURST = { x: Math.SQRT2 * BURST_SPIKE.x, y: Math.SQRT2 * BURST_SPIKE.y };

function padFor(style: BubbleStyle, f: number): { x: number; y: number } {
  if (style === 'burst') return { x: f * 1.05, y: f * 0.95 };
  if (style === 'thought') return { x: f * 0.9, y: f * 0.75 };
  return { x: f * 0.62, y: f * 0.45 };
}

/** Largest font (66 down to minFont) whose word-wrapped text fits maxW x maxH in at most 4 lines. */
function fitText(ctx: SKRSContext2D, text: string, maxW: number, maxH: number, style: BubbleStyle, icon: Icon | null, minFont: number, force: boolean) {
  const parts = bannerParts(text).flatMap((p) => p.text.split(/\s+/).filter(Boolean).map((w) => ({ text: w, hi: p.hi })));
  if (!parts.length) return null;
  let last: ReturnType<typeof layoutAt> | null = null;
  for (let f = 66; f >= minFont; f -= 2) {
    last = layoutAt(f);
    if (last && last.h <= maxH && last.lines.length <= 4) return last;
  }
  return force ? last : null;

  function layoutAt(f: number) {
    ctx.font = FONT(f);
    let pad = padFor(style, f);
    const iconW = icon ? Math.round(f * 1.45) : 0;
    // The shout bubble is a spiky ellipse: its valleys must still contain the text block.
    const innerW = style === 'burst' ? (maxW - 30) / BURST.x - iconW : maxW - 2 * pad.x - iconW;
    if (innerW < f * 3) return null;
    const space = ctx.measureText(' ').width;
    const lines: Word[][] = [];
    let cur: Word[] = [];
    let curW = 0;
    for (const p of parts) {
      const w = ctx.measureText(p.text).width;
      if (cur.length && curW + space + w > innerW) {
        lines.push(cur);
        cur = [];
        curW = 0;
      }
      curW += (cur.length ? space : 0) + w;
      cur.push({ ...p, w });
    }
    if (cur.length) lines.push(cur);
    const lineH = Math.round(f * 1.16);
    const textW = Math.max(...lines.map((l) => l.reduce((s, x) => s + x.w, 0) + space * (l.length - 1)));
    const textH = Math.max(lines.length * lineH, icon ? f * 1.25 : 0);
    let w = Math.round(textW + 2 * pad.x + iconW);
    let h = Math.round(textH + 2 * pad.y);
    if (style === 'burst') {
      w = Math.round((textW + iconW) * BURST.x + 30);
      h = Math.round(textH * BURST.y + 30);
      pad = { x: (w - textW - iconW) / 2, y: (h - textH) / 2 };
    }
    return { font: f, lineH, lines, pad, iconW, w, h };
  }
}

/**
 * Where mascot and bubble go inside the band: bubble stacked over a centred mascot when the band
 * is tall enough (card / split layouts), else side by side with the mascot on the variation's side
 * and the bubble's tail pointing at its head.
 */
export function compose(ctx: SKRSContext2D, zone: Box, text: string, variant: string, withIcon: boolean): Composition {
  const def = VARIANTS[variant] ?? VARIANTS.cometa!;
  const icon = withIcon ? iconFor(text) : null;
  const bottom = zone.y + zone.h;
  if (def.side === 'center' || !text) {
    const size = Math.round(Math.min(MASCOT_MAX, zone.h * 0.64));
    const availH = zone.h - size * 0.84 - 46;
    const fit = text ? fitText(ctx, text, zone.w, availH, def.bubble, icon, 52, false) : null;
    if (fit || !text) {
      const cx = zone.x + zone.w / 2;
      const feet = { x: cx, y: bottom };
      if (!fit) return { feet: { x: def.side === 'right' ? zone.x + zone.w - size * 0.36 : def.side === 'left' ? zone.x + size * 0.36 : cx, y: bottom }, size, mirror: def.side === 'right', bubble: null };
      const box = { x: Math.round(cx - fit.w / 2), y: Math.round(zone.y + Math.max(0, availH - fit.h) * 0.6), w: fit.w, h: fit.h };
      return { feet, size, mirror: false, bubble: { ...fit, box, tail: { x: cx + size * 0.05, y: bottom - size * 0.86 }, style: def.bubble, icon } };
    }
  }
  const side = def.side === 'center' ? def.fallback : def.side;
  const size = Math.round(Math.min(MASCOT_MAX * 0.95, zone.h * 0.98));
  const mw = size * 0.62;
  const gap = 34;
  // A long hook in a short band: the spiky shout bubble (more padding) becomes the round yellow one.
  let style = def.bubble;
  let fit = fitText(ctx, text, zone.w - mw - gap, zone.h - 10, style, icon, 40, style !== 'burst');
  if (!fit && style === 'burst') {
    style = 'yellow';
    fit = fitText(ctx, text, zone.w - mw - gap, zone.h - 10, style, icon, 40, true);
  }
  const feet = { x: side === 'left' ? zone.x + mw / 2 : zone.x + zone.w - mw / 2, y: bottom };
  if (!fit) return { feet, size, mirror: side === 'right', bubble: null };
  const box = {
    x: Math.round(side === 'left' ? zone.x + mw + gap : zone.x + zone.w - mw - gap - fit.w),
    y: Math.round(zone.y + Math.max(0, zone.h - fit.h) * 0.3),
    w: fit.w,
    h: fit.h,
  };
  const tail = { x: feet.x + (side === 'left' ? 1 : -1) * mw * 0.36, y: bottom - size * 0.62 };
  return { feet, size, mirror: side === 'right', bubble: { ...fit, box, tail, style, icon } };
}

// ---------------------------------------------------------------- drawing helpers (flat, thick ink outline: brand sticker style)

export function inkStroke(ctx: SKRSContext2D, w: number): void {
  ctx.lineWidth = w;
  ctx.strokeStyle = PALETTE.ink;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.stroke();
}

export function sparkle(ctx: SKRSContext2D, x: number, y: number, r: number, rot: number, fill: string): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.beginPath();
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * TAU;
    const rr = i % 2 ? r * 0.38 : r;
    ctx.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
  }
  ctx.closePath();
  inkStroke(ctx, Math.max(3, r * 0.34));
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

function blob(ctx: SKRSContext2D, x: number, y: number, r: number, fill: string, outline = true): void {
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.5, r), 0, TAU);
  if (outline) inkStroke(ctx, Math.max(3, r * 0.3));
  ctx.fillStyle = fill;
  ctx.fill();
}

function confettiBit(ctx: SKRSContext2D, x: number, y: number, s: number, rot: number, fill: string): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(1, Math.abs(Math.cos(rot * 2)) * 0.8 + 0.2);
  ctx.beginPath();
  ctx.rect(-s, -s * 0.55, 2 * s, 1.1 * s);
  inkStroke(ctx, Math.max(2.5, s * 0.3));
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

function billBit(ctx: SKRSContext2D, x: number, y: number, s: number, rot: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(Math.cos(rot * 1.7) * 0.7 + 0.3 * Math.sign(Math.cos(rot * 1.7) || 1), 1);
  ctx.beginPath();
  ctx.roundRect(-s, -s * 0.55, 2 * s, 1.1 * s, s * 0.15);
  inkStroke(ctx, Math.max(3, s * 0.18));
  ctx.fillStyle = PALETTE.green;
  ctx.fill();
  ctx.fillStyle = PALETTE.greenDk;
  ctx.font = `bold ${Math.round(s * 0.95)}px Arial`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('$', 0, s * 0.04);
  ctx.restore();
}

export type Kind = 'sparkle' | 'dot' | 'confetti' | 'bill';

/**
 * Particles as a pure function of time: emitted at fixed times along `at(te)` (continuous `rate`
 * per second between from..to, or `count` all at `from`), flying out with drag and gravity and
 * shrinking away (no alpha fades: flat brand style).
 */
export interface Emitter {
  from: number;
  to?: number;
  rate?: number;
  count?: number;
  at: (te: number) => Pt;
  life: number;
  speed: number;
  /** Direction range in radians (default all around). */
  spread?: [number, number];
  gravity: number;
  drag?: number;
  size: number;
  kinds: Kind[];
  colors: string[];
  seed: number;
}

export function drawEmitter(ctx: SKRSContext2D, τ: number, e: Emitter): void {
  const times: number[] = [];
  if (e.count) for (let i = 0; i < e.count; i++) times.push(e.from);
  else if (e.rate && e.to !== undefined) for (let te = e.from, i = 0; te <= Math.min(τ, e.to); i++, te = e.from + i / e.rate) times.push(te);
  const drag = e.drag ?? 3;
  times.forEach((te, i) => {
    const age = τ - te;
    if (age < 0 || age > e.life) return;
    const r = (k: number) => hash01(e.seed * 977 + i * 13.7 + k * 3.1);
    const ang = e.spread ? lerp(e.spread[0], e.spread[1], r(1)) : r(1) * TAU;
    const sp = e.speed * (0.35 + 0.65 * r(2));
    const disp = (sp * (1 - Math.exp(-drag * age))) / drag;
    const p0 = e.at(te);
    const x = p0.x + Math.cos(ang) * disp;
    const y = p0.y + Math.sin(ang) * disp + 0.5 * e.gravity * age * age;
    const f = age / e.life;
    const s = e.size * (0.55 + 0.45 * r(3)) * (1 - f * f);
    const rot = r(4) * TAU + age * (r(5) - 0.5) * 14;
    const kind = e.kinds[Math.floor(r(6) * e.kinds.length) % e.kinds.length]!;
    const color = e.colors[Math.floor(r(7) * e.colors.length) % e.colors.length]!;
    if (kind === 'sparkle') sparkle(ctx, x, y, s, rot, color);
    else if (kind === 'dot') blob(ctx, x, y, s * 0.5, color);
    else if (kind === 'confetti') confettiBit(ctx, x, y, s * 0.6, rot, color);
    else billBit(ctx, x, y, s, rot);
  });
}

/** Flame trail: blobs along the last ~0.2 s of the path, ink rim, orange, yellow core. */
export function flameTrail(ctx: SKRSContext2D, τ: number, at: (t: number) => Pt, from: number, to: number, width: number, colors = [PALETTE.orange, PALETTE.yellow]): void {
  const pts: Array<{ p: Pt; k: number }> = [];
  const n = 16;
  for (let i = n - 1; i >= 0; i--) {
    const t = τ - i * 0.013;
    if (t < from || t > to) continue;
    pts.push({ p: at(t), k: 1 - i / n });
  }
  if (pts.length < 2) return;
  for (const pass of [0, 1, 2]) {
    for (const { p, k } of pts) {
      const r = width * (0.25 + 0.75 * k) * (pass === 2 ? 0.5 : 1);
      ctx.beginPath();
      ctx.arc(p.x, p.y, pass === 0 ? r + 6 : r, 0, TAU);
      ctx.fillStyle = pass === 0 ? PALETTE.ink : pass === 1 ? colors[0]! : colors[1]!;
      ctx.fill();
    }
  }
}

/** Straight beam behind a falling body plus speed lines on both sides. */
function beamTrail(ctx: SKRSContext2D, head: Pt, len: number, width: number, seed: number): void {
  if (len < 8) return;
  const layers: Array<[string, number]> = [
    [PALETTE.ink, width + 12],
    [PALETTE.orange, width],
    [PALETTE.yellow, width * 0.62],
    [PALETTE.white, width * 0.26],
  ];
  for (const [color, w] of layers) {
    ctx.beginPath();
    ctx.moveTo(head.x - w / 2, head.y);
    ctx.lineTo(head.x, head.y - len);
    ctx.lineTo(head.x + w / 2, head.y);
    ctx.closePath();
    ctx.fillStyle = color;
    ctx.fill();
  }
  ctx.strokeStyle = PALETTE.ink;
  ctx.lineCap = 'round';
  ctx.lineWidth = 7;
  for (let j = 0; j < 6; j++) {
    const side = j % 2 ? 1 : -1;
    const x = head.x + side * (width * 0.9 + 30 * hash01(seed + j));
    const y0 = head.y - len * (0.2 + 0.4 * hash01(seed + j * 3));
    ctx.beginPath();
    ctx.moveTo(x, y0);
    ctx.lineTo(x, y0 - len * (0.25 + 0.3 * hash01(seed + j * 7)));
    ctx.stroke();
  }
}

/** Ground shockwave ring at the feet (expands, the line thins away). */
export function ring(ctx: SKRSContext2D, c: Pt, k: number, rx: number): void {
  if (k <= 0 || k >= 1) return;
  const e = easeOut(k);
  const r = rx * (0.25 + 0.75 * e);
  ctx.beginPath();
  ctx.ellipse(c.x, c.y - 6, r, r * 0.24, 0, 0, TAU);
  inkStroke(ctx, 18 * (1 - k) + 1);
  ctx.strokeStyle = PALETTE.yellow;
  ctx.lineWidth = 8 * (1 - k);
  ctx.stroke();
}

/** The logo's rays ("¡Ding!") bursting around the head. */
export function rays(ctx: SKRSContext2D, head: Pt, r0: number, k: number): void {
  if (k <= 0 || k >= 1) return;
  const len = r0 * 0.55 * Math.sin(Math.PI * k);
  const off = r0 * (1 + 0.35 * k);
  ctx.save();
  for (const deg of [-90, -50, -130, -12, -168, 25, 155]) {
    const a = (deg * Math.PI) / 180;
    ctx.beginPath();
    ctx.moveTo(head.x + Math.cos(a) * off, head.y + Math.sin(a) * off);
    ctx.lineTo(head.x + Math.cos(a) * (off + len), head.y + Math.sin(a) * (off + len));
    inkStroke(ctx, 15);
  }
  ctx.restore();
}

/** Dust puffs sliding out along the ground after a landing. */
export function dust(ctx: SKRSContext2D, feet: Pt, k: number, spread: number): void {
  if (k <= 0 || k >= 1) return;
  const e = easeOut(k);
  for (const side of [-1, 1]) {
    for (let i = 0; i < 3; i++) {
      const x = feet.x + side * (spread * 0.25 + spread * (0.35 + 0.3 * i) * e);
      const y = feet.y - 12 - 26 * e * (1 + i * 0.4);
      blob(ctx, x, y, (26 - i * 5) * (1 - k * k), i === 1 ? PALETTE.cream : PALETTE.white);
    }
  }
}

function cracks(ctx: SKRSContext2D, feet: Pt, k: number, w: number): void {
  if (k <= 0 || k >= 1) return;
  const len = w * Math.sin(Math.PI * Math.min(1, k * 1.4)) * (k > 0.7 ? 1 - (k - 0.7) / 0.3 : 1);
  ctx.save();
  for (const side of [-1, 1]) {
    ctx.beginPath();
    ctx.moveTo(feet.x + side * 20, feet.y - 4);
    for (let i = 1; i <= 4; i++) ctx.lineTo(feet.x + side * (20 + (len * i) / 4), feet.y - 4 + (i % 2 ? -10 : 6));
    inkStroke(ctx, 7);
  }
  ctx.restore();
}

function arrowRight(ctx: SKRSContext2D, x: number, y: number, s: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(-s, -s * 0.22);
  ctx.lineTo(s * 0.2, -s * 0.22);
  ctx.lineTo(s * 0.2, -s * 0.55);
  ctx.lineTo(s, 0);
  ctx.lineTo(s * 0.2, s * 0.55);
  ctx.lineTo(s * 0.2, s * 0.22);
  ctx.lineTo(-s, s * 0.22);
  ctx.closePath();
  inkStroke(ctx, 18);
  ctx.fillStyle = PALETTE.yellow;
  ctx.fill();
  ctx.restore();
}

function questionMark(ctx: SKRSContext2D, x: number, y: number, s: number, rot: number): void {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.font = `bold ${Math.round(s)}px "Arial Black", Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = s * 0.22;
  ctx.strokeStyle = PALETTE.ink;
  ctx.lineJoin = 'round';
  ctx.strokeText('?', 0, 0);
  ctx.fillStyle = PALETTE.yellow;
  ctx.fillText('?', 0, 0);
  ctx.restore();
}

// ---------------------------------------------------------------- speech bubble

function bubbleShape(ctx: SKRSContext2D, b: BubbleLayout): void {
  const { x, y, w, h } = b.box;
  const cx = x + w / 2;
  const cy = y + h / 2;
  ctx.beginPath();
  if (b.style === 'burst') {
    // Spiky shout: points around an ellipse, one long spike reaching the mascot.
    const n = 22;
    const rx = w / 2;
    const ry = h / 2;
    const tailA = Math.atan2((b.tail.y - cy) / ry, (b.tail.x - cx) / rx);
    let tailI = Math.round(((tailA + TAU) % TAU) / (TAU / n));
    if (tailI % 2) tailI = (tailI + 1) % n;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU;
      const out = i % 2 === 0;
      if (out && i === tailI) ctx.lineTo(b.tail.x, b.tail.y);
      else ctx.lineTo(cx + Math.cos(a) * (out ? rx : rx / BURST_SPIKE.x), cy + Math.sin(a) * (out ? ry : ry / BURST_SPIKE.y));
    }
    ctx.closePath();
    return;
  }
  if (b.style === 'thought') {
    // Cloud of overlapping circles; the tail is three shrinking puffs (drawn separately).
    const n = Math.max(8, Math.round((w + h) / 70));
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU;
      // Puffs stay inside the box (radius <= 40 around points 40 px in from the edge).
      const px = cx + Math.cos(a) * (w / 2 - 40);
      const py = cy + Math.sin(a) * (h / 2 - 40);
      const r = 32 + 8 * hash01(i + 3);
      ctx.moveTo(px + r, py);
      ctx.arc(px, py, r, 0, TAU);
    }
    ctx.moveTo(x + 20, y + 20);
    ctx.roundRect(x + 10, y + 10, w - 20, h - 20, Math.min(60, h / 2 - 10));
    return;
  }
  const r = Math.min(b.style === 'tag' ? 26 : 48, h / 2);
  ctx.roundRect(x, y, w, h, r);
  // Tail: a wedge from the edge nearest the mascot to the tip.
  const tx = b.tail.x;
  const ty = b.tail.y;
  if (ty > y + h) {
    const bx = Math.min(x + w - r - 40, Math.max(x + r + 40, tx));
    ctx.moveTo(bx - 34, y + h - 4);
    ctx.lineTo(tx, ty);
    ctx.lineTo(bx + 34, y + h - 4);
  } else {
    const ex = tx < x ? x + 4 : x + w - 4;
    const by = Math.min(y + h - r - 10, Math.max(y + r + 10, ty - 30));
    ctx.moveTo(ex, by - 30);
    ctx.lineTo(tx, ty);
    ctx.lineTo(ex, by + 30);
  }
  ctx.closePath();
}

function drawIcon(ctx: SKRSContext2D, icon: Icon, cx: number, cy: number, r: number): void {
  const fill = icon === 'follow' ? PALETTE.green : icon === 'like' ? PALETTE.orange : icon === 'save' ? PALETTE.yellow : PALETTE.white;
  blob(ctx, cx, cy, r, fill);
  ctx.save();
  ctx.translate(cx, cy);
  ctx.beginPath();
  if (icon === 'follow') {
    ctx.moveTo(-r * 0.5, 0);
    ctx.lineTo(r * 0.5, 0);
    ctx.moveTo(0, -r * 0.5);
    ctx.lineTo(0, r * 0.5);
    inkStroke(ctx, r * 0.4);
    ctx.strokeStyle = PALETTE.white;
    ctx.lineWidth = r * 0.2;
    ctx.stroke();
  } else if (icon === 'save') {
    ctx.moveTo(-r * 0.38, -r * 0.5);
    ctx.lineTo(r * 0.38, -r * 0.5);
    ctx.lineTo(r * 0.38, r * 0.55);
    ctx.lineTo(0, r * 0.25);
    ctx.lineTo(-r * 0.38, r * 0.55);
    ctx.closePath();
    inkStroke(ctx, r * 0.16);
    ctx.fillStyle = PALETTE.white;
    ctx.fill();
  } else if (icon === 'comment') {
    ctx.ellipse(0, -r * 0.05, r * 0.55, r * 0.4, 0, 0, TAU);
    ctx.moveTo(-r * 0.2, r * 0.25);
    ctx.lineTo(-r * 0.4, r * 0.55);
    ctx.lineTo(r * 0.05, r * 0.3);
    inkStroke(ctx, r * 0.14);
    ctx.fillStyle = PALETTE.yellow;
    ctx.fill();
    for (const dx of [-0.25, 0, 0.25]) blob(ctx, dx * r, -r * 0.05, r * 0.07, PALETTE.ink, false);
  } else if (icon === 'share') {
    ctx.moveTo(-r * 0.5, r * 0.4);
    ctx.quadraticCurveTo(-r * 0.4, -r * 0.2, r * 0.15, -r * 0.2);
    ctx.lineTo(r * 0.15, -r * 0.5);
    ctx.lineTo(r * 0.6, -r * 0.05);
    ctx.lineTo(r * 0.15, r * 0.35);
    ctx.lineTo(r * 0.15, r * 0.08);
    ctx.quadraticCurveTo(-r * 0.25, r * 0.05, -r * 0.5, r * 0.4);
    inkStroke(ctx, r * 0.14);
    ctx.fillStyle = PALETTE.green;
    ctx.fill();
  } else {
    ctx.moveTo(0, r * 0.5);
    ctx.bezierCurveTo(-r * 0.9, -r * 0.1, -r * 0.3, -r * 0.75, 0, -r * 0.25);
    ctx.bezierCurveTo(r * 0.3, -r * 0.75, r * 0.9, -r * 0.1, 0, r * 0.5);
    inkStroke(ctx, r * 0.14);
    ctx.fillStyle = PALETTE.white;
    ctx.fill();
  }
  ctx.restore();
}

/** Bubble at pop scale k (0..1+, about the tail tip): hard ink shadow, ink outline, text. */
function drawBubble(ctx: SKRSContext2D, b: BubbleLayout, k: number): void {
  if (k <= 0.01) return;
  const { x, y, w, h } = b.box;
  ctx.save();
  ctx.translate(b.tail.x, b.tail.y);
  ctx.scale(k, k);
  ctx.translate(-b.tail.x, -b.tail.y);
  const fill = b.style === 'tag' ? PALETTE.navy : b.style === 'yellow' || b.style === 'burst' ? PALETTE.yellow : PALETTE.white;
  // Hard offset shadow (sticker look), then a fat ink stroke under the fill = clean outline.
  ctx.save();
  ctx.translate(9, 11);
  bubbleShape(ctx, b);
  ctx.fillStyle = PALETTE.ink;
  ctx.fill();
  inkStroke(ctx, 16);
  ctx.restore();
  bubbleShape(ctx, b);
  inkStroke(ctx, 18);
  ctx.fillStyle = fill;
  ctx.fill();
  if (b.style === 'thought') {
    const base = { x: x + w / 2 + (b.tail.x - (x + w / 2)) * 0.25, y: y + h - 6 };
    for (let i = 1; i <= 3; i++) {
      const p = { x: lerp(base.x, b.tail.x, i / 3.4), y: lerp(base.y, b.tail.y, i / 3.4) };
      blob(ctx, p.x, p.y, 20 - i * 4.5, PALETTE.white);
    }
  }
  // Text, centred line by line; highlighted words per style.
  const f = b.font;
  ctx.font = FONT(f);
  ctx.textBaseline = 'alphabetic';
  ctx.textAlign = 'left';
  const space = ctx.measureText(' ').width;
  const textW = Math.max(...b.lines.map((l) => l.reduce((s, x2) => s + x2.w, 0) + space * (l.length - 1)));
  const left = x + b.pad.x + b.iconW;
  const top = y + (h - b.lines.length * b.lineH) / 2;
  if (b.icon) drawIcon(ctx, b.icon, x + b.pad.x + b.iconW * 0.4, y + h / 2, f * 0.62);
  b.lines.forEach((line, i) => {
    const lw = line.reduce((s, x2) => s + x2.w, 0) + space * (line.length - 1);
    let cx = left + (textW - lw) / 2;
    const base = top + i * b.lineH + f * 0.88;
    for (const word of line) {
      if (word.hi && (b.style === 'round' || b.style === 'thought')) {
        ctx.fillStyle = PALETTE.yellow;
        ctx.beginPath();
        ctx.roundRect(cx - 7, base - f * 0.82, word.w + 14, f * 0.98, 10);
        ctx.fill();
      }
      if (word.hi && (b.style === 'yellow' || b.style === 'burst')) {
        ctx.lineWidth = f * 0.2;
        ctx.strokeStyle = PALETTE.ink;
        ctx.lineJoin = 'round';
        ctx.strokeText(word.text, cx, base);
        ctx.fillStyle = PALETTE.white;
      } else if (b.style === 'tag') ctx.fillStyle = word.hi ? PALETTE.yellow : PALETTE.white;
      else ctx.fillStyle = PALETTE.ink;
      ctx.fillText(word.text, cx, base);
      cx += word.w + space;
    }
  });
  ctx.restore();
}

/** Bubble scale over time: pops in with overshoot at `inAt`, snaps away at `outAt` (null = stays). */
function bubbleK(τ: number, inAt: number, outAt: number | null): number {
  const k = backOut(seg(τ, inAt, inAt + 0.22));
  return outAt === null ? k : k * (1 - easeIn(seg(τ, outAt, outAt + 0.15)));
}

// ---------------------------------------------------------------- the scene

/** One overlay: composition fixed once, then any frame drawn as a pure function of time. */
export class OverlayScene {
  readonly comp: Composition;
  private readonly m: MascotDrawer;
  private readonly def: VariantDef;
  private readonly seed: number;

  constructor(
    readonly spec: OverlaySpec,
    mascotCode: string,
    measure: SKRSContext2D = createCanvas(8, 8).getContext('2d'),
  ) {
    this.m = new MascotDrawer(mascotCode);
    this.def = VARIANTS[spec.variant] ?? VARIANTS.cometa!;
    this.comp = compose(measure, spec.zone, spec.text, spec.variant, spec.moment !== 'intro');
    this.seed = strHash(`${spec.variant}:${spec.text}`) % 1000;
  }

  /** Clears the canvas (1080x1920) and draws the overlay at τ seconds into it. */
  draw(ctx: SKRSContext2D, τ: number): void {
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, OUT_W, OUT_H);
    ctx.restore();
    ctx.save();
    try {
      if (this.spec.moment === 'intro') this.intro(ctx, τ);
      else if (this.spec.moment === 'mid') this.mid(ctx, τ);
      else this.outro(ctx, τ);
    } finally {
      ctx.restore();
    }
  }

  private base(): MState {
    const c = this.comp;
    return { x: c.feet.x, y: c.feet.y, size: c.size, scale: 1, rot: 0, sx: 1, sy: 1, mirror: c.mirror, pose: this.m.pick('idle'), t: 0 };
  }

  /**
   * Pose after landing: `land` (or the surprised "¡Ding!") once, then the first of `hold` looping.
   * `land` is cut at its neutral stance (LAND_NEUTRAL_S): played in full it crouches and takes off
   * again while the mascot should stand by the bubble.
   */
  private afterLanding(d: number, ...hold: string[]): { pose: string; t: number } {
    const land = this.m.has('land') ? 'land' : this.m.pick('surprised', 'idle');
    const ls = this.m.seconds(land);
    const start = land === 'surprised' ? 0.07 : 0;
    const landDur = land === 'land' ? Math.min(LAND_NEUTRAL_S, ls) : ls * (1 - start);
    if (d < landDur) return { pose: land, t: start + d / ls };
    const hp = this.m.pick(...hold, 'idle');
    return { pose: hp, t: (d - landDur) / this.m.seconds(hp) };
  }

  /** Pose while flying: `fly` if the mascot has it, else celebrate with fists up (superhero). */
  private flying(τ: number): { pose: string; t: number } {
    if (this.m.has('fly')) return { pose: 'fly', t: τ / this.m.seconds('fly') };
    const p = this.m.pick('celebrate', 'surprised', 'idle');
    return { pose: p, t: p === 'celebrate' ? 0.28 + 0.12 * Math.sin(τ * 9) * 0.5 : 0.25 };
  }

  private head(s: MState): Pt {
    return { x: s.x, y: s.y - s.size * s.scale * 0.62 };
  }

  // -------------------------------------------------------------- intro: fly in, land, say the hook

  private intro(ctx: SKRSContext2D, τ: number): void {
    const { comp, def, spec } = this;
    const F = comp.feet;
    const S = comp.size;
    const TL = def.land;
    const D = spec.duration;
    const exitAt = D - 0.38;
    const s = this.base();
    const fx: Array<() => void> = [];
    const behind: Array<() => void> = [];
    let path: (t: number) => Pt = () => F;
    const dir = comp.mirror ? -1 : 1;

    if (spec.variant === 'meteoro') {
      const y0 = S * 0.62;
      path = (t) => ({ x: F.x + Math.sin(t * 30) * 6 * (1 - seg(t, 0, TL)), y: lerp(y0, F.y, easeIn(seg(t, 0, TL))) });
      if (τ < TL) {
        const p = path(τ);
        Object.assign(s, { x: p.x, y: p.y, sy: 1.3, sx: 0.82 });
        behind.push(() => beamTrail(ctx, { x: p.x, y: p.y - S * 0.35 }, Math.min(p.y - S * 0.35 + 60, 900), S * 0.42, this.seed));
      } else {
        const d = τ - TL;
        const q = squash(d, 0.45);
        Object.assign(s, { sy: q, sx: 1 + (1 - q) * 0.8 });
        behind.push(() => cracks(ctx, F, seg(τ, TL, TL + 0.9), S * 0.9));
        behind.push(() => ring(ctx, F, seg(τ, TL, TL + 0.4), S * 1.3));
        behind.push(() => ring(ctx, F, seg(τ, TL + 0.08, TL + 0.5), S * 0.9));
      }
      fx.push(() => drawEmitter(ctx, τ, { from: TL, count: 26, at: () => ({ x: F.x, y: F.y - 20 }), life: 0.75, speed: 1300, spread: [-Math.PI * 0.92, -Math.PI * 0.08], gravity: 2600, drag: 2.5, size: 24, kinds: ['sparkle', 'dot'], colors: [PALETTE.yellow, PALETTE.white, PALETTE.orange], seed: this.seed + 1 }));
    } else if (spec.variant === 'espiral') {
      const P0 = { x: OUT_W - 70, y: Math.max(170, F.y - 950) };
      path = (t) => {
        const u = easeOut(seg(t, 0, TL));
        const R = 230 * (1 - u);
        const a = TAU * 1.25 * u;
        return { x: lerp(P0.x, F.x, u) + R * Math.sin(a), y: lerp(P0.y, F.y, u) - R * (1 - Math.cos(a)) };
      };
      if (τ < TL) {
        const u = easeOut(seg(τ, 0, TL));
        const p = path(τ);
        Object.assign(s, { x: p.x, y: p.y, rot: -TAU * u, scale: 0.55 + 0.45 * u });
      } else {
        const q = squash(τ - TL, 0.3);
        Object.assign(s, { sy: q, sx: 1 + (1 - q) * 0.7 });
        behind.push(() => ring(ctx, F, seg(τ, TL, TL + 0.45), S * 1.1));
      }
      // Star trail: sparkles dropped along the loop that shrink where they were left.
      fx.push(() => drawEmitter(ctx, τ, { from: 0, to: TL, rate: 70, at: (te) => path(te), life: 0.45, speed: 60, gravity: 120, size: 22, kinds: ['sparkle'], colors: [PALETTE.yellow, PALETTE.white, PALETTE.green], seed: this.seed + 2 }));
      fx.push(() => drawEmitter(ctx, τ, { from: TL, count: 34, at: () => ({ x: F.x, y: F.y - S * 0.5 }), life: 1.1, speed: 900, spread: [-Math.PI, 0], gravity: 900, drag: 3.5, size: 22, kinds: ['confetti'], colors: [PALETTE.yellow, PALETTE.green, PALETTE.orange, PALETTE.white, PALETTE.steel], seed: this.seed + 3 }));
    } else if (spec.variant === 'rebote') {
      // Apex low enough that the head stays below the band's top (never over the video or captions).
      const P0 = { x: F.x - dir * 200, y: OUT_H + S * 0.05 };
      const apex = Math.min(F.y - 120, spec.zone.y + S * 0.8);
      const C = { x: (P0.x + F.x) / 2, y: 2 * apex - (P0.y + F.y) / 2 };
      path = (t) => qb(P0, C, F, seg(t, 0, TL));
      const contacts: Array<[number, number, number]> = [
        [TL, 0.3, 0],
        [TL + 0.28, 0.2, 90],
        [TL + 0.44, 0.12, 32],
      ];
      if (τ < TL) {
        const u = seg(τ, 0, TL);
        const p = path(τ);
        Object.assign(s, { x: p.x, y: p.y, rot: dir * TAU * easeInOut(u), sy: 1.12, sx: 0.92 });
      } else {
        const d = τ - TL;
        const hop = d < 0.28 ? 90 * 4 * (d / 0.28) * (1 - d / 0.28) : d < 0.44 ? 32 * 4 * ((d - 0.28) / 0.16) * (1 - (d - 0.28) / 0.16) : 0;
        const c = [...contacts].reverse().find(([t]) => τ >= t)!;
        const q = squash(τ - c[0], c[1]);
        Object.assign(s, { y: F.y - hop, sy: q, sx: 1 + (1 - q) * 0.7 });
        behind.push(() => dust(ctx, F, seg(τ, TL, TL + 0.5), S));
      }
      fx.push(() => drawEmitter(ctx, τ, { from: 0.02, count: 7, at: () => ({ x: P0.x, y: OUT_H - 40 }), life: 0.9, speed: 1500, spread: [-Math.PI * 0.75, -Math.PI * 0.25], gravity: 2200, drag: 1.5, size: 30, kinds: ['bill'], colors: [PALETTE.green], seed: this.seed + 4 }));
      fx.push(() => drawEmitter(ctx, τ, { from: TL, count: 8, at: () => ({ x: F.x, y: F.y - 40 }), life: 0.9, speed: 1100, spread: [-Math.PI * 0.95, -Math.PI * 0.05], gravity: 2000, drag: 2, size: 28, kinds: ['bill', 'sparkle'], colors: [PALETTE.yellow, PALETTE.white], seed: this.seed + 5 }));
      fx.push(() => drawEmitter(ctx, τ, { from: 0, to: TL, rate: 50, at: (te) => ({ x: path(te).x, y: path(te).y - S * 0.3 }), life: 0.35, speed: 160, gravity: 400, size: 16, kinds: ['sparkle'], colors: [PALETTE.yellow, PALETTE.white], seed: this.seed + 10 }));
    } else {
      // cometa: a swoop from the top corner on a flame trail, leaning into the curve.
      const P0 = comp.mirror ? { x: OUT_W - 40, y: Math.max(120, F.y - 1050) } : { x: 40, y: Math.max(120, F.y - 1050) };
      const C = { x: comp.mirror ? OUT_W * 0.02 : OUT_W * 0.98, y: P0.y + 140 };
      path = (t) => qb(P0, C, F, 1 - Math.pow(1 - seg(t, 0, TL), 2));
      if (τ < TL) {
        const u = seg(τ, 0, TL);
        const p = path(τ);
        const v = path(τ + 0.01);
        const lean = Math.max(-0.9, Math.min(0.9, Math.atan2(v.x - p.x, -(v.y - p.y)) * 0.6));
        Object.assign(s, { x: p.x, y: p.y, rot: lean * (1 - seg(τ, TL - 0.12, TL)), scale: 0.65 + 0.35 * u, sy: 1.2 - 0.2 * u, sx: 0.88 + 0.12 * u });
      } else {
        const q = squash(τ - TL, 0.32);
        Object.assign(s, { sy: q, sx: 1 + (1 - q) * 0.6 });
        behind.push(() => ring(ctx, F, seg(τ, TL, TL + 0.4), S * 1.2));
        behind.push(() => dust(ctx, F, seg(τ, TL, TL + 0.5), S * 1.1));
      }
      behind.push(() => flameTrail(ctx, τ, (t) => ({ x: path(t).x, y: path(t).y - S * 0.4 }), 0, TL, S * 0.2));
      fx.push(() => drawEmitter(ctx, τ, { from: 0, to: TL, rate: 90, at: (te) => ({ x: path(te).x, y: path(te).y - S * 0.4 }), life: 0.55, speed: 380, gravity: 900, size: 20, kinds: ['sparkle', 'dot'], colors: [PALETTE.yellow, PALETTE.white, PALETTE.orange], seed: this.seed + 6 }));
    }

    // Landing "¡Ding!" rays for everyone, then the pose sequence.
    if (τ >= TL) {
      const pose = this.afterLanding(τ - TL, 'talk', 'point');
      s.pose = pose.pose;
      s.t = pose.t;
      fx.push(() => rays(ctx, this.head(s), S * 0.36, seg(τ, TL, TL + 0.45)));
    } else Object.assign(s, this.flying(τ));

    // Exit.
    if (τ > exitAt) {
      const e = seg(τ, exitAt, D);
      if (spec.variant === 'meteoro') {
        s.scale *= Math.max(0, 1 - backIn(e));
        fx.push(() => drawEmitter(ctx, τ, { from: exitAt + 0.18, count: 12, at: () => ({ x: F.x, y: F.y - S * 0.45 }), life: 0.3, speed: 700, gravity: 0, size: 20, kinds: ['sparkle'], colors: [PALETTE.yellow, PALETTE.white], seed: this.seed + 7 }));
      } else if (spec.variant === 'espiral') {
        Object.assign(s, { rot: s.rot + TAU * 1.5 * easeIn(e), scale: s.scale * (1 - easeIn(e)), y: s.y - 220 * easeIn(e) });
      } else if (spec.variant === 'rebote') {
        Object.assign(s, { y: s.y - 70 * Math.sin(Math.PI * Math.min(1, e * 2)) * (e < 0.5 ? 1 : 0) + 1000 * easeIn(seg(e, 0.4, 1)) });
      } else {
        const k = easeIn(e);
        Object.assign(s, { x: s.x + dir * 700 * k, y: s.y - 1500 * k, rot: dir * 0.6 * k, sy: 1 + 0.5 * k, sx: 1 - 0.3 * k, pose: this.flying(τ).pose, t: this.flying(τ).t });
        const exitPath = (t: number) => {
          const kk = easeIn(seg(t, exitAt, D));
          return { x: F.x + dir * 700 * kk, y: F.y - 1500 * kk - S * 0.4 };
        };
        behind.push(() => flameTrail(ctx, τ, exitPath, exitAt, D, S * 0.18));
      }
    }

    for (const f of behind) f();
    this.m.draw(ctx, s);
    for (const f of fx) f();
    if (comp.bubble) drawBubble(ctx, comp.bubble, bubbleK(τ, TL - 0.04, exitAt - 0.06));
  }

  // -------------------------------------------------------------- mid-clip: pop in and ask for a comment

  private mid(ctx: SKRSContext2D, τ: number): void {
    const { comp, def, spec } = this;
    const F = comp.feet;
    const S = comp.size;
    const TL = def.land;
    const D = spec.duration;
    const exitAt = D - 0.3;
    const s = this.base();
    const fx: Array<() => void> = [];
    const ex = seg(τ, exitAt, D);
    if (spec.variant === 'salto') {
      const k = backOut(seg(τ, 0, TL));
      s.y = F.y + S * 1.1 * (1 - k) + S * 1.2 * easeIn(ex);
      const pose = τ < 0.05 ? { pose: this.m.pick('surprised', 'idle'), t: 0 } : this.afterLanding(τ - 0.05, 'idle');
      Object.assign(s, pose);
      fx.push(() => rays(ctx, this.head(s), S * 0.36, seg(τ, TL * 0.8, TL * 0.8 + 0.45)));
      fx.push(() => ring(ctx, F, seg(τ, TL, TL + 0.4), S));
    } else if (spec.variant === 'pensando') {
      const k = easeOut(seg(τ, 0, TL));
      s.y = F.y - 420 * (1 - k) - 300 * easeIn(ex);
      s.scale = 1 - 0.9 * easeIn(ex);
      s.rot = 0.07 * Math.sin(τ * 4);
      const p = this.m.pick('thinking', 'idle');
      Object.assign(s, { pose: p, t: τ / this.m.seconds(p) });
      for (let i = 0; i < 3; i++) {
        const born = 0.3 + i * 0.45;
        const age = τ - born;
        if (age > 0 && age < 1.4 && τ < exitAt) {
          const side = i % 2 ? 1 : -1;
          fx.push(() => questionMark(ctx, F.x + side * S * (0.42 + 0.1 * i), F.y - S * 0.75 - age * 90, 64 * Math.min(1, age * 5) * (1 - Math.pow(age / 1.4, 3)), 0.25 * Math.sin(age * 6) * side));
        }
      }
    } else {
      // asomo: leans in from the screen edge on its side.
      const fromX = comp.mirror ? OUT_W + S * 0.5 : -S * 0.5;
      const k = backOut(seg(τ, 0, TL));
      s.x = lerp(fromX, F.x, k) + (fromX - F.x) * easeIn(ex);
      s.rot = (comp.mirror ? -1 : 1) * 0.2 * (1 - seg(τ, 0, TL + 0.2));
      const p = this.m.pick('point', 'idle');
      Object.assign(s, { pose: p, t: τ / this.m.seconds(p) });
      fx.push(() => {
        for (let i = 0; i < 3; i++) {
          const ph = (τ * 1.6 + i / 3) % 1;
          if (τ > TL && τ < exitAt) sparkle(ctx, s.x + Math.cos(i * 2.1) * S * 0.45, s.y - S * (0.75 + 0.15 * Math.sin(i * 1.3)), 16 * Math.sin(Math.PI * ph), ph * 2, i === 1 ? PALETTE.white : PALETTE.yellow);
        }
      });
    }
    this.m.draw(ctx, s);
    for (const f of fx) f();
    if (comp.bubble) drawBubble(ctx, comp.bubble, bubbleK(τ, TL - 0.05, exitAt - 0.08));
  }

  // -------------------------------------------------------------- outro: call to action until the end

  private outro(ctx: SKRSContext2D, τ: number): void {
    const { comp, def, spec } = this;
    const F = comp.feet;
    const S = comp.size;
    const TL = def.land;
    const s = this.base();
    const fx: Array<() => void> = [];
    const behind: Array<() => void> = [];
    if (spec.variant === 'fiesta') {
      s.y = F.y - (F.y - Math.max(120, F.y - 900)) * (1 - easeIn(seg(τ, 0, TL)));
      if (τ >= TL) {
        const q = squash(τ - TL, 0.3);
        Object.assign(s, { sy: q, sx: 1 + (1 - q) * 0.7 });
      }
      const p = this.m.pick('celebrate', 'idle');
      Object.assign(s, { pose: p, t: τ / this.m.seconds(p) });
      behind.push(() => ring(ctx, F, seg(τ, TL, TL + 0.4), S * 1.1));
      const z = spec.zone;
      fx.push(() => drawEmitter(ctx, τ, { from: 0, to: spec.duration, rate: 26, at: (te) => ({ x: z.x + hash01(te * 91.7) * z.w, y: z.y - 40 }), life: 1.6, speed: 60, spread: [Math.PI * 0.4, Math.PI * 0.6], gravity: 260, drag: 1, size: 20, kinds: ['confetti'], colors: [PALETTE.yellow, PALETTE.green, PALETTE.orange, PALETTE.white], seed: this.seed + 8 }));
      fx.push(() => drawEmitter(ctx, τ, { from: TL, count: 9, at: () => ({ x: F.x, y: F.y - S * 0.6 }), life: 1.1, speed: 1000, spread: [-Math.PI * 0.95, -Math.PI * 0.05], gravity: 1500, drag: 2, size: 30, kinds: ['bill'], colors: [PALETTE.green], seed: this.seed + 9 }));
    } else if (spec.variant === 'senala') {
      const fromX = comp.mirror ? OUT_W + S * 0.5 : -S * 0.5;
      s.x = lerp(fromX, F.x, backOut(seg(τ, 0, TL)));
      const p = this.m.pick('point', 'idle');
      Object.assign(s, { pose: p, t: τ / this.m.seconds(p) });
      // A bouncing arrow at the button rail (follow / like / save live there on TikTok and Shorts).
      if (comp.bubble) {
        const b = comp.bubble.box;
        const ax = Math.min(OVERLAY_SAFE.right + 70, b.x + b.w + 80) + 18 * Math.sin(τ * 10);
        const ay = b.y + b.h / 2;
        fx.push(() => arrowRight(ctx, ax, ay, 60 * backOut(seg(τ, TL + 0.15, TL + 0.4))));
      }
    } else {
      // saludo: two hops in from the far side, then waves.
      const fromX = comp.mirror ? -S * 0.6 : OUT_W + S * 0.3;
      const u = seg(τ, 0, TL);
      s.x = lerp(fromX, F.x, easeOut(u));
      s.y = F.y - Math.abs(Math.sin(Math.PI * 2 * u)) * 120 * (1 - u * 0.5);
      if (τ >= TL) {
        const q = squash(τ - TL, 0.22);
        Object.assign(s, { sy: q, sx: 1 + (1 - q) * 0.7 });
        const p = this.m.pick('wave', 'idle');
        Object.assign(s, { pose: p, t: (τ - TL) / this.m.seconds(p) });
      } else Object.assign(s, { pose: this.m.pick('idle'), t: τ });
      behind.push(() => dust(ctx, F, seg(τ, TL, TL + 0.45), S * 0.9));
    }
    for (const f of behind) f();
    this.m.draw(ctx, s);
    for (const f of fx) f();
    if (comp.bubble) drawBubble(ctx, comp.bubble, bubbleK(τ, TL - 0.05, null));
  }
}

// ---------------------------------------------------------------- files and rendering

/** The brand's mascot code, or null when the brand has none. */
export function loadMascotCode(brand: string, dir = BRANDS_DIR): string | null {
  const file = mascotPaths(brand, dir).code;
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
}

/** One frame as a canvas (tests, posters). */
export function overlayFrame(spec: OverlaySpec, mascotCode: string, τ: number): Canvas {
  const canvas = createCanvas(OUT_W, OUT_H);
  const ctx = canvas.getContext('2d');
  new OverlayScene(spec, mascotCode, ctx).draw(ctx, τ);
  return canvas;
}

/**
 * Render an overlay to a 1080x1920 QuickTime Animation .mov with alpha (lossless, mostly empty
 * frames compress to almost nothing, and ffmpeg's native decoder keeps the alpha, unlike VP9).
 */
export async function renderOverlay(ffmpeg: string, spec: OverlaySpec, mascotCode: string, out: string, opts: { fps?: number } = {}): Promise<void> {
  await encodeAlphaMov(ffmpeg, spec.duration, (ctx) => new OverlayScene(spec, mascotCode, ctx), out, opts);
}

/**
 * Encode a 1080x1920 alpha scene (anything that draws a frame as a pure function of time) to a
 * QuickTime Animation .mov, frame by frame through ffmpeg's stdin. Written to .part and renamed.
 */
export async function encodeAlphaMov(
  ffmpeg: string,
  durationS: number,
  makeScene: (ctx: SKRSContext2D) => { draw(ctx: SKRSContext2D, τ: number): void },
  out: string,
  opts: { fps?: number } = {},
): Promise<void> {
  const fps = opts.fps ?? OVERLAY_FPS;
  const n = Math.max(1, Math.round(durationS * fps));
  const canvas = createCanvas(OUT_W, OUT_H);
  const ctx = canvas.getContext('2d');
  const scene = makeScene(ctx);
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const tmp = `${out}.part.mov`;
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${OUT_W}x${OUT_H}`, '-r', String(fps), '-i', 'pipe:0', '-c:v', 'qtrle', '-pix_fmt', 'argb', tmp];
  const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  const err: string[] = [];
  child.stderr.setEncoding('utf8').on('data', (d: string) => err.push(d));
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}: ${err.join('').slice(-800)}`))));
  });
  try {
    for (let i = 0; i < n; i++) {
      scene.draw(ctx, i / fps);
      const px = Buffer.from(ctx.getImageData(0, 0, OUT_W, OUT_H).data.buffer);
      if (!child.stdin.write(px)) await new Promise((r) => child.stdin.once('drain', r));
    }
  } catch (e) {
    child.stdin.destroy();
    child.kill();
    await done.catch(() => {});
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  child.stdin.end();
  await done;
  fs.renameSync(tmp, out);
}

/** Cache key of a rendered overlay: what it shows + the mascot code + the drawing version. */
export const overlayKey = (spec: OverlaySpec, mascotCode: string) => sha1(stableStringify({ spec, code: sha1(mascotCode), v: OVERLAY_VERSION })).slice(0, 10);

/**
 * The overlay file for a clip's spec in `dir` (work/<video>/overlays), rendered when missing.
 * Older files of the same clip and moment are removed.
 */
export async function ensureOverlay(ffmpeg: string, dir: string, clipId: string, spec: OverlaySpec, mascotCode: string): Promise<string> {
  const file = path.join(dir, `${clipId}-${spec.moment}-${overlayKey(spec, mascotCode)}.mov`);
  if (fs.existsSync(file)) return file;
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      if (!f.startsWith(`${clipId}-${spec.moment}-`) || !f.endsWith('.mov')) continue;
      try {
        fs.rmSync(path.join(dir, f), { force: true });
      } catch {
        /* in use by a running render (Windows): left for the next prune */
      }
    }
  }
  await renderOverlay(ffmpeg, spec, mascotCode, file);
  return file;
}
