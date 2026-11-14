import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { WORK_DIR } from './paths.js';
import { exec } from './tools.js';
import type { Transcript } from './transcript.js';
import { transcribe, type WhisperSetup } from './whisper.js';

/**
 * "Watch" a video for the office agents, who can read text and images but not video: a few stills
 * named by their time, a contact sheet of all of them, and a timed transcript, under
 * work/watch/<name>-<hash>/. Cached: a second watch of the same file returns the same folder.
 */

export const WATCH_DIR = path.join(WORK_DIR, 'watch');
export const WATCH_FRAMES = { min: 4, max: 24, default: 12 };

export interface WatchResult {
  dir: string;
  durationS: number;
  width: number;
  height: number;
  frames: Array<{ t: number; file: string }>;
  sheet: string;
  transcript: string | null;
  summary: string;
}

const fmt = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

/** Evenly spaced still times, avoiding the very first and last frame (often black). */
export function frameTimes(durationS: number, count: number): number[] {
  const n = Math.max(1, Math.min(count, Math.floor(durationS)));
  return Array.from({ length: n }, (_, i) => Math.round(((i + 0.5) * durationS * 10) / n) / 10);
}

export function transcriptText(t: Transcript): string {
  return t.segments.map((s) => `[${fmt(s.start)}] ${s.text.trim()}`).filter((l) => !/\]\s*$/.test(l)).join('\n');
}

export async function watchVideo(
  file: string,
  tools: { ffmpeg: string; ffprobe: string; whisper: WhisperSetup | null },
  opts: { frames?: number; dir?: string; onStep?: (s: string) => void } = {},
): Promise<WatchResult> {
  const src = path.resolve(file);
  if (!fs.existsSync(src) || !fs.statSync(src).isFile()) throw new Error(`no such video: ${src}`);
  const count = Math.max(WATCH_FRAMES.min, Math.min(WATCH_FRAMES.max, Math.round(opts.frames ?? WATCH_FRAMES.default)));
  const st = fs.statSync(src);
  const key = crypto.createHash('sha1').update(`${src}|${st.size}|${st.mtimeMs}|${count}`).digest('hex').slice(0, 8);
  const name = path.parse(src).name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'video';
  const dir = path.join(opts.dir ?? WATCH_DIR, `${name}-${key}`);
  const done = path.join(dir, 'watch.json');
  if (fs.existsSync(done)) return JSON.parse(fs.readFileSync(done, 'utf8')) as WatchResult;
  fs.mkdirSync(dir, { recursive: true });

  const probe = await exec(tools.ffprobe, ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:format=duration', '-of', 'json', src]);
  if (probe.code !== 0) throw new Error(`ffprobe could not read ${src}: ${probe.stderr.trim()}`);
  const info = JSON.parse(probe.stdout) as { streams?: Array<{ width?: number; height?: number }>; format?: { duration?: string } };
  const durationS = Number(info.format?.duration) || 0;
  const { width = 0, height = 0 } = info.streams?.[0] ?? {};
  if (!width || !durationS) throw new Error(`${src} has no video stream`);

  // Stills: one seek per time, 480 px on the long side (plenty to judge framing, text and style).
  opts.onStep?.('frames');
  const scale = width >= height ? 'scale=480:-2' : 'scale=-2:480';
  const frames: WatchResult['frames'] = [];
  for (const t of frameTimes(durationS, count)) {
    const out = path.join(dir, `t${t.toFixed(1).padStart(6, '0')}s.jpg`);
    const r = await exec(tools.ffmpeg, ['-v', 'error', '-y', '-ss', String(t), '-i', src, '-frames:v', '1', '-vf', scale, '-q:v', '4', out]);
    if (r.code === 0 && fs.existsSync(out)) frames.push({ t, file: out });
  }
  if (!frames.length) throw new Error(`ffmpeg could not take stills from ${src}`);

  // Contact sheet: the stills in time order, left to right, top to bottom.
  const cols = Math.min(6, frames.length);
  const rows = Math.ceil(frames.length / cols);
  const sheet = path.join(dir, 'sheet.jpg');
  frames.forEach((f, i) => fs.copyFileSync(f.file, path.join(dir, `frame${String(i).padStart(3, '0')}.jpg`)));
  const sheetRun = await exec(tools.ffmpeg, ['-v', 'error', '-y', '-start_number', '0', '-i', path.join(dir, 'frame%03d.jpg'), '-frames:v', '1', '-vf', `scale=${width >= height ? '320:-2' : '-2:320'},tile=${cols}x${rows}:padding=4:color=black`, '-q:v', '4', sheet]);
  for (let i = 0; i < frames.length; i++) fs.rmSync(path.join(dir, `frame${String(i).padStart(3, '0')}.jpg`), { force: true });
  if (sheetRun.code !== 0) throw new Error(`ffmpeg could not build the contact sheet: ${sheetRun.stderr.trim()}`);

  // Transcript: 16 kHz mono WAV through whisper.cpp, language detected.
  let transcript: string | null = null;
  let spoken = '(no transcript: whisper.cpp is not installed)';
  if (tools.whisper) {
    opts.onStep?.('transcript');
    const wav = path.join(dir, 'audio.wav');
    const a = await exec(tools.ffmpeg, ['-v', 'error', '-y', '-i', src, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
    if (a.code !== 0) spoken = '(no audio track)';
    else {
      const t = await transcribe(wav, path.join(dir, 'whisper'), { setup: tools.whisper, language: null, dtw: null, prompt: null, maxContext: 0, durationS });
      transcript = path.join(dir, 'transcript.txt');
      const text = transcriptText(t);
      fs.writeFileSync(transcript, text ? `language: ${t.language}\n${text}\n` : '(no speech)\n');
      spoken = text ? `${transcript} (${t.language})` : '(no speech)';
      fs.rmSync(wav, { force: true });
      fs.rmSync(path.join(dir, 'whisper.json'), { force: true });
    }
  }

  const summary = path.join(dir, 'summary.md');
  fs.writeFileSync(
    summary,
    [
      `# ${path.basename(src)}`,
      `${width}x${height}, ${durationS.toFixed(1)} s`,
      '',
      `Contact sheet (stills left to right, top to bottom): ${sheet}`,
      `Transcript: ${spoken}`,
      '',
      'Stills:',
      ...frames.map((f) => `- ${fmt(f.t)}  ${f.file}`),
      '',
    ].join('\n'),
  );
  const result: WatchResult = { dir, durationS, width, height, frames, sheet, transcript, summary };
  fs.writeFileSync(done, JSON.stringify(result, null, 1));
  return result;
}
