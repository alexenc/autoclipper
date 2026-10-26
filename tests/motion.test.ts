import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { blurPadGraph } from '../src/reframe/blur_pad.js';
import { DEFAULT_MOTION, motionConfig, punchSegments, zoomExpr } from '../src/reframe/motion.js';
import { renderClip } from '../src/render.js';
import { exec, findBinary } from '../src/tools.js';

describe('motion schedule', () => {
  it('alternates zoom at change points, respecting the hook and min spacing', () => {
    const segs = punchSegments([0.5, 3, 5, 6, 12, 19.5], 20, DEFAULT_MOTION);
    // 0.5 is inside the hook; 3 is the first punch (1 s after the hook is enough);
    // 5/6 are < 4 s after 3; 19.5 is in the last second.
    expect(segs).toEqual([
      { t: 0, zoom: 1 },
      { t: 3, zoom: 1.12 },
      { t: 12, zoom: 1 },
    ]);
  });

  it('builds a zoompan expression with an eased hook and piecewise punches', () => {
    const expr = zoomExpr([{ t: 0, zoom: 1 }, { t: 3, zoom: 1.12 }, { t: 12, zoom: 1 }], DEFAULT_MOTION, 30);
    expect(expr).toBe('if(lt((on/30),0.8),1+0.250*pow(1-(on/30)/0.8,3),if(gte((on/30),12),1,if(gte((on/30),3),1.12,1)))');
  });

  it('clamps bad config values', () => {
    expect(motionConfig({ hook_zoom: 9, punch_zoom: 0.5, enabled: 'yes' })).toMatchObject({ hook_zoom: 2, punch_zoom: 1, enabled: true });
  });
});

const ffmpeg = findBinary('ffmpeg');

describe.skipIf(!ffmpeg)('motion render', () => {
  it('opens zoomed in (border cropped away) and settles back to the full frame', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-motion-'));
    const src = path.join(dir, 'src.mp4');
    // White 640x320 frame with a 20 px black border, 4 s.
    const mk = await exec(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=white:s=640x320:r=25:d=4', '-vf', 'drawbox=x=0:y=0:w=iw:h=ih:color=black:t=20', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]);
    expect(mk.code).toBe(0);

    const graph = blurPadGraph({ srcW: 640, srcH: 320, zoom: zoomExpr([{ t: 0, zoom: 1 }], DEFAULT_MOTION, 30) });
    const out = path.join(dir, 'clip.mp4');
    await renderClip(ffmpeg!, src, { id: 'c1', start: 0, end: 3 }, { kind: 'filter', strategy: 'blur_pad', filtergraph: graph }, out);

    const pixel = async (t: number, x: number, y: number) => {
      const raw = path.join(dir, `f${t}.rgb`);
      await exec(ffmpeg!, ['-v', 'error', '-y', '-ss', String(t), '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw]);
      const buf = fs.readFileSync(raw);
      expect(buf.length).toBe(1080 * 1920 * 3);
      const i = (y * 1080 + x) * 3;
      return (buf[i]! + buf[i + 1]! + buf[i + 2]!) / 3;
    };
    // Foreground is 1080x540 centred at y=690..1230; its left border is ~34 px wide at zoom 1.
    expect(await pixel(0.02, 12, 960)).toBeGreaterThan(200); // zoomed 1.25x: border off-screen, white
    expect(await pixel(2, 12, 960)).toBeLessThan(60); // zoom 1.0: black border visible
    fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);
});
