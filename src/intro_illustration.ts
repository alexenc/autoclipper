import type { SKRSContext2D } from '@napi-rs/canvas';
import { ILLUSTRATION_KINDS, type IllustrationKind } from './config.js';
import { PALETTE, sparkle } from './overlays.js';
import { normalizeWord } from './transcript.js';

/**
 * The narrated intro's illustration: a short cartoon in the empty middle of the page (between the
 * caption at the top and the mascot at the bottom-left) that acts out the title, then pays off with
 * a money burst and bills raining down. Picked from the title's words:
 *
 *   tree    crops and farms ("pistachos", "olivos", "finca"): an axe chops the tree (3 chops, the
 *           notch grows), it falls, hits the ground with dust, and money bursts out of its crown.
 *           The fruit on it follows the word (pistachio, almond, olive, orange, apple, lemon, avocado;
 *           coins on a plain "árbol").
 *   house   real estate ("vivienda", "pisos", "alquiler"): the house builds up (walls, roof, door,
 *           lit windows), then money bursts out of the chimney.
 *   chart   business growth ("facturar", "vender", "negocio"): bars grow, an arrow climbs past them
 *           and money bursts from its tip.
 *   money   the fallback: the title's number counting up on a card ("0" -> "1500 millones") then a
 *           money burst; without a number, a money bag that drops in and bursts open.
 *
 * Every scene is a pure function of time, timed to the intro: the build-up takes the first ~half of
 * the voice, the burst lands before the voice ends, the bills keep falling until the hand-over.
 * Flat cartoon look of the reels (src/reel_scene.ts): ink outlines, hard ink shadows, the brand
 * palette (money greens, orange, steel). It is drawn under the mascot and clipped to its area, so it
 * never covers the caption or the mascot.
 */

export { ILLUSTRATION_KINDS, type IllustrationKind };

/** Bump when the drawing changes: cached narrated intros with an illustration are re-rendered. */
export const ILLUSTRATION_VERSION = 1;

export const FRUITS = ['pistachio', 'almond', 'olive', 'orange', 'apple', 'lemon', 'avocado', 'coin'] as const;
export type Fruit = (typeof FRUITS)[number];

/** A number from the title, for the money counter ("1500 millones" -> 1500 + "millones"). */
export interface TitleNumber {
  value: number;
  /** How many decimals it is written with. */
  decimals: number;
  /** Thousands separator as written ("1.500" -> "."), or "" for none. */
  group: string;
  /** Decimal separator as written ("1,5" -> ","). */
  point: string;
  /** What follows it: "millones", "k", "€", "euros"... ("" = nothing). */
  unit: string;
}

export interface Illustration {
  kind: IllustrationKind;
  /** tree: what grows on it. */
  fruit: Fruit;
  /** The title's first number (the money counter shows it), or null. */
  number: TitleNumber | null;
  /** The symbol on the bills. */
  currency: '€' | '$';
  /** The words that decided the pick (review UI, tests). */
  why: string[];
  v: number;
}

// ---------------------------------------------------------------- picking (pure)

const words = (list: string) => new Set(list.split(/\s+/).filter(Boolean));

const FRUIT_WORDS: Array<[Fruit, Set<string>]> = [
  ['pistachio', words('pistacho pistachos pistachero pistacheros pistachio pistachios')],
  ['almond', words('almendra almendras almendro almendros almond almonds')],
  ['olive', words('olivo olivos oliva olivas olivar olivares aceituna aceitunas aceite olive olives')],
  ['orange', words('naranja naranjas naranjo naranjos citrico citricos orange oranges')],
  ['apple', words('manzana manzanas manzano manzanos apple apples')],
  ['lemon', words('limon limones limonero limoneros lemon lemons')],
  ['avocado', words('aguacate aguacates avocado avocados')],
];
const TREE = words(
  'arbol arboles campo campos finca fincas cultivo cultivos cultivar agricultura agricola agricultor agricultores cosecha cosechas plantacion plantaciones frutal frutales fruta frutas hectarea hectareas agro tree trees farm farms farming crop crops harvest orchard orchards plantation',
);
const HOUSE = words(
  'vivienda viviendas casa casas piso pisos inmueble inmuebles inmobiliario inmobiliaria inmobiliarias inmobiliarios alquiler alquileres alquilar hipoteca hipotecas apartamento apartamentos edificio edificios propiedad propiedades ladrillo chalet tokenizacion tokenizada tokenizado house houses home homes property properties rent rental mortgage apartment apartments realestate',
);
const GROWTH = words(
  'crecer crece crecimiento facturar factura facturan facturacion facturando venta ventas vender vende venden vendiendo negocio negocios empresa empresas escalar invertir inversion inversiones inversor bolsa acciones rentabilidad beneficio beneficios ganancias emprender emprendedor startup growth grow revenue sales sell selling business invest investing investment stocks profit scale',
);
const MONEY = words(
  'dinero millones millon mil euros euro dolares dolar gana ganar ganan gano cobra cobrar cobran sueldo salario rico ricos millonario millonarios pasta cuesta cuestan vale valen precio money million millions billion rich salary earn earns cost price cash',
);

const NUMBER = /(\d+(?:[.,]\d+)*)\s*(k\b|m\b|mm\b|millones\b|millón\b|millon\b|mil\b|billones\b|€|euros?\b|\$|dólares\b|dolares\b|million\b|millions\b|billion\b|%)?/i;

/** The first number in the text, as written ("1.500", "1,5", "700k"), or null. */
export function titleNumber(text: string): TitleNumber | null {
  const m = NUMBER.exec(text);
  if (!m) return null;
  const raw = m[1]!;
  let value: number;
  let decimals = 0;
  let group = '';
  let point = ',';
  if (/^\d{1,3}([.,])\d{3}(\1\d{3})*$/.test(raw)) {
    group = raw[raw.search(/[.,]/)]!;
    point = group === '.' ? ',' : '.';
    value = Number(raw.replace(/[.,]/g, ''));
  } else if (/^\d+[.,]\d{1,2}$/.test(raw)) {
    point = raw.includes(',') ? ',' : '.';
    decimals = raw.length - raw.search(/[.,]/) - 1;
    value = Number(raw.replace(',', '.'));
  } else value = Number(raw.replace(/[.,]/g, ''));
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = (m[2] ?? '').toLowerCase();
  return { value, decimals, group, point, unit: unit === 'millón' || unit === 'millon' ? 'millón' : unit };
}

