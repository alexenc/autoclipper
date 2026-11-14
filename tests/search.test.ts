import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { scanVideos } from '../src/catalog.js';
import { resolveConfig } from '../src/config.js';
import { writeClipsDoc } from '../src/pipeline.js';
import { startReviewServer } from '../src/review/server.js';
import { makeSyntheticVideo } from '../src/synth.js';
import { findBinary } from '../src/tools.js';
import { cachedVectors, normalize, UnigramTokenizer, type Embedder } from '../src/embed.js';
import { ROOT } from '../src/paths.js';
import { buildSearchIndex, clipRangeAt, detectQuestion, meaningTerms, searchIndex, SearchService, stem, type SearchHit } from '../src/search.js';
import type { Transcript, Word } from '../src/transcript.js';

/** A transcript from sentences, one word per 0.4 s, 1 s pause between sentences. */
function transcript(sentences: string[]): Transcript {
  let t = 0;
  const words: Word[] = [];
  for (const s of sentences) {
    for (const w of s.split(' ')) {
      words.push({ w, start: t, end: t + 0.3, p: 1 });
      t += 0.4;
    }
    t += 1;
  }
  return { language: 'es', model: 'test', durationS: t + 5, segments: [{ start: 0, end: t, text: sentences.join(' '), words }] };
}

const T = transcript([
  'Bienvenido al podcast.',
  '¿Cómo empezaste a invertir en vivienda?',
  'Empecé con 20.000 euros que había ahorrado trabajando.',
  'La tokenización permite comprar una parte de un inmueble.',
  'Esto es así, ¿no?',
  'Cuéntanos qué consejo le darías a alguien que empieza desde cero',
  'Mi consejo es que no inviertas dinero que necesitas.',
  'Hoy hace sol en Madrid.',
]);
const marked = (h: SearchHit) => h.hits.map((i) => h.words[i]);

