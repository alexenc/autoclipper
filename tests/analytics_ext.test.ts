import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { validateUpload } from '../src/analytics_upload.js';
import {
  AGE_RULE_OFF,
  DENY,
  DENY_ICONS,
  DENY_TT,
  LIST_DATE_RE,
  STATS_ICON,
  controlVerdict,
  landingVerdict,
  METRIC_FIELDS,
  MIN_AGE_DAYS,
  STATS_PAGES,
  STATS_PATH,
  ageDays,
  analyticsPaths,
  clampMaxClips,
  countsByColumn,
  describeList,
  detectWall,
  eligibleClips,
  eligibleListings,
  fileName,
  findCurve,
  isStatsUrl,
  keyTree,
  landingNote,
  listStopMessage,
  listSummary,
  listingFromRow,
  listingsFromJson,
  looksLikeStatsPage,
  matchRow,
  mergeListing,
  minAgeFor,
  pageDataScan,
  parseCount,
  parseDuration,
  parsePercent,
  parsePostDate,
  parseTooltip,
  pendingPlatforms,
  pickByPosition,
  positionVerdict,
  describeShow,
  statsAddress,
  statsPick,
  stripQuery,
  toMetrics,
  urlKeyPaths,
} from '../src/analytics-ext/normalize.js';

const EXT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'analytics-ext');
const NOW = new Date(2026, 9, 30, 12, 0, 0); // 2026-10-30, local time

// MADE-UP FIXTURES: every page text, JSON response, id and number in this file was written by hand
// to exercise the parser. None of it was recorded from a real TikTok or YouTube Studio page, and the
// real labels and endpoint shapes are still unverified (check them on the first live run).
const listing = { video_id: '7431234567890', caption: 'Cómo comprar tu primer piso', post_date: '2026-10-23', length_s: 42 };

const TIKTOK_TEXT = `TikTok Studio
Análisis del video
Visualizaciones totales
12,3 mil
Tiempo total de reproducción
41 h 2 min
Tiempo promedio de visualización
14,2 s
% que vio el video completo
18,6 %
Nuevos seguidores
37
Me gusta
1.204
Comentarios
58
Veces compartido
96
Guardados
311
Tasa de retención
Fuentes de tráfico
Para ti
85,2 %
Perfil
6,1 %
Siguiendo
3 %
Búsqueda
4,4 %
Sonido
0 %
Otro
1,3 %`;

describe('toMetrics', () => {
  it('returns every field, all null when nothing was read', () => {
    const m = toMetrics('tiktok', [], '', null, { now: NOW });
    expect(Object.keys(m)).toEqual(METRIC_FIELDS);
    for (const f of METRIC_FIELDS) {
      if (f === 'platform') expect(m.platform).toBe('tiktok');
      else if (f === 'captured_at') expect(m.captured_at).toBe(NOW.toISOString());
      else if (f === 'pair_hint') expect(m.pair_hint).toEqual({ post_date: null, post_time: null, length_s: null, caption: null });
      else expect(m[f as keyof typeof m], f).toBeNull();
    }
  });

  it('reads the Spanish TikTok labels from the page text', () => {
    const m = toMetrics('tiktok', [{ unknown: { play_count: 999 } }], TIKTOK_TEXT, listing, { now: NOW });
    expect(m).toMatchObject({
      video_id: '7431234567890',
      clip_name: 'Cómo comprar tu primer piso',
      age_days: 7,
      length_s: 42,
      views: 12300, // the JSON mapping is empty on purpose: the unknown key is not used
      avg_view_duration_s: 14.2,
      completion_pct: 18.6,
      follows_gained: 37,
      likes: 1204,
      comments: 58,
      shares: 96,
      saves: 311,
      avg_pct_viewed: null,
      stayed_3s_pct: null,
      retention_curve: null,
      traffic_sources: { for_you: 85.2, following: 3, profile: 6.1, search: 4.4, sound: 0, other: 1.3 },
      pair_hint: { post_date: '2026-10-23', post_time: null, length_s: 42, caption: 'Cómo comprar tu primer piso' },
      list_row: null, // the listing came without a list row
    });
  });

  it('keeps an average % viewed above 100 exactly and reads English YouTube labels', () => {
    const text = 'Overview\nViews\n2,345\nAverage view duration\n0:31\nAverage percentage viewed\n112.4%\nViewed vs. swiped away\nViewed\n71.8%\nSwiped away\n28.2%\nSubscribers gained\n12';
    const m = toMetrics('youtube', [], text, { ...listing, video_id: 'dQw4w9WgXcQ' }, { now: NOW });
    expect(m).toMatchObject({ views: 2345, avg_view_duration_s: 31, avg_pct_viewed: 112.4, viewed_vs_swiped_pct: 71.8, follows_gained: 12 });
    expect(toMetrics('youtube', [], 'Porcentaje medio visto\n104,7 %', listing, { now: NOW }).avg_pct_viewed).toBe(104.7);
  });

  it('uses JSON keys and the curve when mapped, and the 1s/3s tooltips only when they name that second', () => {
    const raw = [{ data: { stats: { vv: '5000', finish_rate: 21.5 }, curve: [[3, 64.2], [0, 100], [1, 88.1]] } }];
    const jsonKeys = { views: ['vv'], completion_pct: ['finish_rate'], retention_curve: ['curve'] };
    const m = toMetrics('tiktok', raw, 'Visualizaciones totales\n7', listing, { now: NOW, jsonKeys });
    expect(m).toMatchObject({ views: 5000, completion_pct: 21.5, stayed_1s_pct: 88.1, stayed_3s_pct: 64.2 });
    expect(m.retention_curve).toEqual([[0, 100], [1, 88.1], [3, 64.2]]);

    const hovered = toMetrics('tiktok', [], '', listing, { now: NOW, tooltips: { 1: '0:01\n91,3 %', 3: '0:04\n70 %' } });
    expect(hovered.stayed_1s_pct).toBe(91.3);
    expect(hovered.stayed_3s_pct).toBeNull(); // the tooltip was at 0:04, not 0:03: no estimate
    expect(findCurve([{ c: [{ t: 0, value: 100 }, { t: 2, value: 80 }] }], ['c'])).toEqual([[0, 100], [2, 80]]);
  });
});

describe('parsers', () => {
  it('reads counts, percents and durations without guessing', () => {
    expect([parseCount('1.234'), parseCount('1,234'), parseCount('12,3 mil'), parseCount('1.2K'), parseCount('3,4 M'), parseCount('58')]).toEqual([1234, 1234, 12300, 1200, 3400000, 58]);
    expect([parseCount('12,5'), parseCount('abc'), parseCount('')]).toEqual([null, null, null]);
    expect([parseCount('1,2 mil'), parsePercent('12,5 %'), parseDuration('0:07')]).toEqual([1200, 12.5, 7]);
    expect([parsePercent('45,6 %'), parsePercent('112%'), parsePercent('n/a')]).toEqual([45.6, 112, null]);
    expect([parseDuration('0:12'), parseDuration('1:02:03'), parseDuration('12,3 s'), parseDuration('1 min 3 s'), parseDuration('1m 3s'), parseDuration('3')]).toEqual([12, 3723, 12.3, 63, 63, null]);
    expect(parseTooltip('00:03 · 64,2 %', 3)).toBe(64.2);
    expect(parseTooltip('3 s\n64,2 %', 3)).toBe(64.2);
    expect(parseTooltip('64,2 %', 3)).toBeNull();
  });

  it('reads Studio post dates and ages', () => {
    expect(parsePostDate('30 oct 2026', NOW)).toBe('2026-10-30');
    expect(parsePostDate('2 de septiembre de 2026', NOW)).toBe('2026-09-02');
    expect(parsePostDate('Oct 3, 2026', NOW)).toBe('2026-10-03');
    expect(parsePostDate('28/10/2026', NOW)).toBe('2026-10-28');
    expect(parsePostDate('12 vistas 25 oct', NOW)).toBe('2026-10-25');
    expect(parsePostDate('15 dic', NOW)).toBe('2025-12-15'); // no year and in the future: last year
    expect(ageDays('2026-10-28', NOW)).toBe(2);
    expect(ageDays(null, NOW)).toBeNull();
  });

  it('turns a list row into a listing', () => {
    const row = { id: '7431234567890', statsHref: null, title: null, lines: ['0:42', 'Cómo comprar tu primer piso en 1 mar de dudas, paso a paso', '23 oct 2026', '12,3 mil', 'Ver estadísticas'], thumbnail: 'https://x/y.jpg' };
    expect(listingFromRow(row, NOW)).toEqual({
      video_id: '7431234567890',
      caption: 'Cómo comprar tu primer piso en 1 mar de dudas, paso a paso',
      post_date: '2026-10-23',
      post_time: null,
      length_s: 42,
      thumbnail: 'https://x/y.jpg',
      stats_href: null,
      // No column headers were read: '12,3 mil' is not given to any count by its order.
      list_row: { caption_shown: 'Cómo comprar tu primer piso en 1 mar de dudas, paso a paso', date_shown: '23 oct 2026', length_shown: '0:42', views: null, likes: null, comments: null },
    });
  });

  it('reads relative post dates counted from now (NOW is 12:00 local)', () => {
    expect(parsePostDate('hace 2 h', NOW)).toBe('2026-10-30');
    expect(parsePostDate('hace 13 horas', NOW)).toBe('2026-10-29');
    expect(parsePostDate('hace 5 min', NOW)).toBe('2026-10-30');
    expect(parsePostDate('hace 3 días', NOW)).toBe('2026-10-27');
    expect(parsePostDate('Hace 2 días', NOW)).toBe('2026-10-28');
    expect(parsePostDate('hace una semana', NOW)).toBe('2026-10-23');
    expect(parsePostDate('hace 2 semanas', NOW)).toBe('2026-10-16');
    expect(parsePostDate('2h', NOW)).toBe('2026-10-30');
    expect(parsePostDate('ayer', NOW)).toBe('2026-10-29');
    expect(parsePostDate('Ayer, 10:15', NOW)).toBe('2026-10-29');
    expect(parsePostDate('hoy', NOW)).toBe('2026-10-30');
    expect(parsePostDate('2h ago', NOW)).toBe('2026-10-30');
    expect(parsePostDate('3 days ago', NOW)).toBe('2026-10-27');
    expect(parsePostDate('yesterday', NOW)).toBe('2026-10-29');
    expect(parsePostDate('hace 2 meses', NOW)).toBeNull(); // months vary in length: not read
    expect(parsePostDate('5 min', NOW)).toBeNull(); // a bare duration is not a date
    expect(parsePostDate('Gané 2h al día', NOW)).toBeNull();
  });

  it('spots login walls and captchas', () => {
    expect(detectWall('https://accounts.google.com/v3/signin/identifier', '')).toMatch(/sign in/);
    expect(detectWall('https://www.tiktok.com/login?redirect_url=x', '')).toMatch(/login/);
    expect(detectWall('https://www.tiktok.com/tiktokstudio/content', 'Desliza para completar el rompecabezas')).toMatch(/captcha/);
    expect(detectWall('https://www.tiktok.com/tiktokstudio/content', '', true)).toMatch(/captcha/);
    expect(detectWall('https://www.tiktok.com/tiktokstudio/content', TIKTOK_TEXT)).toBeNull();
    expect(detectWall('https://studio.youtube.com/video/dQw4w9WgXcQ/analytics/tab-overview/period-default', 'Sign in to verify your channel ' + 'x'.repeat(2000))).toBeNull();
  });
});

