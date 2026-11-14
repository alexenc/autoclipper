import { BUILTIN_TOPICS } from './interests.js';
import { OUT_H, OUT_W } from './reframe/base.js';

/**
 * The "card" layout for horizontal sources (blur_pad's default):
 *
 *   ┌──────────────┐
 *   │  top banner  │  hook text, part of it highlighted ("15.000 dólares")
 *   │┌────────────┐│
 *   ││ full video ││  the whole 16:9 frame, never cropped; captions at its bottom edge
 *   │└────────────┘│
 *   │ ▶ Brand name │  icon + name, centred just below
 *   └──────────────┘  black everywhere else
 */
export interface CardGeometry {
  /** Video box inside the 1080x1920 frame. */
  x: number;
  y: number;
  w: number;
  h: number;
}

const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

/** Full-width video, a bit above centre so the banner gets room and the brand clears the platform UI. */
export function cardGeometry(srcW: number, srcH: number): CardGeometry {
  const w = OUT_W;
  const h = Math.min(even(OUT_H * 0.56), even((w * srcH) / srcW));
  const y = even(Math.max(OUT_H * 0.24, (OUT_H - h) / 2 - 70));
  return { x: 0, y, w, h };
}

/** Black canvas with the whole source frame in the video box (no crop, no blur). */
export function cardGraph(srcW: number, srcH: number, fps: number): string {
  const g = cardGeometry(srcW, srcH);
  return `[0:v]fps=${fps},scale=${g.w}:${g.h}:flags=lanczos,setsar=1,pad=${OUT_W}:${OUT_H}:${g.x}:${g.y}:black,format=yuv420p[v]`;
}

export type BrandIcon = 'youtube' | 'none';

export interface CardText {
  /** Banner text; [brackets] mark the highlighted part (else the first amount/number is). */
  banner: string;
  brandName: string;
  brandIcon: BrandIcon;
  /** #RRGGBB for the highlighted banner words. */
  highlight: string;
}

/** Banner pieces: highlighted where [brackets] say, else the first amount ("15.000 dólares", "15%"). */
export function bannerParts(text: string): Array<{ text: string; hi: boolean }> {
  const t = text.replace(/\s+/g, ' ').trim();
  if (!t) return [];
  if (/\[[^\]]+\]/.test(t)) {
    return t
      .split(/(\[[^\]]+\])/)
      .filter(Boolean)
      .map((p) => (p.startsWith('[') && p.endsWith(']') ? { text: p.slice(1, -1), hi: true } : { text: p, hi: false }));
  }
  const span = autoHighlight(t);
  if (!span) return [{ text: t, hi: false }];
  const [a, b] = span;
  return [
    { text: t.slice(0, a), hi: false },
    { text: t.slice(a, b), hi: true },
    { text: t.slice(b), hi: false },
  ].filter((p) => p.text);
}

const fold = (s: string) => s.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/** Words that never carry the highlight on their own. */
const STOP = new Set(
  'a al algo asi aqui como con cual cuando de del desde donde el ella ellos en entre era es esa ese esta este esto estos fue ha hace hay la las le lo los mas me mi mis muy no nos o para pero por que se si sin sobre su sus te tu tus un una uno unos y ya yo tan todo toda todos'.split(' '),
);

/** Strong words worth the colour when nothing more specific is there (also stressed by the clip intro). */
export const STRONG = new Set(
  'nadie nunca secreto secretos error errores verdad dentro gratis millonario millonarios rico ricos ruina quiebra despido arruinado prohibido peligro mentira trampa estafa real exito fracaso definitivo cierro hunde'.split(' '),
);

/** Interest-topic words (places, economy) that make a good highlight. */
const TOPIC_WORDS = new Set([...BUILTIN_TOPICS.places!.keywords, ...BUILTIN_TOPICS.economy!.keywords].map(fold));

