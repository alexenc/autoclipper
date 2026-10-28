import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './paths.js';
import { exec } from './tools.js';

export const STOCK_DIR = path.join(ROOT, 'stock');

/** One stock clip in stock/library.json, with its licence record. */
export interface StockClip {
  id: string;
  topic: string;
  file: string;
  query: string;
  source: 'pexels' | 'mixkit' | 'pixabay' | 'commons' | 'manual';
  sourceUrl: string;
  author: string;
  authorUrl: string;
  license: string;
  licenseUrl: string;
  width: number;
  height: number;
  durationS: number;
  bytes: number;
  sha256: string;
  downloadedAt: string;
  /** What the footage shows (e.g. Pixabay tags "money, cash, euro"); B-roll matches nouns against these. */
  tags?: string[];
  /**
   * Visual detail inside the centre 9:16 crop, every DETAIL_STEP_S seconds: the spread between the
   * 10th and 90th luma percentile (0-255). Near-blank frames (white backdrops, black intros, a subject
   * outside the crop) score low; cutaways only use stretches where every sample is >= MIN_DETAIL.
   */
  detail?: number[];
  /** Found by a per-clip search and waiting for review: kept out of B-roll until approved. */
  pending?: true;
  /** Spoken words this clip was searched for (normalized): each becomes a B-roll trigger of its own. */
  terms?: string[];
}

export const DETAIL_STEP_S = 0.5;
export const MIN_DETAIL = 40;

/** Per-half-second detail of a video's centre 9:16 crop (see StockClip.detail). */
export async function measureDetail(ffmpeg: string, file: string): Promise<number[]> {
  const res = await exec(ffmpeg, ['-hide_banner', '-i', file, '-vf', `fps=${1 / DETAIL_STEP_S},crop=ih*9/16:ih,scale=108:192,format=gray,signalstats,metadata=mode=print`, '-f', 'null', '-']);
  const text = `${res.stdout}\n${res.stderr}`;
  const low = [...text.matchAll(/YLOW=([\d.]+)/g)].map((m) => Number(m[1]));
  const high = [...text.matchAll(/YHIGH=([\d.]+)/g)].map((m) => Number(m[1]));
  return low.map((l, i) => Math.round((high[i] ?? l) - l));
}

/** Measure detail for library clips that don't have it yet (or all, with force). */
export async function analyzeStock(opts: { ffmpeg: string; dir?: string; force?: boolean; log?: (m: string) => void }): Promise<StockClip[]> {
  const dir = opts.dir ?? STOCK_DIR;
  const library = loadLibrary(dir);
  const done: StockClip[] = [];
  for (const c of library) {
    if (c.detail?.length && !opts.force) continue;
    c.detail = await measureDetail(opts.ffmpeg, path.join(dir, c.file));
    const blank = c.detail.filter((d) => d < MIN_DETAIL).length;
    opts.log?.(`  ${c.id.padEnd(16)} ${c.detail.length} samples${blank ? `, ${blank} near-blank (${Math.round((100 * blank) / Math.max(1, c.detail.length))}%)` : ''}`);
    done.push(c);
  }
  if (done.length) saveLibrary(library, dir);
  return done;
}

/** Default topics and the Pexels queries used to fill them. */
export const DEFAULT_TOPIC_QUERIES: Record<string, string> = {
  money: 'money cash banknotes',
  houses: 'house real estate home',
  // Tuned after review: generic "frustrated"/"happy" queries returned off-tone (bedroom, Christmas, event) footage.
  frustration: 'stressed businessman worried',
  happiness: 'business success celebration happy',
  business: 'business meeting handshake',
  technology: 'blockchain technology digital',
  crypto: 'bitcoin cryptocurrency',
  investing: 'stock market trading chart',
  growth: 'growth chart rising',
  time: 'clock time passing',
  family: 'happy family home',
  travel: 'travel vacation beach',
  work: 'office work desk',
  learning: 'studying books learning',
  legal: 'lawyer law justice',
};

const blockedFile = (dir: string) => path.join(dir, 'blocked.json');

/** Stock ids removed after review; fetchers never download them again. */
export function loadBlocked(dir = STOCK_DIR): Set<string> {
  const f = blockedFile(dir);
  return new Set(fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as Array<{ id: string }>).map((b) => b.id) : []);
}

