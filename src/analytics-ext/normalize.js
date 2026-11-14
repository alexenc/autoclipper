/**
 * Pure reading/normalizing for the analytics extension: no chrome.* here, so the same code can
 * be reused later from Playwright (option a in note_1874f08d) and is tested under vitest.
 *
 * Rule from the spec (note_87d28b6e): a value we can't read is null, never an estimate.
 * The JSON-key mapping is empty on purpose: the platforms' endpoints are not verified, so it gets
 * filled from the raw_*.json of the first real run. Until then numbers come from the page text.
 */

/**
 * The fields of metrics.json, exactly as in note_87d28b6e, plus pair_hint (note_1874f08d) and
 * list_row (what the content list row showed: a second source for views, likes and comments).
 */
export const METRIC_FIELDS = [
  'platform', 'video_id', 'clip_name', 'post_date', 'captured_at', 'age_days', 'length_s',
  'views', 'avg_view_duration_s', 'avg_pct_viewed', 'stayed_1s_pct', 'stayed_3s_pct',
  'viewed_vs_swiped_pct', 'completion_pct', 'likes', 'comments', 'shares', 'saves',
  'follows_gained', 'traffic_sources', 'retention_curve', 'pair_hint', 'list_row',
];

/**
 * JSON key names per field (searched anywhere in the captured responses; first number wins).
 * Empty until the first real run shows the real keys. `retention_curve` takes a key whose value
 * is an array of [t_s, pct] pairs or of {t|time|x, pct|value|y} objects.
 */
export const JSON_KEYS = {
  tiktok: {},
  youtube: {},
};

/** Where each number sits in the page text: label line, then value (same line or the next 2). */
const COUNT = 'count';
const PCT = 'pct';
const DUR = 'duration';
export const TEXT_LABELS = {
  views: { kind: COUNT, labels: ['Visualizaciones totales', 'Visualizaciones del video', 'Visualizaciones', 'Vistas', 'Total views', 'Total video views', 'Video views', 'Views'] },
  avg_view_duration_s: { kind: DUR, labels: ['Tiempo promedio de visualización', 'Tiempo medio de visualización', 'Duración media de visualización', 'Duración promedio de visualización', 'Average watch time', 'Average view duration'] },
  avg_pct_viewed: { kind: PCT, labels: ['Porcentaje medio visto', 'Porcentaje promedio visto', 'Porcentaje medio de visualización', 'Average percentage viewed'] },
  completion_pct: { kind: PCT, labels: ['% que vio el video completo', '% que vio el vídeo completo', 'Vio el video completo', 'Watched full video', '% watched full video'] },
  viewed_vs_swiped_pct: { kind: PCT, labels: ['Vistos', 'Visto', 'Lo vieron', 'Viewed'], section: ['frente a desliz', 'vs. desliz', 'vs desliz', 'swiped away'] },
  likes: { kind: COUNT, labels: ['Me gusta', 'Likes'] },
  comments: { kind: COUNT, labels: ['Comentarios', 'Comments'] },
  shares: { kind: COUNT, labels: ['Veces compartido', 'Compartidos', 'Compartido', 'Shares'] },
  saves: { kind: COUNT, labels: ['Guardados', 'Favoritos', 'Saves', 'Favorites'] },
  follows_gained: { kind: COUNT, labels: ['Nuevos seguidores', 'Seguidores nuevos', 'Suscriptores obtenidos', 'Suscriptores', 'New followers', 'Subscribers gained', 'Subscribers'] },
};

/** Traffic sources per platform (note_87d28b6e): key -> labels as the Studio shows them. */
export const TRAFFIC_LABELS = {
  tiktok: {
    for_you: ['Para ti', 'For You'],
    following: ['Siguiendo', 'Following'],
    profile: ['Perfil', 'Personal profile', 'Profile'],
    search: ['Búsqueda', 'Search'],
    sound: ['Sonido', 'Sound'],
    other: ['Otro', 'Otros', 'Other'],
  },
  youtube: {
    shorts_feed: ['Feed de Shorts', 'Feed de vídeos de Shorts', 'Shorts feed'],
    search: ['Búsqueda de YouTube', 'YouTube search'],
    channel: ['Páginas del canal', 'Channel pages'],
    external: ['Externa', 'Externo', 'External'],
    other: ['Otros', 'Other'],
  },
};

/** Section headings used to find the traffic split (and to scroll to it for the screenshot). */
export const TRAFFIC_HEADINGS = ['Fuentes de tráfico', 'Tipos de fuentes de tráfico', 'Fuente de tráfico', 'Traffic source', 'Traffic sources', 'Traffic source types'];
/** Headings of the retention graph (for scrolling and hovering). */
export const RETENTION_HEADINGS = ['Tasa de retención', 'Retención de la audiencia', 'Momentos clave para la retención de la audiencia', 'Audience retention', 'Retention rate', 'Key moments for audience retention'];

const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

/** "1.234" / "1,234" / "1 234" / "12,3 mil" / "1.2K" / "3,4 M" -> number; anything ambiguous -> null. */
export function parseCount(text) {
  const s = String(text ?? '').trim().replace(/ /g, ' ');
  const m = /^(\d+(?:[.,\s]\d+)*)\s*(k|mil|m|mill|millones|mln|b)?\.?$/i.exec(s);
  if (!m) return null;
  const num = m[1];
  const suffix = (m[2] ?? '').toLowerCase();
  if (suffix) {
    if (!/^\d+(?:[.,]\d+)?$/.test(num)) return null;
    const mult = suffix === 'k' || suffix === 'mil' ? 1e3 : suffix === 'b' ? 1e9 : 1e6;
    return Math.round(Number(num.replace(',', '.')) * mult);
  }
  if (/^\d+$/.test(num)) return Number(num);
  if (/^\d{1,3}(?:([.,\s])\d{3})(?:\1\d{3})*$/.test(num)) return Number(num.replace(/[.,\s]/g, ''));
  return null;
}

/** "45,6 %" / "45.6%" / "112%" -> 45.6 / 112 (kept exactly, also above 100). */
export function parsePercent(text) {
  const m = /(-?\d+(?:[.,]\d+)?)\s*%/.exec(String(text ?? ''));
  return m ? Number(m[1].replace(',', '.')) : null;
}

/** "0:12" / "1:02:03" / "12,3 s" / "1 min 3 s" / "1m 3s" -> seconds; else null. */
export function parseDuration(text) {
  const s = fold(text ?? '');
  let m = /^(\d+):([0-5]\d)(?::([0-5]\d))?$/.exec(s);
  if (m) return m[3] !== undefined ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : Number(m[1]) * 60 + Number(m[2]);
  m = /^(?:(\d+)\s*(?:h|hr|hora|horas)\s*)?(?:(\d+)\s*(?:m|min|mins|minutos?)\s*)?(?:(\d+(?:[.,]\d+)?)\s*(?:s|seg|segs|segundos?|sec|secs|seconds?))?$/.exec(s);
  if (m && (m[1] || m[2] || m[3])) return Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number((m[3] ?? '0').replace(',', '.'));
  return null;
}

