import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { cleanStarts, findTriggers, planBroll, stockConcepts, verbForms, withBroll } from '../src/broll.js';
import { buildAss } from '../src/captions.js';
import { ProfileSchema } from '../src/config.js';
import { blurPadGraph } from '../src/reframe/blur_pad.js';
import { renderClip } from '../src/render.js';
import type { StockClip } from '../src/stock.js';
import { fetchPixabay, guessSource, importStock, loadStock, pickFile, pickPixabayRendition, tagPixabay } from '../src/stock.js';
import { exec, findBinary } from '../src/tools.js';
import type { Word } from '../src/transcript.js';

const profile = ProfileSchema.parse({ name: 't', detectors: { audio_energy: { weight: 1 } } });
// The 2-3 s retention hook has its own tests; the noun-timed ones run without it.
const cfg = { ...profile.broll, enabled: true, min_gap_s: 8, duration_s: 2.5, max_inserts: 3, skip_start_s: 1.5, hook: { ...profile.broll.hook, enabled: false } };
const withHook = { ...cfg, hook: { enabled: true, start_s: 2, end_s: 3 } };

const stockClip = (id: string, topic: string, tags: string[] = [], durationS = 10): StockClip => ({
  id, topic, file: `${topic}/${id}.mp4`, query: '', source: 'pixabay', sourceUrl: '', author: 'a', authorUrl: '',
  license: 'Pixabay License', licenseUrl: '', width: 1920, height: 1080, durationS, bytes: 1, sha256: 'x', downloadedAt: '', tags,
});
const w = (t: number, text: string): Word => ({ w: text, start: t, end: t + 0.3, p: 0.9 });

describe('findTriggers + stockConcepts', () => {
  it('conjugates Spanish infinitives and adds English forms, minus everyday words', () => {
    const inv = verbForms('invertir');
    for (const f of ['invertir', 'invertimos', 'inverti', 'invertiremos', 'invertiria', 'invertirla', 'invirtiendo'.replace('invirt', 'invert')]) expect(inv).toContain(f);
    expect(verbForms('mudarse')).toEqual(expect.arrayContaining(['mudar', 'mudamos', 'mudarse']));
    expect(verbForms('ganar')).toContain('ganamos');
    expect(verbForms('ganar')).not.toContain('ganas'); // "con ganas"
    expect(verbForms('save')).toEqual(expect.arrayContaining(['saves', 'saved', 'saving']));
    expect(verbForms('win')).toContain('winning');
    expect(verbForms('buy')).toEqual(expect.arrayContaining(['buys', 'buying']));
  });

  it('finds verbs and nouns (multi-word nouns first); pronoun + form reads as a verb', () => {
    const words = [w(1, 'El'), w(1.3, 'sector'), w(1.6, 'inmobiliario'), w(2, 'y'), w(2.3, 'yo'), w(2.6, 'ahorro'), w(3, 'mis'), w(3.3, 'ahorros,'), w(4, 'feliz'), w(4.5, 'Hipoteca.'), w(5, 'compramos'), w(5.5, 'invierto')];
    expect(findTriggers(words, cfg.concepts).map((h) => [h.word, h.concept, h.t, h.kind])).toEqual([
      ['sector inmobiliario', 'real_estate', 1.3, 'noun'],
      ['ahorro', 'savings', 2.6, 'verb'],
      ['ahorros,', 'savings', 3.3, 'noun'],
      ['Hipoteca.', 'mortgage', 4.5, 'noun'],
      ['compramos', 'deal', 5, 'verb'],
      ['invierto', 'investment', 5.5, 'verb'],
    ]);
  });

  it('maps stock tags (and plurals) to concepts', () => {
    expect([...stockConcepts(stockClip('x', 'houses', ['houses', 'keys', 'door']), cfg.concepts)].sort()).toEqual(['house', 'keys']);
    expect([...stockConcepts({ ...stockClip('y', 'money'), query: 'money cash banknotes' }, cfg.concepts)]).toEqual(['money']);
  });
});

