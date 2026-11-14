import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { STOCK_DIR } from './stock.js';
import { normalizeWord } from './transcript.js';

/**
 * Stock photos for the split layout's bottom half: searched per clip with the same words as the
 * stock footage search (places, economy, B-roll concepts), kept in stock/images/library.json with
 * their licence record and the words they were found for.
 */
export interface StockImage {
  id: string;
  file: string;
  /** Spoken words (normalized) this image was searched for. */
  terms: string[];
  query: string;
  tags: string[];
  source: 'pixabay' | 'pexels';
  sourceUrl: string;
  author: string;
  license: string;
  width: number;
  height: number;
  sha256: string;
  downloadedAt: string;
}

export const IMAGES_DIR = path.join(STOCK_DIR, 'images');

export function loadImages(dir = IMAGES_DIR): StockImage[] {
  const f = path.join(dir, 'library.json');
  if (!fs.existsSync(f)) return [];
  return (JSON.parse(fs.readFileSync(f, 'utf8')) as StockImage[]).filter((i) => fs.existsSync(path.join(dir, i.file)));
}

function saveImages(list: StockImage[], dir = IMAGES_DIR): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify(list, null, 2));
}

type FetchLike = (url: string, init?: { headers?: Record<string, string> }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; arrayBuffer(): Promise<ArrayBuffer> }>;

interface Found {
  id: string;
  url: string;
  pageUrl: string;
  author: string;
  tags: string[];
  width: number;
  height: number;
  license: string;
}

async function pixabayImages(key: string, query: string, lang: string, get: FetchLike): Promise<Found[]> {
  const u = new URL('https://pixabay.com/api/');
  u.search = new URLSearchParams({ key, q: query.slice(0, 100), lang, image_type: 'photo', orientation: 'horizontal', safesearch: 'true', per_page: '20' }).toString();
  const res = await get(u.toString());
  if (res.status === 429) throw new Error('Pixabay rate limit reached; try again in a minute');
  if (!res.ok) throw new Error(`Pixabay image search failed (${res.status})`);
  const hits = ((await res.json()) as { hits?: Array<{ id: number; pageURL: string; tags: string; largeImageURL: string; imageWidth: number; imageHeight: number; user: string }> }).hits ?? [];
  return hits.map((h) => ({
    id: `pixabay-img-${h.id}`,
    url: h.largeImageURL,
    pageUrl: h.pageURL,
    author: h.user,
    tags: h.tags.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean),
    width: h.imageWidth,
    height: h.imageHeight,
    license: 'Pixabay Content License (free, no attribution required)',
  }));
}

async function pexelsImages(key: string, query: string, get: FetchLike): Promise<Found[]> {
  const u = new URL('https://api.pexels.com/v1/search');
  u.search = new URLSearchParams({ query, orientation: 'landscape', per_page: '20' }).toString();
  const res = await get(u.toString(), { headers: { Authorization: key } });
  if (!res.ok) throw new Error(`Pexels image search failed (${res.status})`);
  const photos = ((await res.json()) as { photos?: Array<{ id: number; url: string; photographer: string; alt: string; width: number; height: number; src: { large2x: string } }> }).photos ?? [];
  return photos.map((p) => ({
    id: `pexels-img-${p.id}`,
    url: p.src.large2x,
    pageUrl: p.url,
    author: p.photographer,
    tags: (p.alt ?? '').toLowerCase().split(/[\s,]+/).filter(Boolean),
    width: p.width,
    height: p.height,
    license: 'Pexels License (free, no attribution required)',
  }));
}

export interface ImageSearchResult {
  word: string;
  added: string[];
  error?: string;
}

/**
 * Search photos for each term (Pixabay first, it searches Spanish too; Pexels for English terms when
 * Pixabay finds nothing) and download up to `perTerm` new ones. An image already in the library
 * just gains the word.
 */
export async function searchImages(opts: {
  terms: Array<{ word: string; query: string; lang: 'es' | 'en' }>;
  pixabayKey?: string;
  pexelsKey?: string;
  perTerm?: number;
  dir?: string;
  fetchImpl?: FetchLike;
  onProgress?: (f: number) => void;
}): Promise<ImageSearchResult[]> {
  if (!opts.pixabayKey && !opts.pexelsKey) throw new Error('add PIXABAY_API_KEY or PEXELS_API_KEY to .env to search images');
  const dir = opts.dir ?? IMAGES_DIR;
  const get: FetchLike = opts.fetchImpl ?? ((u, init) => fetch(u, init));
  const perTerm = opts.perTerm ?? 6;
  const out: ImageSearchResult[] = [];
  for (const [i, t] of opts.terms.entries()) {
    const word = normalizeWord(t.word);
    const res: ImageSearchResult = { word, added: [] };
    try {
      let found = opts.pixabayKey ? await pixabayImages(opts.pixabayKey, t.query, t.lang, get) : [];
      if (!found.length && opts.pexelsKey && t.lang === 'en') found = await pexelsImages(opts.pexelsKey, t.query, get);
      const library = loadImages(dir);
      for (const f of found) {
        if (res.added.length >= perTerm) break;
        const have = library.find((x) => x.id === f.id);
        if (have) {
          if (!have.terms.includes(word)) have.terms.push(word);
          res.added.push(have.id);
          continue;
        }
        const dl = await get(f.url);
        if (!dl.ok) continue;
        const buf = Buffer.from(await dl.arrayBuffer());
        const file = `${f.id}.jpg`;
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, file), buf);
        library.push({
          id: f.id,
          file,
          terms: [word],
          query: t.query,
          tags: f.tags,
          source: f.id.startsWith('pexels') ? 'pexels' : 'pixabay',
          sourceUrl: f.pageUrl,
          author: f.author,
          license: f.license,
          width: f.width,
          height: f.height,
          sha256: crypto.createHash('sha256').update(buf).digest('hex'),
          downloadedAt: new Date().toISOString(),
        });
        res.added.push(f.id);
      }
      saveImages(library, dir);
    } catch (err) {
      res.error = (err as Error).message;
    }
    out.push(res);
    opts.onProgress?.((i + 1) / opts.terms.length);
  }
  return out;
}

/**
 * The image for a clip's split layout: the one picked for it, else the first library image found
 * for one of its words (best word first), else none (the video, blurred). Deterministic per clip.
 */
export function imageForClip(picked: string | undefined, words: string[], library: StockImage[] = loadImages(), dir = IMAGES_DIR): string | null {
  const byId = picked ? library.find((i) => i.id === picked) : undefined;
  if (byId) return path.join(dir, byId.file);
  for (const w of words) {
    const hit = library.find((i) => i.terms.includes(w));
    if (hit) return path.join(dir, hit.file);
  }
  return null;
}