const MONTHS = {
  ene: 1, enero: 1, jan: 1, january: 1, feb: 2, febrero: 2, february: 2, mar: 3, marzo: 3, march: 3,
  abr: 4, abril: 4, apr: 4, april: 4, may: 5, mayo: 5, jun: 6, junio: 6, june: 6, jul: 7, julio: 7, july: 7,
  ago: 8, agosto: 8, aug: 8, august: 8, sep: 9, sept: 9, septiembre: 9, setiembre: 9, september: 9,
  oct: 10, octubre: 10, october: 10, nov: 11, noviembre: 11, november: 11, dic: 12, diciembre: 12, dec: 12, december: 12,
};
const ymd = (y, mo, d) => {
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? dt.toISOString().slice(0, 10) : null;
};
/** The local calendar date of `now` as YYYY-MM-DD. */
export function localDate(now) {
  const p = (n) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

/**
 * The platforms not run yet on `today` (YYYY-MM-DD, from localDate), so the popup can remind
 * the human to do the other one: Chrome only lets a run screenshot the tab it started on.
 * `lastRun` is background.js's { platform: run date } map (written when a run finishes).
 */
export function pendingPlatforms(lastRun, today) {
  return ['tiktok', 'youtube'].filter((p) => lastRun?.[p] !== today);
}

/** Relative-date units: [pattern on the folded unit word, 'ms' or 'day', size]. */
const REL_UNITS = [
  [/^(?:s|seg|segs|segundos?|sec|secs|seconds?)$/, 'ms', 1000],
  [/^(?:min|mins|minutos?|minutes?)$/, 'ms', 60_000],
  [/^(?:h|hr|hrs|horas?|hours?)$/, 'ms', 3_600_000],
  [/^(?:d|dias?|days?)$/, 'day', 1],
  [/^(?:sem|semanas?|w|wk|wks|weeks?)$/, 'day', 7],
];

/**
 * A whole relative date counted from `now` -> YYYY-MM-DD, or null: "hace 2 h", "hace 3 días",
 * "hace una semana", "2h", "ayer", "hoy, 08:10", "2h ago", "3 days ago", "yesterday". Months are
 * not read (their length varies). `s` is already folded, without dots and with commas as spaces.
 */
function relativeDate(s, now) {
  const t = s.replace(/\s+/g, ' ').trim();
  let m = /^(hoy|today|ayer|yesterday)(?: (?:a las |at )?\d{1,2}:\d{2})?$/.exec(t);
  if (m) return localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - (m[1] === 'ayer' || m[1] === 'yesterday' ? 1 : 0)));
  m = /^hace (\d+|un|una|uno) ?([a-z]+)$/.exec(t) ?? /^(\d+|an|a|one) ?([a-z]+) ago$/.exec(t) ?? /^(\d+)(h|d|min|w)$/.exec(t);
  if (!m) return null;
  const unit = REL_UNITS.find(([re]) => re.test(m[2]));
  if (!unit) return null;
  const n = /^\d+$/.test(m[1]) ? Number(m[1]) : 1;
  if (unit[1] === 'ms') return localDate(new Date(now.getTime() - n * unit[2]));
  return localDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n * unit[2]));
}

/**
 * A post date as the Studio lists show it -> YYYY-MM-DD, or null. "30 oct 2026", "30 de octubre
 * de 2026", "Oct 30, 2026", "2026-10-30", "30/10/2026" (day first), and relative dates
 * ("hace 2 h", "ayer", "2h ago": see relativeDate). A date without a year gets the year that
 * puts it on or before `now` (TikTok drops the year for recent posts).
 */
export function parsePostDate(text, now = new Date()) {
  const s = fold(text ?? '').replace(/\./g, '').replace(/,/g, ' ');
  const rel = relativeDate(s, now);
  if (rel) return rel;
  let m = /(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return ymd(Number(m[1]), Number(m[2]), Number(m[3]));
  m = /\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/.exec(s);
  if (m) return ymd(Number(m[3]), Number(m[2]), Number(m[1]));
  let day, mon, year;
  for (const d of s.matchAll(/\b(\d{1,2})\s+(?:de\s+)?([a-z]+)(?:\s+(?:de\s+)?(\d{4}))?\b/g)) {
    if (MONTHS[d[2]]) {
      [day, mon, year] = [Number(d[1]), MONTHS[d[2]], d[3] ? Number(d[3]) : null];
      break;
    }
  }
  if (!mon) {
    for (const d of s.matchAll(/\b([a-z]+)\s+(\d{1,2})(?:\s+(\d{4}))?\b/g)) {
      if (MONTHS[d[1]]) {
        [day, mon, year] = [Number(d[2]), MONTHS[d[1]], d[3] ? Number(d[3]) : null];
        break;
      }
    }
  }
  if (!mon) return null;
  if (year) return ymd(year, mon, day);
  const today = localDate(now);
  const guess = ymd(now.getFullYear(), mon, day);
  return guess && guess > today ? ymd(now.getFullYear() - 1, mon, day) : guess;
}

/** Whole days from the post date to the capture date (local calendar), or null. */
export function ageDays(postDate, now) {
  if (!postDate || !/^\d{4}-\d{2}-\d{2}$/.test(postDate)) return null;
  const [y, mo, d] = localDate(now).split('-').map(Number);
  const [py, pmo, pd] = postDate.split('-').map(Number);
  return Math.round((Date.UTC(y, mo - 1, d) - Date.UTC(py, pmo - 1, pd)) / 86400000);
}

const parseAs = (kind, text) => (kind === PCT ? parsePercent(text) : kind === DUR ? parseDuration(text) : parseCount(text));
const linesOf = (text) => String(text ?? '').split(/\r?\n/).map((l) => l.replace(/ /g, ' ').trim()).filter(Boolean);

/** The value after a label: "Label 12,3 %" on one line, or the label alone and the value on one of the next 2 lines. */
function valueAfterLabel(lines, labels, kind, from = 0) {
  const folded = labels.map(fold);
  for (let i = from; i < lines.length; i++) {
    const line = fold(lines[i]).replace(/:$/, '');
    for (const label of folded) {
      if (line === label) {
        for (let j = i + 1; j <= i + 2 && j < lines.length; j++) {
          const v = parseAs(kind, lines[j]);
          if (v !== null) return v;
        }
      } else if (line.startsWith(label + ' ') || line.startsWith(label + ':')) {
        const v = parseAs(kind, line.slice(label.length).replace(/^[:\s]+/, ''));
        if (v !== null) return v;
      }
    }
  }
  return null;
}

/** Index of the first line containing one of the headings (accent/case-insensitive), or -1. */
function findLine(lines, headings) {
  const folded = headings.map(fold);
  return lines.findIndex((l) => folded.some((h) => fold(l).includes(h)));
}

/** Fallback: read the metric fields out of the visible page text. */
export function readText(platform, pageText) {
  const lines = linesOf(pageText);
  const out = {};
  for (const [field, spec] of Object.entries(TEXT_LABELS)) {
    let from = 0;
    if (spec.section) {
      from = findLine(lines, spec.section);
      if (from < 0) {
        out[field] = null;
        continue;
      }
    }
    out[field] = valueAfterLabel(lines, spec.labels, spec.kind, from);
  }
  out.traffic_sources = readTraffic(platform, lines);
  return out;
}

/** The traffic split under its heading: every known source with its %, null when none is found. */
function readTraffic(platform, lines) {
  const at = findLine(lines, TRAFFIC_HEADINGS);
  const sources = TRAFFIC_LABELS[platform];
  if (at < 0 || !sources) return null;
  const section = lines.slice(at + 1, at + 40);
  const out = {};
  let found = false;
  for (const [key, labels] of Object.entries(sources)) {
    out[key] = valueAfterLabel(section, labels, PCT);
    if (out[key] !== null) found = true;
  }
  return found ? out : null;
}

/** First number under any of `keys`, searched depth-first through the parsed responses. */
export function findNumber(rawJsons, keys) {
  if (!keys?.length) return null;
  const want = new Set(keys);
  const seen = new Set();
  const walk = (v) => {
    if (!v || typeof v !== 'object' || seen.has(v)) return null;
    seen.add(v);
    for (const [k, x] of Object.entries(v)) {
      if (want.has(k)) {
        if (typeof x === 'number' && Number.isFinite(x)) return x;
        if (typeof x === 'string' && /^-?\d+(?:\.\d+)?$/.test(x.trim())) return Number(x);
      }
    }
    for (const x of Object.values(v)) {
      const r = walk(x);
      if (r !== null) return r;
    }
    return null;
  };
  for (const j of rawJsons ?? []) {
    const r = walk(j);
    if (r !== null) return r;
  }
  return null;
}

/** A retention curve under any of `keys`: [[t_s, pct], ...] sorted by time, or null. */
export function findCurve(rawJsons, keys) {
  if (!keys?.length) return null;
  const want = new Set(keys);
  const toPoint = (p) => {
    if (Array.isArray(p) && p.length >= 2 && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1]))) return [Number(p[0]), Number(p[1])];
    if (p && typeof p === 'object') {
      const t = p.t ?? p.time ?? p.x;
      const v = p.pct ?? p.value ?? p.y;
      if (Number.isFinite(Number(t)) && Number.isFinite(Number(v)) && t !== null && v !== null) return [Number(t), Number(v)];
    }
    return null;
  };
  const seen = new Set();
  const walk = (v) => {
    if (!v || typeof v !== 'object' || seen.has(v)) return null;
    seen.add(v);
    for (const [k, x] of Object.entries(v)) {
      if (want.has(k) && Array.isArray(x) && x.length) {
        const pts = x.map(toPoint);
        if (pts.every(Boolean)) return pts.sort((a, b) => a[0] - b[0]);
      }
    }
    for (const x of Object.values(v)) {
      const r = walk(x);
      if (r) return r;
    }
    return null;
  };
  for (const j of rawJsons ?? []) {
    const r = walk(j);
    if (r) return r;
  }
  return null;
}