/** Remove clips from the library and disk, and block them from future fetches (with the reason). */
export function removeStock(ids: string[], reason: string, dir = STOCK_DIR): StockClip[] {
  const library = loadLibrary(dir);
  const removed = library.filter((c) => ids.includes(c.id));
  for (const c of removed) fs.rmSync(path.join(dir, c.file), { force: true });
  saveLibrary(library.filter((c) => !ids.includes(c.id)), dir);
  const f = blockedFile(dir);
  const blocked = fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as Array<{ id: string; reason: string; at: string }>) : [];
  for (const c of removed) if (!blocked.some((b) => b.id === c.id)) blocked.push({ id: c.id, reason, at: new Date().toISOString() });
  fs.writeFileSync(f, JSON.stringify(blocked, null, 2));
  return removed;
}

/** The stock B-roll can use: library clips on disk, minus searched ones still waiting for review. */
export function loadStock(dir = STOCK_DIR): StockClip[] {
  return loadLibrary(dir).filter((c) => !c.pending);
}

/** Every library clip on disk, pending ones included (for review and for read-modify-save). */
export function loadLibrary(dir = STOCK_DIR): StockClip[] {
  const f = path.join(dir, 'library.json');
  if (!fs.existsSync(f)) return [];
  const list = JSON.parse(fs.readFileSync(f, 'utf8')) as StockClip[];
  return list.filter((c) => fs.existsSync(path.join(dir, c.file)));
}

export function saveLibrary(list: StockClip[], dir = STOCK_DIR): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify(list, null, 2));
}

/**
 * Guess source and licence from the file name the stock site gives a browser download:
 *   pexels-<author>-<id>.mp4 (or <id>-hd_1080_1920_30fps.mp4 from the newer Pexels CDN),
 *   mixkit-<slug>-<id>-<quality>.mp4, <id>-<n>_<size>.mp4 (Pixabay).
 * Anything else is recorded as "unknown" so the user can fill it in before posting.
 */
export function guessSource(fileName: string): Pick<StockClip, 'source' | 'sourceUrl' | 'license' | 'licenseUrl'> & { externalId: string | null } {
  const base = fileName.toLowerCase();
  let m = /^pexels-(?:[a-z0-9-]+-)?(\d{5,})\b/.exec(base) ?? /^(\d{6,})-(?:hd|uhd|sd)_\d+_\d+_\d+fps/.exec(base);
  if (m) {
    return { source: 'pexels', externalId: m[1]!, sourceUrl: `https://www.pexels.com/video/${m[1]}/`, license: 'Pexels License (free, no attribution required)', licenseUrl: 'https://www.pexels.com/license/' };
  }
  m = /^mixkit-[a-z0-9-]*?-(\d{3,})(?:-[a-z0-9-]+)?\.mp4$/.exec(base);
  if (m) {
    return { source: 'mixkit', externalId: m[1]!, sourceUrl: `https://mixkit.co/free-stock-video/${m[1]}/`, license: 'Mixkit Stock Video Free License (verify on the clip page)', licenseUrl: 'https://mixkit.co/license/#videoFree' };
  }
  m = /^(\d{5,})-\d+_(?:tiny|small|medium|large)\.mp4$/.exec(base);
  if (m) {
    return { source: 'pixabay', externalId: m[1]!, sourceUrl: `https://pixabay.com/videos/id-${m[1]}/`, license: 'Pixabay Content License (free, no attribution required)', licenseUrl: 'https://pixabay.com/service/license-summary/' };
  }
  return { source: 'manual', externalId: null, sourceUrl: '', license: 'unknown: check before posting', licenseUrl: '' };
}

const VIDEO_EXT = new Set(['.mp4', '.mov', '.webm', '.mkv']);

/**
 * Register video files dropped into stock/<topic>/ (from a browser download) that aren't in
 * library.json yet. Topic = folder name. Returns the new entries.
 */