/**
 * The part of a banner to highlight when it has no [brackets], best first:
 *   1. an amount ("15.000 dólares", "15%", "100.000€", "3 trabajos")
 *   2. words in CAPITALS ("RUINA", "HUNDE")
 *   3. a name inside the sentence ("José Elías", "Marc Urgell"), unless the text is Title Case
 *   4. a place or economy word ("Paraguay", "hipoteca")
 *   5. a strong word ("nadie", "secreto", "dentro")
 *   6. the longest meaningful word
 * Returns character offsets [start, end) or null for an empty banner.
 */
export function autoHighlight(t: string): [number, number] | null {
  // An amount has a unit, separators or 3+ digits: "15.000 dólares", "15%", "3 trabajos" ("PARTE 2" doesn't count).
  const unit = '%|€|\\$|euros?|d[oó]lares?|millones?|mil(?:lones)?|años?|veces|x|trabajos?|horas?|minutos?|d[ií]as?|meses|personas?|empleados?';
  for (const m of t.matchAll(new RegExp(`\\d[\\d.,]*(?:\\s*(?:${unit})(?![\\p{L}]))?`, 'giu'))) {
    const s = m[0].trimEnd();
    if (/[^\d]/.test(s.replace(/[.,]$/, '')) || s.replace(/\D/g, '').length >= 3) return [m.index!, m.index! + s.replace(/[.,]$/, '').length];
  }

  const words = [...t.matchAll(/[\p{L}\d][\p{L}\d'’-]*/gu)].map((m) => ({ w: m[0], a: m.index!, b: m.index! + m[0].length }));
  if (!words.length) return null;
  const run = (from: number, ok: (w: string) => boolean): [number, number] => {
    let to = from;
    while (to + 1 < words.length && ok(words[to + 1]!.w)) to++;
    return [words[from]!.a, words[to]!.b];
  };

  const caps = (w: string) => w.length >= 3 && w === w.toUpperCase() && /\p{Lu}/u.test(w);
  const ci = words.findIndex((x) => caps(x.w));
  if (ci >= 0) return run(ci, caps);

  const cap = (w: string) => /^\p{Lu}\p{Ll}/u.test(w);
  const content = words.filter((x) => !STOP.has(fold(x.w)));
  const titleCase = content.length > 2 && content.filter((x) => cap(x.w)).length / content.length > 0.5;
  if (!titleCase) {
    const ni = words.findIndex((x, i) => i > 0 && cap(x.w) && !STOP.has(fold(x.w)));
    if (ni >= 0) return run(ni, cap);
  }

  for (let n = 2; n >= 1; n--) {
    for (let i = 0; i + n <= words.length; i++) {
      if (TOPIC_WORDS.has(fold(words.slice(i, i + n).map((x) => x.w).join(' ')))) return [words[i]!.a, words[i + n - 1]!.b];
    }
  }

  const si = words.findIndex((x) => STRONG.has(fold(x.w)));
  if (si >= 0) return [words[si]!.a, words[si]!.b];

  const best = content.sort((x, y) => y.w.length - x.w.length)[0] ?? words[0]!;
  return [best.a, best.b];
}

const assColor = (hex: string) => `&H00${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}&`.toUpperCase();
const assEscape = (s: string) => s.replace(/\\/g, '\\\\').replace(/[{}]/g, '');

/** Rough width of bold sans text (Arial Bold proportions), to centre the brand icon + name together. */
export function textWidth(s: string, size: number): number {
  let w = 0;
  for (const ch of s) {
    if (ch === ' ') w += 0.28;
    else if ('iljtfrI.,:;!|'.includes(ch)) w += 0.3;
    else if ('mwMW'.includes(ch)) w += 0.9;
    else if (/[A-ZÁÉÍÓÚÑ]/.test(ch)) w += 0.72;
    else if (/\d/.test(ch)) w += 0.56;
    else w += 0.6;
  }
  return Math.round(w * size);
}

/** Brand line (logo + name) size relative to the first version (54 px text, 76x54 logo). */
export const BRAND_SCALE = 1.3;

export const CARD_STYLES = {
  banner: { font: 'Arial', size: 62 },
  /** 54 px x BRAND_SCALE: the logo and name 30% bigger than the first version. */
  brand: { font: 'Arial', size: 70 },
  /** Captions in the card: white, normal size, black outline (no colour highlights). */
  caption: { font: 'Arial', size: 54, outline: 4 },
};

/** ASS [V4+ Styles] lines for the banner and brand. */
export function cardStyles(): string[] {
  const s = CARD_STYLES;
  return [
    `Style: Banner,${s.banner.font},${s.banner.size},&H00FFFFFF&,&H00FFFFFF&,&H00000000&,&H00000000&,-1,0,0,0,100,100,0,0,1,0,0,2,60,60,0,1`,
    `Style: Brand,${s.brand.font},${s.brand.size},&H00FFFFFF&,&H00FFFFFF&,&H00000000&,&H00000000&,-1,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
  ];
}

const time = (s: number) => {
  const t = Math.max(0, s);
  return `${Math.floor(t / 3600)}:${String(Math.floor((t % 3600) / 60)).padStart(2, '0')}:${(t % 60).toFixed(2).padStart(5, '0')}`;
};

/** ASS Dialogue lines for the banner (above the video) and the brand line (below it), for the whole clip. */
export function cardEvents(text: CardText, g: CardGeometry, durationS: number): string[] {
  const span = `${time(0)},${time(durationS + 1)}`;
  const out: string[] = [];
  const parts = bannerParts(text.banner);
  if (parts.length) {
    const hi = assColor(text.highlight);
    const body = parts.map((p) => (p.hi ? `{\\c${hi}}${assEscape(p.text)}{\\c&H00FFFFFF&}` : assEscape(p.text))).join('');
    out.push(`Dialogue: 0,${span},Banner,,0,0,0,,{\\an2\\pos(${OUT_W / 2},${g.y - 44})}${body}`);
  }
  out.push(...brandEvents(text, g.y + g.h + 44, span, false));
  return out;
}

/**
 * YouTube logo + name centred with its top at `top`. Over an image (split layout) the name gets a
 * black outline and shadow so it stands out from the background.
 */
function brandEvents(text: CardText, top: number, span: string, outlined: boolean): string[] {
  const name = text.brandName.trim();
  if (!name) return [];
  const out: string[] = [];
  const size = CARD_STYLES.brand.size;
  // The logo is drawn at 76x54 and scaled with the brand text (BRAND_SCALE).
  const k = BRAND_SCALE;
  const icon = text.brandIcon === 'youtube' ? { w: Math.round(76 * k), h: Math.round(54 * k), gap: Math.round(22 * k) } : null;
  const total = (icon ? icon.w + icon.gap : 0) + textWidth(name, size);
  const left = Math.round(OUT_W / 2 - total / 2);
  const edge = outlined ? '\\bord4\\shad3\\3c&H000000&\\4c&H80000000&' : '';
  if (icon) {
    const iy = top + Math.round((size * 1.15 - icon.h) / 2);
    const sc = `\\fscx${Math.round(k * 100)}\\fscy${Math.round(k * 100)}`;
    const logoEdge = outlined ? '\\bord3\\shad3\\3c&H000000&\\4c&H80000000&' : '\\bord0\\shad0';
    // YouTube logo: red rounded rectangle with a white play triangle.
    out.push(
      `Dialogue: 0,${span},Brand,,0,0,0,,{\\an7\\pos(${left},${iy})${sc}\\c&H0000FF&${logoEdge}\\p1}m 12 0 l 64 0 b 71 0 76 5 76 12 l 76 42 b 76 49 71 54 64 54 l 12 54 b 5 54 0 49 0 42 l 0 12 b 0 5 5 0 12 0{\\p0}`,
      `Dialogue: 1,${span},Brand,,0,0,0,,{\\an7\\pos(${left + Math.round(29 * k)},${iy + Math.round(15 * k)})${sc}\\c&HFFFFFF&\\bord0\\shad0\\p1}m 0 0 l 22 12 l 0 24{\\p0}`,
    );
  }
  out.push(`Dialogue: 0,${span},Brand,,0,0,0,,{\\an7\\pos(${left + (icon ? icon.w + icon.gap : 0)},${top})${edge}}${assEscape(name)}`);
  return out;
}

// ---------------------------------------------------------------- split screen

/**
 * Split layout (for clips with burned-in text where captions go, or chosen per clip):
 *
 *   ┌──────────────┐
 *   │    video     │  top half, cropped around the faces; captions above the banner
 *   │  ┌────────┐  │
 *   ├──│ banner │──┤  white box on the seam, bold black text, key words in red
 *   │  └────────┘  │
 *   │ ▶ Brand name │  just below the banner, outlined over the image
 *   │    image     │  bottom half: the project's campaign image (else the video, blurred)
 *   └──────────────┘
 */
export const SPLIT = {
  /** The video box (captions and B-roll stay inside it); the image fills the rest. */
  video: { x: 0, y: 0, w: OUT_W, h: OUT_H / 2 },
  seam: OUT_H / 2,
  /** Captions end here: above the bottom ~30% of the video, where burned-in lower thirds sit. */
  captionBottom: Math.round((OUT_H / 2) * 0.66),
  banner: { size: 50, maxW: 900, padX: 30, padY: 20, lineH: 62 },
  /** Key words in the white banner. */
  red: '#E8102E',
};

/** Video crop for the top half (aspect 1080:960) around `cx` (0..1 of the source width). */
export function splitCrop(srcW: number, srcH: number, cx: number): { w: number; h: number; x: number; y: number } {
  const aspect = SPLIT.video.w / SPLIT.video.h;
  const w = even(Math.min(srcW, srcH * aspect));
  const h = even(Math.min(srcH, w / aspect));
  const x = Math.round(Math.min(srcW - w, Math.max(0, cx * srcW - w / 2)));
  return { w, h, x, y: Math.round((srcH - h) / 2) };
}

/** The split's bottom fill is a looping video (motion graphic) rather than a still image. */
export const isLoopVideo = (file: string) => /\.(mp4|mov|webm)$/i.test(file);

/** ffmpeg filter-graph path: forward slashes, ':' and quotes escaped for movie=. */
export const filterPath = (p: string) => p.replace(/\\/g, '/').replace(/'/g, "\\'").replace(/:/g, '\\:');

/**
 * Video on the top half, the image (or the video, blurred) on the bottom half, no gap. The image
 * comes in through movie= so the render's input numbering (music, stock) stays the same.
 */
export function splitGraph(srcW: number, srcH: number, fps: number, cx: number, image: string | null, xExpr?: string): string {
  const c = splitCrop(srcW, srcH, cx);
  const { w, h } = SPLIT.video;
  // xExpr: the crop's left edge over time (face tracking), instead of the fixed position from cx.
  const top = `crop=${c.w}:${c.h}:${xExpr ? `x='${xExpr}'` : c.x}:${xExpr ? `y=${c.y}` : c.y},scale=${w}:${h}:flags=lanczos,setsar=1`;
  const fill = `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1`;
  if (image && isLoopVideo(image)) {
    // A motion-graphic loop: movie= repeats it forever (loop=0, timestamps rebuilt), and the
    // overlay ends with the clip (shortest=1).
    return [
      `[0:v]fps=${fps},${top},pad=${OUT_W}:${OUT_H}:0:0:black[vt]`,
      `movie='${filterPath(image)}':loop=0,setpts=N/(${fps}*TB),fps=${fps},${fill},format=yuv420p[img]`,
      `[vt][img]overlay=0:${SPLIT.seam}:shortest=1,format=yuv420p[v]`,
    ].join(';');
  }
  if (image) {
    return [
      `[0:v]fps=${fps},${top},pad=${OUT_W}:${OUT_H}:0:0:black[vt]`,
      `movie='${filterPath(image)}',${fill},format=yuv420p[img]`,
      // overlay repeats the image's single frame for the whole clip (eof_action=repeat).
      `[vt][img]overlay=0:${SPLIT.seam}:eof_action=repeat,format=yuv420p[v]`,
    ].join(';');
  }
  return [
    `[0:v]fps=${fps},split=2[a][b]`,
    `[a]${top},pad=${OUT_W}:${OUT_H}:0:0:black[vt]`,
    `[b]scale=${w / 4}:${h / 4}:force_original_aspect_ratio=increase,crop=${w / 4}:${h / 4},boxblur=6:2,scale=${w}:${h},setsar=1[img]`,
    `[vt][img]overlay=0:${SPLIT.seam},format=yuv420p[v]`,
  ].join(';');
}

/** Word-wrap the banner (highlight kept per word) into lines that fit the white box. */
export function splitBannerLines(banner: string): Array<Array<{ text: string; hi: boolean }>> {
  const b = SPLIT.banner;
  const words = bannerParts(banner).flatMap((p) => p.text.split(/\s+/).filter(Boolean).map((t) => ({ text: t, hi: p.hi })));
  const lines: Array<Array<{ text: string; hi: boolean }>> = [];
  let cur: Array<{ text: string; hi: boolean }> = [];
  for (const w of words) {
    const next = [...cur, w];
    if (cur.length && textWidth(next.map((x) => x.text).join(' '), b.size) > b.maxW) {
      lines.push(cur);
      cur = [w];
    } else cur = next;
  }
  if (cur.length) lines.push(cur);
  return lines;
}

/** The white banner box on the seam, for placing captions above and the brand below it. */
export function splitBannerBox(banner: string): { x: number; y: number; w: number; h: number } | null {
  const lines = splitBannerLines(banner);
  if (!lines.length) return null;
  const b = SPLIT.banner;
  const w = Math.min(OUT_W - 40, Math.max(...lines.map((l) => textWidth(l.map((x) => x.text).join(' '), b.size))) + 2 * b.padX);
  const h = lines.length * b.lineH + 2 * b.padY;
  return { x: Math.round((OUT_W - w) / 2), y: Math.round(SPLIT.seam - h / 2), w, h };
}

/** Banner (white box on the seam) and brand (below it, outlined) for the split layout. */
export function splitEvents(text: CardText, durationS: number): string[] {
  const span = `${time(0)},${time(durationS + 1)}`;
  const out: string[] = [];
  const box = splitBannerBox(text.banner);
  let brandTop = SPLIT.seam + 40;
  if (box) {
    const r = 18;
    const { w, h } = box;
    // Rounded white box, then the lines in bold black with the highlighted words in red.
    out.push(
      `Dialogue: 0,${span},Banner,,0,0,0,,{\\an7\\pos(${box.x},${box.y})\\c&HFFFFFF&\\bord0\\shad0\\p1}m ${r} 0 l ${w - r} 0 b ${w} 0 ${w} 0 ${w} ${r} l ${w} ${h - r} b ${w} ${h} ${w} ${h} ${w - r} ${h} l ${r} ${h} b 0 ${h} 0 ${h} 0 ${h - r} l 0 ${r} b 0 0 0 0 ${r} 0{\\p0}`,
    );
    const red = assColor(SPLIT.red);
    const body = splitBannerLines(text.banner)
      .map((l) => l.map((x) => (x.hi ? `{\\c${red}}${assEscape(x.text)}{\\c&H000000&}` : assEscape(x.text))).join(' '))
      .join('\\N');
    out.push(`Dialogue: 1,${span},Banner,,0,0,0,,{\\an8\\pos(${OUT_W / 2},${box.y + SPLIT.banner.padY})\\fs${SPLIT.banner.size}\\c&H000000&\\q2}${body}`);
    brandTop = box.y + box.h + 22;
  }
  out.push(...brandEvents(text, brandTop, span, true));
  return out;
}
