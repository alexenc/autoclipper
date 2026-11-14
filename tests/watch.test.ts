import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { findBinary } from '../src/tools.js';
import { frameTimes, transcriptText, watchVideo } from '../src/watch.js';

describe('watch', () => {
  it('spreads stills over the video, away from the first and last frame', () => {
    expect(frameTimes(50, 5)).toEqual([5, 15, 25, 35, 45]);
    expect(frameTimes(2.5, 12)).toHaveLength(2);
  });

  it('writes the transcript as timed lines, skipping empty segments', () => {
    const seg = (start: number, text: string) => ({ start, end: start + 1, text, words: [] });
    const t = { language: 'es', model: 'm', durationS: 70, segments: [seg(0, ' Hola.'), seg(3, ' '), seg(65.25, 'Adiós.')] };
    expect(transcriptText(t)).toBe('[0:00.0] Hola.\n[1:05.3] Adiós.');
  });

  const ffmpeg = findBinary('ffmpeg');
  const ffprobe = findBinary('ffprobe');
  it.skipIf(!ffmpeg || !ffprobe)('takes stills and a contact sheet, and caches the result', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'watch-'));
    try {
      const video = path.join(dir, 'Test Clip.mp4');
      const { execFileSync } = await import('node:child_process');
      execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x568:rate=10:duration=6', '-pix_fmt', 'yuv420p', video]);
      const r = await watchVideo(video, { ffmpeg: ffmpeg!, ffprobe: ffprobe!, whisper: null }, { frames: 4, dir: path.join(dir, 'out') });
      expect(r.width).toBe(320);
      expect(r.frames.map((f) => f.t)).toEqual([0.8, 2.3, 3.8, 5.3]);
      for (const f of r.frames) expect(fs.existsSync(f.file)).toBe(true);
      expect(fs.statSync(r.sheet).size).toBeGreaterThan(1000);
      expect(path.basename(r.dir)).toMatch(/^test-clip-[0-9a-f]{8}$/);
      expect(fs.readFileSync(r.summary, 'utf8')).toMatch(/whisper.cpp is not installed/);
      expect(fs.readdirSync(r.dir).filter((f) => f.startsWith('frame'))).toEqual([]);
      expect(await watchVideo(video, { ffmpeg: 'nope', ffprobe: 'nope', whisper: null }, { frames: 4, dir: path.join(dir, 'out') })).toEqual(r);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