/** The counter's text at a value (as the title writes its number). */
export function formatNumber(n: TitleNumber, v: number): string {
  const fixed = v.toFixed(n.decimals);
  const [int, dec] = fixed.split('.');
  const grouped = n.group ? int!.replace(/\B(?=(\d{3})+(?!\d))/g, n.group) : int!;
  return dec ? `${grouped}${n.point}${dec}` : grouped;
}

/**
 * The illustration for a title (the texts in order of weight: spoken hook, banner, clip title).
 * `force` = a kind picked by the human; 'auto' = from the words: crops -> tree, real estate ->
 * house, growth/sales -> chart, else money (the reusable fallback).
 */
export function pickIllustration(texts: string[], force: 'auto' | IllustrationKind = 'auto', language: string | null = 'es'): Illustration {
  const all = texts.filter(Boolean).join(' ');
  const toks = normalizeWord(all).split(' ').filter(Boolean);
  const hit = (set: Set<string>) => [...new Set(toks.filter((t) => set.has(t)))];
  const fruitHit = FRUIT_WORDS.map(([f, set]) => ({ f, w: hit(set) })).find((x) => x.w.length);
  const treeW = hit(TREE);
  const houseW = hit(HOUSE);
  const growthW = hit(GROWTH);
  const moneyW = hit(MONEY);
  const number = texts.map(titleNumber).find((n) => n) ?? null;
  const currency = /\$|dolar|dólar|dollar/i.test(all) || (language === 'en' && !/€|euro/i.test(all)) ? '$' : '€';
  const base = { fruit: (fruitHit?.f ?? 'coin') as Fruit, number, currency: currency as Illustration['currency'], v: ILLUSTRATION_VERSION };
  if (force !== 'auto') return { ...base, kind: force, why: ['picked'] };
  if (fruitHit || treeW.length) return { ...base, kind: 'tree', why: [...(fruitHit?.w ?? []), ...treeW].slice(0, 3) };
  if (houseW.length) return { ...base, kind: 'house', why: houseW.slice(0, 3) };
  if (growthW.length) return { ...base, kind: 'chart', why: growthW.slice(0, 3) };
  return { ...base, kind: 'money', why: [...moneyW, ...(number ? [formatNumber(number, number.value)] : [])].slice(0, 3) };
}

// ---------------------------------------------------------------- timing (pure)

/** When the beats happen (seconds), from how long the illustration has (`span`: until the voice ends). */
export function illustrationTiming(kind: IllustrationKind, span: number) {
  const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
  if (kind === 'tree') {
    const t0 = 0.25;
    const cutEnd = clamp(0.45 * span, 1.0, 2.4);
    const P = (cutEnd - t0) / 3;
    const chops = [0, 1, 2].map((i) => r3(t0 + (i + 0.3) * P));
    const fallStart = r3(chops[2]! + 0.12);
    const fallS = clamp(0.18 * span, 0.45, 0.8);
    return { chops, period: P, fallStart, climax: r3(fallStart + fallS) };
  }
  const climax = r3(clamp((kind === 'chart' ? 0.6 : kind === 'house' ? 0.55 : 0.5) * span, 1.1, 3.0));
  return { chops: [] as number[], period: 0, fallStart: climax, climax };
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

// ---------------------------------------------------------------- drawing

export interface IllustrationColors {
  ink: string;
  accent: string;
  card: string;
  decor: string;
  muted: string;
}

interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** The design space every scene is drawn in, fitted (bottom-centred) into the stage. */
const DW = 960;
const DH = 800;
const GROUND = 742;

const TAU = Math.PI * 2;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const seg = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;
const easeOut = (k: number) => 1 - Math.pow(1 - k, 3);
const easeIn = (k: number) => k * k * k;
const easeInOut = (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2);
const backOut = (k: number) => 1 + 2.70158 * Math.pow(k - 1, 3) + 1.70158 * Math.pow(k - 1, 2);
const hash01 = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};
const DISPLAY = (px: number) => `${Math.round(px)}px "Reel Display", "Arial Black", sans-serif`;
const BOLD = (px: number) => `bold ${Math.round(px)}px "Reel Bold", Arial, sans-serif`;

const WOOD = '#A0673A';
const WOOD_DK = '#7A4A26';
const WOOD_CUT = '#F2D7A6';
const DUST = '#F7F0E0';

/** Position under a launch with linear drag (k) and gravity (g): terminal fall speed g/k. */
function flight(x0: number, y0: number, vx: number, vy: number, t: number, k: number, g: number): { x: number; y: number } {
  const e = (1 - Math.exp(-k * t)) / k;
  return { x: x0 + vx * e, y: y0 + (vy - g / k) * e + (g / k) * t };
}

interface Bill {
  /** Launch time (absolute seconds). */
  at: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  k: number;
  g: number;
  ph: number;
  coin: boolean;
  size: number;
}

/** Where the scene may draw (1080x1920 px): the stage (the scene itself) and how far down falling bills may go. */
export interface IllustrationArea {
  stage: Box;
  /** Bills fade out above this line (the mascot, drawn on top, hides the ones behind it). */
  bottom: number;
}

export class IllustrationScene {
  readonly timing: ReturnType<typeof illustrationTiming>;
  private readonly k: number;
  private readonly ox: number;
  private readonly oy: number;
  private readonly bills: Bill[];
  private readonly treeAngle: number;

  /**
   * `span`: seconds the build-up and the burst must fit in (until the voice ends); `until`: when the
   * illustration leaves (the next scene's cards, or the end of the intro), fading out if `fade`.
   */
  constructor(
    readonly ill: Illustration,
    readonly area: IllustrationArea,
    readonly when: { span: number; until: number; fade: boolean },
    readonly C: IllustrationColors,
  ) {
    this.timing = illustrationTiming(ill.kind, when.span);
    const s = area.stage;
    this.k = Math.min(s.w / DW, s.h / DH);
    this.ox = s.x + (s.w - DW * this.k) / 2;
    this.oy = s.y + s.h - DH * this.k;
    this.treeAngle = restingAngle();
    this.bills = this.planBills();
  }

  /** Times of the sounds: a knock per chop, a thud when the tree lands, a pop on the burst. */
  sfx(): Array<{ t: number; kind: 'pop' | 'thud' }> {
    const T = this.timing;
    const ev: Array<{ t: number; kind: 'pop' | 'thud' }> = T.chops.map((t) => ({ t, kind: 'pop' as const }));
    if (this.ill.kind === 'tree') ev.push({ t: T.climax, kind: 'thud' });
    if (T.climax < this.when.until) ev.push({ t: T.climax + 0.02, kind: 'pop' });
    return ev;
  }