describe('search index', () => {
  const index = buildSearchIndex(T);

  it('splits sentences and tags questions, prompts and tags', () => {
    expect(index.sentences).toHaveLength(8);
    const kinds = index.sentences.map((s) => s.question?.kind ?? null);
    expect(kinds).toEqual([null, 'question', null, null, 'tag', 'prompt', null, null]);
    expect(index.sentences[1]!.question!.score).toBeGreaterThan(0.9);
    expect(index.sentences[2]!.numbers.map((i) => index.words[i]!.w)).toEqual(['20.000', 'euros']);
  });

  it('detects questions without "¿" and English ones, ignores "porque"', () => {
    const t = transcript(['Y eso cuánto cuesta?', 'what do you think about it', 'porque no tenía dinero', 'Le digo, ¿por cuánto vendes ese inmueble hoy?']);
    const ix = buildSearchIndex(t);
    expect(ix.sentences.map((s) => s.question?.kind ?? null)).toEqual(['question', 'question', null, 'question']);
    // The asking part starts at "¿".
    const q = ix.sentences[3]!.question!;
    expect(ix.words[q.from]!.w).toBe('¿por');
    expect(detectQuestion(ix.words, 0, 0)).toBeNull();
  });

  it('words mode: exact words and phrases, accents ignored, highlighted, in time order', () => {
    const r = searchIndex(index, { q: 'tokenizacion', mode: 'words', filter: null });
    expect(r.total).toBe(1);
    expect(marked(r.results[0]!)).toEqual(['tokenización']);
    expect(searchIndex(index, { q: '"desde cero"', mode: 'words', filter: null }).results.map(marked)).toEqual([['desde', 'cero']]);
    expect(searchIndex(index, { q: '20.000', mode: 'words', filter: null }).total).toBe(1);
    const pre = searchIndex(index, { q: 'invier*', mode: 'words', filter: null });
    expect(pre.results.map(marked)).toEqual([['inviertas']]);
    // Every term must be in the sentence.
    expect(searchIndex(index, { q: 'consejo madrid', mode: 'words', filter: null }).total).toBe(0);
    const two = searchIndex(index, { q: 'consejo', mode: 'words', filter: null });
    expect(two.results.map((h) => h.start)).toEqual([...two.results.map((h) => h.start)].sort((a, b) => a - b));
  });

  it('meaning mode without a model: related words and stems', () => {
    expect(stem('consejos')).toBe(stem('consejo'));
    expect(stem('empezamos')).toBe(stem('empezar'));
    expect(meaningTerms('cuando habla de dinero').map((t) => t.seq.join(' '))).toContain(stem('euros'));
    const money = searchIndex(index, { q: 'cuando habla de dinero', mode: 'meaning', filter: null });
    expect(money.results.length).toBeGreaterThan(0);
    const texts = money.results.map((h) => h.words.join(' '));
    expect(texts.some((t) => t.includes('20.000 euros'))).toBe(true);
    expect(texts.some((t) => t.includes('Madrid'))).toBe(false);
    const advice = searchIndex(index, { q: 'consejos para empezar', mode: 'meaning', filter: null });
    expect(advice.results[0]!.words.join(' ')).toMatch(/consejo/);
    // Same hits in video order on request.
    const timed = searchIndex(index, { q: 'cuando habla de dinero', mode: 'meaning', filter: null, sort: 'time' });
    expect(timed.results.map((h) => h.at)).toEqual(money.results.map((h) => h.at).sort((a, b) => a - b));
  });

  it('question filter: lists real questions in order, tags left out, query narrows', () => {
    const all = searchIndex(index, { q: '', mode: 'meaning', filter: 'questions' });
    expect(all.results.map((h) => h.question)).toEqual(['question', 'prompt']);
    expect(all.results[0]!.at).toBeCloseTo(index.words[index.sentences[1]!.w0]!.start - 0.3, 2);
    const consejo = searchIndex(index, { q: 'consejo', mode: 'meaning', filter: 'questions' });
    expect(consejo.results).toHaveLength(1);
    expect(consejo.results[0]!.question).toBe('prompt');
    expect(searchIndex(index, { q: '', mode: 'words', filter: 'numbers' }).total).toBe(1);
  });

  it('semantic vectors re-rank passages', () => {
    // A fake embedding: vector = which sentence. The query points at the Madrid sentence only.
    const dims = index.passages.length;
    const passages = index.passages.map((_, i) => normalize(Float32Array.from({ length: dims }, (_, j) => (i === j ? 1 : 0.05))));
    const madrid = index.passages.findIndex((p) => p.text.includes('Madrid'));
    const r = searchIndex(index, { q: 'el tiempo que hace', mode: 'meaning', filter: null }, { query: passages[madrid]!, passages });
    expect(r.results[0]!.words.join(' ')).toContain('Madrid');
    expect(r.results[0]!.score).toBeGreaterThan(0.6);
  });

  it('a clip from a result opens on that sentence and ends on a sentence', () => {
    const cfg = { ...resolveConfig({ profilesDir: path.join(ROOT, 'profiles') }).profile.boundaries, min_len_s: 5, max_len_s: 12, target_len_s: 8 };
    const q = index.sentences[1]!;
    const c = clipRangeAt(index, q.start, cfg);
    expect(c.start).toBeGreaterThanOrEqual(index.sentences[0]!.end);
    expect(c.start).toBeLessThanOrEqual(q.start);
    expect(c.end - c.start).toBeGreaterThanOrEqual(5);
    expect(c.end - c.start).toBeLessThanOrEqual(12.5);
    expect(index.sentences.some((s) => Math.abs(s.end - c.end) < 0.5)).toBe(true);
    expect(c.text).toMatch(/^¿Cómo empezaste/);
  });
});

describe('tokenizer', () => {
  const tok = new UnigramTokenizer({
    model: {
      type: 'Unigram',
      unk_id: 3,
      vocab: [['<s>', 0], ['<pad>', 0], ['</s>', 0], ['<unk>', 0], ['▁hola', -1], ['▁ho', -2], ['la', -2], ['▁', -3], ['h', -5], ['o', -5], ['l', -5], ['a', -5], ['▁mundo', -1.5]],
    },
  });
  it('picks the best split, wraps in <s> </s>, merges unknowns', () => {
    expect(tok.encode('hola mundo')).toEqual([0, 4, 12, 2]);
    expect(tok.encode('  hola   ')).toEqual([0, 4, 2]);
    expect(tok.encode('hozz')).toEqual([0, 5, 3, 2]);
    expect(tok.encode('hola hola hola', 4)).toEqual([0, 4, 4, 2]);
  });
});