/**
 * The % from a retention tooltip, but only when the tooltip names exactly that second
 * ("0:03", "3 s", "00:03"): a hover at a slightly different point would be an estimate.
 */
export function parseTooltip(text, t) {
  const s = fold(text ?? '');
  const times = [...s.matchAll(/\b(\d{1,2}):(\d{2})\b|\b(\d+(?:[.,]\d+)?)\s*(?:s|seg|sec)\b/g)].map((m) =>
    m[3] !== undefined ? Number(m[3].replace(',', '.')) : Number(m[1]) * 60 + Number(m[2]),
  );
  if (!times.includes(t)) return null;
  return parsePercent(s);
}

/** Login walls and captchas (note_87d28b6e: stop at once). Returns a plain reason or null. */
export function detectWall(url, pageText, hasCaptchaElement = false) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.hostname === 'accounts.google.com' || u.hostname.endsWith('.accounts.google.com')) return 'Google is asking you to sign in';
  if (/\/(login|signin|signup)\b/i.test(u.pathname)) return 'the page is a login page';
  if (/captcha|verify/i.test(u.pathname + u.search)) return 'the page is asking for a verification';
  if (hasCaptchaElement) return 'a captcha is showing';
  const text = fold(pageText ?? '');
  // Only short pages: a full Studio page can mention "verify" or "sign in" somewhere harmlessly.
  if (text.length < 1500 && /captcha|verify you|verifica que|verificar|desliza para completar|drag the slider|iniciar sesion|inicia sesion|log in to|sign in to|elige una cuenta|choose an account/.test(text)) {
    return 'the page looks like a login or captcha wall';
  }
  return null;
}

/**
 * metrics.json for one clip. rawJsons: the parsed responses captured on its analytics pages;
 * pageText: their visible text; listing: {video_id, caption, post_date, length_s} from the
 * content list; opts.now (capture time), opts.tooltips ({1: text, 3: text} from hovering the
 * graph), opts.jsonKeys (override JSON_KEYS[platform], for tests and the follow-up mapping).
 */
export function toMetrics(platform, rawJsons, pageText, listing, opts = {}) {
  const now = opts.now ?? new Date();
  const keys = opts.jsonKeys ?? JSON_KEYS[platform] ?? {};
  const text = readText(platform, pageText);
  const num = (field) => findNumber(rawJsons, keys[field]) ?? text[field] ?? null;
  const post_date = listing?.post_date ?? null;
  const length_s = Number.isFinite(listing?.length_s) ? listing.length_s : null;
  const curve = findCurve(rawJsons, keys.retention_curve);
  const atSecond = (t) => {
    const fromJson = findNumber(rawJsons, keys[`stayed_${t}s_pct`]);
    if (fromJson !== null) return fromJson;
    const exact = curve?.find((p) => p[0] === t);
    if (exact) return exact[1];
    return parseTooltip(opts.tooltips?.[t], t);
  };
  return {
    platform,
    video_id: listing?.video_id ?? null,
    clip_name: listing?.caption ?? null,
    post_date,
    captured_at: now.toISOString(),
    age_days: ageDays(post_date, now),
    length_s,
    views: num('views'),
    avg_view_duration_s: num('avg_view_duration_s'),
    avg_pct_viewed: num('avg_pct_viewed'),
    stayed_1s_pct: atSecond(1),
    stayed_3s_pct: atSecond(3),
    viewed_vs_swiped_pct: num('viewed_vs_swiped_pct'),
    completion_pct: num('completion_pct'),
    likes: num('likes'),
    comments: num('comments'),
    shares: num('shares'),
    saves: num('saves'),
    follows_gained: num('follows_gained'),
    traffic_sources: text.traffic_sources,
    retention_curve: curve,
    pair_hint: { post_date, post_time: listing?.post_time ?? null, length_s, caption: listing?.caption ?? null },
    list_row: listing?.list_row ?? null,
  };
}

const hhmm = (h, m) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

/**
 * The count columns of a Studio content list, by their header text (case and accents ignored).
 * The page reader (background.js pageList) finds these headers by text, never by class name, and
 * gives each row the headers' horizontal spans (`columns`) and its count-shaped cells (`countCells`).
 */
export const LIST_COLUMNS = {
  views: ['Visualizaciones', 'Views'],
  likes: ['Me gusta', 'Likes'],
  comments: ['Comentarios', 'Comments'],
};

