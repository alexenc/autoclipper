import fs from 'node:fs';
import path from 'node:path';
import { runFfmpeg } from './ffmpeg.js';
import { OUT_H, OUT_W, type ClipRange, type ReframePlan } from './reframe/base.js';
import { cropGraph } from './reframe/face_track.js';
import { musicAudioGraph, toStereo, type MusicMix } from './music.js';
import { dingSource, introAudioSource, introLead, introVideoGraph, whooshSource, type IntroRender } from './mascot_intro.js';
import { withBroll, type BrollInsert } from './broll.js';
import { filterPath } from './layout.js';
import { withIntroZoom, type IntroAnimSpec } from './intro_anim.js';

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

/**
 * Lay alpha overlays (mascot animations, src/overlays.ts) over a graph that ends in `[v]`, each
 * starting `at` seconds into the clip. They come in through movie= so the render's input numbering
 * (music, stock) stays the same; outside its window an overlay leaves the frame untouched.
 */
export function withOverlays(filtergraph: string, overlays: Array<{ file: string; at: number }>): string {
  if (!overlays.length) return filtergraph;
  if (!/\[v\]$/.test(filtergraph)) throw new Error('render: filtergraph must end with [v]');
  let g = filtergraph.replace(/\[v\]$/, '[ovl0]');
  overlays.forEach((o, i) => {
    const out = i === overlays.length - 1 ? ',format=yuv420p[v]' : `[ovl${i + 1}]`;
    g += `;movie='${filterPath(o.file)}',setpts=PTS-STARTPTS+${o.at.toFixed(3)}/TB[ovs${i}];[ovl${i}][ovs${i}]overlay=0:0:eof_action=pass${out}`;
  });
  return g;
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
  /** Mascot overlays on top of everything (absolute .mov paths, clip-relative start). */
  overlays?: Array<{ file: string; at: number }>;
  /** Mascot intro before the clip (src/mascot_intro.ts); the clip starts introLead() later. */
  intro?: IntroRender | null;
  /** The animated intro's punch-in on the video (src/intro_anim.ts); its layer goes in `overlays`. */
  introZoom?: { zoom: NonNullable<IntroAnimSpec['zoom']>; duration: number } | null;
}

/**
 * Audio of a render: voice (input 0), the music bed (input 1) and the intro's sounds (the narrated
 * intro's voice, its "ding" and the hand-over whoosh), with the voice pushed back by `lead` when there is an intro. Null = map
 * the source audio as is.
 */
function audioGraph(dur: number, music: MusicMix | null | undefined, voiceChannels: number, intro: IntroRender | null, lead: number): string | null {
  let main: string | null = null;
  if (music) main = musicAudioGraph(music, dur, voiceChannels, lead);
  else if (intro && voiceChannels > 0) main = `[0:a:0]${toStereo(voiceChannels)},adelay=delays=${Math.round(lead * 1000)}:all=1[aout]`;
  const sfx: Array<[string, string]> = [];
  // The narrated intro's voice: from 0, ending (faded) where the clip's own sound starts.
  if (intro?.audio) sfx.push(['ivoice', introAudioSource(intro.file, lead)]);
  if (intro && intro.dingAt !== null) sfx.push(['ding', dingSource(intro.dingAt)]);
  if (intro && intro.whooshAt != null) sfx.push(['whoosh', whooshSource(intro.whooshAt)]);
  if (!sfx.length) return main;
  const total = (dur + lead).toFixed(3);
  if (!main && sfx.length === 1) return `${sfx[0]![1]},apad=whole_dur=${total}[aout]`;
  const labels = sfx.map(([l]) => `[${l}]`).join('');
  const sources = sfx.map(([l, s]) => `${s}[${l}]`).join(';');
  if (!main) return `${sources};${labels}amix=inputs=${sfx.length}:duration=longest:dropout_transition=0:normalize=0,apad=whole_dur=${total}[aout]`;
  return `${main.replace(/\[aout\]$/, '[amain]')};${sources};[amain]${labels}amix=inputs=${sfx.length + 1}:duration=first:dropout_transition=0:normalize=0[aout]`;
}

export function renderArgs(source: string, clip: ClipRange, plan: ReframePlan, out: string, extras: RenderExtras = {}): string[] {
  const dur = clip.end - clip.start;
  const music = extras.music;
  const broll = extras.broll ?? [];
  const intro = extras.intro ?? null;
  const lead = intro ? introLead(intro) : 0;
  const seek = Math.max(0, clip.start + (extras.sourceOffsetS ?? 0));
  const inputs = ['-ss', seek.toFixed(3), '-t', dur.toFixed(3), '-i', source];
  if (music) inputs.push('-stream_loop', '-1', '-ss', music.offsetS.toFixed(2), '-i', music.file);
  // Cutaways sit between the reframed video and the captions, so captions stay on top.
  const firstStock = music ? 2 : 1;
  for (const b of broll) inputs.push('-ss', b.offsetS.toFixed(2), '-t', (b.end - b.start + 0.2).toFixed(2), '-i', b.file);
  const stocked = withBroll(planGraph(plan), broll, firstStock, OUT_W, OUT_H, plan.kind === 'filter' ? plan.card : undefined);
  // The intro's punch-in moves the picture only: captions, banner and overlays go on after it.
  const withStock = extras.introZoom ? withIntroZoom(stocked, extras.introZoom.zoom, extras.introZoom.duration, RENDER_PARAMS.fps) : stocked;
  // The intro's background is the clip's first frame before captions and overlays ([ifrz]).
  const base = intro ? `${withStock.replace(/\[v\]$/, '[vraw]')};[vraw]split=2[ifrz][v]` : withStock;
  const finished = withOverlays(extras.assName ? withSubtitles(base, extras.assName) : base, extras.overlays ?? []);
  const video = intro ? introVideoGraph(finished, intro, RENDER_PARAMS.fps) : finished;
  const audio = audioGraph(dur, music, extras.voiceChannels ?? 2, intro, lead);
  const graph = audio ? `${video};${audio}` : video;
  return [
    '-y',
    ...inputs,
    '-filter_complex', graph,
    '-map', '[v]', '-map', audio ? '[aout]' : '0:a:0?',
    '-t', (dur + lead).toFixed(3),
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
  await runFfmpeg(ffmpeg, args, { durationS: clip.end - clip.start + (extras.intro ? introLead(extras.intro) : 0), onProgress, cwd: assFile ? path.dirname(assFile) : undefined });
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