describe('TikTok Studio list (row lines as in screenshot att_0fd23c09)', () => {
  it('reads Spanish list dates with a time and no year', () => {
    expect(parsePostDate('30 oct, 08:10', NOW)).toBe('2026-10-30');
    expect(parsePostDate('28 oct, 10:17', NOW)).toBe('2026-10-28');
    expect(ageDays(parsePostDate('28 oct, 10:17', NOW), NOW)).toBe(2);
    expect(parsePostDate('31 dic, 10:00', NOW)).toBe('2025-12-31'); // in the future this year: last year
  });

  it('turns the screenshot row into a listing', () => {
    const lines = ['01:17', 'Eric ponce descubre el negocio de las lavanderias @ponceeric_...', '30 oct, 08:10', 'Todo el m...', '1,296', '20', '0'];
    expect(listingFromRow({ id: '7431234567890123456', lines }, NOW)).toMatchObject({
      video_id: '7431234567890123456',
      caption: 'Eric ponce descubre el negocio de las lavanderias @ponceeric_...',
      post_date: '2026-10-30',
      post_time: '08:10',
      length_s: 77,
    });
    // The real row has icon buttons only and no link with the id: still read, id null.
    expect(listingFromRow({ lines }, NOW)).toMatchObject({ video_id: null, caption: lines[1], post_date: '2026-10-30', post_time: '08:10', length_s: 77 });
    // The thumbnail's own label wins over other m:ss lines.
    expect(listingFromRow({ id: '1', lines: ['0:42', 'x caption'], thumbText: '01:17' }, NOW).length_s).toBe(77);
  });

  // MADE-UP geometry (px across the page) shaped like the screenshot: three count columns after the date.
  const COLUMNS = { views: { left: 700, right: 810 }, likes: { left: 830, right: 900 }, comments: { left: 920, right: 1010 } };
  const CELLS = [
    { text: '1,297', left: 700, right: 738 },
    { text: '20', left: 830, right: 846 },
    { text: '0', left: 920, right: 928 },
  ];
  const ROW = {
    lines: ['01:17', 'Eric ponce descubre el negocio de las lavanderias @ponceeric_...', '30 oct, 08:10', 'Todo el m...', '1,297', '20', '0'],
    thumbText: '01:17',
    dateText: '30 oct, 08:10',
  };

  it("keeps the row's views, likes and comments under their headers, plus the date and length as shown", () => {
    const item = listingFromRow({ ...ROW, id: '7431234567890123456', columns: COLUMNS, countCells: CELLS }, NOW);
    expect(item.list_row).toEqual({
      caption_shown: 'Eric ponce descubre el negocio de las lavanderias @ponceeric_...',
      date_shown: '30 oct, 08:10',
      length_shown: '01:17',
      views: 1297,
      likes: 20,
      comments: 0,
    });
    // Cells drawn in another order still go to the header they sit under.
    expect(listingFromRow({ ...ROW, columns: COLUMNS, countCells: [...CELLS].reverse() }, NOW).list_row).toMatchObject({ views: 1297, likes: 20, comments: 0 });
    // '12,3 mil' is read like the stats page.
    expect(listingFromRow({ ...ROW, columns: COLUMNS, countCells: [{ text: '12,3 mil', left: 700, right: 760 }] }, NOW).list_row).toMatchObject({ views: 12300, likes: null, comments: null });
  });

  it('gives null counts when a header is missing, never guessing from the order', () => {
    const none = listingFromRow({ ...ROW, countCells: CELLS }, NOW).list_row;
    expect(none).toEqual({ caption_shown: ROW.lines[1], date_shown: '30 oct, 08:10', length_shown: '01:17', views: null, likes: null, comments: null });
    // No likes header: '20' sits under nothing known, the others are still read.
    expect(listingFromRow({ ...ROW, columns: { views: COLUMNS.views, comments: COLUMNS.comments }, countCells: CELLS }, NOW).list_row).toMatchObject({ views: 1297, likes: null, comments: 0 });
    // Two different numbers under one header: null.
    expect(countsByColumn(COLUMNS, [...CELLS, { text: '5', left: 760, right: 770 }])).toEqual({ views: null, likes: '20', comments: '0' });
    // A cell straddling two headers equally: given to neither.
    expect(countsByColumn({ views: { left: 0, right: 100 }, likes: { left: 100, right: 200 } }, [{ text: '7', left: 90, right: 110 }])).toEqual({ views: null, likes: null, comments: null });
    // Without dateText the date line is used.
    expect(listingFromRow({ lines: ROW.lines }, NOW).list_row.date_shown).toBe('30 oct, 08:10');
  });

  it('metrics.json carries list_row and the post time in pair_hint; every old field stays', () => {
    const row = listingFromRow({ ...ROW, id: '7431234567890123456', columns: COLUMNS, countCells: CELLS }, NOW);
    const m = toMetrics('tiktok', [], TIKTOK_TEXT, row, { now: NOW });
    expect(Object.keys(m)).toEqual(METRIC_FIELDS);
    for (const f of ['platform', 'video_id', 'clip_name', 'post_date', 'captured_at', 'age_days', 'length_s', 'views', 'avg_view_duration_s', 'avg_pct_viewed', 'stayed_1s_pct', 'stayed_3s_pct', 'viewed_vs_swiped_pct', 'completion_pct', 'likes', 'comments', 'shares', 'saves', 'follows_gained', 'traffic_sources', 'retention_curve', 'pair_hint'])
      expect(m, f).toHaveProperty(f);
    // The stats page numbers stay the stats page's; the row's are a separate second source.
    expect(m).toMatchObject({ views: 12300, likes: 1204, comments: 58, list_row: { views: 1297, likes: 20, comments: 0 } });
    expect(m.pair_hint).toEqual({ post_date: '2026-10-30', post_time: '08:10', length_s: 77, caption: ROW.lines[1] });
  });

  it('background.js gives the page reader the header labels on every call and reads the rows for them', () => {
    const src = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
    const calls = [...src.matchAll(/pageList,(?: args:)? \[[^\]]*\]/g)].map((x) => x[0]);
    expect(calls.length).toBeGreaterThanOrEqual(3);
    for (const c of calls) expect(c).toMatch(/LIST_DATE_RE\.source, LIST_COLUMNS, GUARD\]$/);
    expect(src).toContain('function pageList(stats, action, deny, dateSrc, headers, guard)');
    for (const k of ['dateText,', 'countCells,', 'columns, control: e.control']) expect(src).toContain(k);
  });

  it('recognises date-shaped lines only (the page reader uses LIST_DATE_RE.source)', () => {
    const re = new RegExp(LIST_DATE_RE.source, 'i');
    for (const s of ['30 oct, 08:10', '28 oct 10:17', '31 dic, 10:00', '30 oct 2026', '30 de octubre de 2026', 'Oct 30, 2026', 'Sep 2, 08:10', '2026-10-30', '28/10/2026']) expect(re.test(s), s).toBe(true);
    for (const s of ['hace 2 h', 'Hace 3 días', 'hace una semana', '2h ago', '3 days ago', 'ayer', 'Ayer, 10:15', 'Hoy, 08:10', 'yesterday']) expect(re.test(s), s).toBe(true);
    for (const s of ['01:17', '1 mar de dudas', '1,296', 'Todo el m...', 'Ver estadísticas', '30 oct', 'Hoy', '7d', '5 min']) expect(re.test(s), s).toBe(false);
  });

  it('ties a row drawn without an id to its page-data clip (cut-off caption + date + time)', () => {
    const lines = ['01:17', 'Eric ponce descubre el negocio de las lavanderias @ponceeric_...', '30 oct, 08:10', 'Todo el m...', '1,296', '20', '0'];
    const row = listingFromRow({ lines }, NOW);
    const items = [
      { video_id: '7431111111111111111', caption: 'Eric Ponce descubre el negocio de las lavanderías @ponceeric_ #negocios', post_date: '2026-10-30', post_time: '08:10', length_s: 77 },
      { video_id: '7432222222222222222', caption: 'Eric ponce descubre el negocio de las lavanderias, parte 2', post_date: '2026-10-28', post_time: '08:10', length_s: 60 },
      { video_id: '7433333333333333333', caption: 'Otra cosa', post_date: '2026-10-30', post_time: '08:10', length_s: 30 },
    ];
    expect(matchRow(row, items)?.video_id).toBe('7431111111111111111');
    expect(matchRow({ ...row, caption: 'Eric ponce descubre…' }, items)?.video_id).toBe('7431111111111111111');
    expect(matchRow({ ...row, post_time: '09:00' }, items)).toBeNull(); // both have a time and it differs
    expect(matchRow({ ...row, post_time: null }, items)?.video_id).toBe('7431111111111111111');
    expect(matchRow({ ...row, post_date: '2026-10-29' }, items)).toBeNull();
    // Two clips the same day starting the same way: no guess.
    expect(matchRow({ ...row, caption: 'Eric...' }, [...items, { ...items[0], video_id: '7434444444444444444', caption: 'Eric otra vez' }])).toBeNull();
    expect(matchRow({ ...row, caption: null }, items)).toBeNull();
  });
});