describe('planBroll', () => {
  const stock = [
    stockClip('m1', 'money', ['money', 'cash']),
    stockClip('m2', 'money', ['piggy bank', 'savings']),
    stockClip('h1', 'houses', ['house', 'home']),
    stockClip('k1', 'houses', ['keys', 'door']),
  ];
  // Clip 100..130 s of source.
  const words = [
    w(100.5, 'dinero'), // inside the hook: skipped
    w(104, 'feliz'), // adjective: never a trigger
    w(108, 'el'), w(108.3, 'dinero,'), // -> money footage
    w(118, 'la'), w(118.3, 'casa'), // -> house footage (8+ s after the previous start)
    w(120, 'casa'), // too close to the previous cutaway
    w(129.5, 'dinero'), // would run past the clip end
  ];

  it('places cutaways at nouns, respecting hook, spacing and clip end, picking footage tagged with the noun', () => {
    const inserts = planBroll({ id: 'c00100', start: 100, end: 130 }, words, cfg, stock);
    expect(inserts.map((b) => [b.topic, b.start, b.end, b.word, b.concept, b.stockId])).toEqual([
      ['money', 8.15, 10.65, 'dinero,', 'money', 'm1'],
      ['houses', 18.15, 20.65, 'casa', 'house', 'h1'],
    ]);
    expect(inserts[0]!.offsetS).toBeGreaterThanOrEqual(0);
    expect(inserts[0]!.offsetS).toBeLessThanOrEqual(10 - 2.5);
    // Deterministic per clip.
    expect(planBroll({ id: 'c00100', start: 100, end: 130 }, words, cfg, stock)).toEqual(inserts);
  });

  it('uses the most relevant noun spoken during the cutaway, not just the one that opened it', () => {
    // "llaves" is repeated (more relevant) but its own windows would run past the clip end;
    // it is still spoken inside the "dinero" window, so that window shows keys.
    const ws = [w(7, 'dinero'), w(9, 'llaves'), w(10.5, 'llaves')];
    const inserts = planBroll({ id: 'c2', start: 0, end: 12 }, ws, cfg, stock);
    expect(inserts.map((b) => [b.start, b.end, b.word, b.concept, b.stockId])).toEqual([[6.85, 9.35, 'llaves', 'keys', 'k1']]);
  });

  it('falls back to footage of the noun\'s topic, and skips nouns with no fitting stock', () => {
    const inserts = planBroll({ id: 'c3', start: 0, end: 30 }, [w(5, 'hipoteca'), w(15, 'éxito')], cfg, stock);
    expect(inserts).toHaveLength(1);
    expect(inserts[0]).toMatchObject({ word: 'hipoteca', kind: 'noun', concept: 'mortgage', topic: 'houses' });
    expect(['h1', 'k1']).toContain(inserts[0]!.stockId);
  });

  it('caps the number of cutaways and does not repeat a stock clip while others fit', () => {
    const many = Array.from({ length: 10 }, (_, i) => w(103 + i * 9, 'dinero'));
    const inserts = planBroll({ id: 'c1', start: 100, end: 200 }, many, { ...cfg, max_inserts: 2 }, stock);
    expect(inserts.map((b) => b.stockId)).toEqual(['m1', 'm2']);
  });

  it('prefers the noun\'s topic over a clip of another topic that merely carries the tag', () => {
    const noisy = [...stock, stockClip('s1', 'frustration', ['stress', 'success']), stockClip('p1', 'happiness', ['party'])];
    expect(planBroll({ id: 'c4', start: 0, end: 30 }, [w(5, 'éxito')], cfg, noisy).map((b) => b.stockId)).toEqual(['p1']);
    // With no clip of the topic, the tagged one is used.
    expect(planBroll({ id: 'c4', start: 0, end: 30 }, [w(5, 'éxito')], cfg, [...stock, stockClip('s1', 'frustration', ['success'])]).map((b) => b.stockId)).toEqual(['s1']);
  });

  it('puts verbs first, then nouns, for both the moment and the footage', () => {
    const lib = [...stock, stockClip('i1', 'investing', ['investment', 'chart'])];
    // "dinero" and "invertimos" compete for the same moment: the verb wins it.
    const ws = [w(105, 'dinero'), w(106, 'invertimos'), w(120, 'casa')];
    const inserts = planBroll({ id: 'c8', start: 100, end: 130 }, ws, cfg, lib);
    expect(inserts.map((b) => [b.start, b.word, b.kind, b.concept, b.stockId])).toEqual([
      [5.85, 'invertimos', 'verb', 'investment', 'i1'],
      [19.85, 'casa', 'noun', 'house', 'h1'],
    ]);
    // With no verb bonus the better-stocked noun wins the moment instead.
    expect(planBroll({ id: 'c8', start: 100, end: 130 }, ws, { ...cfg, verb_bonus: 0 }, lib)[0]).toMatchObject({ word: 'dinero', kind: 'noun' });
  });

  it('never starts a cutaway on a near-blank stretch of the 9:16 crop', () => {
    // 10 s clip measured every 0.5 s: blank (white) for the first 3 s, content after.
    const detail = [...Array(6).fill(5), ...Array(15).fill(120)];
    const part = { ...stockClip('m1', 'money', ['money']), detail };
    const starts = cleanStarts(part, 1);
    expect(starts[0]).toBe(3);
    expect(starts.every((s) => s >= 3 && s + 1 <= 10 - 0.2)).toBe(true);
    expect(cleanStarts({ ...part, detail: undefined }, 1)[0]).toBe(0); // not analysed yet: any offset
    // A fully blank clip is never used, even if it is the best fit; the planner falls back to others.
    const blank = { ...stockClip('m1', 'money', ['money']), detail: Array(21).fill(10) };
    const ins = planBroll({ id: 'c9', start: 0, end: 30 }, [w(2.2, 'dinero'), w(10, 'dinero')], withHook, [blank, stockClip('m2', 'money', ['piggy bank'])]);
    expect(ins.map((b) => b.stockId)).toEqual(['m2', 'm2']);
    expect(planBroll({ id: 'c9', start: 0, end: 30 }, [w(2.2, 'dinero')], withHook, [blank])).toEqual([]);
    // Offsets always come from the clean list.
    const off = planBroll({ id: 'c9', start: 0, end: 30 }, [w(2.2, 'dinero')], withHook, [part])[0]!.offsetS;
    expect(starts).toContain(off);
  });

  it('does nothing without stock', () => {
    expect(planBroll({ id: 'c1', start: 100, end: 130 }, words, cfg, [])).toEqual([]);
    expect(planBroll({ id: 'c1', start: 100, end: 130 }, words, withHook, [])).toEqual([]);
  });

  it('adds a retention cutaway at 2-3 s on top of max_inserts, showing the noun spoken then', () => {
    const ws = [w(102.4, 'la'), w(102.6, 'hipoteca'), w(108.3, 'dinero'), w(118.3, 'casa')];
    const inserts = planBroll({ id: 'c5', start: 100, end: 130 }, ws, { ...withHook, max_inserts: 2 }, stock);
    expect(inserts.map((b) => [b.start, b.end, b.word, b.concept, b.hook ?? false])).toEqual([
      [2, 3, 'hipoteca', 'mortgage', true],
      [8.15, 10.65, 'dinero', 'money', false],
      [18.15, 20.65, 'casa', 'house', false],
    ]);
    expect(inserts[0]!.topic).toBe('houses');
  });

  it('borrows the hook noun from the first seconds, then from the whole clip, and skips clips with none', () => {
    const early = planBroll({ id: 'c6', start: 0, end: 30 }, [w(0.5, 'dinero'), w(20, 'llaves')], withHook, stock);
    expect(early[0]).toMatchObject({ start: 2, end: 3, word: 'dinero', hook: true });
    const late = planBroll({ id: 'c6', start: 0, end: 30 }, [w(20, 'llaves')], withHook, stock);
    expect(late[0]).toMatchObject({ start: 2, end: 3, word: 'llaves', stockId: 'k1', hook: true });
    // The noun-timed cutaway for "llaves" still happens later, with other footage.
    expect(late[1]).toMatchObject({ start: 19.85, word: 'llaves' });
    expect(late[1]!.hook).toBeUndefined();
    expect(late[1]!.stockId).not.toBe('k1');
    expect(planBroll({ id: 'c6', start: 0, end: 30 }, [w(5, 'feliz')], withHook, stock)).toEqual([]);
    expect(planBroll({ id: 'c6', start: 0, end: 3.5 }, [w(2.2, 'dinero')], withHook, stock)).toEqual([]); // too short for a hook
  });

  it('keeps the next cutaway at least half a gap after the hook', () => {
    const ws = [w(2.2, 'dinero'), w(5, 'casa'), w(7.5, 'llaves')];
    expect(planBroll({ id: 'c7', start: 0, end: 30 }, ws, withHook, stock).map((b) => b.start)).toEqual([2, 7.35]);
  });
});

