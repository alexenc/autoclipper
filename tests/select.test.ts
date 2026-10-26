import { describe, expect, it } from 'vitest';
import { matchVideo, resolveSelection, SelectionError } from '../src/select.js';
import { fakeEntry } from './helpers.js';

const entries = [
  fakeEntry(1, '2.mp4', 'aaaaaaaaaaaa'),
  fakeEntry(2, 'final.mkv', 'bbbbbbbbbbbb'),
  fakeEntry(3, 'final.mp4', 'bbbbbbcccccc'),
  fakeEntry(4, 'podcast.webm', 'dddddddddddd'),
];

describe('matchVideo', () => {
  it('matches exact filename first (even if numeric)', () => {
    expect(matchVideo(entries, '2.mp4').index).toBe(1);
    expect(matchVideo(entries, 'FINAL.MP4').index).toBe(3);
  });

  it('matches full video_id and unique prefixes', () => {
    expect(matchVideo(entries, 'dddddddddddd').index).toBe(4);
    expect(matchVideo(entries, 'bbbbbbc').index).toBe(3);
    expect(() => matchVideo(entries, 'bbbbbb')).toThrow(SelectionError);
  });

  it('matches stem and reports ambiguous stems', () => {
    expect(matchVideo(entries, 'podcast').index).toBe(4);
    expect(() => matchVideo(entries, 'final')).toThrow(/ambiguous/);
  });

  it('falls back to index', () => {
    expect(matchVideo(entries, '2').filename).toBe('final.mkv');
    expect(() => matchVideo(entries, '9')).toThrow(/No video matches/);
  });
});

describe('resolveSelection', () => {
  it('follows flag > single video > prompt', () => {
    expect(resolveSelection([], {})).toEqual({ kind: 'empty' });
    expect(resolveSelection(entries.slice(0, 1), {})).toMatchObject({ kind: 'selected', entries: [{ index: 1 }] });
    expect(resolveSelection(entries, {})).toEqual({ kind: 'prompt' });
    expect(resolveSelection(entries, { video: 'podcast' })).toMatchObject({ kind: 'selected', entries: [{ index: 4 }] });
    expect(resolveSelection(entries, { all: true })).toMatchObject({ kind: 'selected', entries });
  });

  it('rejects --video together with --all', () => {
    expect(() => resolveSelection(entries, { video: '1', all: true })).toThrow(SelectionError);
  });
});