  /** The stage's top-left and scale (tests). */
  get transform() {
    return { k: this.k, ox: this.ox, oy: this.oy };
  }

  /** Where the burst comes out (design space). */
  private source(): { x: number; y: number } {
    switch (this.ill.kind) {
      case 'tree': {
        const c = rotateAbout(CANOPY_C, HINGE, this.treeAngle);
        return { x: c.x, y: c.y - 30 };
      }
      case 'house':
        return { x: 605, y: 300 };
      case 'chart':
        return { x: ARROW[ARROW.length - 1]![0], y: ARROW[ARROW.length - 1]![1] };
      case 'money':
        // Out of the card's top edge (the number stays readable), or out of the bag's neck.
        return { x: DW / 2, y: this.ill.number ? 250 : 450 };
    }
  }

  private planBills(): Bill[] {
    const T = this.timing;
    const src = this.source();
    const out: Bill[] = [];
    // Burst: bills fanned upwards, leaning away from the nearer side edge, a few coins.
    const n = 30;
    const mid = -Math.PI / 2 - 0.7 * ((src.x - DW / 2) / (DW / 2));
    // Room above the source: a bill rises less than vy/k, so capping vy keeps the burst under the caption.
    const room = Math.max(120, src.y - (this.area.stage.y - this.oy) / this.k - 50);
    for (let i = 0; i < n; i++) {
      // Spread evenly over the fan (jittered), so the bills fly apart instead of clumping.
      const a = mid + lerp(-0.4, 0.4, (i + hash01(i * 3.1 + 1)) / n) * Math.PI;
      const sp = lerp(750, 1350, hash01(i * 5.7 + 2));
      const coin = i % 5 === 4;
      const k = coin ? 1.4 : 1.9;
      const x = src.x + (hash01(i + 9) - 0.5) * 60;
      out.push({
        at: T.climax + 0.1 * hash01(i * 2.3 + 3),
        x,
        y: src.y + (hash01(i + 19) - 0.5) * 40,
        // Never carried past the stage's sides (a bill drifts vx/k at most).
        vx: Math.min((DW - 70 - x) * k, Math.max((70 - x) * k, Math.cos(a) * sp)),
        vy: Math.max(-room * k * 1.4, Math.sin(a) * sp),
        k,
        g: coin ? 1700 : 560,
        ph: hash01(i * 7.7) * TAU,
        coin,
        size: lerp(0.85, 1.15, hash01(i * 1.3 + 4)),
      });
    }
    // Rain: bills drifting down from above the stage until the illustration leaves.
    const from = T.climax + 0.15;
    const to = this.when.until - 0.5;
    const top = (this.area.stage.y - this.oy) / this.k - 80;
    const count = Math.max(0, Math.round((to - from) * 6));
    for (let i = 0; i < count; i++) {
      out.push({
        at: from + ((i + hash01(i * 4.1 + 50)) / count) * (to - from),
        x: lerp(90, 880, hash01(i * 6.3 + 51)),
        y: top,
        vx: 0,
        vy: lerp(150, 260, hash01(i * 2.9 + 52)),
        k: 3.2,
        g: lerp(800, 1000, hash01(i * 3.7 + 53)),
        ph: hash01(i * 8.9 + 54) * TAU,
        coin: false,
        size: lerp(0.8, 1.05, hash01(i * 1.9 + 55)),
      });
    }
    return out;
  }

  draw(ctx: SKRSContext2D, t: number): void {
    if (t >= this.when.until) return;
    const s = this.area.stage;
    const fade = this.when.fade ? 1 - seg(t, this.when.until - 0.25, this.when.until) : 1;
    // The scene is already in place on frame 0 (the thumbnail), settling with a small pop.
    const pop = 0.92 + 0.08 * backOut(seg(t, 0, 0.3));
    ctx.save();
    ctx.globalAlpha *= fade;
    ctx.beginPath();
    ctx.rect(s.x, s.y, s.w, this.area.bottom - s.y);
    ctx.clip();
    ctx.translate(this.ox, this.oy);
    ctx.scale(this.k, this.k);
    // Landing shake (tree hits the ground, the burst).
    const dt = t - this.timing.climax;
    if (dt > 0 && dt < 0.4) ctx.translate(14 * Math.exp(-dt * 9) * Math.sin(dt * 70), 8 * Math.exp(-dt * 9) * Math.cos(dt * 55));
    ctx.save();
    ctx.translate(DW / 2, GROUND);
    ctx.scale(pop, pop);
    ctx.translate(-DW / 2, -GROUND);
    switch (this.ill.kind) {
      case 'tree':
        this.tree(ctx, t);
        break;
      case 'house':
        this.house(ctx, t);
        break;
      case 'chart':
        this.chart(ctx, t);
        break;
      case 'money':
        this.money(ctx, t);
        break;
    }
    ctx.restore();
    this.drawBurstFlash(ctx, t);
    this.drawBills(ctx, t);
    ctx.restore();
  }

  // -------------------------------------------------------------- shared pieces

  private shadowed(ctx: SKRSContext2D, shape: () => void, fill: string, line = 5): void {
    ctx.save();
    ctx.translate(8, 10);
    shape();
    ctx.fillStyle = this.C.ink;
    ctx.fill();
    ctx.restore();
    shape();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.lineWidth = line;
    ctx.strokeStyle = this.C.ink;
    ctx.lineJoin = 'round';
    ctx.stroke();
  }

  private ground(ctx: SKRSContext2D, x0 = 110, x1 = 930): void {
    this.shadowed(ctx, () => rr(ctx, x0, GROUND - 6, x1 - x0, 44, 22), this.C.decor, 4);
    ctx.fillStyle = PALETTE.greenDk;
    for (let i = 0; i < 7; i++) {
      const gx = lerp(x0 + 50, x1 - 50, i / 6) + (hash01(i + 70) - 0.5) * 40;
      ctx.beginPath();
      ctx.moveTo(gx - 12, GROUND - 4);
      ctx.lineTo(gx - 4, GROUND - 26);
      ctx.lineTo(gx + 2, GROUND - 8);
      ctx.lineTo(gx + 10, GROUND - 22);
      ctx.lineTo(gx + 14, GROUND - 4);
      ctx.closePath();
      ctx.fill();
    }
  }