describe('withBroll + captions', () => {
  it('overlays each cutaway only inside its window, before captions', () => {
    const g = withBroll('[0:v]null[v]', [{ start: 2, end: 4.5, topic: 'money', word: 'x', kind: 'noun', concept: 'money', stockId: 'm', file: 'f', offsetS: 0 }], 2, 1080, 1920);
    expect(g).toContain('[0:v]null[vb0]');
    expect(g).toContain('[2:v]fps=30,scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920');
    expect(g).toContain("[vb0][bs0]overlay=0:0:eof_action=pass:enable='between(t,2,4.5)'[v]");
  });

  it('centres and enlarges captions during cutaways only', () => {
    const words = [w(10, 'Antes'), w(10.5, 'del'), w(11, 'corte.'), w(13, 'Durante'), w(13.4, 'el'), w(13.8, 'corte.')];
    const res = buildAss(
      { words, clipStart: 10, clipEnd: 20, freq: new Map(), totalWords: 100, keywords: [], emphasis: { windows: [[2.5, 5]], scale: 1.4 } },
      profile.captions,
    );
    const lines = res.ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    const before = lines.filter((l) => /^Dialogue: 0,0:00:00\.\d\d/.test(l));
    const during = lines.filter((l) => /^Dialogue: 0,0:00:0[34]\./.test(l));
    expect(before.length).toBeGreaterThan(0);
    expect(during.length).toBeGreaterThan(0);
    expect(before.every((l) => !l.includes('\\an5'))).toBe(true);
    expect(during.every((l) => l.includes(`{\\an5\\fs${Math.round(profile.captions.font_size * 1.4)}\\bord8}`))).toBe(true);
  });
});

