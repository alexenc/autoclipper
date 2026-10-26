import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { evaluate, gtTemplate, parseGtCsv, parseTime, parseVariant, reportMarkdown, writeBenchOutputs, type BenchReport, type ClipLike } from '../src/benchmark.js';

describe('parseTime', () => {
  it('accepts seconds and h:mm:ss', () => {
    expect(parseTime('2311.5')).toBe(2311.5);
    expect(parseTime('38:31.5')).toBe(2311.5);
    expect(parseTime('0:38:31.5')).toBe(2311.5);
    expect(parseTime('1:02:03')).toBe(3723);
    expect(Number.isNaN(parseTime('abc'))).toBe(true);
  });
});

describe('parseGtCsv', () => {
  it('reads rows, skips comments, handles quoted notes and optional columns', () => {
    const csv = [
      '# a comment',
      't_seconds,type,importance,end_seconds,note',
      '',
      '0:38:40,Insight,3,0:39:10,"tokens, fractions and fees"',
      '62,story,2,,',
      '# 99,joke,1',
      '10,joke,1',
    ].join('\n');
    expect(parseGtCsv(csv)).toEqual([
      { t: 10, type: 'joke', importance: 1 },
      { t: 62, type: 'story', importance: 2 },
      { t: 2320, type: 'insight', importance: 3, end: 2350, note: 'tokens, fractions and fees' },
    ]);
  });

  it('reports bad rows with their line number', () => {
    expect(() => parseGtCsv('t_seconds,type,importance\n12,joke,5')).toThrow(/line 2: importance/);
    expect(() => parseGtCsv('t_seconds,type,importance\nxx,joke,1')).toThrow(/line 2: bad t_seconds/);
    expect(() => parseGtCsv('time,kind\n1,2')).toThrow(/header/);
    expect(() => parseGtCsv('t_seconds,type,importance,end_seconds\n50,joke,1,40')).toThrow(/end_seconds/);
  });

  it('the template parses to zero events', () => {
    expect(parseGtCsv(gtTemplate('x.mp4', 3600, 'podcast'))).toEqual([]);
    expect(gtTemplate('m.mp4', 5400, 'football')).toContain('goal | shot | save');
  });
});

describe('evaluate', () => {
  const clip = (id: string, start: number, end: number, score: number, peak = (start + end) / 2): ClipLike => ({ id, start, end, peak, score });
  const clips = [
    clip('a', 100, 140, 0.9, 120), // covers event at 125
    clip('b', 300, 330, 0.8, 310), // covers event at 338 only thanks to the 10 s tolerance
    clip('c', 500, 530, 0.7), // nothing
    clip('d', 800, 840, 0.6, 820), // covers the long story starting at 760 that runs until 805
  ];
  const gt = [
    { t: 125, type: 'insight', importance: 3 },
    { t: 338, type: 'joke', importance: 1 },
    { t: 760, type: 'story', importance: 2, end: 805 },
    { t: 1500, type: 'insight', importance: 3 }, // missed
  ];

  it('computes precision, recall, weighted recall, P@k and offsets', () => {
    const m = evaluate(clips, gt, 10);
    expect(m).toMatchObject({
      clips: 4,
      events: 4,
      hitClips: 3,
      foundEvents: 3,
      precision: 0.75,
      recall: 0.75,
      weightedRecall: 0.667, // (3 + 1 + 2) / 9
      pAt5: 0.75,
      pAt10: 0.75,
    });
    expect(m.byType).toEqual({
      insight: { events: 2, found: 1, recall: 0.5 },
      joke: { events: 1, found: 1, recall: 1 },
      story: { events: 1, found: 1, recall: 1 },
    });
    expect(m.missed.map((e) => e.t)).toEqual([1500]);
    expect(m.falsePositives).toEqual(['c']);
    // offsets: |120-125|=5, |310-338|=28, |820-760|=60 -> mean 31, median 28
    expect(m.meanOffsetS).toBe(31);
    expect(m.medianOffsetS).toBe(28);
  });

  it('tolerance 0 is strict, and P@k ranks by score', () => {
    const strict = evaluate(clips, gt, 0);
    expect(strict.foundEvents).toBe(2); // the joke at 338 is 8 s after clip b ends
    const topHeavy = evaluate([clip('x', 0, 10, 0.1), ...clips], gt, 10);
    expect(topHeavy.pAt5).toBe(0.6); // a, b, c, d, x -> 3 hits of 5
  });

  it('handles empty inputs', () => {
    expect(evaluate([], gt, 10)).toMatchObject({ precision: 0, recall: 0, pAt5: 0, meanOffsetS: null });
    expect(evaluate(clips, [], 10)).toMatchObject({ precision: 0, recall: 0, weightedRecall: 0 });
  });
});

describe('parseVariant', () => {
  const enabled = ['audio_energy', 'transcript', 'scene_cuts'];
  it('maps short names and validates against enabled detectors', () => {
    expect(parseVariant('audio+asr', enabled)).toEqual({ name: 'audio+asr', detectors: ['audio_energy', 'transcript'] });
    expect(parseVariant('all', enabled).detectors).toEqual(enabled);
    expect(parseVariant('current', enabled).detectors).toBe('current');
    expect(() => parseVariant('audio+ocr', enabled)).toThrow(/scoreboard_ocr not enabled/);
  });
});

describe('report outputs', () => {
  it('writes md + json and appends one history row per variant', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-bench-'));
    const m = evaluate([{ id: 'a', start: 0, end: 30, peak: 10, score: 1 }], [{ t: 12, type: 'joke', importance: 2 }], 10);
    const report: BenchReport = {
      createdAt: '2026-10-25T00:00:00.000Z',
      video: { videoId: 'abc', filename: 'v.mp4', durationS: 600 },
      profile: 'podcast',
      profileHash: 'h1',
      gitCommit: 'nogit',
      toleranceS: 10,
      gt: { file: 'v.gt.csv', events: 1, byType: { joke: 1 } },
      variants: [
        { name: 'current', detectors: ['audio_energy'], metrics: m },
        { name: 'audio', detectors: ['audio_energy'], metrics: m },
      ],
      performance: { stages: [{ stage: 'ingest', wallS: 6, rtf: 0.01, nodePeakRssMiB: 80 }], totalWallS: 6, rtf: 0.01, gpu: null, whisperModel: null, llm: { tokensIn: 0, tokensOut: 0, costUsd: 0, note: 'n/a' } },
      review: { approved: 1, rejected: 0, pending: 0, approvalRate: 1, framingOverrides: 0 },
    };
    const history = path.join(dir, 'history.csv');
    writeBenchOutputs(dir, report, history);
    writeBenchOutputs(dir, report, history);
    const lines = fs.readFileSync(history, 'utf8').trim().split('\n');
    expect(lines[0]).toMatch(/^ts,video_id,video,profile/);
    expect(lines).toHaveLength(5); // header + 2 runs x 2 variants
    expect(JSON.parse(fs.readFileSync(path.join(dir, 'bench', 'report.json'), 'utf8')).variants).toHaveLength(2);
    const md = reportMarkdown(report);
    expect(md).toContain('| current | audio_energy | 1 | 100% (1/1) | 100% (1/1)');
    expect(reportMarkdown({ ...report, gt: { file: 'v.gt.csv', events: 0, byType: {} } })).toContain('No ground truth yet');
  });
});