describe('content list from the page data (MADE-UP shapes: the real endpoints are unverified)', () => {
  const sec = (y: number, mo: number, d: number, h = 12) => Math.floor(new Date(y, mo - 1, d, h).getTime() / 1000);

  it('reads TikTok-like items: id + creation time required; length in s, or ms when the key says so or it is 1000+', () => {
    const json = {
      status_code: 0,
      item_list: [
        { item_id: '7431111111111111111', desc: 'Eric ponce descubre el negocio', create_time: sec(2026, 10, 30, 8), video: { duration: 77 }, author: { id: '6800000000000000000', create_time: sec(2020, 1, 1) } },
        { aweme_id: '7432222222222222222', desc: 'Segundo', createTime: String(sec(2026, 10, 20) * 1000), duration_ms: 45500 },
        { item_id: '7433333333333333333', caption: 'Tercero', create_time: sec(2026, 10, 1), video: { duration: 77000 } }, // 1000+: ms
        { item_id: Number('7434444444444444444'), create_time: sec(2026, 10, 1) }, // a JSON number has lost digits: skipped
        { item_id: '7435555555555555555', desc: 'no time' }, // no creation time: not a clip
        { item_id: '7431111111111111111', desc: 'duplicate', create_time: sec(2026, 10, 30) },
        { item_id: '7436666666666666666', desc: 'Sin duración', create_time: sec(2026, 10, 2, 9) }, // no duration key: null
      ],
    };
    expect(listingsFromJson('tiktok', json, NOW)).toEqual([
      { video_id: '7431111111111111111', caption: 'Eric ponce descubre el negocio', post_date: '2026-10-30', post_time: '08:00', length_s: 77, thumbnail: null, stats_href: null },
      { video_id: '7432222222222222222', caption: 'Segundo', post_date: '2026-10-20', post_time: '12:00', length_s: 45.5, thumbnail: null, stats_href: null },
      { video_id: '7433333333333333333', caption: 'Tercero', post_date: '2026-10-01', post_time: '12:00', length_s: 77, thumbnail: null, stats_href: null },
      { video_id: '7436666666666666666', caption: 'Sin duración', post_date: '2026-10-02', post_time: '09:00', length_s: null, thumbnail: null, stats_href: null },
    ]);
  });

  it('reads two made-up list shapes: snake_case with an ms duration, camelCase with seconds', () => {
    const at = (h: number, m: number) => Math.floor(new Date(2026, 9, 30, h, m).getTime() / 1000);
    const snake = { data: { item_list: [{ item_id: '7431234567890123456', desc: 'Eric ponce descubre el negocio de las lavanderías', create_time: at(8, 10), video_info: { x: 1 }, duration: 77_000 }] } };
    const camel = { itemList: [{ itemId: '7439876543210987654', title: 'Vive en Andorra', createTime: String(at(7, 5)), video: { duration: 58 } }] };
    expect(listingsFromJson('tiktok', snake, NOW)).toEqual([
      { video_id: '7431234567890123456', caption: 'Eric ponce descubre el negocio de las lavanderías', post_date: '2026-10-30', post_time: '08:10', length_s: 77, thumbnail: null, stats_href: null },
    ]);
    expect(listingsFromJson('tiktok', camel, NOW)).toEqual([
      { video_id: '7439876543210987654', caption: 'Vive en Andorra', post_date: '2026-10-30', post_time: '07:05', length_s: 58, thumbnail: null, stats_href: null },
    ]);
  });

  it('reads YouTube-like videos', () => {
    const json = {
      videos: [
        { videoId: 'dQw4w9WgXcQ', title: 'Así se reparten 10.000€', lengthSeconds: '58', timePublishedSeconds: String(sec(2026, 10, 25)) },
        { videoId: 'aB3_-xYz012', title: 'Sin duración', timeCreatedSeconds: { seconds: String(sec(2026, 9, 2)) } },
        { videoId: 'short', title: 'bad id', timePublishedSeconds: String(sec(2026, 10, 25)) },
      ],
    };
    expect(listingsFromJson('youtube', json, NOW)).toEqual([
      { video_id: 'dQw4w9WgXcQ', caption: 'Así se reparten 10.000€', post_date: '2026-10-25', post_time: '12:00', length_s: 58, thumbnail: null, stats_href: null },
      { video_id: 'aB3_-xYz012', caption: 'Sin duración', post_date: '2026-09-02', post_time: '12:00', length_s: null, thumbnail: null, stats_href: null },
    ]);
    expect(listingsFromJson('youtube', { videoId: 'dQw4w9WgXcQ', timePublishedSeconds: 1 }, NOW)).toEqual([]); // implausible time
  });

  it('merges data and layout: data wins, except a thumbnail length off by more than 1 s', () => {
    const json = { video_id: '7431111111111111111', caption: 'Full caption #tags', post_date: '2026-10-30', post_time: '08:10', length_s: 77, thumbnail: null, stats_href: null };
    const dom = { video_id: '7431111111111111111', caption: 'Full capt...', post_date: '2026-10-30', post_time: null, length_s: 78, thumbnail: 'https://x/t.jpg', stats_href: 'https://www.tiktok.com/tiktokstudio/analytics/7431111111111111111' };
    expect(mergeListing(json, dom)).toEqual({ ...json, thumbnail: dom.thumbnail, stats_href: dom.stats_href, list_row: null });
    const list_row = { caption_shown: 'Full capt...', date_shown: '30 oct, 08:10', length_shown: '01:18', views: 1297, likes: 20, comments: 0 };
    expect(mergeListing(json, { ...dom, list_row })?.list_row).toEqual(list_row); // the row's own view, kept as shown
    expect(mergeListing(json, { ...dom, length_s: 60 })?.length_s).toBe(60);
    expect(mergeListing({ ...json, length_s: null }, dom)?.length_s).toBe(78);
    expect(mergeListing(json, null)).toBe(json);
  });

  it('summarises what the list read and says why clips are skipped', () => {
    const id = (n: number) => `743100000000000000${n}`;
    const listings = [
      { video_id: id(1), post_date: '2026-10-30' },
      { video_id: id(2), post_date: '2026-10-29' },
      { video_id: id(3), post_date: '2026-10-28' },
      { video_id: id(4), post_date: '2026-10-01' },
      { video_id: null, post_date: '2026-10-20' },
      { video_id: id(6), post_date: null },
    ];
    const s = listSummary(listings, NOW, 2, '2026-10-16');
    expect(s).toEqual({ seen: 6, parsed: 4, noId: 1, noDate: 1, tooNew: 2, olderThanLastRun: 1, eligible: 1, nextEligibleDate: '2026-10-31' });
    expect(eligibleListings(listings, NOW, 2, '2026-10-16')).toEqual([{ video_id: id(3), post_date: '2026-10-28', age_days: 2 }]);
    expect(describeList({ ...s, source: 'page data', minAge: 2, maxClips: 15 })).toBe(
      'List: 6 seen · 4 read · 1 without an id · 1 without a date · 2 under 2 days old (normal for clips from the last 2 days) · 1 already covered by earlier runs · 1 to capture (from the page data)',
    );
    const young = listSummary(listings.slice(0, 2), NOW, 2);
    expect(describeList({ ...young, minAge: 2 })).toBe('List: 2 seen · 2 read. All clips read are under 2 days old; the oldest becomes eligible on 2026-10-31.');
    expect(describeList(null)).toBe('');
  });

  it("picks the clips to capture, with the popup's 'Test: ignore the 2-day rule' off and on", () => {
    const id = (n: number) => `743100000000000000${n}`;
    const listings = [
      { video_id: id(1), post_date: '2026-10-30' },
      { video_id: id(2), post_date: '2026-10-29' },
      { video_id: id(3), post_date: '2026-10-28' },
      { video_id: id(4), post_date: '2026-10-01' },
      { video_id: null, post_date: '2026-10-29' },
    ];
    expect([minAgeFor(undefined), minAgeFor(false), minAgeFor('yes'), minAgeFor(true)]).toEqual([MIN_AGE_DAYS, MIN_AGE_DAYS, MIN_AGE_DAYS, 0]);
    expect(MIN_AGE_DAYS).toBe(2);
    // Off: only clips at least 2 days old, and not before the boundary.
    expect(eligibleClips(listings, NOW, minAgeFor(false), 15, '2026-10-16')).toEqual([{ video_id: id(3), post_date: '2026-10-28', age_days: 2 }]);
    // On: every clip with an id and a date, age_days still set; the boundary and maxClips still hold.
    const on = eligibleClips(listings, NOW, minAgeFor(true), 15, '2026-10-16');
    expect(on.map((c) => [c.video_id, c.age_days])).toEqual([[id(1), 0], [id(2), 1], [id(3), 2]]);
    expect(eligibleClips(listings, NOW, minAgeFor(true), 2).map((c) => c.video_id)).toEqual([id(1), id(2)]);
    expect(eligibleClips(listings, NOW, minAgeFor(true), 500)).toHaveLength(4); // clamped to 20
    const s = listSummary(listings, NOW, 0, '2026-10-16');
    expect(s).toMatchObject({ seen: 5, parsed: 4, tooNew: 0, olderThanLastRun: 1, eligible: 3 });
    expect(describeList({ ...s, source: 'page data', minAge: 0, maxClips: 2 })).toBe(
      `List: 5 seen · 4 read · 1 without an id · 1 already covered by earlier runs · ${AGE_RULE_OFF} · 2 to capture (from the page data)`,
    );
    const covered = listSummary(listings.slice(3, 4), NOW, 0, '2026-10-16');
    expect(describeList({ ...covered, minAge: 0 })).toBe(`List: 1 seen · 1 read · 1 already covered by earlier runs · ${AGE_RULE_OFF}. Nothing to capture.`);
  });

  it('says why the list gave nothing: rows seen against rows matched', () => {
    const ask = 'Press Save debug sample and send the file.';
    expect(listStopMessage('TikTok Studio', 10, 0)).toBe(`Stopped: 10 rows seen on the TikTok Studio list, 0 matched (no video id found). ${ask}`);
    expect(listStopMessage('TikTok Studio', 0, 0)).toBe(`Stopped: 0 rows seen on the TikTok Studio list (the page layout may have changed). ${ask}`);
    expect(listStopMessage('YouTube Studio', 1, 0)).toBe(`Stopped: 1 row seen on the YouTube Studio list, 0 matched (no video id found). ${ask}`);
    expect(listStopMessage('TikTok Studio', 10, 4)).toBe(`Stopped: 10 rows seen on the TikTok Studio list, 4 matched but none had a readable post date. ${ask}`);
  });

  it('keeps tokens and values out: stripQuery, keyTree', () => {
    expect(stripQuery('https://www.tiktok.com/tiktokstudio/api/web/item_list?aid=1988&msToken=SECRET#x')).toBe('https://www.tiktok.com/tiktokstudio/api/web/item_list');
    expect(stripQuery('/youtubei/v1/creator/list_creator_videos?alt=json&key=K')).toBe('/youtubei/v1/creator/list_creator_videos');
    const tree = keyTree({ a: 1, b: { c: 'secret', d: [{ e: 2, f: { g: 'deep' } }] }, n: null }, 3);
    expect(tree).toEqual({ a: 'number', b: { c: 'string', d: ['array(1)', { e: 'number', f: 'object' }] }, n: 'null' });
    expect(JSON.stringify(tree)).not.toMatch(/secret|deep/);
  });

  it('scans page data for analytics paths and link keys, without values or queries', () => {
    const ctx = JSON.stringify({
      user: { avatar: 'https://p16.tiktokcdn.com/a.jpg?x-signature=SECRET', name: 'secret name' },
      routes: { stats: '/tiktokstudio/analytics/7431111111111111111?from=list&msToken=SECRET', home: '/tiktokstudio' },
      items: [{ share_url: 'https://www.tiktok.com/@u/video/1', caption: 'secret caption' }],
      flags: ['/tiktokstudio/analytics/overview'],
    }).replace(/\//g, '\\/'); // as inline JSON often escapes slashes
    expect(analyticsPaths(ctx)).toEqual(['/tiktokstudio/analytics/7431111111111111111', '/tiktokstudio/analytics/overview']);
    expect(analyticsPaths('"https:\\u002F\\u002Fwww.tiktok.com\\u002Ftiktokstudio\\u002Fanalytics\\u002F42#x" "api/analytics_v2/item"')).toEqual([
      '/tiktokstudio/analytics/42',
      'https://www.tiktok.com/tiktokstudio/analytics/42',
      'api/analytics_v2/item',
    ]);
    const many = Array.from({ length: 30 }, (_, i) => `"/tiktokstudio/analytics/${i}?a=1"`).join(',') + ',"/tiktokstudio/analytics/0"';
    expect(analyticsPaths(many)).toHaveLength(20);
    expect(new Set(analyticsPaths(many)).size).toBe(20);
    expect(analyticsPaths(null)).toEqual([]);

    const scan = pageDataScan(ctx)!;
    expect(scan).toMatchObject({ size: ctx.length, parsed: true });
    expect(scan.url_keys).toEqual(['user.avatar', 'routes.stats', 'routes.home', 'items[].share_url', 'flags[]']);
    expect(JSON.stringify(scan)).not.toMatch(/SECRET|secret|from=/);
    expect(pageDataScan('window.x = "/tiktokstudio/analytics/9"')).toEqual({ size: 38, parsed: false, analytics_paths: ['/tiktokstudio/analytics/9'], url_keys: null });
    expect(pageDataScan(null)).toBeNull();
    expect(urlKeyPaths({ a: [{ b: 'x' }, { c: '//cdn/x' }] })).toEqual(['a[].c']);
  });

  it('builds stats addresses only for well-formed ids and recognises a stats page', () => {
    expect(statsAddress('tiktok', '7431111111111111111')).toBe('https://www.tiktok.com/tiktokstudio/analytics/7431111111111111111');
    expect(statsAddress('youtube', 'dQw4w9WgXcQ')).toBe('https://studio.youtube.com/video/dQw4w9WgXcQ/analytics/tab-overview/period-default');
    expect([statsAddress('tiktok', '123'), statsAddress('tiktok', '../x'), statsAddress('youtube', 'dQw4w9WgXc/'), statsAddress('other', 'dQw4w9WgXcQ')]).toEqual([null, null, null, null]);
    expect(looksLikeStatsPage(TIKTOK_TEXT)).toBe(true);
    expect(looksLikeStatsPage('TikTok Studio\nInicio\nPublicaciones\nComentarios\nNo encontramos esta página')).toBe(false);
  });

  it("builds addresses that pass the stats-link allowlist (host + STATS_PATH, as validStatsHref)", () => {
    // background.js PLATFORMS takes the host from STATS_PAGES and its stats-link pattern from STATS_PATH.
    const src = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
    for (const p of ['tiktok', 'youtube']) {
      expect(src).toContain(`host: STATS_PAGES.${p}.host`);
      expect(src).toContain(`idFromHref: STATS_PATH.${p}`);
    }
    expect(src).not.toContain('hrefPath');
    const cfg = (p: 'tiktok' | 'youtube') => ({ host: STATS_PAGES[p].host, statsPath: new RegExp(STATS_PATH[p]) });
    for (const [platform, id] of [['tiktok', '7431111111111111111'], ['youtube', 'dQw4w9WgXcQ']] as const) {
      const { host, statsPath } = cfg(platform);
      const u = new URL(statsAddress(platform, id)!);
      expect([u.protocol, u.hostname, statsPath.exec(u.pathname)?.[1]], platform).toEqual(['https:', host, id]);
      expect(isStatsUrl(platform, u.href, id), platform).toBe(true);
    }
    // A /video/{id} link from the TikTok list names the clip but is not a stats page: never followed.
    expect(cfg('tiktok').statsPath.test('/@someone/video/7431111111111111111')).toBe(false);
    for (const bad of [null, undefined, Number('7431111111111111111'), '', '74311111111111x1111', 'dQw4w9WgXcQ']) expect(statsAddress('tiktok', bad), String(bad)).toBeNull();
    for (const bad of [null, '', 'dQw4w9WgXc', 'dQw4w9WgXcQQ', 'dQw4w9WgX.Q']) expect(statsAddress('youtube', bad), String(bad)).toBeNull();
  });

  it("isStatsUrl: after a stats click only that clip's own stats page counts (not edit, comments, another host or id)", () => {
    const tt = '7431111111111111111';
    const yt = 'dQw4w9WgXcQ';
    expect(isStatsUrl('tiktok', `https://www.tiktok.com/tiktokstudio/analytics/${tt}`, tt)).toBe(true);
    expect(isStatsUrl('tiktok', `https://www.tiktok.com/tiktokstudio/analytics/${tt}?from=content#x`, tt)).toBe(true);
    expect(isStatsUrl('youtube', `https://studio.youtube.com/video/${yt}/analytics/tab-engagement/period-default`, yt)).toBe(true);
    const bad: [string, string, string][] = [
      ['tiktok', `https://www.tiktok.com/tiktokstudio/post/${tt}/edit`, 'edit page'],
      ['tiktok', `https://www.tiktok.com/tiktokstudio/comment/${tt}`, 'comments page'],
      ['tiktok', `https://www.tiktok.com/tiktokstudio/content?comments=${tt}`, 'id only in the query'],
      ['tiktok', `https://www.tiktok.com/@someone/video/${tt}`, 'public video page'],
      ['tiktok', `https://evil.example.com/tiktokstudio/analytics/${tt}`, 'another host'],
      ['tiktok', `http://www.tiktok.com/tiktokstudio/analytics/${tt}`, 'not https'],
      ['tiktok', 'https://www.tiktok.com/tiktokstudio/analytics/7432222222222222222', 'another id'],
      ['tiktok', `https://www.tiktok.com/tiktokstudio/analytics/${tt}9`, 'id as a prefix of another'],
      ['youtube', `https://studio.youtube.com/video/${yt}/edit`, 'edit page'],
      ['youtube', `https://studio.youtube.com/video/${yt}/comments`, 'comments page'],
      ['youtube', `https://www.tiktok.com/video/${yt}/analytics`, 'another host'],
      ['youtube', 'https://studio.youtube.com/video/aaaaaaaaaaa/analytics/tab-overview/period-default', 'another id'],
      ['tiktok', 'not a url', 'not a url'],
    ];
    for (const [platform, url, why] of bad) expect(isStatsUrl(platform, url, platform === 'tiktok' ? tt : yt), why).toBe(false);
    expect([isStatsUrl('other', `https://www.tiktok.com/tiktokstudio/analytics/${tt}`, tt), isStatsUrl('tiktok', `https://www.tiktok.com/tiktokstudio/analytics/${tt}`, '')]).toEqual([false, false]);
    // background.js judges every landing with it (confirmStatsPage), never by "the address contains the id".
    const src = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
    const confirm = /async function confirmStatsPage[\s\S]*?\n\}/.exec(src)?.[0] ?? '';
    expect(confirm).toContain('isStatsUrl(run.platform, url, clip.video_id)');
    expect(src).not.toMatch(/\.includes\(clip\.video_id\)/);
  });

  it('isStatsUrl: the stats page only, by its exact path and id (the public video page and the list fail)', () => {
    const tt = '7701629798522785047';
    const yt = 'dQw4w9WgXcQ';
    for (const ok of [
      `https://www.tiktok.com/tiktokstudio/analytics/${tt}`,
      `https://www.tiktok.com/tiktokstudio/analytics/${tt}/overview`,
      `https://www.tiktok.com/tiktokstudio/analytics/${tt}?from=content`,
    ])
      expect(isStatsUrl('tiktok', ok, tt), ok).toBe(true);
    for (const bad of [
      `https://www.tiktok.com/@ponceeric_/video/${tt}`,
      'https://www.tiktok.com/tiktokstudio/content',
      'https://www.tiktok.com/tiktokstudio/analytics/7701614775456877846',
      `http://www.tiktok.com/tiktokstudio/analytics/${tt}`,
      `https://m.tiktok.com/tiktokstudio/analytics/${tt}`,
      `https://www.tiktok.com/tiktokstudio/analyticsx/${tt}`,
    ])
      expect(isStatsUrl('tiktok', bad, tt), bad).toBe(false);
    expect(isStatsUrl('youtube', `https://studio.youtube.com/video/${yt}/analytics/tab-overview/period-default`, yt)).toBe(true);
    for (const bad of [`https://studio.youtube.com/video/${yt}/edit`, `https://www.youtube.com/shorts/${yt}`, `https://www.youtube.com/watch?v=${yt}`, `https://studio.youtube.com/video/${yt}/analyticsx`])
      expect(isStatsUrl('youtube', bad, yt), bad).toBe(false);
  });

  it("TikTok's stats-link pattern (idFromHref) is the stats path only: the thumbnail and title links never match", () => {
    const src = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
    const tiktok = /tiktok: \{[\s\S]*?\n {2}\},/.exec(src)?.[0] ?? '';
    expect(tiktok).toContain('idFromHref: STATS_PATH.tiktok');
    expect(tiktok).toContain("openBy: 'click'");
    expect(src).toMatch(/youtube: \{[\s\S]*?openBy: 'address'/);
    const idRe = new RegExp(STATS_PATH.tiktok);
    expect(idRe.test('/@x/video/7701629798522785047')).toBe(false);
    expect(idRe.test('/tiktokstudio/content')).toBe(false);
    expect(idRe.exec('/tiktokstudio/analytics/7701629798522785047')?.[1]).toBe('7701629798522785047');
    // rowIdFromHref still reads the id from /video/{id} (read only, never clicked).
    const rowId = /rowIdFromHref: '([^']+)'/.exec(tiktok)?.[1] ?? '';
    expect(new RegExp(rowId.replace(/\\\\/g, '\\')).exec('/@x/video/7701629798522785047')?.[1]).toBe('7701629798522785047');
  });

  it('landingNote names host and path without the query', () => {
    expect(landingNote('https://www.tiktok.com/@ponceeric_/video/7701629798522785047?is_from_webapp=1&sender=x#c')).toBe(
      'landed on www.tiktok.com/@ponceeric_/video/7701629798522785047 (not the stats page): skipped',
    );
    expect(landingNote('')).toBe('landed on (no address) (not the stats page): skipped');
  });

  it('background.js: every route is confirmed before anything is shot; a wrong landing skips the clip, never stops the run', () => {
    const src = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
    const fnOf = (name: string) => new RegExp(`async function ${name}\\([\\s\\S]*?\\n\\}`).exec(src)?.[0] ?? '';
    const capture = fnOf('captureClip');
    expect(capture.indexOf('(await openStats(clip, notes)) !== true')).toBeGreaterThan(-1);
    expect(capture.indexOf('(await openStats(clip, notes)) !== true')).toBeLessThan(capture.indexOf('shoot(notes)'));
    expect(capture).toContain('status: NOT_STATS_STATUS');
    expect(src).toContain("const NOT_STATS_STATUS = 'skipped: not the stats page'");
    // openStats: the stats link route is confirmed; YouTube always goes by address.
    const open = fnOf('openStats');
    expect(open).toMatch(/await load\(clip\.stats_href\);\s*return confirmStatsPage\(clip, notes\);/);
    expect(open).toContain("if (cfg.openBy === 'address') return openByAddress(clip, notes);");
    expect(fnOf('openByAddress')).toContain('confirmStatsPage(clip, notes)');
    expect(fnOf('openByAddress')).not.toContain('looksLikeStatsPage');
    // afterStatsClick: a click landing on a non-stats page that isn't the public video page stops the
    // run (landingVerdict 'other'); no waitForLoad (its Studio check would stop on the public page); one address retry.
    const after = fnOf('afterStatsClick');
    expect(after).toContain("if (landed === 'other') throw new StopRun(");
    expect(after).toContain('landingVerdict(run.platform, href, clip.video_id)');
    expect(after).not.toContain('waitForLoad');
    expect(after).toContain('confirmStatsPage(clip, notes)');
    expect(after).toContain('notes.push(CLICK_RETRY_NOTE)');
    expect(src).toContain("const CLICK_RETRY_NOTE = 'stats button led elsewhere; opened by address'");
    const confirm = fnOf('confirmStatsPage');
    expect(confirm).toContain('notes.push(`stats page: ${new URL(url).pathname}`)');
    expect(confirm).toContain('notes.push(landingNote(url))');
    expect(confirm).toContain('looksLikeStatsPage(page.text)) || run.buffer.length');
    // The tab URL is read before any scripting (the public video page is outside the host permissions).
    expect(confirm.indexOf('chrome.tabs.get(run.tabId)')).toBeLessThan(confirm.indexOf('inPage(pageRead)'));
    expect(confirm.indexOf('isStatsUrl(')).toBeLessThan(confirm.indexOf('inPage(pageRead)'));
  });

  it('pageList: the thumbnail / title links are never the control; the hover probe never clicks while probing', () => {
    const src = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
    const page = /async function pageList[\s\S]*?\n\}/.exec(src)?.[0] ?? '';
    expect(page).toContain('if (notAControl(el, thumb) || notAControl(pick, thumb)) continue;');
    expect(page).toContain('if (notAControl(el, null)) continue;');
    const probe = /const probeRow = async \(row\) => \{[\s\S]*?\n {2}\};/.exec(page)?.[0] ?? '';
    expect(probe).not.toBe('');
    expect(probe).not.toMatch(/\.click\(|'click'|"click"/);
    expect(probe).toContain('[role="tooltip"]');
    expect(probe).toContain('denyRe.test(');
    expect(probe).toContain('hits.length === 1');
  });

  it('DENY refuses comments, the "…" menu and edit by name, but not the stats control or the stats tabs', () => {
    const deny = new RegExp(DENY, 'i');
    for (const t of ['Comentarios', 'Comments', 'Más opciones', 'Mas opciones', 'More options', 'More', 'Menú', 'Menu', 'Editar', 'Edit video', 'Publicar', 'Eliminar', 'Responder'])
      expect(deny.test(t), t).toBe(true);
    for (const t of ['Ver estadísticas', 'Ver análisis', 'View analytics', 'Analytics', 'Interacción', 'Engagement', 'Alcance', 'Reach', 'Resumen', 'Overview'])
      expect(deny.test(t), t).toBe(false);
    // The only copy is in normalize.js: background.js imports it and passes it to the page.
    const src = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
    expect(src).not.toMatch(/const DENY\s*=/);
    expect(src).toMatch(/pageClickTab, run\.cfg\.tabs\.selectors, tabText, DENY, GUARD\)/);
  });

  it('background.js notes a clip opened by address, and skips (not stops) one whose address gives no stats page', () => {
    const src = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
    expect(src).toContain("'stats opened by address (no labelled button)'");
    expect(src).toContain("'stats page not found by address'");
    const fn = /async function openByAddress[\s\S]*?\n\}/.exec(src)?.[0] ?? '';
    expect(fn).toContain('return false');
    expect(fn).not.toMatch(/address seems to have changed/);
  });
});