/**
 * The raw text under each count column: a cell {text, left, right} belongs to the column
 * {left, right} it overlaps most across the page. A column whose header wasn't found, with no
 * cell under it, or with two different cells under it is null. Never assigned by order.
 */
export function countsByColumn(columns, cells) {
  const keys = Object.keys(LIST_COLUMNS);
  const span = (b) => b && Number.isFinite(b.left) && Number.isFinite(b.right) && b.right > b.left;
  const under = {};
  for (const cell of cells ?? []) {
    if (!span(cell) || typeof cell.text !== 'string' || !cell.text.trim()) continue;
    let best = null;
    let most = 0;
    for (const k of keys) {
      const col = columns?.[k];
      if (!span(col)) continue;
      const ov = Math.min(cell.right, col.right) - Math.max(cell.left, col.left);
      if (ov > most) [best, most] = [k, ov];
      else if (ov > 0 && ov === most) best = null; // as much under two headers: don't guess
    }
    if (best) (under[best] ??= new Set()).add(cell.text.trim());
  }
  const out = {};
  for (const k of keys) out[k] = under[k]?.size === 1 ? [...under[k]][0] : null;
  return out;
}

const LENGTH_LINE = /^\d{1,2}:\d{2}(?::\d{2})?$/;

/**
 * One row of a Studio content list -> {video_id, caption, post_date, post_time, length_s,
 * thumbnail, stats_href, list_row}. `row` is what the page reader collected: {id, statsHref,
 * title, lines, thumbnail, thumbText (the text drawn over the thumbnail, usually the length),
 * dateText (the date line), columns + countCells (see countsByColumn)}.
 * The caption is the row title, else its first line that is not a date, length, number or link.
 * post_time is the HH:MM on the date line ("30 oct, 08:10"), else null.
 * list_row keeps what the row showed: caption, date and length as text, and the views, likes and
 * comments under their column headers (null when a header or its cell wasn't found).
 */
export function listingFromRow(row, now = new Date()) {
  const lines = (row?.lines ?? []).map((l) => String(l).trim()).filter(Boolean);
  let post_date = null;
  let post_time = null;
  let dateLine = null;
  // The thumbnail's own label ("01:17") is the length the human sees; else the first m:ss line.
  let length_shown = String(row?.thumbText ?? '').split('\n').map((l) => l.trim()).find((l) => LENGTH_LINE.test(l)) ?? null;
  let length_s = length_shown ? parseDuration(length_shown) : null;
  for (const l of lines) {
    if (length_s === null && LENGTH_LINE.test(l)) [length_s, length_shown] = [parseDuration(l), l];
    // Dates sit on short lines; a long caption that mentions "1 mar" must not become the date.
    if (post_date === null && l.length <= 40) {
      post_date = parsePostDate(l, now);
      if (post_date) dateLine = l;
      const t = post_date ? /\b(\d{1,2}):(\d{2})\b/.exec(l) : null;
      if (t) post_time = hhmm(t[1], t[2]);
    }
  }
  const noise = (l) => l.length < 3 || (l.length <= 40 && parsePostDate(l, now) !== null) || parseDuration(l) !== null || parseCount(l) !== null || /^\d+(?:[.,]\d+)?\s*%$/.test(l) || /^(ver estad|view (analytics|stats))/i.test(l);
  const caption = (row?.title ?? '').trim() || lines.find((l) => !noise(l)) || null;
  const counts = countsByColumn(row?.columns, row?.countCells);
  const dateText = typeof row?.dateText === 'string' ? row.dateText.trim() : '';
  return {
    video_id: row?.id ?? null,
    caption,
    post_date,
    post_time,
    length_s,
    thumbnail: row?.thumbnail ?? null,
    stats_href: row?.statsHref ?? null,
    list_row: {
      caption_shown: caption,
      date_shown: dateText || dateLine,
      length_shown,
      views: parseCount(counts.views),
      likes: parseCount(counts.likes),
      comments: parseCount(counts.comments),
    },
  };
}

/** A caption for prefix matching: accents, case and a trailing cut-off mark ('...' / '…') removed. */
const captionKey = (s) => fold(s ?? '').replace(/(?:\.{3}|…)$/, '').trim();

/**
 * The page-data item a page row shows, for rows without a readable id (TikTok draws icon-only
 * buttons and no link with the id). Match: the row's caption (cut off on the page) is a prefix of
 * the item's caption, same post date, and same HH:MM when both have one. Exactly one item must
 * match: two candidates (same caption start on the same day) give null rather than a guess.
 */
export function matchRow(domRow, items) {
  const cap = captionKey(domRow?.caption);
  if (!cap || !domRow?.post_date) return null;
  const hits = (items ?? []).filter(
    (it) =>
      it?.caption &&
      it.post_date === domRow.post_date &&
      !(domRow.post_time && it.post_time && domRow.post_time !== it.post_time) &&
      captionKey(it.caption).startsWith(cap),
  );
  return hits.length === 1 ? hits[0] : null;
}

// ------------------------------------------------------------------ content list from the page's own data

const TT_ID = /^\d{15,21}$/;
const YT_ID = /^[A-Za-z0-9_-]{11}$/;
const TT_ID_KEYS = ['item_id', 'aweme_id', 'itemId', 'video_id', 'id'];
const TIME_KEYS = ['create_time', 'createTime', 'publish_time', 'timePublishedSeconds', 'timeCreatedSeconds'];
const CAPTION_KEYS = ['desc', 'title', 'caption', 'description'];
/** A number or a numeric string, else null. */
const numeric = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && /^\d+(?:\.\d+)?$/.test(v.trim()) ? Number(v) : null);