describe('guessSource', () => {
  it('reads source and licence from the stock sites\' download file names', () => {
    expect(guessSource('pexels-cottonbro-5849617.mp4')).toMatchObject({ source: 'pexels', externalId: '5849617', sourceUrl: 'https://www.pexels.com/video/5849617/' });
    expect(guessSource('7579560-hd_1080_1920_25fps.mp4')).toMatchObject({ source: 'pexels', externalId: '7579560' });
    expect(guessSource('mixkit-banknotes-falling-on-a-dark-background-18305-hd-ready.mp4')).toMatchObject({ source: 'mixkit', externalId: '18305' });
    expect(guessSource('123456-987654321_medium.mp4')).toMatchObject({ source: 'pixabay', externalId: '123456' });
    expect(guessSource('my clip.mp4')).toMatchObject({ source: 'manual', license: 'unknown: check before posting' });
  });
});

describe.skipIf(!findBinary('ffprobe') || !findBinary('ffmpeg'))('importStock', () => {
  it('registers files dropped into stock/<topic>/ once, with probed size and duration', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-stock-'));
    fs.mkdirSync(path.join(dir, 'money'), { recursive: true });
    const f = path.join(dir, 'money', 'pexels-someone-5849617.mp4');
    expect((await exec(findBinary('ffmpeg')!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=green:s=720x1280:r=25:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', f])).code).toBe(0);
    fs.writeFileSync(path.join(dir, 'money', 'notes.txt'), 'ignored');
    const added = await importStock({ ffprobe: findBinary('ffprobe')!, dir });
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ id: 'pexels-5849617', topic: 'money', file: 'money/pexels-someone-5849617.mp4', width: 720, height: 1280, durationS: 3, source: 'pexels' });
    expect(await importStock({ ffprobe: findBinary('ffprobe')!, dir })).toEqual([]); // already known
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'library.json'), 'utf8'))).toHaveLength(1);
  });
});