describe('2nd-button fallback and Show the stats button (made-up rows: the real TikTok buttons are unverified)', () => {
  const blank = () => [{}, {}, {}, {}];
  // Four 32x32 icons side by side, 8 px apart.
  const inLine = () => [0, 1, 2, 3].map((i) => ({ index: i, tag: 'button', left: 900 + i * 40, right: 932 + i * 40, top: 100, bottom: 132 }));

  it('pickByPosition: 4 unlabelled buttons -> index 1; 3 or 5 -> null; a label against the expected order -> null', () => {
    expect(pickByPosition(blank())).toBe(1);
    expect(pickByPosition(inLine())).toBe(1);
    expect(pickByPosition([{}, {}, {}])).toBeNull();
    expect(pickByPosition([{}, {}, {}, {}, {}])).toBeNull();
    expect(pickByPosition([{}, { 'aria-label': 'Comentarios' }, {}, {}])).toBeNull();
    expect(pickByPosition([{ 'aria-label': 'Ver estadísticas' }, {}, {}, {}])).toBeNull(); // the order changed
    expect(pickByPosition([{}, {}, { icon: 'Ver estadísticas' }, {}])).toBeNull();
    expect(pickByPosition(null)).toBeNull();
    expect(pickByPosition([])).toBeNull();
  });

  it('pickByPosition: edit, comments and more at their own places are fine; anything denied elsewhere is not', () => {
    const expected = [{ 'aria-label': 'Editar' }, {}, { title: 'Comentarios' }, { 'aria-label': 'Más opciones' }];
    expect(pickByPosition(expected)).toBe(1);
    expect(pickByPosition([{}, { 'aria-label': 'Ver estadísticas' }, {}, {}])).toBe(1);
    expect(pickByPosition([{ 'aria-label': 'Eliminar' }, {}, {}, {}])).toBeNull(); // delete where edit should be
    expect(pickByPosition([{}, {}, { 'aria-label': 'Compartir' }, {}])).toBeNull();
    expect(pickByPosition([{}, { 'aria-label': 'Editar' }, {}, {}])).toBeNull();
    expect(pickByPosition([{}, { href: '/tiktokstudio/comment/7431111111111111111' }, {}, {}])).toBeNull();
    expect(pickByPosition([{}, {}, {}, { 'aria-label': 'Comentarios' }])).toBeNull(); // comments moved to the end
  });

  it('positionVerdict: the 4 must sit side by side at the right end of the row, and says why not', () => {
    expect(positionVerdict(inLine(), { rightEnd: false })).toEqual({ index: null, reason: 'the icon buttons are not at the right end of the row' });
    const stacked = inLine().map((b, i) => ({ ...b, left: 900, right: 932, top: 100 + i * 40, bottom: 132 + i * 40 }));
    expect(positionVerdict(stacked).index).toBeNull();
    const overlapping = inLine().map((b, i) => ({ ...b, left: 900 + i * 10, right: 932 + i * 10 }));
    expect(positionVerdict(overlapping).index).toBeNull();
    // A thumbnail link far left plus 3 action icons is not a 4-button cell.
    const thumbPlus3 = [{ left: 20, right: 80, top: 86, bottom: 146 }, ...inLine().slice(1)];
    expect(positionVerdict(thumbPlus3)).toEqual({ index: null, reason: 'the 4 icon buttons are not side by side' });
    const bigFirst = inLine().map((b, i) => (i === 0 ? { ...b, left: 860, right: 932, top: 80, bottom: 152 } : b));
    expect(positionVerdict(bigFirst)).toEqual({ index: null, reason: 'the 4 icon buttons differ in size' });
    expect(positionVerdict([{}, {}, {}]).reason).toBe('3 icon buttons in the actions cell, not 4');
    expect(positionVerdict([{}, { 'aria-label': 'Comentarios' }, {}, {}]).reason).toMatch(/button 2 .*comentarios/);
  });

  it('statsPick: link first, then label, then position, else none; describeShow counts them', () => {
    const actions = { rightEnd: true, buttons: inLine() };
    expect(statsPick({ statsHref: 'https://www.tiktok.com/tiktokstudio/analytics/7431111111111111111?x=1', hasControl: true, actions }, true)).toEqual({
      how: 'link',
      reason: 'by link: /tiktokstudio/analytics/7431111111111111111',
    });
    expect(statsPick({ statsHref: 'https://evil.example.com/x', hasControl: true, controlSays: 'Ver estadísticas', actions }, false)).toEqual({ how: 'label', reason: 'by label: "Ver estadísticas"' });
    expect(statsPick({ hasControl: false, actions }, false).how).toBe('position');
    expect(statsPick({ hasControl: false, actions: { rightEnd: false, buttons: inLine() } }, false).how).toBe('none');
    expect(statsPick({ hasControl: false, actions: null }, false)).toEqual({ how: 'none', reason: 'none: no icon buttons in the row' });
    expect(describeShow({ rows: 8, icon: 8 })).toBe('Rows 8 · by link 0 · by icon 8 · by label 0 · by position 0 · none 0');
    expect(describeShow(null)).toBe('Rows 0 · by link 0 · by icon 0 · by label 0 · by position 0 · none 0');
  });

  it('background.js: the fallback runs only when allowed, after the address, never clicks on a failed check, and notes the address', () => {
    const src = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
    const both = /async function byAddressThenPosition[\s\S]*?\n\}/.exec(src)?.[0] ?? '';
    expect(both).toMatch(/if \(await openByAddress\(clip, notes\)\) return true;/);
    expect(both).toContain('run.allowPosition ? openByPosition(clip, notes) : false');
    expect(src).toContain('allowPosition: allowPosition === true');
    const fn = /async function openByPosition[\s\S]*?\n\}/.exec(src)?.[0] ?? '';
    // The verdict comes before the click; a null verdict returns before any click message.
    expect(fn.indexOf('if (verdict.index === null) return skip(')).toBeGreaterThan(-1);
    expect(fn.indexOf('if (verdict.index === null) return skip(')).toBeLessThan(fn.indexOf("type: 'click'"));
    expect(fn).toContain("if (!(await afterStatsClick(clip, snap, notes, 'the 2nd button', false))) return false;");
    expect(src).toContain("const BY_POSITION_NOTE = 'stats opened by position (2nd button)'");
    // openStats calls openByAddress directly only for YouTube (openBy 'address': no clicks in that list);
    // every TikTok path can fall back to the 2nd button.
    const open = /async function openStats[\s\S]*?\n\}/.exec(src)?.[0] ?? '';
    expect(open.match(/return openByAddress\(/g)).toHaveLength(1);
    expect(open).toContain("if (cfg.openBy === 'address') return openByAddress(clip, notes);");
    // The page re-checks the cell and DENY before the position click; 'show' never clicks.
    const page = /function pageList[\s\S]*?\n\}/.exec(src)?.[0] ?? '';
    const pos = /if \(action\.position\) \{[\s\S]*?return \{ clicked: true \};/.exec(page)?.[0] ?? '';
    expect(pos).toMatch(/now\.length !== 4/);
    expect(pos).toMatch(/denyRe\.test\(/);
    expect(pos.indexOf('denyRe.test(')).toBeLessThan(pos.indexOf('btn.click()'));
    const show = /if \(action\.type === 'show'\) \{[\s\S]*?return \{ shown: counts \};/.exec(page)?.[0] ?? '';
    expect(show).not.toBe('');
    expect(show).not.toMatch(/\.click\(|dispatchEvent/);
    expect(show).toContain('10_000');
  });

  it('the extension scripts parse (background.js is plain JS, outside tsc)', () => {
    for (const f of ['background.js', 'popup.js', 'normalize.js']) {
      const out = ts.transpileModule(fs.readFileSync(path.join(EXT, f), 'utf8'), { fileName: f, reportDiagnostics: true, compilerOptions: { allowJs: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
      expect((out.diagnostics ?? []).map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n')), f).toEqual([]);
    }
  });

  it('popup: the fallback checkbox is off by default and remembered; Show is offered on the TikTok content list', () => {
    const html = fs.readFileSync(path.join(EXT, 'popup.html'), 'utf8');
    expect(html).toMatch(/<input id="allow-position" type="checkbox">/);
    expect(html).toContain('Show the stats button');
    const js = fs.readFileSync(path.join(EXT, 'popup.js'), 'utf8');
    expect(js).toContain("$('allow-position').checked = stored.allowPosition === true;");
    expect(js).toMatch(/sendMessage\(\{ type: 'run',[^}]*allowPosition/);
    expect(js).toContain("pathname.startsWith('/tiktokstudio/content')");
  });
});

describe("TikTok 'Ver estadísticas' by its ChartRise icon, with a denylist and a landing allowlist", () => {
  // Descriptors shaped like the actions cell of the debug sample (2026-10-30) as summarised in the
  // approved plan: div[cursor=pointer][data-tt=components_ActionCell_Container] > span[data-icon=ChartRise].
  // The row's own data-tt is MADE-UP; the cell layout is Pen · ChartRise · Comments · '…', privacy left of it.
  const ROW_TT = 'components_ContentRow';
  const cell = (icon: string, extra: Record<string, unknown> = {}) => ({ tag: 'div', text: '', labels: '', tts: ['components_ActionCell_Container', ROW_TT], icons: [icon], popup: false, insideLink: null, ...extra });
  const chart = cell('ChartRise');
  const pen = cell('Pen');
  const comments = cell('Comments');
  const more = cell('EllipsisHorizontal', { tts: ['components_ActionCell_Clickable', 'components_Popover_Trigger', ROW_TT], popup: true });
  const privacy = { tag: 'button', text: 'Todo el mundo', labels: '', tts: ['components_PrivacyCell_Container', ROW_TT], icons: ['Earth'], popup: false, insideLink: null };
  const caption = { tag: 'a', text: 'Eric ponce descubre el negocio de las lavanderias', labels: '', tts: [ROW_TT], icons: [], popup: false, insideLink: '/@ponceeric_/video/7701629798522785047' };

  it('controlVerdict: only the ChartRise container passes; Pen, Comments, the … menu, privacy and the caption link are refused', () => {
    expect(controlVerdict(chart)).toEqual({ ok: true, how: 'icon', reason: 'icon ChartRise' });
    expect(controlVerdict({ ...chart, icons: ['chart-rise'] }).ok).toBe(true); // the svg's data-testid
    expect(controlVerdict(pen)).toMatchObject({ ok: false, reason: 'it holds the Pen icon' });
    expect(controlVerdict(comments)).toMatchObject({ ok: false, reason: 'it holds the Comments icon' });
    expect(controlVerdict(more)).toMatchObject({ ok: false, reason: 'it sits in components_ActionCell_Clickable' });
    expect(controlVerdict({ ...more, tts: [ROW_TT] })).toMatchObject({ ok: false, reason: 'it opens a menu (aria-haspopup)' });
    expect(controlVerdict(privacy)).toMatchObject({ ok: false, reason: 'it holds the Earth icon' });
    expect(controlVerdict({ ...privacy, icons: [] })).toMatchObject({ ok: false, reason: 'it sits in components_PrivacyCell_Container' });
    expect(controlVerdict(caption).ok).toBe(false);
    expect(controlVerdict({ ...caption, tooltip: 'Ver estadísticas' }).reason).toMatch(/inside a link/);
    // ChartRise but with something else around it: refused.
    expect(controlVerdict({ ...chart, icons: ['ChartRise', 'Star'] }).reason).toBe('2 icons inside, not exactly one');
    expect(controlVerdict({ ...chart, icons: ['ChartRise', 'Pen'] }).ok).toBe(false);
    expect(controlVerdict({ ...chart, labels: 'Eliminar' }).ok).toBe(false);
    expect(controlVerdict({ ...chart, popup: true }).ok).toBe(false);
    expect(controlVerdict({ ...chart, tts: ['components_Select_Container'] }).ok).toBe(false);
    expect(controlVerdict({ ...chart, icons: ['ChartRiseX'] }).reason).toBe('its icon is ChartRiseX, not ChartRise');
    expect(controlVerdict(null).ok).toBe(false);
  });

  it('controlVerdict: the tooltip route only for an icon without a name and the exact stats text', () => {
    const unnamed = cell('', { icons: [] });
    expect(controlVerdict({ ...unnamed, tooltip: 'Ver estadísticas' })).toEqual({ ok: true, how: 'tooltip', reason: 'tooltip "Ver estadísticas"' });
    expect(controlVerdict({ ...unnamed, tooltip: '  View analytics ' }).ok).toBe(true);
    for (const t of ['Ver estadísticas del video', 'ver estadísticas', 'Estadísticas', 'Comentarios', '', null]) expect(controlVerdict({ ...unnamed, tooltip: t }).ok, String(t)).toBe(false);
    expect(controlVerdict({ ...pen, tooltip: 'Ver estadísticas' }).ok).toBe(false); // a named, denied icon wins over any tooltip
    expect(controlVerdict({ ...unnamed, tts: ['components_ActionCell_Clickable'], tooltip: 'Ver estadísticas' }).ok).toBe(false);
  });

  it('the icon and denylist patterns', () => {
    const icon = new RegExp(STATS_ICON, 'i');
    for (const s of ['ChartRise', 'chart-rise', 'chartrise']) expect(icon.test(s), s).toBe(true);
    for (const s of ['ChartRiseFill', 'Chart', 'Rise', 'Pen']) expect(icon.test(s), s).toBe(false);
    const denyIcon = new RegExp(DENY_ICONS, 'i');
    for (const s of ['Pen', 'Comments', 'Comment', 'Earth', 'Lock', 'Friends', 'Trash', 'More', 'Ellipsis']) expect(denyIcon.test(s), s).toBe(true);
    expect(denyIcon.test('ChartRise')).toBe(false);
    const tt = new RegExp(DENY_TT);
    for (const s of ['components_PrivacyCell_Container', 'components_ActionCell_Clickable', 'components_Select_Container', 'components_Popover_Trigger']) expect(tt.test(s), s).toBe(true);
    expect(tt.test('components_ActionCell_Container')).toBe(false);
  });

  it('statsPick: link > icon > label; a refused icon falls through', () => {
    expect(statsPick({ statsIcon: { desc: chart }, hasControl: true, controlSays: 'Ver estadísticas' }, false)).toEqual({ how: 'icon', reason: 'by icon ChartRise' });
    expect(statsPick({ statsHref: 'https://www.tiktok.com/tiktokstudio/analytics/7431111111111111111', statsIcon: { desc: chart } }, true).how).toBe('link');
    expect(statsPick({ statsIcon: { desc: more }, hasControl: false, actions: null }, false).how).toBe('none');
    // The 2nd-button check now sees the real icon names.
    const named = ['Pen', 'ChartRise', 'Comments', 'EllipsisHorizontal'].map((icon) => ({ icon }));
    expect(positionVerdict(named).index).toBe(1);
    expect(positionVerdict(['ChartRise', 'Pen', 'Comments', 'EllipsisHorizontal'].map((icon) => ({ icon }))).index).toBeNull();
  });

  it('landingVerdict: stats page of the same clip, the public video page, or anything else', () => {
    const id = '7701629798522785047';
    expect(landingVerdict('tiktok', `https://www.tiktok.com/tiktokstudio/analytics/${id}`, id)).toBe('stats');
    expect(landingVerdict('tiktok', `https://www.tiktok.com/tiktokstudio/analytics/${id}/overview?from=content`, id)).toBe('stats');
    expect(landingVerdict('tiktok', `https://www.tiktok.com/@ponceeric_/video/${id}`, id)).toBe('public');
    expect(landingVerdict('tiktok', `https://www.tiktok.com/@ponceeric_/video/${id}?is_from_webapp=1`, id)).toBe('public');
    for (const url of [
      'https://www.tiktok.com/tiktokstudio/analytics/7701614775456877846',
      'https://www.tiktok.com/tiktokstudio/content',
      `https://www.tiktok.com/tiktokstudio/post/${id}/edit`,
      `https://www.tiktok.com/tiktokstudio/comment/${id}`,
      `http://www.tiktok.com/tiktokstudio/analytics/${id}`,
      `https://evil.example.com/tiktokstudio/analytics/${id}`,
      `https://www.tiktok.com/@ponceeric_/video/7701614775456877846`,
      `http://www.tiktok.com/@ponceeric_/video/${id}`,
      `https://m.tiktok.com/@ponceeric_/video/${id}`,
      '',
      'not a url',
    ])
      expect(landingVerdict('tiktok', url, id), url).toBe('other');
    expect(landingVerdict('youtube', 'https://www.youtube.com/shorts/dQw4w9WgXcQ', 'dQw4w9WgXcQ')).toBe('other');
  });

  const src = fs.readFileSync(path.join(EXT, 'background.js'), 'utf8');
  const page = /async function pageList[\s\S]*?\n\}/.exec(src)?.[0] ?? '';

  it('pageList: every click sits after its own deniedEl check; the probe never hovers a denied element', () => {
    const clickAt = page.indexOf("if (action.type === 'click') {");
    expect(clickAt).toBeGreaterThan(-1);
    const clicks = [...page.matchAll(/\.click\(/g)].map((m) => m.index ?? 0);
    expect(clicks.length).toBe(4); // position, icon, probe, label
    let from = clickAt;
    for (const at of clicks) {
      expect(at).toBeGreaterThan(clickAt);
      expect(page.slice(from, at), page.slice(at - 60, at + 10)).toContain('deniedEl(');
      from = at;
    }
    const probe = /const probeRow = async \(row\) => \{[\s\S]*?\n {2}\};/.exec(page)?.[0] ?? '';
    expect(probe).toContain('deniedEl(b, row)');
    expect(probe.indexOf('deniedEl(b, row)')).toBeLessThan(probe.indexOf('fire(b, ['));
    // deniedEl refuses DENY_TT / aria-haspopup up the tree, DENY_ICONS inside and DENY text.
    const denied = /const deniedEl = \(el, row\) => \{[\s\S]*?\n {2}\};/.exec(page)?.[0] ?? '';
    for (const k of ['denyTtRe.test(tt)', "getAttribute('aria-haspopup')", 'denyIconRe.test(x)', 'denyRe.test(']) expect(denied, k).toContain(k);
    // The icon click is the judged element only (same signature).
    expect(page).toContain('if (!s || s.sig !== action.sig) return { clicked: false, rowFound: true, changed: true };');
    // The tab click checks the same guard.
    const tab = /function pageClickTab[\s\S]*?\n\}/.exec(src)?.[0] ?? '';
    expect(tab.indexOf('if (deniedEl(el)) continue;')).toBeGreaterThan(-1);
    expect(tab.indexOf('if (deniedEl(el)) continue;')).toBeLessThan(tab.indexOf('el.click()'));
  });

  it('openStats: link, then the ChartRise icon (judged by controlVerdict), then label / probe; a menu after a click stops the run', () => {
    expect(src).toContain('icon: STATS_ICON,');
    expect(src).toContain('const GUARD = { denyIcons: DENY_ICONS, denyTt: DENY_TT };');
    const open = /async function openStats\([\s\S]*?\n\}/.exec(src)?.[0] ?? '';
    const iconAt = open.indexOf('icon: true, sig: target.statsIcon.sig');
    expect(open.indexOf('load(clip.stats_href)')).toBeLessThan(iconAt);
    expect(open.indexOf('controlVerdict(target.statsIcon.desc)')).toBeLessThan(iconAt);
    expect(open.indexOf('if (icon?.ok) {')).toBeLessThan(iconAt);
    expect(iconAt).toBeLessThan(open.indexOf('lines: target.lines, probe }'));
    const after = /async function afterStatsClick\([\s\S]*?\n\}/.exec(src)?.[0] ?? '';
    expect(after).toContain('await stopOnMenu(clip, snap, what);');
    expect(src).toContain("document.querySelectorAll('[role=\"dialog\"], [role=\"menu\"]')");
    expect(after).toContain('which is not a stats page; stopped to be safe.');
  });

  it('version stamp: manifest 0.2.0, written in the debug sample and shown in the popup', () => {
    expect(JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8')).version).toBe('0.2.0');
    expect(src).toContain('extension_version: chrome.runtime.getManifest().version');
    expect(fs.readFileSync(path.join(EXT, 'popup.js'), 'utf8')).toContain('chrome.runtime.getManifest().version');
    expect(fs.readFileSync(path.join(EXT, 'popup.html'), 'utf8')).toMatch(/<h1>[^<]*<span class="muted">/);
  });
});

describe('hook.js and relay.js (run against fake page/chrome objects)', () => {
  const TAG = '__clipper_analytics_ext__';
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('hook.js tags list and analytics responses, strips the query and leaves others alone', async () => {
    const src = fs.readFileSync(path.join(EXT, 'hook.js'), 'utf8');
    const posted: unknown[] = [];
    const body = '{"item_list":[]}';
    const win: Record<string, unknown> = {
      fetch: async (url: string) => ({ url, clone: () => ({ text: async () => body }) }),
      postMessage: (m: unknown) => posted.push(m),
    };
    new Function('window', 'location', src)(win, { origin: 'https://www.tiktok.com' });
    const fetch = win.fetch as (u: string) => Promise<unknown>;
    await fetch('https://www.tiktok.com/tiktokstudio/api/web/item_list?msToken=SECRET&aid=1');
    await fetch('https://www.tiktok.com/aweme/v2/data/insight/?x=1');
    await fetch('https://www.tiktok.com/tiktokstudio/other');
    await fetch('https://www.google-analytics.com/collect?v=1');
    await tick();
    expect(posted).toEqual([
      { tag: TAG, kind: 'list', url: 'https://www.tiktok.com/tiktokstudio/api/web/item_list', text: body },
      { tag: TAG, kind: 'analytics', url: 'https://www.tiktok.com/aweme/v2/data/insight/', text: body },
    ]);
  });

  it('hook.js tags TikTok list data by its content, whatever the endpoint is called', async () => {
    const src = fs.readFileSync(path.join(EXT, 'hook.js'), 'utf8');
    const posted: { kind: string; url: string }[] = [];
    const list = '{"data":{"items":[{"item_id":"7431234567890123456","create_time":1793340600,"desc":"x"}]}}';
    const json = { get: (h: string) => (h === 'content-type' ? 'application/json' : null) };
    const win: Record<string, unknown> = {
      fetch: async (url: string) => ({ url, headers: json, clone: () => ({ text: async () => (url.includes('plain') ? '{"ok":1}' : list) }) }),
      postMessage: (m: { kind: string; url: string }) => posted.push(m),
    };
    new Function('window', 'location', src)(win, { origin: 'https://www.tiktok.com', href: 'https://www.tiktok.com/tiktokstudio/content' });
    const fetch = win.fetch as (u: string) => Promise<unknown>;
    await fetch('https://www.tiktok.com/api/unknown/endpoint?msToken=SECRET'); // unknown name: list by content
    await fetch('https://www.tiktok.com/tiktokstudio/api/web/whatever'); // analytics address too: both
    await fetch('https://www.tiktok.com/api/plain'); // JSON without list data: nothing
    await fetch('https://studio.youtube.com/youtubei/v1/other'); // not TikTok: nothing
    await fetch('https://www.tiktok.com/api/item_list'); // already 'list' by address: once
    await tick();
    expect(posted.map((p) => [p.kind, p.url])).toEqual([
      ['list', 'https://www.tiktok.com/api/unknown/endpoint'],
      ['analytics', 'https://www.tiktok.com/tiktokstudio/api/web/whatever'],
      ['list', 'https://www.tiktok.com/tiktokstudio/api/web/whatever'],
      ['list', 'https://www.tiktok.com/api/item_list'],
    ]);
  });

  it('hook.js keeps the last 200 JSON responses in window.__clipper_seen__ without values or query values', async () => {
    const src = fs.readFileSync(path.join(EXT, 'hook.js'), 'utf8');
    const posted: unknown[] = [];
    const respond = (url: string, type: string, body: string, status = 200) => ({
      url,
      status,
      headers: { get: (h: string) => (h === 'content-type' ? type : null) },
      clone: () => ({ text: async () => body }),
    });
    const win: Record<string, unknown> = {
      fetch: async (url: string) =>
        url.includes('page.html') ? respond(url, 'text/html', '<html>') : url.includes('guarded') ? respond(url, 'application/json', ")]}'\n[1,2]", 404) : respond(url, 'application/json; charset=utf-8', '{"item_list":[{"desc":"secret caption"}],"cursor":"SECRET"}'),
      postMessage: (m: unknown) => posted.push(m),
    };
    new Function('window', 'location', src)(win, { origin: 'https://www.tiktok.com' });
    const fetch = win.fetch as (u: string, init?: { method?: string }) => Promise<unknown>;
    await fetch('https://www.tiktok.com/tiktokstudio/api/web/item_list?aid=1988&msToken=SECRET#frag', { method: 'post' });
    await fetch('https://www.tiktok.com/api/guarded');
    await fetch('https://www.tiktok.com/page.html?x=1');
    await tick();
    const seen = win.__clipper_seen__ as unknown[];
    expect(seen).toEqual([
      { method: 'POST', url: 'https://www.tiktok.com/tiktokstudio/api/web/item_list?aid&msToken', status: 200, size: 59, keys: ['item_list', 'cursor'], item_keys: { desc: 'string' } },
      { method: 'GET', url: 'https://www.tiktok.com/api/guarded', status: 404, size: 10, keys: ['array(2)'] },
    ]);
    expect(JSON.stringify(seen)).not.toMatch(/SECRET|secret|1988/);
    expect(posted).toHaveLength(1); // only the list response is forwarded, as before

    for (let i = 0; i < 205; i++) await fetch(`https://www.tiktok.com/api/n${i}?q=${i}`);
    await tick();
    expect(seen).toHaveLength(200);
    expect(seen[199]).toMatchObject({ url: 'https://www.tiktok.com/api/n204?q' });
  });

  it('relay.js queues what arrives before it knows a run is going, then forwards it', async () => {
    const src = fs.readFileSync(path.join(EXT, 'relay.js'), 'utf8');
    let resolveGet: (v: unknown) => void = () => {};
    const sent: unknown[] = [];
    const chromeFake = {
      storage: { local: { get: () => new Promise((r) => (resolveGet = r)) }, onChanged: { addListener() {} } },
      runtime: { sendMessage: (m: unknown) => (sent.push(m), Promise.resolve()) },
    };
    let onMessage: (ev: unknown) => void = () => {};
    const win = { addEventListener: (_type: string, fn: (ev: unknown) => void) => (onMessage = fn) };
    new Function('chrome', 'window', 'location', src)(chromeFake, win, { origin: 'https://www.tiktok.com' });
    const ev = (kind: string) => ({ source: win, origin: 'https://www.tiktok.com', data: { tag: TAG, kind, url: 'https://www.tiktok.com/x', text: '{}' } });
    onMessage(ev('list'));
    onMessage({ ...ev('list'), origin: 'https://evil.example' });
    expect(sent).toEqual([]);
    resolveGet({ runState: { running: true } });
    await tick();
    onMessage(ev('analytics'));
    expect(sent).toEqual([
      { type: 'captured', kind: 'list', url: 'https://www.tiktok.com/x', text: '{}' },
      { type: 'captured', kind: 'analytics', url: 'https://www.tiktok.com/x', text: '{}' },
    ]);
  });
});

describe('clampMaxClips', () => {
  it('defaults to 15 and keeps runs between 1 and 20 clips', () => {
    expect([clampMaxClips(undefined), clampMaxClips('abc'), clampMaxClips(0), clampMaxClips(-3)]).toEqual([15, 15, 15, 15]);
    expect([clampMaxClips(2), clampMaxClips('7'), clampMaxClips(2.9), clampMaxClips(20), clampMaxClips(500)]).toEqual([2, 7, 2, 20, 20]);
  });
});

describe('pendingPlatforms', () => {
  it('lists the platforms not run today', () => {
    expect(pendingPlatforms({}, '2026-10-30')).toEqual(['tiktok', 'youtube']);
    expect(pendingPlatforms(undefined, '2026-10-30')).toEqual(['tiktok', 'youtube']);
    expect(pendingPlatforms({ tiktok: '2026-10-30' }, '2026-10-30')).toEqual(['youtube']);
    expect(pendingPlatforms({ tiktok: '2026-10-30', youtube: '2026-10-29' }, '2026-10-30')).toEqual(['youtube']); // yesterday is pending
    expect(pendingPlatforms({ tiktok: '2026-10-30', youtube: '2026-10-30' }, '2026-10-30')).toEqual([]);
  });
});

describe('fileName', () => {
  it('produces names the upload server accepts', () => {
    for (const [platform, id] of [['tiktok', '7431234567890'], ['youtube', 'dQw4w9WgXcQ'], ['youtube', 'a-b_C']] as const) {
      for (const kind of ['overview', 'retention', 'traffic', 'raw', 'metrics'] as const) {
        const filename = fileName(platform, id, kind, 3);
        expect(validateUpload({ run_date: '2026-10-30', platform, video_id: id, filename }).filename).toBe(filename);
      }
    }
    expect(fileName('tiktok', '1', 'raw', 12)).toBe('raw_12.json');
    expect(fileName('tiktok', '1', 'retention')).toBe('tiktok_1_retention.png');
  });
});

describe('manifest', () => {
  it('asks only for the planned permissions and hosts, with no schedule', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(EXT, 'manifest.json'), 'utf8'));
    expect(manifest.manifest_version).toBe(3);
    expect(manifest.permissions.sort()).toEqual(['activeTab', 'downloads', 'scripting', 'storage', 'tabs']);
    for (const p of ['alarms', 'debugger', '<all_urls>', 'cookies']) {
      expect([...manifest.permissions, ...(manifest.optional_permissions ?? [])], p).not.toContain(p);
    }
    expect(manifest.host_permissions).toEqual(['https://studio.youtube.com/*', 'https://www.tiktok.com/tiktokstudio/*', 'http://127.0.0.1:8765/*']);
    // Every frame: TikTok may draw the content list in an iframe.
    expect(manifest.content_scripts[0]).toMatchObject({ js: ['hook.js'], world: 'MAIN', run_at: 'document_start', all_frames: true });
    expect(manifest.content_scripts[1]).toMatchObject({ js: ['relay.js'], run_at: 'document_start', all_frames: true });
    for (const file of ['background.js', 'hook.js', 'relay.js', 'popup.html', 'popup.js', 'options.html', 'options.js', 'normalize.js']) {
      expect(fs.existsSync(path.join(EXT, file)), file).toBe(true);
    }
  });

  it('has scripts that parse (they need chrome.*, so only the syntax is checked)', () => {
    for (const file of ['background.js', 'hook.js', 'relay.js', 'popup.js', 'options.js']) {
      // background.js and popup.js are modules: drop their one import so Function() can parse the rest without running it.
      const src = fs.readFileSync(path.join(EXT, file), 'utf8').replace(/^import \{[^}]*\} from '\.\/normalize\.js';$/m, '');
      expect(() => new Function(src), file).not.toThrow();
    }
    // popup.js imports normalize.js, so the popup must load it as a module.
    expect(fs.readFileSync(path.join(EXT, 'popup.html'), 'utf8')).toContain('<script type="module" src="popup.js">');
  });

  it("popup: 'hidden' wins over .row's display:flex, and every element popup.js uses exists", () => {
    const html = fs.readFileSync(path.join(EXT, 'popup.html'), 'utf8');
    expect(html).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/);
    expect(html).toContain('<input id="ignore-age" type="checkbox"> Test: ignore the 2-day rule');
    const js = fs.readFileSync(path.join(EXT, 'popup.js'), 'utf8');
    const ids = [...js.matchAll(/\$\('([a-z-]+)'\)/g)].map((m) => m[1]);
    expect(ids).toContain('other-site');
    for (const id of new Set(ids)) expect(html, id).toContain(`id="${id}"`);
  });
});
