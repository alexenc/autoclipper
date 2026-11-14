import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildAss } from '../src/captions.js';
import { ProfileSchema } from '../src/config.js';
import { SPLIT, splitBannerBox, splitBannerLines, splitCrop, splitEvents, splitGraph } from '../src/layout.js';
import { renderClip } from '../src/render.js';
import { imageForClip, searchImages, type StockImage } from '../src/stock_images.js';
import { looksLikeText } from '../src/textdetect.js';
import { exec, findBinary } from '../src/tools.js';

const text = { banner: 'Así es una operación de cirugía estética de 15.000 dólares desde dentro', brandName: 'Eric Ponce', brandIcon: 'youtube' as const, highlight: '#FFD400' };

describe('split layout', () => {
  it('crops the video to the top half around the face', () => {
    expect(splitCrop(1920, 1080, 0.5)).toEqual({ w: 1216, h: 1080, x: 352, y: 0 });
    expect(splitCrop(1920, 1080, 0.9).x).toBe(1920 - 1216); // clamped at the edge
    expect(splitCrop(1920, 1080, 0.05).x).toBe(0);
  });

  it('puts the image below through movie= (input numbering unchanged), or the blurred video', () => {
    const g = splitGraph(1920, 1080, 30, 0.5, 'C:\\clips\\stock\\images\\a b.jpg');
    expect(g).toContain("movie='C\\:/clips/stock/images/a b.jpg'");
    expect(g).toContain(`overlay=0:${SPLIT.seam}:eof_action=repeat`);
    expect(g).not.toContain('[1:');
    expect(splitGraph(1920, 1080, 30, 0.5, null)).toContain('boxblur');
  });

  it('wraps the banner into a white box centred on the seam, key words in red, brand outlined below', () => {
    const lines = splitBannerLines(text.banner);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    expect(lines.flat().filter((w) => w.hi).map((w) => w.text)).toEqual(['15.000', 'dólares']);
    const box = splitBannerBox(text.banner)!;
    expect(box.y + box.h / 2).toBeCloseTo(SPLIT.seam, -1);
    const ev = splitEvents(text, 20);
    expect(ev[0]).toContain('\\c&HFFFFFF&'); // white box
    expect(ev[1]).toContain('{\\c&H002E10E8&}15.000'); // red key words (#E8102E)
    const name = ev.find((e) => e.endsWith('Eric Ponce'))!;
    expect(name).toContain('\\bord4\\shad3');
    expect(Number(/\\pos\(\d+,(\d+)\)/.exec(name)![1])).toBeGreaterThan(box.y + box.h);
    expect(splitBannerBox('')).toBeNull();
  });

  it('captions sit inside the video, above the band where burned-in text sits', () => {
    const cfg = ProfileSchema.parse({ name: 't', detectors: { audio_energy: { weight: 1 } } }).captions;
    const words = 'desde dentro'.split(' ').map((w, i) => ({ w, start: i * 0.4, end: i * 0.4 + 0.3, p: 1 }));
    const { ass } = buildAss({ words, clipStart: 0, clipEnd: 2, freq: new Map(), totalWords: 2, keywords: [], card: { box: SPLIT.video, text, split: true } }, cfg);
    const box = splitBannerBox(text.banner)!;
    const marginV = Number(/Style: Default,(?:[^,]*,){20}(\d+),/.exec(ass)![1]);
    expect(1920 - marginV).toBe(Math.min(box.y - 18, SPLIT.captionBottom)); // above the lower-third band
  });
});

describe('burned-in text check', () => {
  it('needs two real words read with confidence', () => {
    expect(looksLikeText({ text: 'Total intervenciones: 3.000€', confidence: 78 })).toBe(true);
    expect(looksLikeText({ text: 'Total intervenciones', confidence: 30 })).toBe(false);
    expect(looksLikeText({ text: '~ |; .. 11', confidence: 90 })).toBe(false);
  });
});