describe('pickPixabayRendition', () => {
  const r = (w: number, h: number, url = `${w}x${h}`) => ({ url, width: w, height: h, size: 1 });
  it('takes the smallest rendition with a short side >= 1080, skipping missing ones', () => {
    expect(pickPixabayRendition({ large: r(3840, 2160), medium: r(1920, 1080), small: r(1280, 720), tiny: r(960, 540) })!.url).toBe('1920x1080');
    expect(pickPixabayRendition({ large: r(0, 0, ''), medium: r(1280, 720), small: r(960, 540), tiny: r(640, 360) })!.url).toBe('1280x720');
    expect(pickPixabayRendition({ large: r(0, 0, ''), medium: r(0, 0, ''), small: r(0, 0, ''), tiny: r(0, 0, '') })).toBeNull();
  });
});

describe.skipIf(!findBinary('ffprobe') || !findBinary('ffmpeg'))('fetchPixabay (mocked API)', () => {
  it('downloads matching hits once, caches the search for 24 h, records licence and author', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-pixabay-'));
    const sample = path.join(dir, 'sample.mp4');
    expect((await exec(findBinary('ffmpeg')!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x180:r=25:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', sample])).code).toBe(0);
    const bytes = fs.readFileSync(sample);
    const rend = (w: number, h: number, url: string) => ({ url, width: w, height: h, size: 1, thumbnail: '' });
    const hit = (id: number, duration: number) => ({
      id, pageURL: `https://pixabay.com/videos/x-${id}/`, type: 'film', tags: 'money, Cash,  euro', duration, user: 'Author Name', user_id: 42,
      videos: { large: rend(3840, 2160, `https://cdn/${id}-large.mp4`), medium: rend(1920, 1080, `https://cdn/${id}-medium.mp4`), small: rend(1280, 720, ''), tiny: rend(960, 540, '') },
    });
    const calls: string[] = [];
    const fetchImpl = async (u: string) => {
      calls.push(u);
      if (u.startsWith('https://pixabay.com/api/videos/')) {
        return { ok: true, status: 200, statusText: 'OK', json: async () => ({ total: 3, totalHits: 3, hits: [hit(1, 2), hit(2, 12), hit(3, 8)] }), arrayBuffer: async () => new ArrayBuffer(0) };
      }
      return { ok: true, status: 200, statusText: 'OK', json: async () => ({}), arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) as ArrayBuffer };
    };
    const args = { apiKey: 'test-key', topic: 'money', query: 'money cash', count: 5, ffprobe: findBinary('ffprobe')!, dir, fetchImpl };
    const added = await fetchPixabay(args);
    // hit 1 is too short (2 s); 2 and 3 are taken, using the 1080p rendition.
    expect(added.map((c) => c.id)).toEqual(['pixabay-2', 'pixabay-3']);
    expect(added[0]).toMatchObject({ topic: 'money', source: 'pixabay', author: 'Author Name', authorUrl: 'https://pixabay.com/users/Author%20Name-42/', width: 1920, height: 1080, durationS: 4 });
    expect(added[0]!.license).toContain('Pixabay Content License');
    expect(added[0]!.tags).toEqual(['money', 'cash', 'euro']);
    expect(calls.filter((u) => u.includes('-medium.mp4'))).toHaveLength(2);
    // Search cache: a second run within 24 h makes no API call, and nothing new is downloaded.
    calls.length = 0;
    expect(await fetchPixabay(args)).toEqual([]);
    expect(calls).toEqual([]);
    // The cache never stores the key.
    const cached = fs.readdirSync(path.join(dir, '.cache')).map((f) => fs.readFileSync(path.join(dir, '.cache', f), 'utf8')).join('');
    expect(cached).not.toContain('test-key');
  });
});

describe('tagPixabay (mocked API)', () => {
  it('fills missing tags by id lookup, once, without storing the key', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-tag-'));
    fs.mkdirSync(path.join(dir, 'houses'), { recursive: true });
    for (const id of ['pixabay-7', 'pixabay-8', 'manual-1']) fs.writeFileSync(path.join(dir, 'houses', `${id}.mp4`), 'x');
    const lib = [
      { ...stockClip('pixabay-7', 'houses'), tags: undefined },
      stockClip('pixabay-8', 'houses', ['already']),
      { ...stockClip('manual-1', 'houses'), source: 'manual' as const, tags: undefined },
    ];
    fs.writeFileSync(path.join(dir, 'library.json'), JSON.stringify(lib));
    const calls: string[] = [];
    const fetchImpl = async (u: string) => {
      calls.push(u);
      const id = Number(new URL(u).searchParams.get('id'));
      return { ok: true, status: 200, statusText: 'OK', json: async () => ({ hits: [{ id, tags: 'house, Keys, door' }] }), arrayBuffer: async () => new ArrayBuffer(0) };
    };
    const updated = await tagPixabay({ apiKey: 'test-key', dir, fetchImpl });
    expect(updated.map((c) => c.id)).toEqual(['pixabay-7']);
    expect(calls).toHaveLength(1);
    expect(loadStock(dir).map((c) => c.tags)).toEqual([['house', 'keys', 'door'], ['already'], undefined]);
    expect(await tagPixabay({ apiKey: 'test-key', dir, fetchImpl })).toEqual([]); // nothing left to tag
    const cached = fs.readdirSync(path.join(dir, '.cache')).map((f) => fs.readFileSync(path.join(dir, '.cache', f), 'utf8')).join('');
    expect(cached).not.toContain('test-key');
  });
});

