import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import YAML from 'yaml';
import { z } from 'zod';
import { projectFolderName, titleFileName } from './export.js';
import { bannerParts } from './layout.js';
import { loadTracks, MUSIC_DIR, toStereo } from './music.js';
import { loadMascotCode } from './overlays.js';
import { ROOT } from './paths.js';
import { loadProjects, projectSettings, variantFor, PROJECTS_FILE } from './projects.js';
import { ReelScene, type ReelSceneOptions } from './reel_scene.js';
import { OUT_H, OUT_W } from './reframe/base.js';
import { exec } from './tools.js';
import { editDistance, normalizeWord, type Word } from './transcript.js';
import { speakScript, TtsSchema, type SpeakOpts } from './tts.js';
import { transcribe, type WhisperSetup } from './whisper.js';

/**
 * Explainer reels: a short vertical video made only of generated graphics and a voice, no source
 * footage (the look of the reference reel instagram De7Fjd3omfT, studied in
 * brands/ingenio-empresario-anime/reference/style.md). A flat page, a caption that builds word by
 * word at the top-left (key words in the accent colour), bold centred title words, UI mock-up cards
 * that pop and slide in (stat card, doubt bubble, phone, chat input, checklist, timeline, comment
 * box) and the brand mascot at the bottom-left acting out every line.
 *
 * Everything comes from a script (profiles/reels/<id>.yaml): lines + [key words] + cards + mascot
 * pose, so another script renders the same template. Timing comes from a recorded voice-over
 * (`voice`, aligned with whisper), a generated one (`tts`, src/tts.ts: word times from ElevenLabs, or
 * whisper on Gemini's audio) or, without either, from an estimated speaking pace (`wpm`).
 * Frames are drawn with @napi-rs/canvas (src/reel_scene.ts) as a pure function of time and piped
 * to ffmpeg; audio = voice + a music bed from music/ + small generated pops on every card.
 */

export const REEL_FPS = 30;
export const REELS_DIR = path.join(ROOT, 'profiles', 'reels');

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

export const CARD_TYPES = ['stat', 'bubble', 'phone', 'chat', 'checklist', 'timeline', 'comment'] as const;
export const CARD_ICONS = ['none', 'euro', 'clock', 'calendar', 'chart', 'key'] as const;

export const CardSchema = z.object({
  type: z.enum(CARD_TYPES),
  /** Small monospace label ("// visitas · desde que se publicó"). */
  label: z.string().max(80).default(''),
  /** Main text (bubble, phone screen, chat input). */
  text: z.string().max(120).default(''),
  /** Big number (stat) or the comment keyword (comment). */
  value: z.string().max(24).default(''),
  unit: z.string().max(16).default(''),
  /** Numbered tag above a bubble ("1 PRIMERO"). */
  tag: z.string().max(24).default(''),
  /** Orange pill (stat corner, timeline/chat stamp). */
  badge: z.string().max(32).default(''),
  /** Heading inside a panel (chat). */
  title: z.string().max(60).default(''),
  icon: z.enum(CARD_ICONS).default('none'),
  chart: z.enum(['none', 'spark', 'bars']).default('none'),
  screen: z.enum(['accent', 'white', 'dark']).default('accent'),
  /** Checklist rows, timeline chips, comment rows. */
  items: z.array(z.string().max(60)).max(8).default([]),
  /** Word of the line (0-based) the card appears on; default: staggered from the line start. */
  at: z.number().int().min(0).optional(),
  /**
   * Card width in the 1080 px frame (the studio's width slider); default: the type's natural width.
   * Kept within what the type can hold (src/reel_scene.ts CARD_WIDTH); the phone keeps its shape.
   */
  w: z.number().int().min(100).max(1080).optional(),
});

