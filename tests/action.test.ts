import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { areaMask, estimateShift, isJump, residualEnergy } from '../src/action.js';
import { resolveConfig } from '../src/config.js';
import { gameplayMask } from '../src/detectors/game_action.js';
import { actionBox, cropSize, followTargets, heatMaps, pathKeyframes, pickTargets, rampExpr, simplify } from '../src/reframe/action_track.js';

const W = 96;
const H = 54;

/** Smooth non-periodic value noise (a periodic texture would make any pan ambiguous). */
function ground(u: number, v: number): number {
  const hash = (i: number, j: number) => ((Math.sin(i * 127.1 + j * 311.7) * 43758.5453) % 1 + 1) % 1;
  const [i, j] = [Math.floor(u / 4), Math.floor(v / 4)];
  const [fx, fy] = [u / 4 - i, v / 4 - j];
  const top = hash(i, j) * (1 - fx) + hash(i + 1, j) * fx;
  const bottom = hash(i, j + 1) * (1 - fx) + hash(i + 1, j + 1) * fx;
  return Math.round(40 + 140 * (top * (1 - fy) + bottom * fy));
}

/** Textured background (a "map") shifted by (ox, oy), with a bright blob ("champion") at (bx, by). */
function frame(ox: number, oy: number, blob?: { x: number; y: number }): Uint8Array {
  const f = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x + ox;
      const v = y + oy;
      f[y * W + x] = ground(x + ox, y + oy);
    }
  }
  if (blob) for (let y = blob.y - 3; y <= blob.y + 3; y++) for (let x = blob.x - 3; x <= blob.x + 3; x++) if (x >= 0 && y >= 0 && x < W && y < H) f[y * W + x] = 250;
  return f;
}

describe('camera-compensated action', () => {
  const mask = areaMask(W, H, { game: [0, 0, 1, 1], exclude: [] });

  it('finds the camera pan, so a pan alone leaves no action', () => {
    const a = frame(0, 0);
    const b = frame(5, -2); // camera moved: content shifts by (-5, +2)
    const s = estimateShift(a, b, W, H, mask, 12);
    expect([s.dx, s.dy]).toEqual([-5, 2]);
    expect(residualEnergy(a, b, W, H, mask, s.dx, s.dy, 14)).toBeLessThan(0.05);
    expect(residualEnergy(a, b, W, H, mask, 0, 0, 14)).toBeGreaterThan(1);
  });

  it('keeps what moves against the map, in the new frame\'s coordinates', () => {
    const a = frame(0, 0, { x: 70, y: 25 });
    const b = frame(4, 0, { x: 74, y: 27 });
    const s = estimateShift(a, b, W, H, mask, 12);
    const map = new Float32Array(W * H);
    residualEnergy(a, b, W, H, mask, s.dx, s.dy, 14, map);
    let left = 0;
    let right = 0;
    map.forEach((v, i) => ((i % W) < W / 2 ? (left += v) : (right += v)));
    expect(right).toBeGreaterThan(10 * (left + 1));
  });

  it('calls an unexplainable change a camera jump', () => {
    expect(isJump({ dx: 0, dy: 0, cost: 40 }, 12, 22)).toBe(true);
    expect(isJump({ dx: 13, dy: 0, cost: 3 }, 12, 22)).toBe(true);
    expect(isJump({ dx: 4, dy: 1, cost: 6 }, 12, 22)).toBe(false);
  });

  it('masks out excluded overlays', () => {
    const m = areaMask(10, 10, { game: [0, 0.2, 1, 1], exclude: [[0.5, 0.5, 1, 1]] });
    expect(m[0]).toBe(0); // above the game area
    expect(m[3 * 10 + 7]).toBe(1);
    expect(m[8 * 10 + 7]).toBe(0); // player cam
  });
});

