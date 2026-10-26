import { describe, expect, it } from 'vitest';
import { contextBoundaries, cutClipsByContext } from '../src/boundaries.js';
import { assColor, buildAss, groupLines } from '../src/captions.js';
import type { Candidate } from '../src/fusion.js';
import { pickHighlights, scoreWords, wordFrequencies } from '../src/highlight.js';
import { findKeywords, normalizeWord, splitUnits, type Word } from '../src/transcript.js';
import { parseWhisperJson } from '../src/whisper.js';

/** Build words from "text@start" tokens, each lasting `dur` seconds. */
function words(spec: string, dur = 0.3): Word[] {
  return spec.split(' ').map((tok) => {
    const [w, t] = tok.split('@');
    return { w: w!, start: Number(t), end: Number(t) + dur, p: 0.9 };
  });
}

describe('transcript helpers', () => {
  it('normalizes accents, case and punctuation', () => {
    expect(normalizeWord('Tokenización,')).toBe('tokenizacion');
    expect(normalizeWord('¿Qué?')).toBe('que');
    expect(normalizeWord('20%')).toBe('20%');
  });

  it('finds single, fuzzy and multi-word keywords', () => {
    const ws = words('lo@0 que@1 nadie@2 te@3 dice@4 es@5 rentabilida@6 increible@7');
    const hits = findKeywords(ws, ['lo que nadie te dice', 'rentabilidad', 'increíble']).map((h) => h.keyword);
    expect(hits).toEqual(['lo que nadie te dice', 'rentabilidad', 'increíble']);
  });

  it('gives one hit per word, preferring the exact keyword over a fuzzy one', () => {
    const hits = findKeywords(words('es@0 importante@1'), ['important', 'importante']);
    expect(hits.map((h) => h.keyword)).toEqual(['importante']);
  });

  it('splits units at punctuation and pauses', () => {
    const units = splitUnits(words('Hola@0 qué@0.4 tal.@0.8 Bien@1.2 gracias@1.6 luego@3.0 seguimos@3.4'));
    expect(units.map((u) => u.text)).toEqual(['Hola qué tal.', 'Bien gracias', 'luego seguimos']);
  });
});

describe('context boundaries', () => {
  const cfg = { mode: 'transcript' as const, pre_s: 10, post_s: 10, min_len_s: 20, max_len_s: 60, target_len_s: 35, snap_to_scene_cut: false, top_n: 3 };
  // Units every 10 s, each 8 s long (2 s pauses), alternating text; unit 3 starts with a connector.
  const units = Array.from({ length: 12 }, (_, i) => {
    const t = i * 10;
    const first = i === 3 ? 'pero' : i === 2 ? '¿Sabes' : 'Esto';
    const last = i === 2 ? 'qué?' : 'fin.';
    const ws: Word[] = [
      { w: first, start: t, end: t + 1, p: 1 },
      { w: 'algo', start: t + 1, end: t + 7, p: 1 },
      { w: last, start: t + 7, end: t + 8, p: 1 },
    ];
    return { start: t, end: t + 8, text: ws.map((w) => w.w).join(' '), words: ws };
  });

  it('aligns to unit boundaries, contains the peak, and respects length limits', () => {
    const b = contextBoundaries(45, units, cfg, 200)!;
    expect(b.start).toBeLessThanOrEqual(45);
    expect(b.end).toBeGreaterThanOrEqual(45);
    expect(b.end - b.start).toBeGreaterThanOrEqual(20);
    expect(b.end - b.start).toBeLessThanOrEqual(61);
    // Prefers opening on the question at 20 s over the connector at 30 s.
    expect(b.start).toBeCloseTo(19.75, 2);
    expect([...units.map((u) => u.end + 0.4)]).toContainEqual(b.end);
  });

  it('prefers a real sentence start over a longer mid-sentence pause, and a clean sentence end', () => {
    const unit = (text: string, start: number, end: number) => {
      const parts = text.split(' ');
      const step = (end - start) / parts.length;
      const ws = parts.map((w, k) => ({ w, start: start + k * step, end: start + (k + 1) * step, p: 1 }));
      return { start, end, text, words: ws };
    };
    const us = [
      unit('Hablamos de inversión.', 0, 8),
      unit('Esto es clave', 8.2, 15), // real start: capitalised after "." (short 0.2 s gap)
      unit('porque nadie lo sabe.', 16.5, 22), // 1.5 s pause but lowercase connector
      unit('y luego seguimos', 24, 30), // 2 s pause, lowercase
      unit('Y fin.', 30.1, 34),
    ];
    const b = contextBoundaries(25, us, { ...cfg, min_len_s: 10, max_len_s: 30, target_len_s: 15 }, 100)!;
    expect(b.firstUnit).toBe(1);
    expect(b.start).toBeCloseTo(8, 5);
    expect(b.end).toBeCloseTo(34.4, 5);
  });

  it('does not pad the end into the next sentence when there is no pause', () => {
    const mk = (w: string, s: number, e: number) => ({ start: s, end: e, text: w, words: [{ w, start: s, end: e, p: 1 }] });
    const us = [mk('Uno.', 0, 10), mk('Dos.', 10, 22), mk('Tres.', 22, 30)];
    const b = contextBoundaries(15, us, { ...cfg, min_len_s: 10, max_len_s: 15, target_len_s: 12 }, 100)!;
    expect(b.end).toBeLessThanOrEqual(22);
    expect(b.end).toBeGreaterThanOrEqual(21.9);
  });

  it('drops overlapping candidates and backfills from the rest', () => {
    const cand = (t: number, score: number): Candidate => ({ t, score, contributions: { audio_energy: score }, raw: { audio_energy: score } });
    const clips = cutClipsByContext([cand(45, 0.9), cand(50, 0.8), cand(95, 0.5)], cfg, 200, units);
    expect(clips.map((c) => c.peak)).toEqual([45, 95]);
    expect(clips[0]!.title.startsWith('¿Sabes')).toBe(true);
  });
});