export async function importStock(opts: { ffprobe: string; dir?: string; log?: (m: string) => void }): Promise<StockClip[]> {
  const dir = opts.dir ?? STOCK_DIR;
  const log = opts.log ?? (() => {});
  if (!fs.existsSync(dir)) return [];
  const library = loadLibrary(dir);
  const known = new Set(library.map((c) => c.file));
  const added: StockClip[] = [];
  for (const topic of fs.readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name)) {
    for (const name of fs.readdirSync(path.join(dir, topic))) {
      if (!VIDEO_EXT.has(path.extname(name).toLowerCase())) continue;
      const rel = `${topic}/${name}`;
      if (known.has(rel)) continue;
      const abs = path.join(dir, topic, name);
      const probe = await exec(opts.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', abs]);
      if (probe.code !== 0) {
        log(`  skip ${rel}: not a readable video`);
        continue;
      }
      const info = JSON.parse(probe.stdout) as { streams?: Array<{ width: number; height: number }>; format?: { duration?: string } };
      const s = info.streams?.[0];
      const durationS = Number(info.format?.duration ?? 0);
      if (!s || durationS < 1) {
        log(`  skip ${rel}: no video stream or shorter than 1 s`);
        continue;
      }
      const buf = fs.readFileSync(abs);
      const src = guessSource(name);
      const clip: StockClip = {
        id: src.externalId ? `${src.source}-${src.externalId}` : `manual-${crypto.createHash('sha1').update(rel).digest('hex').slice(0, 10)}`,
        topic,
        file: rel,
        query: '',
        source: src.source,
        sourceUrl: src.sourceUrl,
        author: '',
        authorUrl: '',
        license: src.license,
        licenseUrl: src.licenseUrl,
        width: s.width,
        height: s.height,
        durationS: Math.round(durationS * 10) / 10,
        bytes: buf.length,
        sha256: crypto.createHash('sha256').update(buf).digest('hex'),
        downloadedAt: new Date(fs.statSync(abs).mtimeMs).toISOString(),
      };
      if (library.some((c) => c.id === clip.id)) clip.id = `${clip.id}-${clip.sha256.slice(0, 6)}`;
      library.push(clip);
      added.push(clip);
      log(`  ✓ ${topic}: ${name} · ${s.width}x${s.height} ${clip.durationS}s · ${clip.license}`);
    }
  }
  if (added.length) saveLibrary(library, dir);
  return added;
}

// ---------------------------------------------------------------- Pixabay

interface PixabayRendition {
  url: string;
  width: number;
  height: number;
  size: number;
}
interface PixabayHit {
  id: number;
  pageURL: string;
  tags: string;
  duration: number;
  videos: { large: PixabayRendition; medium: PixabayRendition; small: PixabayRendition; tiny: PixabayRendition };
  user: string;
  user_id: number;
}

/**
 * Rendition for a 1080x1920 crop: the smallest one whose short side is >= 1080 (so the centre
 * crop stays sharp), else the biggest available. Empty URLs (missing renditions) are skipped.
 */
export function pickPixabayRendition(v: PixabayHit['videos']): PixabayRendition | null {
  const all = [v.large, v.medium, v.small, v.tiny].filter((r) => r && r.url && r.width && r.height);
  if (!all.length) return null;
  const sharp = all.filter((r) => Math.min(r.width, r.height) >= 1080).sort((a, b) => a.width * a.height - b.width * b.height);
  return sharp[0] ?? all.sort((a, b) => b.width * b.height - a.width * a.height)[0]!;
}

type FetchLike = (url: string) => Promise<{ ok: boolean; status: number; statusText: string; json(): Promise<unknown>; arrayBuffer(): Promise<ArrayBuffer> }>;

const splitTags = (tags: string | undefined): string[] => [...new Set((tags ?? '').split(',').map((t) => t.trim().toLowerCase()).filter(Boolean))];

/** One Pixabay API call (search or id lookup), cached for 24 h by `cacheKey`; the API key is never written to disk. */
async function pixabayHits(opts: { apiKey: string; params: Record<string, string>; cacheKey: string; dir: string; get: FetchLike }): Promise<PixabayHit[]> {
  const cacheDir = path.join(opts.dir, '.cache');
  fs.mkdirSync(cacheDir, { recursive: true });
  const cacheFile = path.join(cacheDir, `pixabay-${crypto.createHash('sha1').update(opts.cacheKey).digest('hex').slice(0, 12)}.json`);
  if (fs.existsSync(cacheFile) && Date.now() - fs.statSync(cacheFile).mtimeMs < 24 * 3600 * 1000) {
    return (JSON.parse(fs.readFileSync(cacheFile, 'utf8')) as { hits: PixabayHit[] }).hits;
  }
  const url = new URL('https://pixabay.com/api/videos/');
  url.search = new URLSearchParams({ key: opts.apiKey, ...opts.params }).toString();
  const res = await opts.get(url.toString());
  if (res.status === 400 || res.status === 401 || res.status === 403) throw new Error('Pixabay rejected the request (check PIXABAY_API_KEY in .env)');
  if (res.status === 429) throw new Error('Pixabay rate limit reached (100 requests/minute); try again in a minute');
  if (!res.ok) throw new Error(`Pixabay request failed: ${res.status} ${res.statusText}`);
  const hits = ((await res.json()) as { hits: PixabayHit[] }).hits ?? [];
  fs.writeFileSync(cacheFile, JSON.stringify({ query: opts.cacheKey, fetchedAt: new Date().toISOString(), hits }));
  return hits;
}