describe('action camera', () => {
  const bounds = { x1: 0, y1: 0, x2: 40, y2: 10 };
  const blobAt = (x: number) => {
    const m = new Float32Array(40 * 10);
    for (let y = 3; y < 7; y++) for (let k = x; k < x + 3; k++) m[y * 40 + k] = 10;
    return m;
  };

  it('moves to where the action is and holds there through quiet frames', () => {
    const energy = [...Array.from({ length: 6 }, () => blobAt(30)), ...Array.from({ length: 6 }, () => new Float32Array(400))];
    const shot = energy.map((_, i) => i === 0);
    const heat = heatMaps(energy, shot, 6, 0.5);
    const t = pickTargets(heat, shot, 40, 10, bounds, 10, 10, { hold: 1.15, min_heat: 1, centre_bias: 0 });
    expect(t[0]!.x).toBeGreaterThanOrEqual(22);
    expect(t[0]!.x + 10).toBeGreaterThanOrEqual(33);
    expect(t[11]).toBeNull(); // nothing happening
    const cam = followTargets(t, shot, 6, 10, 10, bounds, { deadzone: 0.1, max_speed: 1, smooth_s: 0 });
    expect(cam[11]!.x).toBeCloseTo(cam[5]!.x, 5); // holds
  });

  it('cuts instantly at a camera jump instead of panning across', () => {
    const energy = [...Array.from({ length: 6 }, () => blobAt(2)), ...Array.from({ length: 6 }, () => blobAt(34))];
    const shot = energy.map((_, i) => i === 0 || i === 6);
    const t = pickTargets(heatMaps(energy, shot, 6, 0.5), shot, 40, 10, bounds, 10, 10, { hold: 1.15, min_heat: 0.05, centre_bias: 0 });
    const cam = followTargets(t, shot, 6, 10, 10, bounds, { deadzone: 0.1, max_speed: 0.5, smooth_s: 0.5 });
    expect(cam[5]!.x).toBeLessThan(5);
    expect(cam[6]!.x).toBeGreaterThan(25);
    const k = pathKeyframes(cam.map((c) => c.x * 10), shot, 6, 2);
    const jump = k.findIndex(([, v], i) => i > 0 && Math.abs(v - k[i - 1]![1]) > 150);
    expect(k[jump]![0] - k[jump - 1]![0]).toBeLessThanOrEqual(0.011);
  });

  it('writes the path as a flat sum of ramps (no nesting for ffmpeg to choke on)', () => {
    const e = rampExpr([[0, 100], [1, 100], [2, 160], [2.01, 40]]);
    expect(e).toBe('100+60*clip((t-1.000)/1.000,0,1)-120*clip((t-2.000)/0.010,0,1)');
    expect(e).not.toContain('if(');
    expect(simplify([[0, 0], [1, 1], [2, 2], [3, 10]], 0.5)).toEqual([[0, 0], [2, 2], [3, 10]]);
  });

  it('sizes a square crop from the game area and places it in the card layout', () => {
    const box = actionBox(1);
    expect(box.w).toBe(1080);
    expect(box.y).toBeGreaterThanOrEqual(1920 * 0.24 - 1);
    const area = { game: [0, 0.1, 1, 0.755] as [number, number, number, number], exclude: [] };
    expect(cropSize(1920, 1080, area, box.w / box.h, 1).ch).toBe(708);
    expect(cropSize(1920, 1080, area, box.w / box.h, 2).ch).toBe(354);
  });
});

describe('gameplay check', () => {
  it('treats frames whose HUD differs from the usual one as not gameplay', () => {
    const hud = (v: number) => Float32Array.from({ length: 8 }, (_, i) => v + (i % 2));
    const sigs = [hud(50), hud(52), hud(49), hud(51), hud(150), hud(50)];
    expect(gameplayMask(sigs).gameplay).toEqual([true, true, true, true, false, true]);
  });

  it('ships a League of Legends profile that tracks the action', () => {
    const p = resolveConfig({ profilesDir: 'profiles', profileFlag: 'lol' }).profile;
    expect(p.reframe.strategy).toBe('action_track');
    expect(p.detectors.game_action?.weight).toBeGreaterThan(0);
    expect(fs.existsSync(path.join('profiles', 'lol.yaml'))).toBe(true);
  });
});