describe('captions', () => {
  it('groups words into short lines, breaking on punctuation and pauses', () => {
    const ws = words('uno@0 dos@0.3 tres@0.6 cuatro@0.9 cinco.@1.2 seis@1.5 siete@3.0');
    expect(groupLines(ws, 3)).toEqual([[0, 1, 2], [3, 4], [5], [6]]);
  });

  it('converts #RRGGBB to ASS BGR', () => {
    expect(assColor('#FFE600')).toBe('&H0000E6FF&');
  });

  it('highlights numbers and keywords, at most one per line', () => {
    const ws = words('ganamos@0 3@0.3 millones@0.6 con@0.9 la@1.2 tokenizacion@1.5 de@1.8 inmuebles@2.1');
    const freq = wordFrequencies([...ws, ...ws]);
    const scores = scoreWords(ws, freq, 1000, ['tokenización']);
    expect(scores[3]).toBe(0); // "con" is a stopword
    expect(scores[1]).toBeGreaterThan(scores[0]!);
    const hi = pickHighlights(groupLines(ws, 3), scores, 1);
    expect(hi.size).toBeLessThanOrEqual(3);
    expect(hi.has(5)).toBe(true);
  });

  it('builds a valid .ass with clip-relative times, colour tags and a pop on the current word', () => {
    const ws = words('Esto@100 vale@100.4 3@100.8 millones.@101.2');
    const res = buildAss(
      { words: ws, clipStart: 99.5, clipEnd: 110, freq: wordFrequencies(ws), totalWords: 1000, keywords: [] },
      { enabled: true, style: 'bold_center', highlight_color: '#FFE600', highlight_ratio: 1, max_words_per_line: 3, font: 'Arial Black', font_size: 78, margin_v: 560, uppercase: false },
    );
    expect(res.ass).toContain('PlayResX: 1080');
    expect(res.ass).toContain('PlayResY: 1920');
    const dialogues = res.ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(dialogues.length).toBe(4); // one event per spoken word
    expect(dialogues[0]).toMatch(/^Dialogue: 0,0:00:00\.50,0:00:00\.90,/);
    expect(res.ass).toContain('{\\c&H0000E6FF&}');
    expect(dialogues[0]).toContain('{\\fscx112\\fscy112}Esto');
  });
});

describe('parseWhisperJson', () => {
  it('joins sub-word tokens, skips specials, and prefers DTW times', () => {
    const t = parseWhisperJson(
      {
        result: { language: 'es' },
        transcription: [
          {
            offsets: { from: 0, to: 2240 },
            text: ' Al final, todo es tokenizable.',
            tokens: [
              { text: '[_BEG_]', offsets: { from: 0, to: 0 }, p: 0.8, t_dtw: -1 },
              { text: ' Al', offsets: { from: 160, to: 160 }, p: 0.9, t_dtw: 34 },
              { text: ' final', offsets: { from: 270, to: 560 }, p: 1, t_dtw: 54 },
              { text: ',', offsets: { from: 560, to: 670 }, p: 0.7, t_dtw: 116 },
              { text: ' token', offsets: { from: 1670, to: 1910 }, p: 0.96, t_dtw: 186 },
              { text: 'izable', offsets: { from: 1910, to: 2240 }, p: 0.99, t_dtw: 218 },
              { text: '.', offsets: { from: 2240, to: 2240 }, p: 0.97, t_dtw: 252 },
              { text: '[_TT_111]', offsets: { from: 2240, to: 2240 }, p: 0.3, t_dtw: -1 },
            ],
          },
        ],
      },
      'ggml-large-v3-turbo.bin',
      60,
    );
    const w = t.segments[0]!.words;
    expect(w.map((x) => x.w)).toEqual(['Al', 'final,', 'tokenizable.']);
    expect(w[0]!.start).toBeCloseTo(0.34);
    expect(w[2]!.start).toBeCloseTo(1.86);
    expect(w[0]!.end).toBeLessThanOrEqual(w[1]!.start);
    expect(t.language).toBe('es');
  });
});