/**
 * Fill `tags` for Pixabay clips in the library that have none, by looking each one up by id.
 * Returns the clips updated. Needs PIXABAY_API_KEY.
 */
export async function tagPixabay(opts: { apiKey: string; dir?: string; log?: (msg: string) => void; fetchImpl?: FetchLike; force?: boolean }): Promise<StockClip[]> {
  const dir = opts.dir ?? STOCK_DIR;
  const log = opts.log ?? (() => {});
  const get: FetchLike = opts.fetchImpl ?? ((u) => fetch(u));
  const library = loadLibrary(dir);
  const updated: StockClip[] = [];
  for (const clip of library) {
    if (clip.source !== 'pixabay' || (clip.tags?.length && !opts.force)) continue;
    const pid = /^pixabay-(\d+)/.exec(clip.id)?.[1];
    if (!pid) continue;
    const hit = (await pixabayHits({ apiKey: opts.apiKey, params: { id: pid }, cacheKey: `id:${pid}`, dir, get })).find((h) => String(h.id) === pid);
    if (!hit) {
      log(`  skip ${clip.id}: not found on Pixabay`);
      continue;
    }
    clip.tags = splitTags(hit.tags);
    updated.push(clip);
    log(`  ✓ ${clip.id}: ${clip.tags.join(', ')}`);
  }
  if (updated.length) saveLibrary(library, dir);
  return updated;
}

/**
 * Search Pixabay videos for a topic and download up to `count` new clips (live footage, 3-30 s,
 * safe search) into stock/<topic>/. Search results are cached for 24 h as the API terms ask;
 * files are downloaded, never hotlinked. Needs PIXABAY_API_KEY.
 */
