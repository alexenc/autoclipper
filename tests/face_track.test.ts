import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { handActivity, lipActivity, nms, type Face } from '../src/faces.js';
import {
  applyOverrides,
  buildCropPath,
  cropGraph,
  DEFAULT_FACE_TRACK,
  detectCuts,
  dropBelowFaces,
  linearExpr,
  speakerTurns,
  type FrameFaces,
} from '../src/reframe/face_track.js';
import { renderClip } from '../src/render.js';
import { exec, findBinary } from '../src/tools.js';

const face = (cx: number, size = 0.2): Face => ({ x1: cx - size / 2, y1: 0.3, x2: cx + size / 2, y2: 0.3 + size, score: 0.9 });
const FPS = 10;

/**
 * Two people at x=0.25 (track 0) and x=0.75 (track 1); `who(t)` says whose lips move.
 * After `cutAt` (s) the camera cuts to a close-up of one person at x=0.5 (new track 2).
 */
function twoShot(seconds: number, who: (t: number) => 0 | 1, cutAt?: number): FrameFaces[] {
  return Array.from({ length: seconds * FPS }, (_, i) => {
    const t = i / FPS;
    if (cutAt !== undefined && t >= cutAt) {
      return { t, shotStart: Math.abs(t - cutAt) < 1e-9, faces: [{ face: face(0.5, 0.5), track: 2, lip: 4 }] };
    }
    const talker = who(t);
    return {
      t,
      shotStart: i === 0,
      faces: [
        { face: face(0.25), track: 0, lip: talker === 0 ? 6 : 0.4 },
        { face: face(0.75), track: 1, lip: talker === 1 ? 6 : 0.4 },
      ],
    };
  });
}

describe('nms', () => {
  it('drops overlapping boxes, keeps the best', () => {
    const kept = nms([face(0.3), { ...face(0.31), score: 0.95 }, face(0.8)]);
    expect(kept.map((f) => Math.round(((f.x1 + f.x2) / 2) * 100))).toEqual([31, 80]);
  });
});

describe('lipActivity', () => {
  const W = 100;
  const H = 100;
  const f = face(0.5, 0.6); // x 0.2..0.8, y 0.3..0.9
  const frame = (fill: (x: number, y: number) => number) => Uint8Array.from({ length: W * H }, (_, i) => fill(i % W, Math.floor(i / W)));

  it('counts mouth motion but not whole-head motion', () => {
    const still = frame(() => 100);
    const mouthOpen = frame((x, y) => (y >= 72 && y <= 86 && x >= 38 && x <= 62 ? 30 : 100)); // only the mouth area changes
    expect(lipActivity(still, mouthOpen, W, H, f, 0.8)).toBeGreaterThan(20);
    const stripes = frame((x) => (x % 4 < 2 ? 40 : 160));
    const shifted = frame((x) => ((x + 1) % 4 < 2 ? 40 : 160)); // the whole head moved: equal motion everywhere
    expect(lipActivity(stripes, shifted, W, H, f, 0.8)).toBeLessThan(25);
    expect(lipActivity(stripes, shifted, W, H, f, 1)).toBe(0);
  });
});

describe('speakerTurns', () => {
  const cfg = { ...DEFAULT_FACE_TRACK, fps: FPS, min_turn_s: 2.5 };

  it('switches to the other person when they hold the floor, exactly where they start', () => {
    const turns = speakerTurns(twoShot(12, (t) => (t < 5 ? 0 : 1)), [2, 5, 8], 12, cfg);
    expect(turns.map((t) => [t.start, t.end, t.track])).toEqual([
      [0, 5, 0],
      [5, 12, 1],
    ]);
    expect(turns[0]!.cx).toBeCloseTo(0.25);
    expect(turns[1]!.cx).toBeCloseTo(0.75);
  });

  it('ignores a short reply by the other person', () => {
    const turns = speakerTurns(twoShot(12, (t) => (t >= 5 && t < 6.5 ? 1 : 0)), [5, 6.5, 9], 12, cfg);
    expect(turns.map((t) => [t.start, t.end, t.track])).toEqual([[0, 12, 0]]);
  });

  it('always reframes at a camera cut, even if the new shot is short', () => {
    const turns = speakerTurns(twoShot(10, () => 0, 8.5), [4], 10, cfg);
    expect(turns.map((t) => [t.start, t.end, t.track, t.shotStart])).toEqual([
      [0, 8.5, 0, true],
      [8.5, 10, 2, true],
    ]);
  });
});