export const LineSchema = z.object({
  /** What the voice says; [brackets] = key words in the accent colour. */
  text: z.string().min(1).max(240),
  /** Mascot pose for the line (a POSES name of the brand's mascot; unknown names fall back to talk/idle). */
  pose: z.string().default('talk'),
  /** Bold centred title words ([brackets] = accent). */
  big: z.string().max(40).optional(),
  cards: z.array(CardSchema).max(3).default([]),
  /** Keep the previous line's cards on screen; the new ones stack under them. */
  keep: z.boolean().default(false),
  /** Loose "?" marks around the page (doubt beats). */
  qmarks: z.boolean().default(false),
  /** A short full-screen dark frame right before the line (the reference does it before the CTA). */
  flash: z.boolean().default(false),
  /** Silence after the line, seconds (estimated timing and the generated voice; default 0.3). */
  pause: z.number().min(0).max(3).optional(),
});

export const StyleSchema = z
  .object({
    background: hex.default('#EDE3CF'),
    ink: hex.default('#1C2433'),
    accent: hex.default('#F26B1D'),
    card: hex.default('#FFFFFF'),
    /** Read-ahead caption words and quiet labels. */
    muted: hex.default('#A89E88'),
    panel: hex.default('#1E2738'),
    panelText: hex.default('#E8ECF2'),
    /** Loose "?" marks and other page decoration. */
    decor: hex.default('#D3C5A6'),
  })
  .default({});

export const ReelScriptSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,60}$/, 'id: lowercase letters, digits and dashes'),
  language: z.string().default('es'),
  /** Project id (projects.json): export folder and title variations. */
  project: z.string().nullable().default(null),
  /** Title variations for the export name (the project's own titleVariants win when it has some). */
  titles: z.array(z.string().min(1).max(150)).min(1),
  /** Brand whose mascot narrates (brands/<brand>/mascot/mascot.js); null = no mascot. */
  brand: z.string().nullable().default('ingenio-empresario-anime'),
  /** A file from music/tracks.json, or "none". */
  music: z.string().default('none'),
  /** Music level (dBFS mean); ducked under the voice when there is one. */
  musicDb: z.number().min(-40).max(-6).default(-20),
  /** Recorded voice-over (path, relative to the repo root or absolute); null = silent, estimated timing. */
  voice: z.string().nullable().default(null),
  /** Generated voice-over (src/tts.ts); a recorded `voice` wins when both are set. null = none. */
  tts: TtsSchema.nullable().default(null),
  /** Estimated speaking pace when there is no voice (words per minute). */
  wpm: z.number().min(80).max(260).default(165),
  /** Seconds after the last word. */
  tail: z.number().min(0).max(5).default(1.2),
  flashS: z.number().min(0.05).max(1).default(0.3),
  /** Pops on every card (generated, no files). */
  sfx: z.boolean().default(true),
  style: StyleSchema,
  lines: z.array(LineSchema).min(1).max(40),
});

export type ReelScript = z.infer<typeof ReelScriptSchema>;
export type ReelLine = ReelScript['lines'][number];
export type ReelCard = ReelLine['cards'][number];
export type ReelStyle = ReelScript['style'];

