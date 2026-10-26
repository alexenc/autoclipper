import { describe, expect, it } from 'vitest';
import { cutClips } from '../src/boundaries.js';
import { fuse, type Candidate } from '../src/fusion.js';
import { movingAverage, rollingRobustZ } from '../src/timeseries.js';

function spikes(n: number, at: Record<number, number>): Float32Array {
  const a = new Float32Array(n);
  for (const [t, v] of Object.entries(at)) a[Number(t)] = v;
  return a;
}

describe('timeseries', () => {
  it('movingAverage is centred and handles edges', () => {
    expect([...movingAverage([0, 0, 3, 0, 0], 3)]).toEqual([0, 1, 1, 1, 0]);
    expect([...movingAverage([2, 4], 1)]).toEqual([2, 4]);
  });

  it('rollingRobustZ ignores a single outlier in the baseline', () => {
    const x = Array.from({ length: 101 }, (_, i) => (i === 50 ? 100 : i % 2));
    const z = rollingRobustZ(x, 101, 0.1);
    expect(z[50]).toBeGreaterThan(50);
    expect(Math.abs(z[10]!)).toBeLessThan(2);
  });
});

describe('fuse', () => {
  const cfg = { window_s: 1, min_peak_distance_s: 30 };

  it('weights, picks peaks and enforces min distance', () => {
    const a = spikes(200, { 20: 1, 35: 0.9, 120: 0.6 });
    const b = spikes(200, { 120: 1 });
    const res = fuse({ a, b }, { a: 3, b: 1 }, cfg, 10);
    expect(res.weights).toEqual({ a: 0.75, b: 0.25 });
    // 20 → 0.75, 120 → 0.75·0.6 + 0.25 = 0.70; 35 is within 30 s of 20 so it's dropped.
    expect(res.candidates.map((c) => c.t)).toEqual([20, 120]);
    const mixed = res.candidates[1]!;
    expect(mixed.score).toBeCloseTo(0.75 * 0.6 + 0.25 * 1);
    expect(mixed.contributions.a! + mixed.contributions.b!).toBeCloseTo(mixed.score);
    expect(mixed.raw).toEqual({ a: expect.closeTo(0.6), b: 1 });
  });

  it('puts a plateau peak at its centre and skips zero-weight detectors', () => {
    const a = spikes(100, { 40: 1, 41: 1, 42: 1, 43: 1, 44: 1 });
    const res = fuse({ a, junk: spikes(100, { 10: 1 }) }, { a: 1, junk: 0 }, cfg, 5);
    expect(res.candidates.map((c) => c.t)).toEqual([42]);
  });

  it('rejects fusion with no weighted signals', () => {
    expect(() => fuse({}, {}, cfg, 5)).toThrow(/no detector signals/);
  });
});

describe('cutClips', () => {
  const cfg = { mode: 'fixed' as const, pre_s: 10, post_s: 5, min_len_s: 8, max_len_s: 45, snap_to_scene_cut: true, top_n: 2 };
  const cand = (t: number, score: number): Candidate => ({ t, score, contributions: { audio_energy: score }, raw: { audio_energy: score } });

  it('applies pre/post, ranks by score and keeps top N', () => {
    const clips = cutClips([cand(100, 0.5), cand(300, 0.9), cand(500, 0.7)], cfg, 1000);
    expect(clips.map((c) => [c.id, c.start, c.end])).toEqual([
      ['c00300', 290, 305],
      ['c00500', 490, 505],
    ]);
    expect(clips[0]).toMatchObject({ status: 'pending', reasons: ['audio 0.90'], title: 'Clip @ 5:00' });
  });

  it('merges overlapping candidates and caps the length', () => {
    const clips = cutClips([cand(100, 0.5), cand(108, 0.8)], { ...cfg, max_len_s: 20 }, 1000);
    expect(clips).toHaveLength(1);
    expect(clips[0]).toMatchObject({ peak: 108, end: expect.any(Number) });
    expect(clips[0]!.end - clips[0]!.start).toBeLessThanOrEqual(20);
    expect(clips[0]!.start).toBeLessThanOrEqual(98);
  });

  it('clamps to the video and snaps to nearby scene cuts', () => {
    const [atStart] = cutClips([cand(3, 1)], cfg, 1000);
    expect([atStart!.start, atStart!.end]).toEqual([0, 15]);
    const [atEnd] = cutClips([cand(998, 1)], cfg, 1000);
    expect([atEnd!.start, atEnd!.end]).toEqual([985, 1000]);
    const [snapped] = cutClips([cand(300, 1)], cfg, 1000, [288.5, 306, 400]);
    expect([snapped!.start, snapped!.end]).toEqual([288.5, 306]);
  });
});