describe('applyOverrides', () => {
  const auto = [{ start: 0, end: 12, track: 0, cx: 0.25, shotStart: true }];

  it('frames the picked person inside the override and returns to auto after it', () => {
    const frames = twoShot(12, () => 0);
    const out = applyOverrides(auto, [{ from: 4, to: 7, cx: 0.7, mode: 'face' }], frames, 12);
    expect(out.map((t) => [t.start, t.end, Math.round(t.cx! * 100) / 100])).toEqual([
      [0, 4, 0.25],
      [4, 7, 0.75], // snapped to the actual face nearest to 0.7
      [7, 12, 0.25],
    ]);
  });

  it('splits at camera cuts and follows the nearest face in each shot', () => {
    const frames = twoShot(10, () => 0, 6); // close-up at x=0.5 from 6 s
    const auto10 = [{ start: 0, end: 10, track: 0, cx: 0.25, shotStart: true }];
    const out = applyOverrides(auto10, [{ from: 3, to: 9, cx: 0.7, mode: 'face' }], frames, 10);
    expect(out.map((t) => [t.start, t.end, Math.round(t.cx! * 100) / 100, t.shotStart])).toEqual([
      [0, 3, 0.25, true],
      [3, 6, 0.75, false],
      [6, 9, 0.5, true],
      [9, 10, 0.25, false],
    ]);
  });

  it('holds the exact position in fixed mode, and later overrides win', () => {
    const frames = twoShot(12, () => 0);
    const out = applyOverrides(
      auto,
      [
        { from: 2, to: 10, cx: 0.5, mode: 'fixed' },
        { from: 5, to: 6, cx: 0.25, mode: 'face' },
      ],
      frames,
      12,
    );
    expect(out.map((t) => [t.start, t.end, Math.round(t.cx! * 100) / 100])).toEqual([
      [0, 2, 0.25],
      [2, 5, 0.5],
      [5, 6, 0.25],
      [6, 10, 0.5],
      [10, 12, 0.25],
    ]);
  });
});

describe('buildCropPath', () => {
  const turns = [
    { start: 0, end: 5, track: 0, cx: 0.25, shotStart: true },
    { start: 5, end: 12, track: 1, cx: 0.75, shotStart: false },
  ];

  it('cuts instantly between speakers by default', () => {
    const { path: p, transitions } = buildCropPath(turns, 1920, 1080, 12, DEFAULT_FACE_TRACK);
    expect(p.cropWidth).toBe(608);
    expect(p.keyframes).toEqual([
      [0, 480],
      [4.99, 480],
      [5, 1440],
    ]);
    expect(transitions).toEqual([]);
  });

  it('pans linearly with a blur window in pan mode, but still cuts at camera cuts', () => {
    const { path: p, transitions } = buildCropPath(
      [...turns, { start: 9, end: 12, track: 2, cx: 0.4, shotStart: true }],
      1920, 1080, 12, { ...DEFAULT_FACE_TRACK, switch: 'pan', transition_s: 0.7 },
    );
    expect(p.keyframes).toEqual([
      [0, 480],
      [5, 480],
      [5.7, 1440],
      [8.99, 1440],
      [9, 768],
    ]);
    expect(transitions).toEqual([{ start: 5, end: 5.7 }]);
  });

  it('clamps the crop inside the frame', () => {
    const { path: edge } = buildCropPath([{ start: 0, end: 3, track: 0, cx: 0.01, shotStart: true }], 1920, 1080, 3, DEFAULT_FACE_TRACK);
    expect(edge.keyframes[0]![1]).toBe(304);
  });
});

describe('linearExpr', () => {
  it('builds a piecewise-linear expression in t', () => {
    expect(linearExpr([[0, 100], [2, 100], [3, 300]])).toBe('if(lt(t,2),100,if(lt(t,3),100+(200)*(t-2)/1.000,300))');
  });
});

const ffmpeg = findBinary('ffmpeg');