describe('search service', () => {
  /** A fake embedder that counts calls: words shared with "dinero"-ish text make vectors close. */
  const fake = () => {
    let calls = 0;
    const vec = (t: string) => normalize(Float32Array.from(['euros', 'dinero', 'madrid', 'sol', 'consejo'], (w) => (t.toLowerCase().includes(w) ? 1 : 0) + 0.01));
    const embedder: Embedder = {
      name: 'fake-v1',
      async embed(texts) {
        calls += texts.length;
        return texts.map(vec);
      },
    };
    return { embedder, calls: () => calls };
  };

  it('answers with keywords while embedding, then semantically; vectors cached on disk', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-search-'));
    fs.writeFileSync(path.join(dir, 'transcript.json'), JSON.stringify(T));
    const f = fake();
    const svc = new SearchService(async () => f.embedder);
    const first = await svc.search(dir, { q: 'dinero', mode: 'meaning', filter: null });
    expect(['indexing', 'ready']).toContain(first.semantic);
    expect(first.results.length).toBeGreaterThan(0);
    await svc.settle(dir);
    const ready = await svc.search(dir, { q: 'dinero', mode: 'meaning', filter: null });
    expect(ready.semantic).toBe('ready');
    expect(fs.existsSync(path.join(dir, 'search', 'fake-v1.f32'))).toBe(true);
    const embedded = f.calls();
    // A new service (server restart) reads the vectors from disk: only the query is embedded.
    const f2 = fake();
    const svc2 = new SearchService(async () => f2.embedder);
    await svc2.search(dir, { q: 'x', mode: 'meaning', filter: null });
    await svc2.settle(dir);
    await svc2.search(dir, { q: 'sol', mode: 'meaning', filter: null });
    expect(f2.calls()).toBe(1);
    expect(embedded).toBeGreaterThan(1);
    // Vectors are only reused for the same passages.
    const cached = await cachedVectors(path.join(dir, 'search'), f2.embedder, ['otro texto']);
    expect(cached).toHaveLength(1);
  });

  it('works without a model and says so', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-search-'));
    fs.writeFileSync(path.join(dir, 'transcript.json'), JSON.stringify(T));
    const svc = new SearchService(async () => null);
    const r = await svc.search(dir, { q: '', mode: 'meaning', filter: 'questions' });
    expect(r.semantic).toBe('off');
    expect(r.note).toMatch(/not installed/);
    expect(r.total).toBe(2);
    await expect(svc.search(path.join(dir, 'nope'), { q: 'x', mode: 'words', filter: null })).rejects.toThrow(/no transcript/);
  });
});

const ffmpeg = findBinary('ffmpeg');
const ffprobe = findBinary('ffprobe');

describe.skipIf(!ffmpeg || !ffprobe)('review API: search and clips from results', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-search-api-'));
  const videosDir = path.join(root, 'videos');
  const workDir = path.join(root, 'work');
  const profilesDir = path.join(root, 'profiles');
  let base = '';
  let close: () => Promise<void>;
  let videoId = '';

  beforeAll(async () => {
    fs.mkdirSync(profilesDir, { recursive: true });
    fs.writeFileSync(path.join(profilesDir, 'generic.yaml'), 'name: generic\ndetectors:\n  audio_energy: {weight: 1}\nboundaries: {min_len_s: 5, max_len_s: 12, target_len_s: 8}\n');
    await makeSyntheticVideo(ffmpeg!, path.join(videosDir, 'talk.mp4'), { durationS: 40, width: 320, height: 180 });
    videoId = (await scanVideos({ videosDir, workDir, ffprobe: ffprobe! })).entries[0]!.videoId;
    const dir = path.join(workDir, videoId);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'transcript.json'), JSON.stringify(T));
    writeClipsDoc(dir, { videoId, profile: 'generic', configHash: 'x', clips: [] });
    const srv = await startReviewServer({
      videosDir,
      workDir,
      profilesDir,
      ffmpeg: ffmpeg!,
      ffprobe: ffprobe!,
      port: 0,
      projectsFile: path.join(root, 'projects.json'),
      exportsDir: path.join(root, 'exports'),
      stockDir: path.join(root, 'stock'),
      analyticsDir: path.join(root, 'analytics'),
      analyticsTokenFile: path.join(root, 'analytics-upload-token.txt'),
      search: new SearchService(async () => null),
    });
    base = `http://127.0.0.1:${srv.port}`;
    close = srv.close;
  }, 60_000);

  afterAll(async () => {
    await close?.();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const call = async (method: string, url: string, body?: unknown) => {
    const res = await fetch(base + url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, body: (await res.json().catch(() => null)) as any };
  };

  it('searches by words, meaning and filters', async () => {
    const words = await call('GET', `/api/videos/${videoId}/search?q=madrid&mode=words`);
    expect(words.status).toBe(200);
    expect(words.body).toMatchObject({ total: 1, semantic: 'off' });
    expect(words.body.results[0]).toMatchObject({ kind: 'words', speaker: null });
    const qs = await call('GET', `/api/videos/${videoId}/search?filter=questions`);
    expect(qs.body.results.map((h: SearchHit) => h.question)).toEqual(['question', 'prompt']);
    expect((await call('GET', `/api/videos/${videoId}/search?q=x&mode=nope`)).status).toBe(400);
    expect((await call('GET', `/api/videos/${videoId}/search?filter=nope`)).status).toBe(400);
    expect((await call('GET', `/api/videos/${videoId}/search?filter=questions&sort=nope`)).status).toBe(400);
  });

  it('sorts results by time or by score on request', async () => {
    const byTime = (await call('GET', `/api/videos/${videoId}/search?filter=questions&sort=time`)).body.results as SearchHit[];
    const byScore = (await call('GET', `/api/videos/${videoId}/search?filter=questions&sort=score`)).body.results as SearchHit[];
    expect(byTime.map((h) => h.at)).toEqual([...byTime.map((h) => h.at)].sort((a, b) => a - b));
    expect(byScore.map((h) => h.score)).toEqual([...byScore.map((h) => h.score)].sort((a, b) => b - a));
    expect(new Set(byScore.map((h) => h.at))).toEqual(new Set(byTime.map((h) => h.at)));
  });

  it('ships the search box in the page, and the UI script parses', async () => {
    const page = await (await fetch(`${base}/`)).text();
    for (const id of ['searchInput', 'searchResults', 'searchNote']) expect(page).toContain(`id="${id}"`);
    const js = fs.readFileSync(path.join(ROOT, 'src', 'review', 'static', 'app.js'), 'utf8');
    expect(() => new vm.Script(js)).not.toThrow();
    expect(js).toContain('/api/videos/${videoId}/search?');
    // Results are marked on the score timeline, and a tick click picks the result like the list does.
    expect(js).toMatch(/function drawTimeline\(\)[\s\S]*?searchMarks\(\)/);
    expect(js).toMatch(/tickAt\(e\);\s*if \(tick >= 0\) return pickSearchResult\(tick\)/);
  });

  it('creates a clip from a result, kept in the review list with a unique id', async () => {
    const q = (await call('GET', `/api/videos/${videoId}/search?filter=questions`)).body.results[0] as SearchHit;
    const made = await call('POST', `/api/videos/${videoId}/clips`, { at: q.at, query: 'questions' });
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ status: 'pending', edited: true, reasons: ['search: questions'] });
    expect(made.body.title).toMatch(/^¿Cómo empezaste/);
    expect(made.body.end - made.body.start).toBeGreaterThanOrEqual(5);
    const again = await call('POST', `/api/videos/${videoId}/clips`, { at: q.at });
    expect(again.body.id).not.toBe(made.body.id);
    const list = await call('GET', `/api/videos/${videoId}/clips`);
    expect(list.body.clips.map((c: { id: string }) => c.id)).toEqual([made.body.id, again.body.id]);
    expect((await call('POST', `/api/videos/${videoId}/clips`, { at: -1 })).status).toBe(400);
    // The "starts here" action is the normal PATCH.
    const moved = await call('PATCH', `/api/videos/${videoId}/clips/${made.body.id}`, { start: Math.max(0, q.start - 2) });
    expect(moved.status).toBe(200);
  });
});

