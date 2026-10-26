import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { contextBoundaries } from '../src/boundaries.js';
import { resolveConfig } from '../src/config.js';
import { parseSceneMetadata, sceneCuts } from '../src/detectors/scene_cuts.js';
import { PROFILES_DIR } from '../src/paths.js';
import { exec, findBinary } from '../src/tools.js';
import { fakeEntry } from './helpers.js';

const ffmpeg = findBinary('ffmpeg');

describe('parseSceneMetadata', () => {
  it('pairs pts_time with the scene score that follows', () => {
    const text = [
      'frame:0    pts:96000  pts_time:4',
      'lavfi.scene_score=0.912',
      'frame:1    pts:192512 pts_time:8.021',
      'lavfi.scene_score=0.455',
      'junk line',
    ].join('\n');
    expect(parseSceneMetadata(text)).toEqual([
      { t: 4, score: 0.912 },
      { t: 8.021, score: 0.455 },
    ]);
  });
});

describe('scene cut boundary bonus', () => {
  const cfg = { mode: 'transcript' as const, pre_s: 5, post_s: 5, min_len_s: 10, max_len_s: 30, target_len_s: 20, snap_to_scene_cut: true, top_n: 1 };
  const unit = (text: string, start: number, end: number) => ({ start, end, text, words: [{ w: text.split(' ')[0]!, start, end, p: 1 }] });
  // Two equally good sentence starts; only the one at 10 s lines up with a camera cut.
  const units = [unit('Uno algo.', 0, 4), unit('Dos algo.', 5, 9), unit('Tres algo.', 10, 14), unit('Cuatro algo.', 15, 25), unit('Cinco fin.', 26, 30)];

  it('prefers the boundary that coincides with a cut', () => {
    const withCut = contextBoundaries(18, units, cfg, 100, [10.2])!;
    expect(withCut.firstUnit).toBe(2);
    const noSnap = contextBoundaries(18, units, { ...cfg, snap_to_scene_cut: false }, 100, [10.2])!;
    expect(noSnap.firstUnit).not.toBe(2);
  });
});

describe.skipIf(!ffmpeg)('scene_cuts detector', () => {
  it('finds the hard cuts in a 4-shot video and scores the burst', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-scenes-'));
    const proxy = path.join(dir, 'proxy.mp4');
    const shots = ['red', 'blue', 'green', 'white'];
    const inputs = shots.flatMap((c) => ['-f', 'lavfi', '-i', `color=c=${c}:s=320x180:r=25:d=4`]);
    const res = await exec(ffmpeg!, [
      '-v', 'error', '-y', ...inputs,
      '-filter_complex', `${shots.map((_, i) => `[${i}:v]`).join('')}concat=n=${shots.length}:v=1:a=0[v]`,
      '-map', '[v]', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', proxy,
    ]);
    expect(res.code).toBe(0);

    const profile = resolveConfig({ profilesDir: PROFILES_DIR }).profile;
    const video = { ...fakeEntry(1, 'shots.mp4', 'aaaaaaaaaaaa'), durationS: 16 };
    const tl = await sceneCuts.run(
      { video, profile, workDir: dir, proxyPath: proxy, audioPath: '' },
      { threshold: 0.3, replay_window_s: 12, min_cuts: 3 },
    );
    expect(tl.events.map((e) => Math.round(e.t))).toEqual([4, 8, 12]);
    expect(tl.scores).toHaveLength(16);
    expect(tl.scores[8]).toBeGreaterThan(0); // 3 cuts inside the 12 s window around 8 s
    expect(tl.scores[0]).toBe(0);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);
});
