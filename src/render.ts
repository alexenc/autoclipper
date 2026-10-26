import fs from 'node:fs';
import path from 'node:path';
import { runFfmpeg } from './ffmpeg.js';
import { OUT_H, OUT_W, type ClipRange, type ReframePlan } from './reframe/base.js';
import { cropGraph } from './reframe/face_track.js';
import { musicAudioGraph, type MusicMix } from './music.js';
import { withBroll, type BrollInsert } from './broll.js';

/** Changing any of these invalidates rendered clips. */
export const RENDER_PARAMS = {
  version: 1,
  width: OUT_W,
  height: OUT_H,
  fps: 30,
  preset: 'veryfast',
  crf: 20,
  audioBitrate: '160k',
};

/** Append burned-in subtitles to a graph that ends in `[v]`. `assName` is relative to ffmpeg's cwd. */
export function withSubtitles(filtergraph: string, assName: string): string {
  if (!/\[v\]$/.test(filtergraph)) throw new Error('render: filtergraph must end with [v]');
  return filtergraph.replace(/\[v\]$/, `[vpre];[vpre]subtitles=${assName}[v]`);
}

export function planGraph(plan: ReframePlan): string {
  return plan.kind === 'filter' ? plan.filtergraph : cropGraph(plan.path, plan.transitions, plan.blurMax);
}

export interface RenderExtras {
  /** Subtitle file name relative to ffmpeg's cwd. */
  assName?: string;
  /** Background music bed, ducked under the voice. */
  music?: MusicMix | null;
  /** Channels of the source's audio (the voice); 0 = no audio stream. */
  voiceChannels?: number;
  /** Source timeline offset vs the analysed one (seconds, added to the seek). */
  sourceOffsetS?: number;
  /** Stock cutaways (absolute file paths in `file`). */
  broll?: BrollInsert[];
}

export function renderArgs(source: string, clip: ClipRange, plan: ReframePlan, out: string, extras: RenderExtras = {}): string[] {
  const dur = clip.end - clip.start;
  const music = extras.music;
  const broll = extras.broll ?? [];
  const seek = Math.max(0, clip.start + (extras.sourceOffsetS ?? 0));
  const inputs = ['-ss', seek.toFixed(3), '-t', dur.toFixed(3), '-i', source];
  if (music) inputs.push('-stream_loop', '-1', '-ss', music.offsetS.toFixed(2), '-i', music.file);
  // Cutaways sit between the reframed video and the captions, so captions stay on top.
  const firstStock = music ? 2 : 1;
  for (const b of broll) inputs.push('-ss', b.offsetS.toFixed(2), '-t', (b.end - b.start + 0.2).toFixed(2), '-i', b.file);
  const withStock = withBroll(planGraph(plan), broll, firstStock, OUT_W, OUT_H);
  const video = extras.assName ? withSubtitles(withStock, extras.assName) : withStock;
  const graph = music ? `${video};${musicAudioGraph(music, dur, extras.voiceChannels ?? 2)}` : video;
  return [
    '-y',
    ...inputs,
    '-filter_complex', graph,
    '-map', '[v]', '-map', music ? '[aout]' : '0:a:0?',
    '-t', dur.toFixed(3),
    '-c:v', 'libx264', '-preset', RENDER_PARAMS.preset, '-crf', String(RENDER_PARAMS.crf),
    '-pix_fmt', 'yuv420p', '-r', String(RENDER_PARAMS.fps),
    '-c:a', 'aac', '-b:a', RENDER_PARAMS.audioBitrate, '-ar', '48000',
    '-movflags', '+faststart',
    out,
  ];
}

/** Render one clip from the ORIGINAL source (not the proxy). Writes to .part and renames on success. */
export async function renderClip(
  ffmpeg: string,
  source: string,
  clip: ClipRange,
  plan: ReframePlan,
  out: string,
  onProgress?: (fraction: number) => void,
  assFile?: string,
  extras: Omit<RenderExtras, 'assName'> = {},
): Promise<void> {
  const tmp = out.replace(/\.mp4$/, '.part.mp4');
  const args = renderArgs(path.resolve(source), clip, plan, path.resolve(tmp), { ...extras, assName: assFile ? path.basename(assFile) : undefined });
  await runFfmpeg(ffmpeg, args, { durationS: clip.end - clip.start, onProgress, cwd: assFile ? path.dirname(assFile) : undefined });
  await replaceFile(tmp, out);
}

/**
 * Rename `tmp` over `out`. On Windows this fails (EPERM/EBUSY/EACCES) while another process has
 * `out` open, e.g. a browser still streaming the old clip; retry briefly before giving up.
 */
export async function replaceFile(tmp: string, out: string, attempts = 20, delayMs = 250): Promise<void> {
  for (let i = 1; ; i++) {
    try {
      fs.renameSync(tmp, out);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(code ?? '') || i >= attempts) {
        if (code && ['EPERM', 'EBUSY', 'EACCES'].includes(code)) {
          throw new Error(`${out} is in use by another program (${code}); close any player that has it open and re-render. The new render is kept at ${tmp}.`);
        }
        throw err;
      }
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

export async function makeThumbnail(ffmpeg: string, mp4: string, jpg: string, atS: number): Promise<void> {
  await runFfmpeg(ffmpeg, ['-y', '-ss', atS.toFixed(3), '-i', mp4, '-frames:v', '1', '-vf', 'scale=360:-2', '-q:v', '3', jpg]);
}