export async function fetchPixabay(opts: {
  apiKey: string;
  topic: string;
  query: string;
  count: number;
  ffprobe: string;
  dir?: string;
  log?: (msg: string) => void;
  /** Injected in tests. */
  fetchImpl?: FetchLike;
  /** Search language (Pixabay "lang", e.g. "es"); default English. */
  lang?: string;
  /** Fields for every clip added (per-clip search: pending, terms, extra tags). */
  extra?: Partial<StockClip>;
}): Promise<StockClip[]> {
  const dir = opts.dir ?? STOCK_DIR;
  const log = opts.log ?? (() => {});
  const get: FetchLike = opts.fetchImpl ?? ((u) => fetch(u));

  // 24 h search cache (keyed by query; the key itself is never written to disk).
  const hits = await pixabayHits({
    apiKey: opts.apiKey,
    params: { q: opts.query.slice(0, 100), video_type: 'film', safesearch: 'true', per_page: '50', ...(opts.lang ? { lang: opts.lang } : {}) },
    cacheKey: opts.lang ? `${opts.lang}:${opts.query}` : opts.query,
    dir,
    get,
  });

  const library = loadLibrary(dir);
  const have = new Set([...library.map((c) => c.id), ...loadBlocked(dir)]);
  const added: StockClip[] = [];
  for (const h of hits) {
    if (added.length >= opts.count) break;
    const id = `pixabay-${h.id}`;
    if (have.has(id) || h.duration < 3 || h.duration > 30) continue;
    const r = pickPixabayRendition(h.videos);
    if (!r) continue;
    const rel = `${opts.topic}/${id}.mp4`;
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const dl = await get(r.url);
    if (!dl.ok) {
      log(`  skip ${id}: download failed (${dl.status})`);
      continue;
    }
    const buf = Buffer.from(await dl.arrayBuffer());
    fs.writeFileSync(dest, buf);
    const probe = await exec(opts.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', dest]);
    if (probe.code !== 0) {
      fs.rmSync(dest, { force: true });
      log(`  skip ${id}: downloaded file is not a readable video`);
      continue;
    }
    const clip: StockClip = {
      id,
      topic: opts.topic,
      file: rel,
      query: opts.query,
      source: 'pixabay',
      sourceUrl: h.pageURL,
      author: h.user,
      authorUrl: `https://pixabay.com/users/${encodeURIComponent(h.user)}-${h.user_id}/`,
      license: 'Pixabay Content License (free, no attribution required)',
      licenseUrl: 'https://pixabay.com/service/license-summary/',
      width: r.width,
      height: r.height,
      durationS: Math.round((Number(probe.stdout.trim()) || h.duration) * 10) / 10,
      bytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      downloadedAt: new Date().toISOString(),
      ...opts.extra,
      tags: [...new Set([...splitTags(h.tags), ...(opts.extra?.tags ?? [])])],
    };
    added.push(clip);
    library.push(clip);
    saveLibrary(library, dir);
    log(`  ✓ ${opts.topic}: ${id} ${clip.width}x${clip.height} ${clip.durationS}s by ${clip.author} (${clip.sourceUrl})`);
  }
  return added;
}

// ---------------------------------------------------------------- Pexels

interface PexelsVideoFile {
  link: string;
  width: number | null;
  height: number | null;
  quality: string | null;
  file_type: string;
}
interface PexelsVideo {
  id: number;
  url: string;
  duration: number;
  width: number;
  height: number;
  user: { name: string; url: string };
  video_files: PexelsVideoFile[];
}

/** Best mp4 for a 1080x1920 frame: portrait first, then the smallest file >= 1280 px tall, else the largest. */
export function pickFile(files: PexelsVideoFile[]): PexelsVideoFile | null {
  const mp4 = files.filter((f) => f.file_type === 'video/mp4' && f.width && f.height);
  if (!mp4.length) return null;
  const tall = mp4.filter((f) => f.height! >= 1280).sort((a, b) => a.height! * a.width! - b.height! * b.width!);
  return tall[0] ?? mp4.sort((a, b) => b.height! * b.width! - a.height! * a.width!)[0]!;
}

/**
 * Search Pexels for a topic and download up to `count` new clips (portrait, 3-30 s) into
 * stock/<topic>/, recording licence and source in stock/library.json. Needs PEXELS_API_KEY.
 */
export async function fetchPexels(opts: {
  apiKey: string;
  topic: string;
  query: string;
  count: number;
  ffprobe: string;
  dir?: string;
  log?: (msg: string) => void;
  extra?: Partial<StockClip>;
}): Promise<StockClip[]> {
  const dir = opts.dir ?? STOCK_DIR;
  const log = opts.log ?? (() => {});
  const url = new URL('https://api.pexels.com/v1/videos/search');
  url.search = new URLSearchParams({ query: opts.query, orientation: 'portrait', size: 'medium', per_page: '30' }).toString();
  const res = await fetch(url, { headers: { Authorization: opts.apiKey } });
  if (res.status === 401 || res.status === 403) throw new Error('Pexels rejected the API key (check PEXELS_API_KEY in .env)');
  if (!res.ok) throw new Error(`Pexels search failed: ${res.status} ${res.statusText}`);
  const body = (await res.json()) as { videos: PexelsVideo[] };

  const library = loadLibrary(dir);
  const have = new Set([...library.map((c) => c.id), ...loadBlocked(dir)]);
  const added: StockClip[] = [];
  for (const v of body.videos) {
    if (added.length >= opts.count) break;
    const id = `pexels-${v.id}`;
    if (have.has(id) || v.duration < 3 || v.duration > 30) continue;
    const file = pickFile(v.video_files);
    if (!file) continue;
    const rel = path.join(opts.topic, `${id}.mp4`);
    const dest = path.join(dir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const dl = await fetch(file.link);
    if (!dl.ok || !dl.body) {
      log(`  skip ${id}: download failed (${dl.status})`);
      continue;
    }
    const buf = Buffer.from(await dl.arrayBuffer());
    fs.writeFileSync(dest, buf);
    const probe = await exec(opts.ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', dest]);
    const durationS = Number(probe.stdout.trim()) || v.duration;
    const clip: StockClip = {
      id,
      topic: opts.topic,
      file: rel.split(path.sep).join('/'),
      query: opts.query,
      source: 'pexels',
      sourceUrl: v.url,
      author: v.user.name,
      authorUrl: v.user.url,
      license: 'Pexels License (free, no attribution required)',
      licenseUrl: 'https://www.pexels.com/license/',
      width: file.width!,
      height: file.height!,
      durationS: Math.round(durationS * 10) / 10,
      bytes: buf.length,
      sha256: crypto.createHash('sha256').update(buf).digest('hex'),
      downloadedAt: new Date().toISOString(),
      ...opts.extra,
    };
    added.push(clip);
    library.push(clip);
    saveLibrary(library, dir);
    log(`  ✓ ${opts.topic}: ${id} ${clip.width}x${clip.height} ${clip.durationS}s by ${clip.author}`);
  }
  return added;
}