describe('stock images', () => {
  const lib = (dir: string): StockImage[] => [
    { id: 'pixabay-img-1', file: 'pixabay-img-1.jpg', terms: ['quirofano'], query: 'quirófano', tags: [], source: 'pixabay', sourceUrl: '', author: 'a', license: 'x', width: 1, height: 1, sha256: '', downloadedAt: '' },
    { id: 'pixabay-img-2', file: 'pixabay-img-2.jpg', terms: ['dinero'], query: 'dinero', tags: [], source: 'pixabay', sourceUrl: '', author: 'a', license: 'x', width: 1, height: 1, sha256: '', downloadedAt: '' },
  ].map((i) => (fs.writeFileSync(path.join(dir, i.file), 'x'), i)) as StockImage[];

  it('uses the picked image, else the first one found for the clip\'s words', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-img-'));
    const l = lib(dir);
    expect(imageForClip('pixabay-img-2', ['quirofano'], l, dir)).toBe(path.join(dir, 'pixabay-img-2.jpg'));
    expect(imageForClip(undefined, ['bisturi', 'quirofano'], l, dir)).toBe(path.join(dir, 'pixabay-img-1.jpg'));
    expect(imageForClip(undefined, ['nada'], l, dir)).toBeNull();
  });

  it('searches Pixabay photos, downloads new ones and tags known ones with the word', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-imgsearch-'));
    const urls: string[] = [];
    const fetchImpl = async (u: string) => {
      urls.push(u);
      if (u.startsWith('https://pixabay.com/api/')) {
        return { ok: true, status: 200, json: async () => ({ hits: [1, 2].map((id) => ({ id, pageURL: `p${id}`, tags: 'surgery, doctor', largeImageURL: `https://img/${id}.jpg`, imageWidth: 1280, imageHeight: 853, user: 'u' })) }), arrayBuffer: async () => new ArrayBuffer(0) };
      }
      return { ok: true, status: 200, json: async () => ({}), arrayBuffer: async () => new TextEncoder().encode('jpg').buffer };
    };
    const r = await searchImages({ terms: [{ word: 'Quirófano', query: 'quirófano', lang: 'es' }], pixabayKey: 'k', dir, fetchImpl });
    expect(r).toEqual([{ word: 'quirofano', added: ['pixabay-img-1', 'pixabay-img-2'] }]);
    expect(urls[0]).toContain('image_type=photo');
    expect(urls[0]).toContain('lang=es');
    const again = await searchImages({ terms: [{ word: 'cirugía', query: 'cirugía', lang: 'es' }], pixabayKey: 'k', dir, fetchImpl });
    expect(again[0]!.added).toEqual(['pixabay-img-1', 'pixabay-img-2']);
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'library.json'), 'utf8')) as StockImage[];
    expect(saved[0]!.terms).toEqual(['quirofano', 'cirugia']);
    expect(urls.filter((u) => u.startsWith('https://img/'))).toHaveLength(2); // downloaded once
    await expect(searchImages({ terms: [{ word: 'x', query: 'x', lang: 'es' }], dir, fetchImpl })).rejects.toThrow(/PIXABAY_API_KEY/);
  });
});

const ffmpeg = findBinary('ffmpeg');

describe.skipIf(!ffmpeg)('split render', () => {
  it('renders the video on top and the image below (a Windows path with spaces and a colon)', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper split '));
    const src = path.join(dir, 'src.mp4');
    expect((await exec(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x3060C0:s=640x360:r=25:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src])).code).toBe(0);
    const img = path.join(dir, 'red image.png');
    expect((await exec(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xD02020:s=800x600', '-frames:v', '1', img])).code).toBe(0);
    const out = path.join(dir, 'out.mp4');
    await renderClip(ffmpeg!, src, { id: 'c1', start: 0, end: 2 }, { kind: 'filter', strategy: 'split', filtergraph: splitGraph(640, 360, 30, 0.5, img), card: SPLIT.video, split: { reason: 't', cx: 0.5, image: img } }, out);
    const raw = path.join(dir, 'f.rgb');
    expect((await exec(ffmpeg!, ['-v', 'error', '-y', '-ss', '1.5', '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw])).code).toBe(0);
    const px = fs.readFileSync(raw);
    const at = (x: number, y: number) => [...px.subarray((y * 1080 + x) * 3, (y * 1080 + x) * 3 + 3)];
    const top = at(540, 400);
    const bottom = at(540, 1500);
    expect(top[2]!).toBeGreaterThan(top[0]!); // blue video above
    expect(bottom[0]!).toBeGreaterThan(150); // red image below, still there at 1.5 s
    expect(bottom[2]!).toBeLessThan(90);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);
});

describe('automatic bottom image', () => {
  it('searches with the key words of the video title when the clip has no place or topic words', async () => {
    const { titleQuery } = await import('../src/pipeline.js');
    expect(titleQuery('24 Horas con un Cirujano Plástico (Me quiere operar!)')).toBe('cirujano plastico');
    expect(titleQuery('Así Funciona un Concesionario de Coches de Lujo (Es rentable)')).toBe('concesionario coches');
    expect(titleQuery('EL_FUTURO [T4t7o2hKwO4]')).toBe('futuro');
  });
});

describe('split + face tracking', () => {
  it('follows the speaker in the top half: a crop at the top half\'s aspect with a moving left edge', async () => {
    const { buildCropPath, DEFAULT_FACE_TRACK, linearExpr } = await import('../src/reframe/face_track.js');
    const turns = [
      { start: 0, end: 4, track: 0, cx: 0.15, shotStart: true },
      { start: 4, end: 9, track: 1, cx: 0.85, shotStart: false },
    ];
    const { path: p } = buildCropPath(turns, 1920, 1080, 9, DEFAULT_FACE_TRACK, SPLIT.video.w / SPLIT.video.h);
    expect(p.cropWidth).toBe(splitCrop(1920, 1080, 0.5).w); // same crop size as the fixed split
    expect(p.keyframes[0]![1]).toBe(p.cropWidth / 2); // left speaker, clamped at the edge
    expect(p.keyframes[p.keyframes.length - 1]![1]).toBe(1920 - p.cropWidth / 2); // then the right one
    const x = linearExpr(p.keyframes.map(([t, cx]) => [t, cx - p.cropWidth / 2]));
    const g = splitGraph(1920, 1080, 30, 0.5, null, x);
    expect(g).toContain(`crop=${p.cropWidth}:1080:x='${x}':y=0`);
    expect(splitGraph(1920, 1080, 30, 0.5, null)).toContain('crop=1216:1080:352:0');
  });
});
