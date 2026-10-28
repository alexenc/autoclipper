import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { planBroll } from '../src/broll.js';
import { ProfileSchema } from '../src/config.js';
import { loadLibrary, loadStock, saveLibrary, type StockClip } from '../src/stock.js';
import { reviewStock, suggestTerms } from '../src/stock_search.js';
import type { Word } from '../src/transcript.js';

const profile = ProfileSchema.parse({ name: 't', detectors: { audio_energy: { weight: 1 } } });
const cfg = { ...profile.broll, enabled: true, min_gap_s: 4, duration_s: 2, max_inserts: 3, skip_start_s: 1, hook: { ...profile.broll.hook, enabled: false } };
const w = (t: number, text: string): Word => ({ w: text, start: t, end: t + 0.3, p: 0.9 });
const clip = (id: string, topic: string, extra: Partial<StockClip> = {}): StockClip => ({
  id, topic, file: `${topic}/${id}.mp4`, query: '', source: 'pixabay', sourceUrl: '', author: 'a', authorUrl: '',
  license: 'Pixabay License', licenseUrl: '', width: 1920, height: 1080, durationS: 10, bytes: 1, sha256: 'x', downloadedAt: '', ...extra,
});

describe('suggestTerms', () => {
  const words = 'en Paraguay la hipoteca te da un interés del 15% y en Valencia compramos una casa en Paraguay'.split(' ').map((t, i) => w(i, t));
  const interests = [{ topic: 'places', weight: 9 }, { topic: 'economy', weight: 8 }, { topic: 'facts', weight: 6 }];

  it('suggests places first (Spanish search), then topic words, then B-roll concepts in English', () => {
    const terms = suggestTerms(words, interests, cfg, []);
    expect(terms[0]).toMatchObject({ word: 'paraguay', query: 'asuncion paraguay', lang: 'en', from: 'places', count: 2 });
    expect(terms.map((t) => t.word)).toEqual(expect.arrayContaining(['valencia', 'hipoteca', 'interes']));
    expect(terms.find((t) => t.from === 'broll')).toMatchObject({ lang: 'en' });
    expect(terms.some((t) => t.word === '15%')).toBe(false); // numbers aren't footage
  });

  it('counts footage already approved for a word', () => {
    const lib = [clip('a', 'search', { terms: ['paraguay'] }), clip('b', 'search', { terms: ['paraguay'], pending: true })];
    expect(suggestTerms(words, interests, cfg, lib).find((t) => t.word === 'paraguay')!.have).toBe(1);
  });
});

describe('searched stock in the library', () => {
  it('pending clips stay out of B-roll until approved; rejected ones are deleted and blocked', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-stocksearch-'));
    const make = (c: StockClip) => {
      fs.mkdirSync(path.join(dir, path.dirname(c.file)), { recursive: true });
      fs.writeFileSync(path.join(dir, c.file), 'x');
      return c;
    };
    saveLibrary([make(clip('p1', 'search', { pending: true, terms: ['paraguay'] })), make(clip('p2', 'search', { pending: true, terms: ['paraguay'] })), make(clip('m1', 'money'))], dir);
    expect(loadStock(dir).map((c) => c.id)).toEqual(['m1']);
    expect(loadLibrary(dir)).toHaveLength(3);

    expect(reviewStock(['p1'], 'approve', dir).map((c) => c.id)).toEqual(['p1']);
    expect(loadStock(dir).map((c) => c.id)).toEqual(['p1', 'm1']);
    expect(reviewStock(['p2'], 'reject', dir).map((c) => c.id)).toEqual(['p2']);
    expect(fs.existsSync(path.join(dir, 'search/p2.mp4'))).toBe(false);
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'blocked.json'), 'utf8')).map((b: { id: string }) => b.id)).toEqual(['p2']);
  });

  it('a searched word cuts away to its own footage, ahead of generic concepts', () => {
    const words = ['vivo', 'en', 'Paraguay', 'y', 'compré', 'una', 'casa', 'con', 'mi', 'hipoteca', 'en', 'Paraguay', 'vale'].map((t, i) => w(i * 0.8, t));
    const stock = [clip('house1', 'houses', { tags: ['house'] }), clip('py1', 'search', { terms: ['paraguay'], tags: ['paraguay'] })];
    const inserts = planBroll({ id: 'c1', start: 0, end: 12 }, words, cfg, stock);
    const py = inserts.filter((b) => b.stockId === 'py1');
    expect(py.length).toBeGreaterThan(0);
    expect(py[0]).toMatchObject({ word: 'Paraguay', concept: '=paraguay' });
    // Other words never get the Paraguay footage.
    expect(inserts.filter((b) => b.concept !== '=paraguay').every((b) => b.stockId !== 'py1')).toBe(true);
    // Without searched footage nothing triggers on "Paraguay".
    expect(planBroll({ id: 'c1', start: 0, end: 12 }, words, cfg, [stock[0]!]).some((b) => b.word === 'Paraguay')).toBe(false);
  });
});