// The benchmark video (2 h Spanish podcast), read-only: nothing is written to work/.
const BENCH = path.join(ROOT, 'work', 'b4c350d8c2c2', 'transcript.json');
describe.skipIf(!fs.existsSync(BENCH))('benchmark video', () => {
  it('indexes 2 h in well under a second and answers each mode fast', () => {
    const t = JSON.parse(fs.readFileSync(BENCH, 'utf8')) as Transcript;
    let t0 = performance.now();
    const index = buildSearchIndex(t);
    const buildMs = performance.now() - t0;
    expect(buildMs).toBeLessThan(2000);
    const show = (label: string, r: { total: number; results: SearchHit[] }, ms: number) =>
      console.log(`${label}: ${r.total} hits in ${ms.toFixed(0)} ms\n${r.results.slice(0, 4).map((h) => `  ${h.at.toFixed(0)}s ${h.score} ${h.question ?? ''} ${h.words.map((w, i) => (h.hits.includes(i) ? `[${w}]` : w)).join(' ')}`).join('\n')}`);
    console.log(`index: ${index.sentences.length} sentences, ${index.passages.length} passages, ${buildMs.toFixed(0)} ms`);
    for (const q of [
      { q: 'tokenización', mode: 'words' as const, filter: null },
      { q: 'cuando habla de dinero', mode: 'meaning' as const, filter: null },
      { q: 'consejos para empezar', mode: 'meaning' as const, filter: null },
      { q: '', mode: 'meaning' as const, filter: 'questions' as const },
      { q: 'invertir', mode: 'meaning' as const, filter: 'questions' as const },
      { q: '', mode: 'meaning' as const, filter: 'numbers' as const },
    ]) {
      t0 = performance.now();
      const r = searchIndex(index, q);
      const ms = performance.now() - t0;
      show(`${q.mode}/${q.filter ?? '-'} "${q.q}"`, r, ms);
      expect(r.total).toBeGreaterThan(0);
      expect(ms).toBeLessThan(300);
    }
  });
});
