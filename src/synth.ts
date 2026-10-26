import fs from 'node:fs';
import path from 'node:path';
import { exec } from './tools.js';

export interface SynthOptions {
  durationS?: number;
  /** Start of a loud 1 kHz beep over a quiet 440 Hz bed. */
  beepAtS?: number;
  beepLenS?: number;
  width?: number;
  height?: number;
  fps?: number;
}

/** Generate a test video (testsrc2 pattern + mono audio with one beep at a known time). */
export async function makeSyntheticVideo(ffmpeg: string, out: string, opts: SynthOptions = {}): Promise<void> {
  const d = opts.durationS ?? 60;
  const b = opts.beepAtS ?? d / 2;
  const len = opts.beepLenS ?? 0.5;
  const { width = 1280, height = 720, fps = 30 } = opts;

  fs.mkdirSync(path.dirname(out), { recursive: true });
  // Single quotes protect the commas in the expression from the filtergraph parser (no shell is involved).
  const audioExpr = `0.05*sin(2*PI*440*t)+if(between(t,${b},${b + len}),0.8*sin(2*PI*1000*t),0)`;
  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=size=${width}x${height}:rate=${fps}:duration=${d}`,
    '-f', 'lavfi', '-i', `aevalsrc='${audioExpr}':s=48000:d=${d}`,
    '-c:v', 'libx264', '-preset', 'veryfast', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '128k',
    '-shortest', out,
  ];
  const res = await exec(ffmpeg, args);
  if (res.code !== 0) throw new Error(`ffmpeg failed generating ${out}:\n${res.stderr}`);
}