/** Parse and validate a script (YAML text). */
export function parseReelScript(text: string): ReelScript {
  const raw = YAML.parse(text) as unknown;
  const r = ReelScriptSchema.safeParse(raw);
  if (!r.success) throw new Error(`reel script: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return r.data;
}

export function loadReelScript(file: string): ReelScript {
  try {
    return parseReelScript(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`${path.basename(file)}: ${(e as Error).message}`);
  }
}

// ---------------------------------------------------------------- timing

export interface TimedWord {
  text: string;
  /** Key word (accent colour). */
  hi: boolean;
  start: number;
  end: number;
}

export interface TimedLine {
  i: number;
  start: number;
  end: number;
  words: TimedWord[];
  line: ReelLine;
  /** Start of the dark flash before the line (it lasts until `start`), or null. */
  flashAt: number | null;
}

export interface ReelTimeline {
  lines: TimedLine[];
  duration: number;
  /** Where the word times come from: estimated pace, a voice aligned with whisper, or the TTS engine's own timings. */
  source: 'estimate' | 'voice' | 'tts';
}

/**
 * The words of a line, each with its key-word flag: the [bracketed] words, or without brackets the
 * words with digits. Punctuation split off by a bracket ("[SÍ].") sticks to the word before it.
 */
export function lineWords(text: string): Array<{ text: string; hi: boolean }> {
  const out: Array<{ text: string; hi: boolean }> = [];
  const bracketed = /\[[^\]]+\]/.test(text);
  const parts = bracketed ? bannerParts(text) : [{ text: text.replace(/\s+/g, ' ').trim(), hi: false }];
  let glued = false;
  for (const p of parts) {
    p.text.split(/\s+/).forEach((w, i) => {
      if (!w) return;
      const prev = out[out.length - 1];
      // "[SÍ]." -> "SÍ.": a punctuation-only piece right after the previous part, no space between.
      if (i === 0 && glued && prev && /^[^\p{L}\p{N}¿¡]+$/u.test(w)) prev.text += w;
      // "¿[madrugarías]" -> "¿madrugarías": an opening mark before a bracket goes with the word.
      else if (i === 0 && glued && prev && /^[¿¡«"(]+$/.test(prev.text)) Object.assign(prev, { text: prev.text + w, hi: p.hi });
      else out.push({ text: w, hi: p.hi || (!bracketed && /\d/.test(w)) });
    });
    glued = !/\s$/.test(p.text);
  }
  return out;
}

/** The line as plain text (no brackets). */
export const plainText = (text: string) => text.replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim();

/**
 * Rough spoken length of a word in syllables: vowel groups for words, and for numbers about one
 * syllable per digit plus one per group ("60.000" = "se-sen-ta mil"), "€" = "eu-ros".
 */
export function syllables(word: string): number {
  const s = word.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();
  let n = 0;
  if (/\d/.test(s)) {
    for (const g of s.split(/[^0-9]+/).filter(Boolean)) {
      const nz = g.replace(/^0+/, '');
      n += nz ? Math.min(6, 1 + nz.length) : 1;
    }
    if (s.includes('€')) n += 2;
    if (s.includes('%')) n += 3;
    if (/\dk/.test(s)) n += 1;
  }
  n += (s.replace(/[0-9]/g, '').match(/[aeiouy]+/g) ?? []).length;
  return Math.max(1, n);
}

/** Spanish talks at ~2.3 syllables per word. */
const SYLLABLES_PER_WORD = 2.3;
const COMMA_PAUSE = 0.15;
const SENTENCE_PAUSE = 0.28;
const LINE_PAUSE = 0.3;

/** Word times from an estimated pace: the first word on frame 0, pauses at punctuation and between lines. */
export function estimateTimeline(script: ReelScript): ReelTimeline {
  const perSyllable = 60 / (script.wpm * SYLLABLES_PER_WORD);
  const lines: TimedLine[] = [];
  let t = 0;
  script.lines.forEach((line, i) => {
    let flashAt: number | null = null;
    if (line.flash && i > 0) {
      flashAt = t;
      t += script.flashS;
    }
    const words: TimedWord[] = [];
    const ws = lineWords(line.text);
    ws.forEach((w, j) => {
      const d = syllables(w.text) * perSyllable;
      words.push({ ...w, start: r3(t), end: r3(t + d) });
      t += d;
      if (j < ws.length - 1) {
        if (/[,;:]$/.test(w.text)) t += COMMA_PAUSE;
        else if (/[.?!…]$/.test(w.text)) t += SENTENCE_PAUSE;
      }
    });
    lines.push({ i, start: words[0]!.start, end: words[words.length - 1]!.end, words, line, flashAt: flashAt === null ? null : r3(flashAt) });
    t += line.pause ?? LINE_PAUSE;
  });
  const last = lines[lines.length - 1]!;
  return { lines, duration: r3(last.end + script.tail), source: 'estimate' };
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

const sameWord = (a: string, b: string) => a === b || (Math.min(a.length, b.length) > 3 && editDistance(a, b, 1) <= 1);

/**
 * Match the script's words to what whisper heard (longest common subsequence on normalised words,
 * near-misses of one letter allowed): the matched ones get the heard times, null where unmatched.
 */
export function alignWords(script: string[], heard: Array<Pick<Word, 'w' | 'start' | 'end'>>): Array<{ start: number; end: number } | null> {
  const a = script.map(normalizeWord);
  const b = heard.map((h) => normalizeWord(h.w));
  const n = a.length;
  const m = b.length;
  const L = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i]![j] = a[i] && sameWord(a[i]!, b[j]!) ? L[i + 1]![j + 1]! + 1 : Math.max(L[i + 1]![j]!, L[i]![j + 1]!);
  const out: Array<{ start: number; end: number } | null> = new Array(n).fill(null);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[i] && sameWord(a[i]!, b[j]!) && L[i]![j] === L[i + 1]![j + 1]! + 1) {
      out[i] = { start: heard[j]!.start, end: heard[j]!.end };
      i++;
      j++;
    } else if (L[i + 1]![j]! >= L[i]![j + 1]!) i++;
    else j++;
  }
  return out;
}

/**
 * Word times from a recorded voice: aligned words take whisper's times, the others share the gap
 * between their matched neighbours by syllables.
 */
export function voiceTimeline(script: ReelScript, heard: Array<Pick<Word, 'w' | 'start' | 'end'>>, voiceS: number): ReelTimeline {
  const perLine = script.lines.map((l) => lineWords(l.text));
  const flat = perLine.flat();
  const times = alignWords(flat.map((w) => w.text), heard);
  const filled: Array<{ start: number; end: number }> = new Array(flat.length);
  for (let i = 0; i < flat.length; ) {
    if (times[i]) {
      filled[i] = times[i]!;
      i++;
      continue;
    }
    let j = i;
    while (j < flat.length && !times[j]) j++;
    const from = i > 0 ? filled[i - 1]!.end : 0;
    const to = j < flat.length ? times[j]!.start : voiceS;
    const syl = flat.slice(i, j).map((w) => syllables(w.text));
    const total = syl.reduce((s, x) => s + x, 0);
    let t = from;
    for (let k = i; k < j; k++) {
      const d = ((to - from) * syl[k - i]!) / total;
      filled[k] = { start: r3(t), end: r3(t + d) };
      t += d;
    }
    i = j;
  }
  let k = 0;
  const lines: TimedLine[] = [];
  perLine.forEach((ws, i) => {
    const words = ws.map((w) => ({ ...w, ...filled[k++]! }));
    const line = script.lines[i]!;
    const start = words[0]!.start;
    let flashAt: number | null = null;
    if (line.flash && i > 0) flashAt = r3(Math.min(start - 0.1, Math.max(lines[i - 1]!.end, start - script.flashS)));
    lines.push({ i, start, end: words[words.length - 1]!.end, words, line, flashAt });
  });
  return { lines, duration: r3(Math.max(voiceS, lines[lines.length - 1]!.end) + Math.min(script.tail, 0.6)), source: 'voice' };
}

// ---------------------------------------------------------------- transcripts

const srtTime = (s: number) => {
  const ms = Math.round(s * 1000);
  const p = (v: number, n = 2) => String(v).padStart(n, '0');
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`;
};

/** One subtitle cue per line. */
export function toSrt(tl: ReelTimeline): string {
  return tl.lines.map((l, i) => `${i + 1}\n${srtTime(l.start)} --> ${srtTime(l.end)}\n${plainText(l.line.text)}\n`).join('\n');
}

const TIMING_LABEL: Record<ReelTimeline['source'], string> = { voice: 'voice-over (whisper)', tts: 'generated voice (engine word timings)', estimate: 'estimated pace (no voice)' };

/** Timed transcript in the `watch` format: "[m:ss.s] line". */
export function toTranscriptTxt(tl: ReelTimeline, language: string): string {
  const stamp = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, '0')}`;
  return `language: ${language}\ntiming: ${TIMING_LABEL[tl.source]}\n${tl.lines.map((l) => `[${stamp(l.start)}] ${plainText(l.line.text)}`).join('\n')}\n`;
}

// ---------------------------------------------------------------- audio

/** Small generated pops (card entrances) and a low thud (dark flash), as 48 kHz mono 16-bit samples. */
export function sfxSamples(events: Array<{ t: number; kind: 'pop' | 'thud' }>, durationS: number, rate = 48000): Int16Array {
  const out = new Float32Array(Math.ceil(durationS * rate));
  for (const e of events) {
    const len = Math.round((e.kind === 'pop' ? 0.07 : 0.25) * rate);
    const at = Math.round(e.t * rate);
    let phase = 0;
    for (let i = 0; i < len && at + i < out.length; i++) {
      const k = i / len;
      const f = e.kind === 'pop' ? 1100 - 600 * k : 120 - 60 * k;
      phase += (2 * Math.PI * f) / rate;
      const env = Math.min(1, i / (0.003 * rate)) * Math.exp(-k * (e.kind === 'pop' ? 6 : 4));
      out[at + i]! += Math.sin(phase) * env * (e.kind === 'pop' ? 0.16 : 0.35);
    }
  }
  const pcm = new Int16Array(out.length);
  for (let i = 0; i < out.length; i++) pcm[i] = Math.max(-32767, Math.min(32767, Math.round(out[i]! * 32767)));
  return pcm;
}

export function writeWav16(file: string, samples: Int16Array, rate = 48000): void {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(36 + samples.byteLength, 4);
  head.write('WAVEfmt ', 8, 'ascii');
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36, 'ascii');
  head.writeUInt32LE(samples.byteLength, 40);
  fs.writeFileSync(file, Buffer.concat([head, Buffer.from(samples.buffer, samples.byteOffset, samples.byteLength)]));
}

// ---------------------------------------------------------------- render

export interface ReelTools {
  ffmpeg: string;
  ffprobe?: string | null;
  whisper?: WhisperSetup | null;
  /** fetch/env for the TTS engines (tests); default the global fetch and process.env. */
  tts?: SpeakOpts;
}

export interface ReelRenderResult {
  dir: string;
  mp4: string;
  srt: string;
  txt: string;
  poster: string;
  timeline: ReelTimeline;
  /** What was missing or fell back (no voice, no mascot, unknown pose, missing track). */
  notes: string[];
}

const resolveIn = (p: string) => (path.isAbsolute(p) ? p : path.join(ROOT, p));

async function mediaDuration(ffmpeg: string, ffprobe: string | null | undefined, file: string): Promise<number> {
  if (ffprobe) {
    const r = await exec(ffprobe, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', file]);
    const d = Number(r.stdout.trim());
    if (Number.isFinite(d) && d > 0) return d;
  }
  const r = await exec(ffmpeg, ['-hide_banner', '-i', file]);
  const m = /Duration:\s*(\d+):(\d+):([\d.]+)/.exec(r.stderr);
  if (!m) throw new Error(`could not read the duration of ${file}`);
  return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** The voice track the reel mixes: the recorded `voice` (it wins), the generated <workDir>/tts.wav, or none. */
export function reelVoiceFile(script: ReelScript, workDir: string): string | null {
  if (script.voice) return resolveIn(script.voice);
  if (script.tts) return path.join(workDir, 'tts.wav');
  return null;
}

/**
 * Timing for a script: from its recorded voice-over (whisper); else from its generated voice
 * (the engine's word times, or whisper when it gives none); else estimated.
 */
export async function reelTimeline(script: ReelScript, tools: ReelTools, workDir: string, notes: string[]): Promise<ReelTimeline> {
  if (!script.voice && script.tts) {
    const r = await speakScript(script, workDir, tools.tts);
    notes.push(`generated voice: ${script.tts.engine} "${script.tts.voice}"${r.cached ? ' (cached)' : ` (${r.spoken} of ${script.lines.length} lines spoken, the rest cached)`}`);
    if (r.words) return { ...voiceTimeline(script, r.words, r.durationS), source: 'tts' };
    return whisperTimeline(script, tools, workDir, notes, r.wav, r.durationS);
  }
  if (!script.voice) return estimateTimeline(script);
  const voice = resolveIn(script.voice);
  if (!fs.existsSync(voice)) throw new Error(`voice-over not found: ${script.voice}`);
  return whisperTimeline(script, tools, workDir, notes, voice, await mediaDuration(tools.ffmpeg, tools.ffprobe, voice));
}

/** Word times from whisper on a voice file (words spread evenly when whisper is missing). */
async function whisperTimeline(script: ReelScript, tools: ReelTools, workDir: string, notes: string[], voice: string, voiceS: number): Promise<ReelTimeline> {
  if (!tools.whisper) {
    notes.push('whisper.cpp missing: words spread evenly over the voice-over');
    return voiceTimeline(script, [], voiceS);
  }
  const wav = path.join(workDir, 'voice16k.wav');
  const a = await exec(tools.ffmpeg, ['-v', 'error', '-y', '-i', voice, '-vn', '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav]);
  if (a.code !== 0) throw new Error(`could not read the voice-over: ${a.stderr.slice(-300)}`);
  const t = await transcribe(wav, path.join(workDir, 'voice'), { setup: tools.whisper, language: script.language, dtw: null, prompt: null, maxContext: 0, durationS: voiceS });
  return voiceTimeline(script, t.segments.flatMap((s) => s.words), voiceS);
}

/**
 * Render a script to `outDir`: reel.mp4 (1080x1920, 30 fps, H.264 + AAC), reel.srt, reel.txt,
 * poster.jpg and timeline.json.
 */
export async function renderReel(
  script: ReelScript,
  tools: ReelTools,
  outDir: string,
  opts: {
    onProgress?: (fraction: number) => void;
    /** Scene options from the timing and the voice track (the narrated mascot intro). */
    scene?: (timeline: ReelTimeline, voiceFile: string | null) => ReelSceneOptions;
    /** Length from the timing, instead of the script's tail (the narrated intro ends at its hand-over). */
    duration?: (timeline: ReelTimeline) => number;
  } = {},
): Promise<ReelRenderResult> {
  fs.mkdirSync(outDir, { recursive: true });
  const notes: string[] = [];
  const timed = await reelTimeline(script, tools, outDir, notes);
  const timeline = opts.duration ? { ...timed, duration: r3(opts.duration(timed)) } : timed;
  const voiceFile = reelVoiceFile(script, outDir);
  if (!voiceFile) notes.push('no voice-over: silent voice track, captions timed to an estimated pace');
  else if (script.voice && script.tts) notes.push('both voice and tts set: used the recorded voice');

  let mascot: string | null = null;
  if (script.brand) {
    mascot = loadMascotCode(script.brand);
    if (!mascot) notes.push(`brand "${script.brand}" has no mascot: rendered without one`);
  }
  const scene = new ReelScene(script, timeline, mascot, createCanvas(8, 8).getContext('2d'), opts.scene?.(timeline, voiceFile) ?? {});
  notes.push(...scene.notes);

  const files ={ mp4: path.join(outDir, 'reel.mp4'), srt: path.join(outDir, 'reel.srt'), txt: path.join(outDir, 'reel.txt'), poster: path.join(outDir, 'poster.jpg') };
  fs.writeFileSync(files.srt, toSrt(timeline));
  fs.writeFileSync(files.txt, toTranscriptTxt(timeline, script.language));
  fs.writeFileSync(path.join(outDir, 'timeline.json'), JSON.stringify({ id: script.id, source: timeline.source, duration: timeline.duration, lines: timeline.lines.map((l) => ({ start: l.start, end: l.end, flashAt: l.flashAt, text: l.line.text, words: l.words })) }, null, 1));

  // Audio inputs after the piped frames (input 0): sfx, music, voice.
  const D = timeline.duration;
  const inputs: string[] = [];
  const chains: string[] = [];
  const mix: string[] = [];
  let idx = 1;
  if (script.sfx) {
    const wav = path.join(outDir, 'sfx.wav');
    writeWav16(wav, sfxSamples(scene.sfxEvents(), D));
    inputs.push('-i', wav);
    chains.push(`[${idx}:a:0]${toStereo(1)}[sfx]`);
    mix.push('[sfx]');
    idx++;
  }
  let voiceLabel: string | null = null;
  if (script.music !== 'none') {
    const track = loadTracks().find((t) => t.file === script.music);
    if (!track) notes.push(`music "${script.music}" not in music/tracks.json: no music`);
    else {
      inputs.push('-stream_loop', '-1', '-i', path.join(MUSIC_DIR, track.file));
      const gain = Math.round((script.musicDb - (track.meanDb ?? -20)) * 10) / 10;
      chains.push(`[${idx}:a:0]${toStereo(track.channels)},volume=${gain}dB,atrim=0:${D.toFixed(3)},afade=t=in:st=0:d=0.4,afade=t=out:st=${Math.max(0, D - 1).toFixed(3)}:d=1[bed0]`);
      idx++;
    }
  }
  if (voiceFile) {
    inputs.push('-i', voiceFile);
    chains.push(`[${idx}:a:0]${toStereo(2)},apad,atrim=0:${D.toFixed(3)},asplit=2[voice][key]`);
    voiceLabel = '[voice]';
    idx++;
  }
  if (chains.some((c) => c.endsWith('[bed0]'))) {
    if (voiceLabel) chains.push('[bed0][key]sidechaincompress=threshold=0.015:ratio=10:attack=15:release=350[bed]');
    else chains.push('[bed0]anull[bed]');
    mix.push('[bed]');
  } else if (voiceLabel) chains.push('[key]anullsink');
  if (voiceLabel) mix.push(voiceLabel);
  const audioGraph = mix.length
    ? `${chains.join(';')};${mix.join('')}amix=inputs=${mix.length}:duration=longest:dropout_transition=0:normalize=0,apad,atrim=0:${D.toFixed(3)}[aout]`
    : null;

  const args = [
    '-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${OUT_W}x${OUT_H}`, '-r', String(REEL_FPS), '-i', 'pipe:0',
    ...inputs,
    ...(audioGraph ? ['-filter_complex', audioGraph, '-map', '0:v', '-map', '[aout]', '-c:a', 'aac', '-b:a', '192k', '-ar', '48000'] : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo', '-map', '0:v', '-map', `${idx}:a`, '-c:a', 'aac', '-shortest']),
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    '-t', D.toFixed(3),
    `${files.mp4}.part.mp4`,
  ];
  const child = spawn(tools.ffmpeg, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  const err: string[] = [];
  child.stderr.setEncoding('utf8').on('data', (d: string) => err.push(d));
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}: ${err.join('').slice(-800)}`))));
  });
  const canvas = createCanvas(OUT_W, OUT_H);
  const ctx = canvas.getContext('2d');
  const n = Math.round(D * REEL_FPS);
  const posterFrame = Math.min(n - 1, Math.round(scene.posterTime() * REEL_FPS));
  try {
    for (let i = 0; i < n; i++) {
      scene.draw(ctx, i / REEL_FPS);
      if (i === posterFrame) fs.writeFileSync(files.poster, await canvas.encode('jpeg', 88));
      const px = Buffer.from(ctx.getImageData(0, 0, OUT_W, OUT_H).data.buffer);
      if (!child.stdin.write(px)) await new Promise((r) => child.stdin.once('drain', r));
      if (opts.onProgress && i % 15 === 0) opts.onProgress(i / n);
    }
  } catch (e) {
    child.stdin.destroy();
    child.kill();
    await done.catch(() => {});
    fs.rmSync(`${files.mp4}.part.mp4`, { force: true });
    throw e;
  }
  child.stdin.end();
  await done;
  fs.renameSync(`${files.mp4}.part.mp4`, files.mp4);
  return { dir: outDir, ...files, timeline, notes };
}

// ---------------------------------------------------------------- export

export interface ReelExportRow {
  n: number;
  id: string;
  /** Base file name (no extension): the .mp4, .srt, .txt and .jpg share it. */
  name: string;
  title: string;
  durationS: number;
  timing: ReelTimeline['source'];
  exportedAt: string;
}

/**
 * Copy a rendered reel to exports/<Project>/reels/ named by the project's export rule
 * (`exportName`, default "{n}- {variant}"): {n} numbers the reels in that folder (a re-render keeps
 * its number), {variant} is the project's title variation for that number, or the script's own
 * `titles` when the project has none. Never a bare title. The transcript (.srt + .txt) and the
 * poster go next to the video; reels.json records which file is which script.
 */
export function exportReel(o: { render: Pick<ReelRenderResult, 'mp4' | 'srt' | 'txt' | 'poster' | 'timeline'>; script: ReelScript; exportsRoot?: string; projectsFile?: string }): { dir: string; row: ReelExportRow; files: string[] } {
  const project = o.script.project ? loadProjects(o.projectsFile ?? PROJECTS_FILE).find((p) => p.id === o.script.project) ?? null : null;
  if (o.script.project && !project) throw new Error(`unknown project "${o.script.project}" (projects.json)`);
  const settings = projectSettings(project);
  const dir = path.join(o.exportsRoot ?? path.join(ROOT, 'exports'), projectFolderName(project?.name ?? null), 'reels');
  fs.mkdirSync(dir, { recursive: true });
  const manifest = path.join(dir, 'reels.json');
  const rows: ReelExportRow[] = fs.existsSync(manifest) ? ((JSON.parse(fs.readFileSync(manifest, 'utf8')) as { reels?: ReelExportRow[] }).reels ?? []) : [];
  const prev = rows.find((r) => r.id === o.script.id);
  const n = prev?.n ?? rows.reduce((m, r) => Math.max(m, r.n), 0) + 1;
  const list = settings.titleVariants.length ? settings.titleVariants : o.script.titles.map(plainText);
  const variant = plainText(variantFor({ titleVariants: list }, n, list[0]!));
  let template = settings.exportName || '{n}- {variant}';
  if (!template.includes('{n}')) template = `{n}- ${template}`;
  const name = titleFileName(template.replace(/\{n\}/g, String(n)).replace(/\{variant\}/g, variant).replace(/\{title\}/g, variant), 120);
  if (prev && prev.name !== name) for (const ext of ['.mp4', '.srt', '.txt', '.jpg']) fs.rmSync(path.join(dir, prev.name + ext), { force: true });
  const files: string[] = [];
  for (const [src, ext] of [
    [o.render.mp4, '.mp4'],
    [o.render.srt, '.srt'],
    [o.render.txt, '.txt'],
    [o.render.poster, '.jpg'],
  ] as const) {
    if (!fs.existsSync(src)) continue;
    const dest = path.join(dir, name + ext);
    fs.copyFileSync(src, dest);
    files.push(dest);
  }
  const row: ReelExportRow = { n, id: o.script.id, name, title: variant, durationS: Math.round(o.render.timeline.duration * 10) / 10, timing: o.render.timeline.source, exportedAt: new Date().toISOString() };
  const next = [...rows.filter((r) => r.id !== o.script.id), row].sort((a, b) => a.n - b.n);
  fs.writeFileSync(manifest, JSON.stringify({ updatedAt: row.exportedAt, reels: next }, null, 2));
  return { dir, row, files };
}