describe('pickFile', () => {
  it('prefers the smallest file that is at least 1280 px tall', () => {
    const f = (width: number, height: number) => ({ link: `${width}x${height}`, width, height, quality: 'hd', file_type: 'video/mp4' });
    expect(pickFile([f(720, 1280), f(1080, 1920), f(2160, 3840), f(540, 960)])!.link).toBe('720x1280');
    expect(pickFile([f(540, 960), f(360, 640)])!.link).toBe('540x960');
    expect(pickFile([{ link: 'x', width: null, height: null, quality: null, file_type: 'video/mp4' }])).toBeNull();
  });
});

const ffmpeg = findBinary('ffmpeg');

describe.skipIf(!ffmpeg)('B-roll render', () => {
  it('shows the stock clip full-frame inside its window and the podcast outside', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-broll-'));
    const src = path.join(dir, 'src.mp4');
    const stock = path.join(dir, 'red.mp4');
    const bed = path.join(dir, 'bed.wav');
    expect((await exec(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:s=640x360:r=25:d=6', '-f', 'lavfi', '-i', 'sine=f=440:d=6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src])).code).toBe(0);
    expect((await exec(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=720x1280:r=30:d=5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', stock])).code).toBe(0);
    expect((await exec(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'sine=f=300:d=20', bed])).code).toBe(0);
    const out = path.join(dir, 'clip.mp4');
    await renderClip(
      ffmpeg!, src, { id: 'c1', start: 0, end: 5 },
      { kind: 'filter', strategy: 'blur_pad', filtergraph: blurPadGraph({ srcW: 640, srcH: 360 }) },
      out, undefined, undefined,
      {
        voiceChannels: 1,
        music: { file: bed, title: 'bed', offsetS: 0, gainDb: -20, fadeS: 0.5, channels: 1 }, // stock input index must shift past the music
        broll: [{ start: 2, end: 4, topic: 'money', word: 'dinero', kind: 'noun', concept: 'money', stockId: 'red', file: stock, offsetS: 0.5 }],
      },
    );
    const rgb = async (t: number): Promise<[number, number, number]> => {
      const raw = path.join(dir, `f${t}.rgb`);
      await exec(ffmpeg!, ['-v', 'error', '-y', '-ss', String(t), '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw]);
      const buf = fs.readFileSync(raw);
      const i = (960 * 1080 + 540) * 3;
      return [buf[i]!, buf[i + 1]!, buf[i + 2]!];
    };
    const [r1, g1, b1] = await rgb(1);
    expect(Math.abs(r1 - g1)).toBeLessThan(30); // gray podcast
    expect(Math.abs(g1 - b1)).toBeLessThan(30);
    const [r3, g3] = await rgb(3);
    expect(r3).toBeGreaterThan(180); // red cutaway
    expect(g3).toBeLessThan(80);
    const [r45, g45] = await rgb(4.5);
    expect(Math.abs(r45 - g45)).toBeLessThan(30); // back to the podcast
    fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);
});