  /** Rays and sparkles where the money bursts out. */
  private drawBurstFlash(ctx: SKRSContext2D, t: number): void {
    const k = seg(t, this.timing.climax, this.timing.climax + 0.45);
    if (k <= 0 || k >= 1) return;
    const c = this.source();
    ctx.save();
    ctx.globalAlpha *= 1 - k;
    ctx.strokeStyle = this.C.accent;
    ctx.lineCap = 'round';
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * TAU + 0.2;
      const r0 = 50 + 170 * easeOut(k);
      ctx.lineWidth = 12 * (1 - k) + 3;
      ctx.beginPath();
      ctx.moveTo(c.x + Math.cos(a) * r0, c.y + Math.sin(a) * r0);
      ctx.lineTo(c.x + Math.cos(a) * (r0 + 60 * (1 - k) + 16), c.y + Math.sin(a) * (r0 + 60 * (1 - k) + 16));
      ctx.stroke();
    }
    for (let i = 0; i < 6; i++) {
      const a = hash01(i + 90) * TAU;
      const d = 40 + 220 * easeOut(k);
      sparkle(ctx, c.x + Math.cos(a) * d, c.y + Math.sin(a) * d * 0.8, 26 * (1 - k) + 6, k * 4 + i, i % 2 ? PALETTE.white : PALETTE.yellow);
    }
    ctx.restore();
  }

  private drawBills(ctx: SKRSContext2D, t: number): void {
    const bottom = (this.area.bottom - this.oy) / this.k;
    for (const b of this.bills) {
      const lt = t - b.at;
      if (lt < 0) continue;
      const p = flight(b.x, b.y, b.vx, b.vy, lt, b.k, b.g);
      const x = p.x + (b.coin ? 0 : 34 * Math.sin(2.2 * lt + b.ph) * clamp01(lt * 2));
      if (p.y > bottom + 60) continue;
      // Fade out over the last stretch above the bottom line.
      const a = 1 - seg(p.y, bottom - 140, bottom);
      if (a <= 0) continue;
      const grow = 0.5 + 0.5 * easeOut(seg(lt, 0, 0.15));
      ctx.save();
      ctx.globalAlpha *= a;
      ctx.translate(x, p.y);
      if (b.coin) {
        ctx.scale(grow * b.size * Math.max(0.2, Math.abs(Math.cos(7 * lt + b.ph))), grow * b.size);
        this.coin(ctx, 0, 0, 26);
      } else {
        ctx.rotate(b.ph + 0.7 * Math.sin(2.6 * lt + b.ph));
        // Paper flip: the bill turns over as it flutters.
        ctx.scale(grow * b.size, grow * b.size * (0.3 + 0.7 * Math.abs(Math.cos(3.4 * lt + b.ph))));
        this.bill(ctx);
      }
      ctx.restore();
    }
  }

  private bill(ctx: SKRSContext2D): void {
    const w = 90;
    const h = 48;
    rr(ctx, -w / 2, -h / 2, w, h, 8);
    ctx.fillStyle = PALETTE.green;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = this.C.ink;
    ctx.stroke();
    rr(ctx, -w / 2 + 9, -h / 2 + 8, w - 18, h - 16, 5);
    ctx.lineWidth = 3;
    ctx.strokeStyle = PALETTE.greenDk;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, 13, 0, TAU);
    ctx.fillStyle = PALETTE.greenDk;
    ctx.fill();
    ctx.font = DISPLAY(19);
    ctx.fillStyle = PALETTE.white;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.ill.currency, 0, 1);
  }

  private coin(ctx: SKRSContext2D, x: number, y: number, r: number): void {
    ctx.beginPath();
    ctx.arc(x, y, r, 0, TAU);
    ctx.fillStyle = PALETTE.yellow;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = this.C.ink;
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(x, y, r * 0.68, 0, TAU);
    ctx.lineWidth = 3;
    ctx.strokeStyle = PALETTE.orange;
    ctx.stroke();
    ctx.font = DISPLAY(r * 0.95);
    ctx.fillStyle = PALETTE.orange;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.ill.currency, x, y + 1);
  }

  // -------------------------------------------------------------- tree

  private tree(ctx: SKRSContext2D, t: number): void {
    const T = this.timing;
    this.ground(ctx);
    // Fall: accelerating like gravity, a small rebound on landing.
    const fall = T.fallStart < T.climax ? Math.pow(seg(t, T.fallStart, T.climax), 2.2) : 0;
    const reb = seg(t, T.climax, T.climax + 0.32);
    let angle = this.treeAngle * fall * (1 - (reb > 0 && reb < 1 ? 0.07 * Math.sin(Math.PI * reb) : 0));
    // Each chop shakes the standing tree.
    for (const c of T.chops) {
      const d = t - c;
      if (d > 0 && d < 0.5) angle += -0.035 * Math.exp(-d * 9) * Math.sin(d * 42);
    }
    // The notch deepens with each chop.
    const depths = [22, 40, 54];
    let notch = 0;
    T.chops.forEach((c, i) => {
      if (t >= c) notch = lerp(i ? depths[i - 1]! : 0, depths[i]!, easeOut(seg(t, c, c + 0.08)));
    });

    // Stump (stays): from the ground up to the cut.
    this.shadowed(ctx, () => rr(ctx, TRUNK_L, CUT, TRUNK_W, GROUND - CUT + 6, 4), WOOD, 5);
    ctx.fillStyle = WOOD_DK;
    ctx.fillRect(TRUNK_L + TRUNK_W - 16, CUT + 4, 10, GROUND - CUT - 4);

    // Upper tree, turning about the hinge on the far side of the notch.
    ctx.save();
    ctx.translate(HINGE.x, HINGE.y);
    ctx.rotate(angle);
    ctx.translate(-HINGE.x, -HINGE.y);
    this.upperTree(ctx, t);
    ctx.restore();

    // The notch (before the fall), and the fresh cut on the stump after it.
    if (notch > 0 && angle < 0.15) {
      ctx.beginPath();
      ctx.moveTo(TRUNK_L - 1, CUT - notch * 0.42);
      ctx.lineTo(TRUNK_L + notch, CUT);
      ctx.lineTo(TRUNK_L - 1, CUT + notch * 0.42);
      ctx.closePath();
      ctx.fillStyle = WOOD_CUT;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = this.C.ink;
      ctx.stroke();
    }
    if (t >= T.fallStart) {
      ctx.beginPath();
      ctx.ellipse(TRUNK_L + TRUNK_W / 2, CUT, TRUNK_W / 2, 10, 0, 0, TAU);
      ctx.fillStyle = WOOD_CUT;
      ctx.fill();
      ctx.lineWidth = 4;
      ctx.strokeStyle = this.C.ink;
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(TRUNK_L + TRUNK_W / 2, CUT, TRUNK_W / 4, 5, 0, 0, TAU);
      ctx.lineWidth = 2;
      ctx.strokeStyle = WOOD_DK;
      ctx.stroke();
    }
    this.chips(ctx, t);
    this.axe(ctx, t);
    this.landing(ctx, t);
  }

  private upperTree(ctx: SKRSContext2D, t: number): void {
    // Trunk from the cut up into the crown, a bit narrower at the top, with two branches.
    this.shadowed(
      ctx,
      () => {
        ctx.beginPath();
        ctx.moveTo(TRUNK_L, CUT);
        ctx.lineTo(TRUNK_L + 8, 380);
        ctx.lineTo(TRUNK_L + TRUNK_W - 8, 380);
        ctx.lineTo(TRUNK_L + TRUNK_W, CUT);
        ctx.closePath();
      },
      WOOD,
      5,
    );
    ctx.lineCap = 'round';
    ctx.strokeStyle = this.C.ink;
    ctx.lineWidth = 22;
    for (const [x1, y1] of [
      [300, 400],
      [470, 395],
    ] as const) {
      ctx.beginPath();
      ctx.moveTo(TRUNK_L + TRUNK_W / 2, 470);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
    ctx.strokeStyle = WOOD;
    ctx.lineWidth = 12;
    for (const [x1, y1] of [
      [300, 400],
      [470, 395],
    ] as const) {
      ctx.beginPath();
      ctx.moveTo(TRUNK_L + TRUNK_W / 2, 470);
      ctx.lineTo(x1, y1);
      ctx.stroke();
    }
    // Crown: the outline of the union of the circles (all stroked thick, then all filled), a hard shadow, darker lobes, a highlight.
    const fillCircles = (list: ReadonlyArray<readonly [number, number, number]>, grow: number, fill: string) => {
      ctx.fillStyle = fill;
      for (const [x, y, r] of list) {
        circle(ctx, x, y, r + grow);
        ctx.fill();
      }
    };
    ctx.save();
    ctx.translate(8, 10);
    fillCircles(CANOPY, 5, this.C.ink);
    ctx.restore();
    fillCircles(CANOPY, 5, this.C.ink);
    fillCircles(CANOPY, 0, PALETTE.green);
    fillCircles(
      [
        [300, 375, 60],
        [470, 375, 62],
        [385, 350, 70],
      ],
      0,
      'rgba(31,122,54,0.45)',
    );
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    circle(ctx, 335, 205, 34);
    ctx.fill();
    // Fruit: they jiggle with the chops; some fly off when it lands (drawn by landing()).
    const dropped = t >= this.timing.climax;
    FRUIT_SPOTS.forEach(([x, y], i) => {
      if (dropped && i % 3 === 0) return;
      const wob = 0.25 * Math.sin(t * 9 + i);
      this.fruit(ctx, x, y, 1, wob + (hash01(i + 30) - 0.5) * 0.8);
    });
  }

  private fruit(ctx: SKRSContext2D, x: number, y: number, s: number, rot: number): void {
    const f = this.ill.fruit;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.scale(s, s);
    ctx.lineWidth = 3;
    ctx.strokeStyle = this.C.ink;
    if (f === 'coin') {
      ctx.restore();
      this.coin(ctx, x, y, 20 * s);
      return;
    }
    if (f === 'pistachio' || f === 'almond') {
      // Shell; the pistachio's is split open on the kernel.
      ctx.beginPath();
      ctx.ellipse(0, 0, 14, 19, 0, 0, TAU);
      ctx.fillStyle = f === 'pistachio' ? '#EAD9A6' : '#C08A55';
      ctx.fill();
      ctx.stroke();
      if (f === 'pistachio') {
        ctx.beginPath();
        ctx.ellipse(3, -1, 5.5, 13, 0.12, 0, TAU);
        ctx.fillStyle = '#8CC63F';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.stroke();
      } else {
        ctx.beginPath();
        ctx.moveTo(-4, -10);
        ctx.quadraticCurveTo(2, 0, -3, 10);
        ctx.lineWidth = 2;
        ctx.stroke();
      }
    } else if (f === 'olive' || f === 'lemon' || f === 'avocado') {
      ctx.beginPath();
      if (f === 'avocado') {
        ctx.moveTo(0, -20);
        ctx.bezierCurveTo(12, -20, 20, 10, 0, 20);
        ctx.bezierCurveTo(-20, 10, -12, -20, 0, -20);
      } else ctx.ellipse(0, 0, f === 'olive' ? 11 : 17, f === 'olive' ? 15 : 13, 0, 0, TAU);
      ctx.fillStyle = f === 'olive' ? '#556B2F' : f === 'lemon' ? PALETTE.yellow : '#2F5D1E';
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(-4, -5, 3, 4, 0, 0, TAU);
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.fill();
    } else {
      // Round fruit with a leaf: orange, apple.
      ctx.beginPath();
      ctx.arc(0, 0, 18, 0, TAU);
      ctx.fillStyle = f === 'orange' ? PALETTE.orange : '#E8102E';
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.ellipse(8, -19, 9, 4.5, -0.5, 0, TAU);
      ctx.fillStyle = PALETTE.greenDk;
      ctx.fill();
      ctx.beginPath();
      ctx.ellipse(-6, -6, 4, 5, 0, 0, TAU);
      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.fill();
    }
    ctx.restore();
  }

  /** The axe: raised on frame 0, three chops into the notch, then pulled out and gone before the fall. */
  private axe(ctx: SKRSContext2D, t: number): void {
    const T = this.timing;
    if (!T.chops.length) return;
    const P = T.period;
    const last = T.chops[2]!;
    const strike = 0.16 * P;
    const recoil = 0.18 * P;
    // Swing amount: 1 = raised, 0 = blade in the notch.
    let w = 1;
    let striking = false;
    for (const c of T.chops) {
      if (t < c - strike) break;
      if (t < c) {
        w = 1 - easeIn(seg(t, c - strike, c));
        striking = true;
        break;
      }
      if (t < c + recoil) {
        w = 0.12 * Math.sin(Math.PI * seg(t, c, c + recoil));
        break;
      }
      w = easeInOut(seg(t, c + recoil, c + P - strike));
    }
    // After the last chop: pulled out and away to the left, fading.
    const away = seg(t, last + recoil, last + recoil + 0.3);
    if (away >= 1) return;
    if (away > 0) w = 0.12 + 0.5 * easeOut(away);
    // The axe turns about its grip (low, left of the trunk): raised up-left, blade into the notch at the end of the swing.
    const phi = lerp(AXE.hit, AXE.raised, w);
    ctx.save();
    ctx.globalAlpha *= 1 - away;
    ctx.translate(AXE.grip.x - 140 * easeIn(away), AXE.grip.y);
    ctx.rotate(phi);
    // Motion streaks behind the head while it strikes.
    if (striking && w > 0.05 && w < 0.9) {
      ctx.strokeStyle = this.C.ink;
      ctx.globalAlpha *= 0.35;
      ctx.lineCap = 'round';
      ctx.lineWidth = 7;
      for (let i = 0; i < 3; i++) {
        ctx.beginPath();
        ctx.arc(0, 0, AXE.len - 20 + i * 26, -0.55, -0.12);
        ctx.stroke();
      }
      ctx.globalAlpha /= 0.35;
    }
    // Handle from the grip to the head.
    this.shadowed(ctx, () => rr(ctx, -16, -9, AXE.len + 34, 18, 9), WOOD, 4);
    // Head at the end, blade facing the swing (+y here), poll behind it.
    ctx.translate(AXE.len, 0);
    ctx.rotate(Math.PI / 2);
    this.shadowed(
      ctx,
      () => {
        ctx.beginPath();
        ctx.moveTo(-22, -22);
        ctx.lineTo(12, -24);
        ctx.lineTo(40, -42);
        ctx.quadraticCurveTo(56, 0, 40, 42);
        ctx.lineTo(12, 24);
        ctx.lineTo(-22, 22);
        ctx.closePath();
      },
      PALETTE.steel,
      4,
    );
    ctx.beginPath();
    ctx.moveTo(42, -32);
    ctx.quadraticCurveTo(54, 0, 42, 32);
    ctx.lineWidth = 5;
    ctx.strokeStyle = PALETTE.white;
    ctx.stroke();
    ctx.restore();
    // Impact stars on each chop.
    for (const c of T.chops) {
      const k = seg(t, c, c + 0.25);
      if (k > 0 && k < 1) sparkle(ctx, TRUNK_L - 14, CUT - 26, 34 * (1 - k) + 6, k * 3, PALETTE.yellow);
    }
  }

  /** Wood chips off each chop, leaves shaken loose. */
  private chips(ctx: SKRSContext2D, t: number): void {
    this.timing.chops.forEach((c, j) => {
      const lt = t - c;
      if (lt < 0 || lt > 1.2) return;
      for (let i = 0; i < 6; i++) {
        const a = lerp(-Math.PI * 0.95, -Math.PI * 0.55, hash01(j * 10 + i));
        const sp = lerp(380, 700, hash01(j * 10 + i + 5));
        const p = flight(TRUNK_L, CUT, Math.cos(a) * sp, Math.sin(a) * sp, lt, 1.2, 2400);
        if (p.y > GROUND) continue;
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(lt * 12 + i);
        ctx.fillStyle = WOOD_CUT;
        ctx.strokeStyle = this.C.ink;
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.rect(-8, -4, 16, 8);
        ctx.fill();
        ctx.stroke();
        ctx.restore();
      }
      for (let i = 0; i < 2; i++) {
        const x0 = lerp(270, 500, hash01(j * 4 + i + 40));
        const p = flight(x0, 330, 0, 60, lt, 3, 500);
        ctx.save();
        ctx.globalAlpha *= 1 - seg(lt, 0.8, 1.2);
        ctx.translate(p.x + 20 * Math.sin(lt * 5 + i), p.y);
        ctx.rotate(Math.sin(lt * 4 + i) * 0.8);
        ctx.beginPath();
        ctx.ellipse(0, 0, 12, 6, 0, 0, TAU);
        ctx.fillStyle = PALETTE.green;
        ctx.fill();
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = this.C.ink;
        ctx.stroke();
        ctx.restore();
      }
    });
  }

  /** Dust where the crown lands, and the fruit knocked off. */
  private landing(ctx: SKRSContext2D, t: number): void {
    const lt = t - this.timing.climax;
    if (lt < 0) return;
    const c = rotateAbout(CANOPY_C, HINGE, this.treeAngle);
    const k = seg(lt, 0, 0.6);
    if (k < 1) {
      ctx.save();
      ctx.globalAlpha *= 1 - k;
      for (let i = 0; i < 7; i++) {
        const x = lerp(HINGE.x + 60, c.x + 190, i / 6);
        const r = (26 + 22 * hash01(i + 60)) * (0.6 + 0.8 * easeOut(k));
        circle(ctx, x + (i % 2 ? 1 : -1) * 30 * easeOut(k), GROUND - 14 - 30 * easeOut(k) * hash01(i + 61), r);
        ctx.fillStyle = DUST;
        ctx.fill();
        ctx.lineWidth = 4;
        ctx.strokeStyle = this.C.decor;
        ctx.stroke();
      }
      ctx.restore();
    }
    FRUIT_SPOTS.forEach(([x, y], i) => {
      if (i % 3 !== 0 || lt > 1.4) return;
      const p0 = rotateAbout({ x, y }, HINGE, this.treeAngle);
      const p = flight(p0.x, p0.y, lerp(-320, 320, hash01(i + 80)), -lerp(500, 800, hash01(i + 81)), lt, 0.8, 2600);
      if (p.y > GROUND - 10) return;
      this.fruit(ctx, p.x, p.y, 1, lt * 8 + i);
    });
  }

  // -------------------------------------------------------------- house

  private house(ctx: SKRSContext2D, t: number): void {
    const T = this.timing;
    const C = T.climax;
    this.ground(ctx, 170, 870);
    // Walls rise from the ground (already half up on frame 0), the roof drops on, door and windows pop, the lights go on.
    const walls = backOut(clamp01(0.45 + seg(t, 0, C * 0.4) * 0.55));
    const roof = seg(t, C * 0.3, C * 0.58);
    const parts = seg(t, C * 0.55, C * 0.8);
    const lit = t >= C * 0.85;
    const pulse = 1 + 0.06 * Math.sin(Math.PI * seg(t, C, C + 0.3));
    const H = { l: 320, r: 640, top: 480, bot: GROUND };
    ctx.save();
    ctx.translate((H.l + H.r) / 2, H.bot);
    ctx.scale(pulse, walls * pulse);
    ctx.translate(-(H.l + H.r) / 2, -H.bot);
    // Chimney behind the roof.
    if (roof > 0) this.shadowed(ctx, () => rr(ctx, 575, 300 - 300 * (1 - backOut(roof)), 60, 140, 6), this.C.muted, 5);
    this.shadowed(ctx, () => rr(ctx, H.l, H.top, H.r - H.l, H.bot - H.top, 8), this.C.card, 5);
    if (parts > 0) {
      const pk = backOut(parts);
      // Door.
      ctx.save();
      ctx.translate(480, H.bot);
      ctx.scale(pk, pk);
      this.shadowed(ctx, () => rr(ctx, -45, -150, 90, 150, 12), PALETTE.navy, 4);
      circle(ctx, 25, -72, 7);
      ctx.fillStyle = PALETTE.yellow;
      ctx.fill();
      ctx.restore();
      for (const wx of [380, 580]) {
        ctx.save();
        ctx.translate(wx, 560);
        ctx.scale(pk, pk);
        this.shadowed(ctx, () => rr(ctx, -42, -38, 84, 76, 8), lit ? PALETTE.glass : PALETTE.steel, 4);
        ctx.strokeStyle = this.C.ink;
        ctx.lineWidth = 4;
        ctx.beginPath();
        ctx.moveTo(0, -38);
        ctx.lineTo(0, 38);
        ctx.moveTo(-42, 0);
        ctx.lineTo(42, 0);
        ctx.stroke();
        ctx.restore();
      }
    }
    if (roof > 0) {
      const dy = -340 * (1 - backOut(roof));
      this.shadowed(
        ctx,
        () => {
          ctx.beginPath();
          ctx.moveTo(H.l - 50, H.top + 10 + dy);
          ctx.lineTo((H.l + H.r) / 2, 290 + dy);
          ctx.lineTo(H.r + 50, H.top + 10 + dy);
          ctx.closePath();
        },
        this.C.accent,
        5,
      );
    }
    ctx.restore();
    // Smoke puffs from the chimney before the burst.
    if (roof >= 1 && t < C) {
      for (let i = 0; i < 3; i++) {
        const ph = (t * 1.2 + i / 3) % 1;
        ctx.save();
        ctx.globalAlpha *= 1 - ph;
        circle(ctx, 605 + 20 * Math.sin(ph * 6 + i), 280 - 120 * ph, 14 + 16 * ph);
        ctx.fillStyle = DUST;
        ctx.fill();
        ctx.lineWidth = 3;
        ctx.strokeStyle = this.C.ink;
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  // -------------------------------------------------------------- chart

  private chart(ctx: SKRSContext2D, t: number): void {
    const C = this.timing.climax;
    // Axes.
    ctx.strokeStyle = this.C.ink;
    ctx.lineWidth = 10;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(190, 150);
    ctx.lineTo(190, GROUND);
    ctx.lineTo(880, GROUND);
    ctx.stroke();
    // Bars grow one after another (the first already up on frame 0).
    BARS.forEach(([x, h], i) => {
      const g = i === 0 ? backOut(clamp01(0.5 + seg(t, 0, 0.3) * 0.5)) : backOut(seg(t, C * (0.1 + i * 0.16), C * (0.3 + i * 0.16)));
      if (g <= 0.01) return;
      const bh = h * g;
      this.shadowed(ctx, () => rr(ctx, x, GROUND - bh, 104, bh, 10), i === BARS.length - 1 ? PALETTE.green : PALETTE.greenDk, 5);
    });
    // The arrow climbs past the bars and breaks out at the top on the burst.
    const p = easeInOut(seg(t, C * 0.35, C));
    if (p > 0) {
      const pts = partial(ARROW, p);
      for (const [w, color] of [
        [36, this.C.ink],
        [22, this.C.accent],
      ] as const) {
        ctx.beginPath();
        pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
        ctx.lineWidth = w;
        ctx.lineJoin = 'round';
        ctx.lineCap = 'round';
        ctx.strokeStyle = color;
        ctx.stroke();
      }
      const [ex, ey] = pts[pts.length - 1]!;
      const [px, py] = pts[pts.length - 2] ?? ARROW[0]!;
      const a = Math.atan2(ey - py, ex - px);
      const s = 1 + 0.35 * Math.sin(Math.PI * seg(t, C, C + 0.3));
      ctx.save();
      ctx.translate(ex, ey);
      ctx.rotate(a);
      ctx.scale(s, s);
      this.shadowed(
        ctx,
        () => {
          ctx.beginPath();
          ctx.moveTo(44, 0);
          ctx.lineTo(-22, -38);
          ctx.lineTo(-10, 0);
          ctx.lineTo(-22, 38);
          ctx.closePath();
        },
        this.C.accent,
        5,
      );
      ctx.restore();
    }
  }

  // -------------------------------------------------------------- money (fallback)

  private money(ctx: SKRSContext2D, t: number): void {
    const C = this.timing.climax;
    const n = this.ill.number;
    if (n) {
      // A card with the title's number counting up to it, a stamp when it gets there.
      const v = n.value * easeOut(seg(t, 0.15, C));
      const text = formatNumber(n, t >= C ? n.value : n.decimals ? v : Math.floor(v));
      // Short units stick to the number ("700k", "80€"); words go under it ("millones").
      const inline = /^(k|m|mm|%|€|\$)$/.test(n.unit);
      const unit = inline ? '' : n.unit;
      const sign = inline ? (n.unit === 'm' || n.unit === 'mm' ? n.unit.toUpperCase() : n.unit) : '';
      const stamp = 1 + 0.14 * Math.sin(Math.PI * seg(t, C, C + 0.28));
      ctx.save();
      ctx.translate(DW / 2, 420);
      ctx.scale(stamp, stamp);
      const cw = 700;
      const ch = unit ? 330 : 250;
      this.shadowed(ctx, () => rr(ctx, -cw / 2, -ch / 2, cw, ch, 30), this.C.card, 5);
      this.coin(ctx, -cw / 2 + 70, -ch / 2 + 66, 34);
      const full = `${formatNumber(n, n.value)}${sign}`;
      let px = 170;
      ctx.font = DISPLAY(px);
      while (ctx.measureText(full).width > cw - 80 && px > 70) ctx.font = DISPLAY((px -= 6));
      ctx.fillStyle = this.C.accent;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`${text}${sign}`, 0, unit ? -30 : 10);
      if (unit) {
        ctx.font = BOLD(64);
        ctx.fillStyle = this.C.ink;
        ctx.fillText(unit, 0, 95);
      }
      ctx.restore();
      // A stack of coins growing under it.
      const rows = Math.round(5 * easeOut(seg(t, 0.15, C)));
      for (let i = 0; i < rows; i++) this.coinSide(ctx, DW / 2, GROUND - 10 - i * 20);
      return;
    }
    // No number: a money bag drops in, wobbles, and bursts open.
    const drop = backOut(clamp01(0.55 + seg(t, 0, 0.35) * 0.45));
    const wob = t < C ? 0.08 * Math.sin(t * 14) * seg(t, C * 0.5, C) : 0;
    const swell = 1 + 0.12 * seg(t, C * 0.6, C) - 0.12 * seg(t, C, C + 0.15);
    this.ground(ctx, 250, 710);
    ctx.save();
    ctx.translate(DW / 2, GROUND - 380 * (1 - drop));
    ctx.rotate(wob);
    ctx.scale(swell, swell);
    this.shadowed(
      ctx,
      () => {
        ctx.beginPath();
        ctx.moveTo(-60, -300);
        ctx.quadraticCurveTo(0, -270, 60, -300);
        ctx.lineTo(40, -240);
        ctx.bezierCurveTo(230, -170, 230, 0, 150, 0);
        ctx.lineTo(-150, 0);
        ctx.bezierCurveTo(-230, 0, -230, -170, -40, -240);
        ctx.closePath();
      },
      '#C9A46A',
      6,
    );
    ctx.fillStyle = this.C.accent;
    rr(ctx, -52, -258, 104, 22, 11);
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = this.C.ink;
    ctx.stroke();
    ctx.font = DISPLAY(150);
    ctx.fillStyle = PALETTE.greenDk;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(this.ill.currency, 0, -105);
    ctx.restore();
  }

  private coinSide(ctx: SKRSContext2D, x: number, y: number): void {
    ctx.beginPath();
    ctx.ellipse(x, y, 70, 18, 0, 0, TAU);
    ctx.fillStyle = PALETTE.yellow;
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = this.C.ink;
    ctx.stroke();
    ctx.beginPath();
    ctx.ellipse(x, y - 2, 46, 9, 0, 0, TAU);
    ctx.lineWidth = 3;
    ctx.strokeStyle = PALETTE.orange;
    ctx.stroke();
  }
}

// ---------------------------------------------------------------- tree geometry (design space)

const TRUNK_L = 350;
const TRUNK_W = 64;
/** Height of the cut (the stump is GROUND - CUT tall). */
const CUT = 650;
/** The tree turns about the far side of the notch: it falls away from the axe, to the right. */
const HINGE = { x: TRUNK_L + TRUNK_W, y: CUT };
const CANOPY: Array<[number, number, number]> = [
  [382, 300, 140],
  [288, 345, 92],
  [476, 345, 92],
  [322, 238, 92],
  [448, 234, 98],
  [384, 196, 86],
];
const CANOPY_C = { x: 382, y: 290 };
/**
 * The axe turns about its grip; at `hit` (radians) the blade's edge (48 px from the handle's end,
 * along the swing) sits in the notch at (TRUNK_L, CUT).
 */
const AXE = (() => {
  const len = 170;
  const hit = (-50 * Math.PI) / 180;
  const d = { x: Math.cos(hit), y: Math.sin(hit) };
  const b = { x: -Math.sin(hit), y: Math.cos(hit) };
  return { len, hit, raised: (-128 * Math.PI) / 180, grip: { x: TRUNK_L - len * d.x - 48 * b.x, y: CUT - len * d.y - 48 * b.y } };
})();
const FRUIT_SPOTS: Array<[number, number]> = [
  [300, 300],
  [340, 360],
  [420, 290],
  [470, 340],
  [260, 360],
  [380, 220],
  [450, 230],
  [500, 300],
  [330, 250],
  [400, 370],
  [300, 210],
];
const BARS: Array<[number, number]> = [
  [240, 140],
  [390, 240],
  [540, 350],
  [690, 470],
];
const ARROW: Array<[number, number]> = [
  [215, 640],
  [330, 560],
  [440, 520],
  [560, 400],
  [650, 380],
  [800, 170],
];

function rotateAbout(p: { x: number; y: number }, o: { x: number; y: number }, a: number): { x: number; y: number } {
  const dx = p.x - o.x;
  const dy = p.y - o.y;
  return { x: o.x + dx * Math.cos(a) - dy * Math.sin(a), y: o.y + dx * Math.sin(a) + dy * Math.cos(a) };
}

/** The fall angle at which the crown's lowest point rests on the ground. */
export function restingAngle(): number {
  const low = (a: number) => Math.max(...CANOPY.map(([x, y, r]) => rotateAbout({ x, y }, HINGE, a).y + r));
  let lo = 0.3;
  let hi = 2.0;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (low(mid) < GROUND) lo = mid;
    else hi = mid;
  }
  return lo;
}

/** The first `p` (0..1) of a polyline, by length. */
function partial(pts: Array<[number, number]>, p: number): Array<[number, number]> {
  const lens = pts.slice(1).map(([x, y], i) => Math.hypot(x - pts[i]![0], y - pts[i]![1]));
  let left = lens.reduce((s, l) => s + l, 0) * p;
  const out: Array<[number, number]> = [pts[0]!];
  for (let i = 0; i < lens.length; i++) {
    if (left >= lens[i]!) {
      out.push(pts[i + 1]!);
      left -= lens[i]!;
      continue;
    }
    const k = left / lens[i]!;
    out.push([lerp(pts[i]![0], pts[i + 1]![0], k), lerp(pts[i]![1], pts[i + 1]![1], k)]);
    break;
  }
  if (out.length === 1) out.push([pts[0]![0] + 0.01, pts[0]![1]]);
  return out;
}

function rr(ctx: SKRSContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.max(0, Math.min(r, h / 2, w / 2)));
}

function circle(ctx: SKRSContext2D, x: number, y: number, r: number): void {
  ctx.beginPath();
  ctx.arc(x, y, Math.max(0.5, r), 0, TAU);
}