/** The URL without its query string or fragment, so page tokens (msToken, key...) never leave the page. */
export function stripQuery(url) {
  return String(url ?? '').split(/[?#]/)[0];
}

/** YYYY-MM-DD shifted by `days` calendar days. */
export function shiftDate(ymdText, days) {
  const d = new Date(`${ymdText}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const MONTH_ALT = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');
const HHMM = String.raw`\d{1,2}:\d{2}`;
/**
 * A whole line that looks like a list's post date: day + month + (', ' HH:MM or a year), the
 * English month-first order, numeric dates, and the relative forms "hace 2 h" / "2h ago" /
 * "ayer[, 08:10]" / "hoy, 08:10". A bare "1 mar", "hoy" or "7d" is not enough (captions and the
 * page's date filters say that). The page reader gets `.source` (regexes don't cross into the
 * page) and adds the 'i' flag.
 */
export const LIST_DATE_RE = new RegExp(
  String.raw`^(?:\d{1,2}\s+(?:de\s+)?(?:${MONTH_ALT})\.?(?:,?\s+(?:de\s+)?\d{4}(?:,?\s+${HHMM})?|,?\s+${HHMM})` +
    String.raw`|(?:${MONTH_ALT})\.?\s+\d{1,2}(?:,?\s+\d{4}(?:,?\s+${HHMM})?|,?\s+${HHMM})` +
    String.raw`|\d{4}-\d{2}-\d{2}(?:\s+${HHMM})?|\d{1,2}/\d{1,2}/\d{4}(?:,?\s+${HHMM})?` +
    String.raw`|hace\s+(?:\d+|una?)\s*(?:s|seg|segundos?|min|minutos?|h|horas?|d|d[ií]as?|sem|semanas?)` +
    String.raw`|(?:\d+|an?)\s*(?:s|secs?|seconds?|min|mins|minutes?|h|hrs?|hours?|d|days?|w|wks?|weeks?)\s+ago` +
    String.raw`|(?:ayer|yesterday)(?:,?\s+${HHMM})?|(?:hoy|today),?\s+${HHMM})$`,
  'i',
);

/** Epoch ms of a creation time: seconds, ms (> 1e12) or {seconds}; null when absent or implausible. */
function timeOf(o, now) {
  for (const k of TIME_KEYS) {
    let v = o[k];
    if (v && typeof v === 'object' && !Array.isArray(v)) v = v.seconds;
    const n = numeric(v);
    if (n === null || n <= 0) continue;
    const ms = n > 1e12 ? n : n * 1000;
    return ms >= Date.UTC(2010, 0, 1) && ms <= now.getTime() + 2 * 86400000 ? ms : null;
  }
  return null;
}

const MS_LENGTH_KEYS = ['duration_ms', 'durationMs', 'video_duration_ms', 'videoDurationMs'];
const SEC_LENGTH_KEYS = ['lengthSeconds', 'duration_s', 'durationSeconds'];
const LENGTH_KEYS = ['duration', 'video_duration', 'videoDuration'];
/**
 * Length in seconds (on the item or its `video`): a key that says ms is divided by 1000, a key
 * that says seconds is kept, and a plain `duration` is ms when it is 1000 or more (a short is
 * never 16+ minutes), else seconds. No duration key: null.
 */
function lengthOf(o) {
  for (const obj of [o, o.video]) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) continue;
    for (const [keys, toSec] of [[MS_LENGTH_KEYS, (n) => n / 1000], [SEC_LENGTH_KEYS, (n) => n], [LENGTH_KEYS, (n) => (n >= 1000 ? n / 1000 : n)]]) {
      for (const k of keys) {
        const n = numeric(obj[k]);
        if (n !== null) return n > 0 ? toSec(n) : null;
      }
    }
  }
  return null;
}

/**
 * The clips in one content-list response (UNVERIFIED shapes: TikTok item lists, YouTube
 * list_creator_videos). An object counts as a clip only with an id (TikTok: a 15-21 digit string,
 * since a 19-digit JSON number has already lost digits; YouTube: an 11-char videoId) AND a
 * creation time. Missing caption or length stay null.
 */
export function listingsFromJson(platform, json, now = new Date()) {
  const out = [];
  const ids = new Set();
  const seen = new Set();
  const idOf = (o) =>
    platform === 'youtube'
      ? (typeof o.videoId === 'string' && YT_ID.test(o.videoId) ? o.videoId : null)
      : (TT_ID_KEYS.map((k) => o[k]).find((v) => typeof v === 'string' && TT_ID.test(v)) ?? null);
  const walk = (v, depth) => {
    if (!v || typeof v !== 'object' || seen.has(v) || depth > 40) return;
    seen.add(v);
    if (Array.isArray(v)) {
      for (const x of v) walk(x, depth + 1);
      return;
    }
    const id = idOf(v);
    const ms = id ? timeOf(v, now) : null;
    if (id && ms !== null) {
      if (!ids.has(id)) {
        ids.add(id);
        const caption = CAPTION_KEYS.map((k) => v[k]).find((x) => typeof x === 'string' && x.trim());
        const at = new Date(ms);
        out.push({ video_id: id, caption: caption ? caption.trim() : null, post_date: localDate(at), post_time: hhmm(at.getHours(), at.getMinutes()), length_s: lengthOf(v), thumbnail: null, stats_href: null });
      }
      return; // don't read the clip's own nested objects (author, music) as more clips
    }
    for (const x of Object.values(v)) walk(x, depth + 1);
  };
  walk(json, 0);
  return out;
}

/**
 * One clip seen in both the page data and the page layout. The data wins for date, caption and
 * length, except a thumbnail length that differs by more than 1 s: that is what the human sees.
 * The layout gives the stats link, thumbnail and list_row (what the row showed).
 */
export function mergeListing(fromJson, fromDom) {
  if (!fromJson) return fromDom ?? null;
  if (!fromDom) return fromJson;
  const jl = Number.isFinite(fromJson.length_s) ? fromJson.length_s : null;
  const dl = Number.isFinite(fromDom.length_s) ? fromDom.length_s : null;
  return {
    video_id: fromJson.video_id ?? fromDom.video_id ?? null,
    caption: fromJson.caption ?? fromDom.caption ?? null,
    post_date: fromJson.post_date ?? fromDom.post_date ?? null,
    post_time: fromJson.post_time ?? fromDom.post_time ?? null,
    length_s: dl !== null && (jl === null || Math.abs(dl - jl) > 1) ? dl : jl,
    thumbnail: fromDom.thumbnail ?? fromJson.thumbnail ?? null,
    stats_href: fromDom.stats_href ?? fromJson.stats_href ?? null,
    list_row: fromDom.list_row ?? null,
  };
}

const eligibleIn = (l, now, minAge, boundary) => {
  const age = isValidVideoId(l?.video_id) ? ageDays(l.post_date, now) : null;
  return age !== null && age >= minAge && !(boundary && l.post_date < boundary) ? age : null;
};

/** The listings to capture (at least minAge days old, not before `boundary`), with age_days set, in order. */
export function eligibleListings(listings, now, minAge, boundary = null) {
  const out = [];
  for (const l of listings ?? []) {
    const age = eligibleIn(l, now, minAge, boundary);
    if (age !== null) out.push({ ...l, age_days: age });
  }
  return out;
}

/** The 2-day rule: clips younger than this are skipped, so clips are compared at the same age (note_87d28b6e). */
export const MIN_AGE_DAYS = 2;

/** A run's minimum age: 0 when the popup's 'Test: ignore the 2-day rule' is ticked, else MIN_AGE_DAYS. */
export function minAgeFor(ignoreAge) {
  return ignoreAge === true ? 0 : MIN_AGE_DAYS;
}

/** The clips a run captures: eligibleListings (age_days set either way), at most maxClips (clampMaxClips). */
export function eligibleClips(listings, now, minAge, maxClips, boundary = null) {
  return eligibleListings(listings, now, minAge, boundary).slice(0, clampMaxClips(maxClips));
}

/**
 * What the list read, for the popup: seen = parsed + noId + noDate; parsed splits into tooNew,
 * olderThanLastRun and eligible. nextEligibleDate: when the oldest too-new clip turns minAge days old.
 */
export function listSummary(listings, now, minAge, boundary = null) {
  const s = { seen: 0, parsed: 0, noId: 0, noDate: 0, tooNew: 0, olderThanLastRun: 0, eligible: 0, nextEligibleDate: null };
  for (const l of listings ?? []) {
    s.seen++;
    if (!isValidVideoId(l?.video_id)) {
      s.noId++;
      continue;
    }
    const age = ageDays(l.post_date, now);
    if (age === null) {
      s.noDate++;
      continue;
    }
    s.parsed++;
    if (age < minAge) {
      s.tooNew++;
      const d = shiftDate(l.post_date, minAge);
      if (!s.nextEligibleDate || d < s.nextEligibleDate) s.nextEligibleDate = d;
    } else if (boundary && l.post_date < boundary) s.olderThanLastRun++;
    else s.eligible++;
  }
  return s;
}

/** What the popup lines say while the 2-day rule is off. */
export const AGE_RULE_OFF = 'age rule off (test)';

/** The popup's one line about the list (state.list = listSummary + {source, minAge, maxClips}). */
export function describeList(list) {
  if (!list) return '';
  const minAge = list.minAge ?? 2;
  const head = `List: ${list.seen} seen · ${list.parsed} read`;
  const extra = [];
  if (list.noId) extra.push(`${list.noId} without an id`);
  if (list.noDate) extra.push(`${list.noDate} without a date`);
  const from = list.source ? ` (from the ${list.source})` : '';
  if (list.parsed > 0 && list.eligible === 0) {
    if (list.tooNew === list.parsed && list.nextEligibleDate) {
      return `${[head, ...extra].join(' · ')}${from}. All clips read are under ${minAge} days old; the oldest becomes eligible on ${list.nextEligibleDate}.`;
    }
    if (minAge > 0) extra.push(`${list.tooNew} under ${minAge} days old`);
    extra.push(`${list.olderThanLastRun} already covered by earlier runs`);
    if (minAge === 0) extra.push(AGE_RULE_OFF);
    return `${[head, ...extra].join(' · ')}${from}. Nothing to capture.`;
  }
  if (list.tooNew) extra.push(`${list.tooNew} under ${minAge} days old (normal for clips from the last ${minAge} days)`);
  if (list.olderThanLastRun) extra.push(`${list.olderThanLastRun} already covered by earlier runs`);
  if (minAge === 0) extra.push(AGE_RULE_OFF);
  const toCapture = Number.isFinite(list.maxClips) ? Math.min(list.eligible, list.maxClips) : list.eligible;
  return `${[head, ...extra, `${toCapture} to capture`].join(' · ')}${from}`;
}

/**
 * The sentence a run stops with when the content list gave nothing usable: the rows drawn on the
 * page against the rows with a valid video id, so the human (and the developer) can tell "the
 * reader found no rows" from "it found rows but couldn't read their ids". Called only when no
 * clip had both an id and a date, so matched > 0 means the dates were the problem.
 */
export function listStopMessage(label, rowsSeen, matched) {
  const ask = 'Press Save debug sample and send the file.';
  const where = `on the ${label} list`;
  if (!rowsSeen) return `Stopped: 0 rows seen ${where} (the page layout may have changed). ${ask}`;
  const rows = `${rowsSeen} row${rowsSeen === 1 ? '' : 's'} seen ${where}`;
  if (!matched) return `Stopped: ${rows}, 0 matched (no video id found). ${ask}`;
  return `Stopped: ${rows}, ${matched} matched but none had a readable post date. ${ask}`;
}

/** Key names of a JSON value down to `depth`, with no values (for the debug dump). */
export function keyTree(value, depth = 3) {
  if (value === null) return 'null';
  if (Array.isArray(value)) return value.length ? [`array(${value.length})`, keyTree(value[0], depth)] : ['array(0)'];
  if (typeof value !== 'object') return typeof value;
  if (depth <= 0) return 'object';
  const out = {};
  for (const k of Object.keys(value).slice(0, 60)) out[k] = keyTree(value[k], depth - 1);
  return out;
}

/**
 * Analytics paths written in a page's text (the debug sample reads TikTok's inline
 * __Creator_Center_Context__ with it), to learn whether the page data holds a stats link a run
 * could follow instead of clicking in the list. JSON escapes (\/ and \u002F) are undone first.
 * Takes every tiktokstudio/analytics/... path, then every quoted string holding 'analytics' and a
 * slash; query strings and fragments are cut (no tokens), duplicates dropped, at most `max` kept.
 */
export function analyticsPaths(text, max = 20) {
  const s = String(text ?? '').replace(/\\u002f/gi, '/').replace(/\\\//g, '/');
  const out = [];
  const add = (v) => {
    const p = stripQuery(v).trim().slice(0, 200);
    if (p && out.length < max && !out.includes(p)) out.push(p);
  };
  for (const m of s.matchAll(/\/?tiktokstudio\/analytics\/[^"'\s?#\\<>]*/gi)) add(m[0]);
  for (const m of s.matchAll(/"([^"\\]{1,300})"/g)) if (/analytics/i.test(m[1]) && m[1].includes('/')) add(m[1]);
  return out;
}

const URL_LIKE = /^(?:https?:)?\/\/|^\/[\w-]/i;

/**
 * Key paths (names only, array positions folded to []) of a JSON value whose string values look
 * like a URL or a path, e.g. 'item_list[].share_url'. For the debug sample: it shows where a link
 * lives without copying a single value. Unique, at most `max`, walked down to `depth` levels.
 */
export function urlKeyPaths(value, max = 60, depth = 12) {
  const out = [];
  const walk = (v, at, left) => {
    if (out.length >= max || left < 0 || v === null || typeof v !== 'object') return;
    if (Array.isArray(v)) {
      for (const x of v.slice(0, 50)) {
        if (typeof x === 'string') {
          if (URL_LIKE.test(x) && !out.includes(`${at}[]`)) out.push(`${at}[]`);
        } else walk(x, `${at}[]`, left - 1);
      }
      return;
    }
    for (const [k, x] of Object.entries(v)) {
      const p = at ? `${at}.${k}` : k;
      if (typeof x === 'string') {
        if (URL_LIKE.test(x) && out.length < max && !out.includes(p)) out.push(p);
      } else walk(x, p, left - 1);
    }
  };
  walk(value, '', depth);
  return out;
}

/**
 * The debug sample's page_data_scan of an inline page-data script's text: its size, whether it
 * parses as JSON, the analytics paths in it (analyticsPaths) and the key paths holding links
 * (urlKeyPaths, null when it doesn't parse). null when the page has no such script.
 */
export function pageDataScan(text) {
  if (typeof text !== 'string') return null;
  let json;
  let parsed = false;
  try {
    json = JSON.parse(text);
    parsed = true;
  } catch {
    /* scanned as text only */
  }
  return { size: text.length, parsed, analytics_paths: analyticsPaths(text), url_keys: parsed ? urlKeyPaths(json) : null };
}

/** The per-clip stats page by address (last resort after the real link and the labelled control). */
export function statsAddress(platform, id) {
  if (platform === 'tiktok' && typeof id === 'string' && TT_ID.test(id)) return `https://www.tiktok.com/tiktokstudio/analytics/${id}`;
  if (platform === 'youtube' && typeof id === 'string' && YT_ID.test(id)) return `https://studio.youtube.com/video/${id}/analytics/tab-overview/period-default`;
  return null;
}

/**
 * Where each platform's per-clip stats pages live: the only host a stats link, click or address
 * may land on. background.js PLATFORMS reads it from here.
 */
export const STATS_PAGES = {
  tiktok: { host: 'www.tiktok.com' },
  youtube: { host: 'studio.youtube.com' },
};

/**
 * The path of a clip's stats page (a regex source on the pathname; group 1 is the clip id). It is
 * also background.js's stats-link pattern (idFromHref), so the public video link on a TikTok
 * row's thumbnail and title (/@user/video/{id}) is never taken for the stats control.
 */
export const STATS_PATH = {
  tiktok: '^/tiktokstudio/analytics/(\\d{15,21})(?:/|$)',
  youtube: '^/video/([A-Za-z0-9_-]{11})/analytics(?:/|$)',
};

/**
 * Text that must never be on something we click (a regex source; the page adds the 'i' flag).
 * Publish, edit, delete, reply, settings... and, by the human's hard rule, comments and the
 * '…' / more-options menu.
 */
export const DENY =
  'publicar|publish|\\bpost\\b|editar|\\bedit|eliminar|borrar|delete|remove|responder|reply|configuraci|settings|subir|upload|guardar|\\bsave|compartir|share|promocionar|promote|boost|privacidad|privacy|descargar|download' +
  '|coment|comment|m[aá]s opciones|more options|\\bmore\\b|men[uú]';

/**
 * True only when `url` is this clip's own stats page: https, the platform's Studio host, a path
 * matching STATS_PATH and the id it names equal to videoId. The public video page, an edit or
 * comments page or the content list fail, so a page reached there is never read.
 */
export function isStatsUrl(platform, url, videoId) {
  const page = Object.hasOwn(STATS_PAGES, platform) ? STATS_PAGES[platform] : null;
  if (!page || typeof videoId !== 'string' || !videoId) return false;
  let u;
  try {
    u = new URL(String(url ?? ''));
  } catch {
    return false;
  }
  if (u.protocol !== 'https:' || u.hostname !== page.host) return false;
  return new RegExp(STATS_PATH[platform]).exec(u.pathname)?.[1] === videoId;
}

/** Host and path of an address, no query (for popup notes and stop messages). */
export function hostPath(url) {
  let where = stripQuery(url) || '(no address)';
  try {
    const u = new URL(String(url ?? ''));
    where = `${u.host}${u.pathname}`;
  } catch {
    /* not a URL: keep it without its query */
  }
  return where;
}

/** The popup note for a clip whose route reached another page: host and path, no query. */
export function landingNote(url) {
  return `landed on ${hostPath(url)} (not the stats page): skipped`;
}

/**
 * Where a click on a clip's stats control landed: 'stats' (that clip's own stats page, isStatsUrl),
 * 'public' (TikTok's public video page of the same clip, https www.tiktok.com/@user/video/{id}:
 * harmless, the run retries by address) or 'other' (anything else: edit, comments, privacy, another
 * clip... the run stops).
 */
export function landingVerdict(platform, url, videoId) {
  if (isStatsUrl(platform, url, videoId)) return 'stats';
  if (platform !== 'tiktok' || typeof videoId !== 'string' || !TT_ID.test(videoId)) return 'other';
  let u;
  try {
    u = new URL(String(url ?? ''));
  } catch {
    return 'other';
  }
  if (u.protocol !== 'https:' || u.hostname !== STATS_PAGES.tiktok.host) return 'other';
  const m = /^\/@[^/]+\/video\/(\d{15,21})\/?$/.exec(u.pathname);
  return m && m[1] === videoId ? 'public' : 'other';
}

/**
 * TikTok's real stats control (debug sample 2026-10-30): a div with cursor:pointer
 * (data-tt components_ActionCell_Container) around span[data-icon=ChartRise] > svg[data-testid
 * chart-rise]. Icon names are matched case-insensitively (regex sources: the page adds 'i').
 */
export const STATS_ICON = '^chart-?rise$';
/** Icons that are never on the stats control: edit (Pen), comments, privacy (Earth/Lock/Friends), delete, share, the '…' menu. */
export const DENY_ICONS = '^(pen|edit|comments?|earth|globe|lock|friends|trash|delete|share|more|ellipsis)$';
/** data-tt substrings never clicked or hovered: the privacy cell, the '…' menu (ActionCell_Clickable), selects, popovers. */
export const DENY_TT = 'PrivacyCell|ActionCell_Clickable|Select_Container|Popover';
/** The only tooltips that make an icon without a known name the stats control (exact, after trimming). */
export const STATS_TOOLTIPS = ['Ver estadísticas', 'View analytics'];

const strings = (v) => (Array.isArray(v) ? v : v == null ? [] : [v]).map((s) => String(s ?? '').trim()).filter(Boolean);

/**
 * Whether a list control may be clicked as the stats control. desc (pageList reads it): {tag,
 * text, labels (aria-label / title / data-e2e), tts (data-tt of the element and its ancestors up to
 * the row), icons (data-icon / data-testid names inside it, one per icon), popup (aria-haspopup on it
 * or an ancestor), insideLink (a non-stats link it is or sits in), tooltip}. ok only with exactly one
 * icon, ChartRise (or, with no named icon, a tooltip that is exactly a STATS_TOOLTIPS text), no denied
 * icon, no denied data-tt, no menu, no link, and text and labels that pass DENY.
 * Returns {ok, how: 'icon' | 'tooltip' | null, reason}.
 */
export function controlVerdict(desc) {
  const no = (reason) => ({ ok: false, how: null, reason });
  if (!desc || typeof desc !== 'object') return no('nothing to judge');
  const icons = strings(desc.icons);
  const badIcon = icons.find((i) => new RegExp(DENY_ICONS, 'i').test(i));
  if (badIcon) return no(`it holds the ${badIcon} icon`);
  const badTt = strings(desc.tts).find((t) => new RegExp(DENY_TT).test(t));
  if (badTt) return no(`it sits in ${badTt}`);
  if (desc.popup) return no('it opens a menu (aria-haspopup)');
  if (desc.insideLink) return no(`it is inside a link (${String(desc.insideLink).slice(0, 60)})`);
  const says = [...strings(desc.text), ...strings(desc.labels)].join(' ');
  if (new RegExp(DENY, 'i').test(says)) return no(`its text or label looks like an action ("${says.slice(0, 40)}")`);
  if (icons.length > 1) return no(`${icons.length} icons inside, not exactly one`);
  if (icons.length === 1) {
    return new RegExp(STATS_ICON, 'i').test(icons[0]) ? { ok: true, how: 'icon', reason: `icon ${icons[0]}` } : no(`its icon is ${icons[0]}, not ChartRise`);
  }
  const tip = String(desc.tooltip ?? '').replace(/\s+/g, ' ').trim();
  if (tip && STATS_TOOLTIPS.includes(tip)) return { ok: true, how: 'tooltip', reason: `tooltip "${tip}"` };
  return no(tip ? `its tooltip "${tip.slice(0, 40)}" is not the stats text` : 'no ChartRise icon and no stats tooltip');
}

/** True when the page text has a stats label of its own on a line (views, watch time, % viewed, completion). */
export function looksLikeStatsPage(pageText) {
  const labels = ['views', 'avg_view_duration_s', 'avg_pct_viewed', 'completion_pct'].flatMap((f) => TEXT_LABELS[f].labels).map(fold);
  return linesOf(pageText).some((l) => {
    const line = fold(l).replace(/:$/, '');
    return labels.some((label) => line === label || line.startsWith(label + ' ') || line.startsWith(label + ':'));
  });
}

/**
 * The 2nd-button fallback (popup 'Allow 2nd-button fallback', off by default): TikTok rows end in
 * 4 icon buttons, expected in this order: edit (pencil), stats, comments, '…'. A label a button
 * carries (text, aria-label, title, data-e2e, its svg's title / aria-label, its link path) must not
 * contradict that order. ROW_ACTION_ROLES[i] is what a DENY-matching label may say at index i
 * (null at the stats index: nothing denied may sit there).
 */
const ROW_ACTION_ROLES = [/editar|\bedit/, null, /coment|comment/, /mas opciones|more options|\bmore\b|menu/];
const STATS_WORDS = /estadistic|analisis|analitic|analytics|\bstats\b|insight/;
const buttonSays = (b) => fold(['text', 'aria-label', 'title', 'data-e2e', 'icon', 'href'].map((k) => (typeof b?.[k] === 'string' ? b[k] : '')).join(' '));

/**
 * Whether the row's actions cell (`buttons`, left to right, as pageList reads it) allows clicking
 * its 2nd button, and why not: exactly 4 buttons, side by side on one line when their boxes are
 * given, at the right end of the row (opts.rightEnd), no stats word on any other button, and
 * nothing DENY-matching except edit / comments / more at their own places. {index: 1 | null, reason}.
 */
export function positionVerdict(buttons, opts = {}) {
  const no = (reason) => ({ index: null, reason });
  if (!Array.isArray(buttons) || !buttons.length) return no('no icon buttons in the row');
  if (buttons.length !== 4) return no(`${buttons.length} icon buttons in the actions cell, not 4`);
  if (opts.rightEnd === false) return no('the icon buttons are not at the right end of the row');
  const boxes = buttons.map((b) => [b?.left, b?.right, b?.top, b?.bottom]);
  if (boxes.every((x) => x.every((v) => typeof v === 'number'))) {
    const mid = (x) => (x[2] + x[3]) / 2;
    const ws = boxes.map((x) => x[1] - x[0]);
    const hs = boxes.map((x) => x[3] - x[2]);
    const h = Math.min(...hs);
    for (let i = 1; i < 4; i++) {
      // Same line, left to right, no overlap, and close together: a thumbnail far left is not part of it.
      const gap = boxes[i][0] - boxes[i - 1][1];
      if (Math.abs(mid(boxes[i]) - mid(boxes[0])) > Math.max(h / 2, 4) || gap < -2 || gap > 2 * Math.max(...ws)) return no('the 4 icon buttons are not side by side');
    }
    // Icons of one cell share a size (a thumbnail or avatar mixed in would not).
    if (Math.min(...ws) <= 0 || h <= 0 || Math.max(...ws) > 1.5 * Math.min(...ws) || Math.max(...hs) > 1.5 * h) return no('the 4 icon buttons differ in size');
  }
  const deny = new RegExp(DENY, 'i');
  const denyIcon = new RegExp(DENY_ICONS, 'i');
  const statsIcon = new RegExp(STATS_ICON, 'i');
  for (let i = 0; i < 4; i++) {
    // Real icon names (data-icon): the stats icon must be the 2nd, and the 2nd no denied icon.
    const icon = typeof buttons[i]?.icon === 'string' ? buttons[i].icon.trim() : '';
    if (i !== 1 && statsIcon.test(icon)) return no(`button ${i + 1} has the ${icon} icon: the order changed`);
    if (i === 1 && denyIcon.test(icon)) return no(`button 2 has the ${icon} icon, not the stats icon`);
    const says = buttonSays(buttons[i]);
    if (!says) continue;
    if (i !== 1 && STATS_WORDS.test(says)) return no(`button ${i + 1} is labelled as stats ("${says.slice(0, 40)}"): the order changed`);
    if (deny.test(says) && !(ROW_ACTION_ROLES[i] && ROW_ACTION_ROLES[i].test(says))) return no(`button ${i + 1} is labelled "${says.slice(0, 40)}", which doesn't fit edit · stats · comments · …`);
  }
  return { index: 1, reason: '2nd of 4 icon buttons' };
}

/** 1 when the 2nd button may be clicked (positionVerdict), else null. */
export function pickByPosition(buttons, opts = {}) {
  return positionVerdict(buttons, opts).index;
}

/**
 * How a run would open a list row's stats page, for the popup's 'Show the stats button', in the
 * run's order: 'link' (a stats link that passes the allowlist: linkOk), 'icon' (the ChartRise
 * control, if controlVerdict allows it), 'label' (a labelled stats control), 'position' (the
 * 2nd-button fallback would allow it) or 'none', with the reason drawn on the page.
 */
export function statsPick(row, linkOk) {
  if (linkOk && row?.statsHref) {
    let where = stripQuery(row.statsHref);
    try {
      where = new URL(row.statsHref).pathname;
    } catch {
      /* keep it as is */
    }
    return { how: 'link', reason: `by link: ${where}` };
  }
  if (row?.statsIcon) {
    const v = controlVerdict(row.statsIcon.desc);
    if (v.ok) return { how: 'icon', reason: `by ${v.reason}` };
  }
  if (row?.hasControl) return { how: 'label', reason: `by label: "${String(row.controlSays ?? '').slice(0, 60)}"` };
  const v = positionVerdict(row?.actions?.buttons ?? null, { rightEnd: row?.actions?.rightEnd });
  if (v.index !== null) return { how: 'position', reason: 'by position: 2nd of 4 icons (only if the address fails and the fallback is on)' };
  return { how: 'none', reason: `none: ${v.reason}` };
}

/** The popup line after 'Show the stats button': "Rows 8 · by link 0 · by icon 8 · by label 0 · by position 0 · none 0". */
export function describeShow(counts) {
  const n = (k) => (Number.isFinite(counts?.[k]) ? counts[k] : 0);
  return `Rows ${n('rows')} · by link ${n('link')} · by icon ${n('icon')} · by label ${n('label')} · by position ${n('position')} · none ${n('none')}`;
}

/** Clips per run: the popup's "max clips" (default 15), kept to 1..20 so runs stay slow and small (note_87d28b6e). */
export const DEFAULT_MAX_CLIPS = 15;
export const MAX_CLIPS_LIMIT = 20;
export function clampMaxClips(value) {
  const n = Math.floor(Number(value));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_CLIPS_LIMIT) : DEFAULT_MAX_CLIPS;
}

/** Video ids the upload server accepts (src/analytics_upload.ts validateUpload). */
export function isValidVideoId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id) && !id.startsWith('.');
}

/**
 * File names the server accepts: {platform}_{video_id}_{overview|retention|traffic}.png,
 * raw_{n}.json and metrics.json.
 */
export function fileName(platform, video_id, kind, n = 1) {
  if (kind === 'metrics') return 'metrics.json';
  if (kind === 'raw') return `raw_${n}.json`;
  if (kind === 'overview' || kind === 'retention' || kind === 'traffic') return `${platform}_${video_id}_${kind}.png`;
  throw new Error(`unknown file kind: ${kind}`);
}
