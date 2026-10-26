import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolveConfig } from '../src/config.js';
import { detectScoreChanges, parseScore, scoreboardOcr } from '../src/detectors/scoreboard_ocr.js';
import { runFfmpeg } from '../src/ffmpeg.js';
import { TESSDATA_DIR } from '../src/ocr.js';
import { PROFILES_DIR } from '../src/paths.js';
import { findBinary } from '../src/tools.js';
import { fakeEntry } from './helpers.js';

describe('parseScore', () => {
  it('reads common score bug formats', () => {
    expect(parseScore('MAD 1 - 0 BAR')).toEqual({ home: 1, away: 0 });
    expect(parseScore('2:1')).toEqual({ home: 2, away: 1 });
    expect(parseScore('10–9')).toEqual({ home: 10, away: 9 });
    expect(parseScore('45:12 min')).toEqual({ home: 45, away: 12 }); // a clock looks like a score; stability rules handle it
    expect(parseScore('no digits')).toBeNull();
  });
});

describe('detectScoreChanges', () => {
  const r = (t: number, s: string | null) => ({ t, score: s ? parseScore(s) : null });

  it('confirms goals after N stable reads and ignores single misreads', () => {
    const readings = [
      r(0, '0-0'), r(2, '0-0'), r(4, '0-0'),
      r(6, '8-0'), // misread
      r(8, '0-0'), r(10, null),
      r(12, '1-0'), r(14, '1-0'), r(16, '1-0'),
      r(18, '1-1'), r(20, '1-1'), r(22, '1-1'),
    ];
    const { initial, changes } = detectScoreChanges(readings, 3);
    expect(initial).toEqual({ home: 0, away: 0 });
    expect(changes).toEqual([
      { t: 12, from: { home: 0, away: 0 }, to: { home: 1, away: 0 }, goal: true },
      { t: 18, from: { home: 1, away: 0 }, to: { home: 1, away: 1 }, goal: true },
    ]);
  });

  it('needs 3x stability for non-goal changes (e.g. a VAR correction)', () => {
    const base = [r(0, '1-0'), r(2, '1-0'), r(4, '1-0')];
    const short = [...base, r(6, '0-0'), r(8, '0-0'), r(10, '0-0')];
    expect(detectScoreChanges(short, 3).changes).toEqual([]);
    const long = [...base, ...Array.from({ length: 9 }, (_, i) => r(6 + 2 * i, '0-0'))];
    expect(detectScoreChanges(long, 3).changes).toMatchObject([{ t: 6, goal: false }]);
  });
});

const ffmpeg = findBinary('ffmpeg');
const font = ['arialbd.ttf', 'arial.ttf'].map((f) => path.join(process.env.WINDIR ?? 'C:\\Windows', 'Fonts', f)).find((f) => fs.existsSync(f));
const tessdata = fs.existsSync(path.join(TESSDATA_DIR, 'eng.traineddata'));

describe.skipIf(!ffmpeg || !font || !tessdata)('scoreboard_ocr on a synthetic match', () => {
  it('finds the bug, confirms 0-0 -> 1-0 at 45 s and back-dates the goal to the crowd roar at 15 s', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-score-'));
    fs.copyFileSync(font!, path.join(dir, 'font.ttf'));
    const video = path.join(dir, 'match.mp4');
    const wav = path.join(dir, 'audio.wav');
    const bug = (text: string, enable: string) =>
      `drawtext=fontfile=font.ttf:text='${text}':x=20:y=14:fontsize=26:fontcolor=white:box=1:boxcolor=black@0.85:boxborderw=8:enable='${enable}'`;
    await runFfmpeg(
      ffmpeg!,
      ['-y', '-f', 'lavfi', '-i', 'color=c=0x2e7d32:s=640x360:r=25:d=70', '-vf', `${bug('MAD 0 - 0 BAR', 'lt(t,45)')},${bug('MAD 1 - 0 BAR', 'gte(t,45)')}`, '-c:v', 'libx264', '-pix_fmt', 'yuv420p', video],
      { cwd: dir },
    );
    // Quiet crowd bed with a loud roar 15-17 s (the "goal"), 16 kHz mono like ingest.
    await runFfmpeg(ffmpeg!, ['-y', '-f', 'lavfi', '-i', `aevalsrc='0.03*sin(2*PI*300*t)+if(between(t,15,17),0.7*sin(2*PI*900*t),0)':s=16000:d=70`, '-c:a', 'pcm_s16le', wav]);

    const profile = resolveConfig({ profilesDir: PROFILES_DIR, profileFlag: 'football' }).profile;
    const entry = { ...fakeEntry(1, 'match.mp4', 'bbbbbbbbbbbb'), durationS: 70, width: 640, height: 360 };
    const tl = await scoreboardOcr.run(
      { video: entry, profile, workDir: dir, proxyPath: video, audioPath: wav },
      { roi: 'auto', sample_every_s: 2, stable_samples: 3 },
    );
    expect(tl.stats).toMatchObject({ roiFound: 1, roi: 0, goals: 1, otherChanges: 0, initialTotal: 0 });
    expect(tl.stats!.readableShare).toBeGreaterThan(0.8);
    expect(tl.events).toHaveLength(1);
    const ev = tl.events[0]!;
    expect(ev).toMatchObject({ label: 'goal', meta: { from: '0-0', to: '1-0' } });
    expect(Math.abs((ev.meta!.bugChangedAt as number) - 45)).toBeLessThanOrEqual(2);
    expect(Math.abs(ev.t - 15)).toBeLessThanOrEqual(2);
    expect(tl.scores[ev.t]).toBeCloseTo(1, 1);
    expect(tl.scores[60]).toBe(0);
    expect(fs.existsSync(path.join(dir, 'signals', 'ocr_frames'))).toBe(false); // temp frames cleaned up
    fs.rmSync(dir, { recursive: true, force: true });
  }, 180_000);
});
