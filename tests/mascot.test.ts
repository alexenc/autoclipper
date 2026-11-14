import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { mascotPaths, MASCOT_SIZE, renderMascot } from '../src/mascot.js';
import { loadAnimation } from '../src/motion_gfx.js';
import { findBinary } from '../src/tools.js';

const BLOB = `
const POSES = { idle: 1, jump: 1.5 };
function draw(ctx, t, W, H, P) {
  const y = P.pose === 'jump' ? -120 * wave(t) : -10 * wave(t, 2);
  ctx.fillStyle = '#5fbf3a';
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 12;
  ctx.beginPath();
  ctx.arc(W / 2, H * 0.6 + y, 160, 0, TAU);
  ctx.fill();
  ctx.stroke();
}`;

describe('mascot', () => {
  it('poses come from the code, the canvas stays transparent around the character', () => {
    const anim = loadAnimation(BLOB, { palette: { bg: 'transparent' }, pose: 'jump' }, MASCOT_SIZE);
    expect(anim.poses).toEqual({ idle: 1, jump: 1.5 });
    expect(anim.seconds).toBe(1.5);
    const c = createCanvas(MASCOT_SIZE.w, MASCOT_SIZE.h);
    const ctx = c.getContext('2d');
    anim.frame(ctx, 0);
    expect(ctx.getImageData(5, 5, 1, 1).data[3]).toBe(0); // corner: clear
    expect(ctx.getImageData(360, 432, 1, 1).data[3]).toBe(255); // the blob
  });

  it.skipIf(!findBinary('ffmpeg'))('renders each pose as a transparent WebM + PNG, and a contact sheet', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mascot-'));
    try {
      const p = mascotPaths('test-brand', dir);
      fs.mkdirSync(p.root, { recursive: true });
      fs.writeFileSync(p.code, BLOB);
      const res = await renderMascot(findBinary('ffmpeg')!, 'test-brand', { dir, fps: 12 });
      expect(res.map((r) => r.pose)).toEqual(['idle', 'jump']);
      expect(res.every((r) => !r.blank && r.seam < 1)).toBe(true);
      for (const r of res) expect(fs.statSync(r.webm).size).toBeGreaterThan(500);
      expect(fs.existsSync(p.sheet)).toBe(true);
      const ffprobe = findBinary('ffprobe');
      if (ffprobe) {
        const tags = execFileSync(ffprobe, ['-v', 'error', '-show_entries', 'stream_tags=alpha_mode', '-of', 'default=nw=1', res[0]!.webm], { encoding: 'utf8' });
        expect(tags).toMatch(/alpha_mode=1/i);
      }
      expect(() => mascotPaths('../x', dir)).toThrow(/brand id/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