describe.skipIf(!ffmpeg)('crop render', () => {
  it('moves the 9:16 crop from the left half to the right half', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-crop-'));
    const src = path.join(dir, 'src.mp4');
    // 640x360: red left half, blue right half.
    const mk = await exec(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=red:s=640x360:r=25:d=4', '-vf', 'drawbox=x=320:y=0:w=320:h=360:color=blue:t=fill', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]);
    expect(mk.code).toBe(0);
    const p = { sourceWidth: 640, sourceHeight: 360, cropWidth: 202, cropHeight: 360, keyframes: [[0, 120], [1, 120], [1.7, 520]] as Array<[number, number]> };
    const graph = cropGraph(p, [{ start: 1, end: 1.7 }], 6);
    expect(graph).toContain("gblur=sigma=6:enable='between(t,1.18,1.52)'");
    const out = path.join(dir, 'clip.mp4');
    await renderClip(ffmpeg!, src, { id: 'c1', start: 0, end: 3 }, { kind: 'crop', strategy: 'face_track', path: p, transitions: [{ start: 1, end: 1.7 }], blurMax: 6 }, out);

    const rgbAt = async (t: number) => {
      const raw = path.join(dir, `f${t}.rgb`);
      await exec(ffmpeg!, ['-v', 'error', '-y', '-ss', String(t), '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw]);
      const buf = fs.readFileSync(raw);
      expect(buf.length).toBe(1080 * 1920 * 3);
      const i = (960 * 1080 + 540) * 3; // centre pixel
      return [buf[i]!, buf[i + 1]!, buf[i + 2]!];
    };
    const [r0, , b0] = await rgbAt(0.5);
    expect(r0).toBeGreaterThan(180);
    expect(b0).toBeLessThan(80);
    const [r1, , b1] = await rgbAt(2.5);
    expect(b1).toBeGreaterThan(180);
    expect(r1).toBeLessThan(80);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);
});

describe('hands', () => {
  const W = 100;
  const H = 100;
  const frame = (fill: (x: number, y: number) => number) => Uint8Array.from({ length: W * H }, (_, i) => fill(i % W, Math.floor(i / W)));
  const left = face(0.25); // x 0.15..0.35, chin at y=0.5
  const right = face(0.75);

  it('measures gestures below and beside each face, not the neighbour\'s', () => {
    const still = frame(() => 100);
    const leftHands = frame((x, y) => (y >= 60 && y <= 85 && x >= 10 && x <= 40 ? 30 : 100)); // left person waves
    expect(handActivity(still, leftHands, W, H, left, [right], 0.8)).toBeGreaterThan(15);
    expect(handActivity(still, leftHands, W, H, right, [left], 0.8)).toBe(0);
  });

  /** Two people, nobody's lips move much; `gesturer` moves their hands, `lips` (optional) talks. */
  const scene = (gesturer: 0 | 1, lips?: 0 | 1): FrameFaces[] =>
    Array.from({ length: 6 * FPS }, (_, i) => ({
      t: i / FPS,
      shotStart: i === 0,
      faces: [0, 1].map((k) => ({ face: face(k ? 0.75 : 0.25), track: k, lip: lips === k ? 6 : 0.5, hand: gesturer === k ? 10 : 0.5 })),
    }));
  const cfg = { ...DEFAULT_FACE_TRACK, fps: FPS, min_turn_s: 2.5 };

  it('uses hand movement to pick the speaker when the lips are unclear, centred on their face', () => {
    const turns = speakerTurns(scene(1), [], 6, cfg);
    expect(turns).toHaveLength(1);
    expect(turns[0]).toMatchObject({ track: 1, cx: 0.75 }); // the face centre, not the hands
    expect(speakerTurns(scene(1), [], 6, { ...cfg, hand_weight: 0 })[0]!.track).toBe(0); // lips only: a tie, first face
  });

  it('lips still win over someone else\'s gestures', () => {
    const turns = speakerTurns(scene(1, 0), [], 6, cfg);
    expect(turns[0]).toMatchObject({ track: 0, cx: 0.25 });
  });
});

describe('shots and false faces (clip "Es una herramienta…": close-up, wide shot, close-up)', () => {
  it('finds cuts that stand out from the clip, even below the old fixed threshold', () => {
    const diffs = Array.from({ length: 420 }, (_, i) => 0.8 + (i % 7) * 0.1);
    diffs[39] = 33.2; // 4.0 s
    diffs[174] = 32.7; // 17.5 s
    diffs[175] = 3.7; // motion right after the cut is not a second cut
    expect(detectCuts(diffs)).toEqual([40, 175]);
    expect(detectCuts(Array.from({ length: 100 }, () => 9))).toEqual([]); // busy footage: nothing stands out
  });

  it('drops "faces" below a bigger face\'s chin (hands), keeps people side by side', () => {
    const man = { x1: 0.57, y1: 0.14, x2: 0.68, y2: 0.44, score: 1 };
    const hand = { x1: 0.32, y1: 0.73, x2: 0.38, y2: 0.81, score: 0.73 };
    const woman = { x1: 0.13, y1: 0.42, x2: 0.19, y2: 0.59, score: 0.8 };
    expect(dropBelowFaces([man, hand])).toEqual([man]);
    expect(dropBelowFaces([{ ...man, x1: 0.81, x2: 0.88, y1: 0.36, y2: 0.51 }, woman])).toHaveLength(2);
  });

  it('a cut moves the crop to the face of the new shot right away', () => {
    const cfg = { ...DEFAULT_FACE_TRACK, fps: FPS, min_turn_s: 2.5 };
    // Wide shot: the speaker on the right (x=0.84). Cut at 17.5 s to a close-up of him at x=0.63.
    const frames: FrameFaces[] = Array.from({ length: 25 * FPS }, (_, i) => {
      const t = i / FPS;
      const close = t >= 17.5;
      return { t, shotStart: i === 0 || i === 175, faces: [{ face: face(close ? 0.63 : 0.84, close ? 0.11 : 0.07), track: close ? 2 : 1, lip: 3 }] };
    });
    const turns = speakerTurns(frames, [9, 21], 25, cfg);
    expect(turns.map((t) => [t.start, t.cx])).toEqual([[0, 0.84], [17.5, 0.63]]);
  });
});
