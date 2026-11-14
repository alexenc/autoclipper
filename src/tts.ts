import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

/**
 * Generated voice-over for explainer reels (src/reel.ts), so a reel can have a narrator without
 * recording one. ElevenLabs is the main engine: its /with-timestamps endpoint returns the time of
 * every character, so the captions sync to the word without running whisper. Gemini is the backup:
 * it returns audio only, and the reel then aligns it with whisper like a recorded voice-over.
 *
 * The API keys come from the environment (.env: ELEVENLABS_API_KEY / GEMINI_API_KEY) and are never
 * logged. Every line is spoken and cached on its own (<outDir>/tts/<key>.wav, keyed by everything
 * that changes that line's voice), then the lines are joined into <outDir>/tts.wav with a pause
 * between them: editing one line re-speaks only that line (credits), a re-render costs nothing.
 * ElevenLabs gets the neighbouring lines as previous_text/next_text so the joins sound continuous;
 * that context is left out of the key, so a neighbour's edit doesn't re-speak a line.
 */

export const TTS_ENGINES = ['elevenlabs', 'gemini'] as const;
export type TtsEngine = (typeof TTS_ENGINES)[number];

export const TtsSchema = z.object({
  engine: z.enum(TTS_ENGINES),
  /** ElevenLabs voice_id, or a Gemini prebuilt voice name ("Kore"). */
  voice: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/, 'voice: a voice id or name (letters, digits, - and _)'),
  /** Model id; default eleven_v4 / gemini-3.8-flash-tts. */
  model: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/).optional(),
  /** Gemini: how to speak ("energetic, close to the mic"). ElevenLabs: a number 0-1 (voice_settings.style). */
  style: z.string().max(200).optional(),
  /** Speaking speed (ElevenLabs voice_settings.speed; for Gemini it becomes part of the style). */
  speed: z.number().min(0.7).max(1.2).default(1),
  /** ElevenLabs voice_settings.stability (0-1, lower = more expressive); unset = the voice's own. */
  stability: z.number().min(0).max(1).optional(),
  /** ElevenLabs voice_settings.similarity_boost (0-1); unset = the voice's own. */
  similarity: z.number().min(0).max(1).optional(),
});

export type TtsOptions = z.infer<typeof TtsSchema>;

export const TTS_DEFAULT_MODEL: Record<TtsEngine, string> = { elevenlabs: 'eleven_v4', gemini: 'gemini-3.8-flash-tts' };
export const TTS_KEY_ENV: Record<TtsEngine, string> = { elevenlabs: 'ELEVENLABS_API_KEY', gemini: 'GEMINI_API_KEY' };

/** A spoken word with its time in the generated audio, seconds. */
export interface TtsWord {
  w: string;
  start: number;
  end: number;
}

export interface TtsResult {
  wav: string;
  durationS: number;
  /** Word times from the engine (ElevenLabs), or null when it gives none (Gemini): align with whisper. */
  words: TtsWord[] | null;
  /** True when no line had to be spoken (all from the cache). */
  cached: boolean;
  /** Lines sent to the engine this time (each one costs credits). */
  spoken: number;
  /** Where each line sits in tts.wav, and whether it came from the cache. */
  lines: Array<{ start: number; end: number; cached: boolean }>;
}

type Fetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

export interface SpeakOpts {
  fetch?: Fetch;
  env?: NodeJS.ProcessEnv;
  /** Called after each line is ready (i, cached), for progress. */
  onLine?: (i: number, cached: boolean) => void;
  /** Where the spoken lines are cached (default <outDir>/tts/). */
  cacheDir?: string;
}

/** Pause between two spoken lines when the line before sets none (`pause`), seconds. */
export const TTS_LINE_GAP_S = 0.3;

/**
 * What the engine reads: the lines without brackets, the [key words] in CAPITALS (both engines
 * stress them), one line per line break.
 */
export function ttsText(lines: Array<{ text: string }>): string {
  return lines
    .map((l) => l.text.replace(/\[([^\]]*)\]/g, (_, w: string) => w.toUpperCase()).replace(/[[\]]/g, '').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
    .join('\n');
}

export function ttsCacheKey(tts: TtsOptions, text: string): string {
  const model = tts.model ?? TTS_DEFAULT_MODEL[tts.engine];
  return crypto.createHash('sha1').update([tts.engine, tts.voice, model, tts.style ?? '', tts.speed, tts.stability ?? '', tts.similarity ?? '', text].join('|')).digest('hex');
}

/** A script line as the TTS code needs it (a reel line has more fields; these are the ones that change the voice track). */
export interface TtsLine {
  text: string;
  /** Silence after the line, seconds (default TTS_LINE_GAP_S). */
  pause?: number;
  /** A dark flash before the line: the pause before it grows by `flashS`. */
  flash?: boolean;
}

export interface TtsScript {
  tts: TtsOptions | null;
  lines: TtsLine[];
  flashS?: number;
}

/**
 * Per line: what is sent, its cache key and files (<cacheDir>/<key>.wav + .json, default
 * <outDir>/tts/), and whether it is cached. A shared `cacheDir` lets several renders reuse lines.
 */
export function ttsLinePlan(script: TtsScript, outDir: string, cacheDir = path.join(outDir, 'tts')): Array<{ i: number; text: string; key: string; wav: string; meta: string; cached: boolean }> {
  const tts = script.tts;
  if (!tts) return [];
  return script.lines.map((l, i) => {
    const text = ttsText([l]);
    const key = ttsCacheKey(tts, text);
    const wav = path.join(cacheDir, `${key}.wav`);
    const meta = path.join(cacheDir, `${key}.json`);
    return { i, text, key, wav, meta, cached: readLineMeta(meta, key) !== null && fs.existsSync(wav) };
  });
}

/** Silence before each line (0 for the first): the previous line's pause, plus the flash before a flash line. */
export function ttsGaps(script: TtsScript): number[] {
  return script.lines.map((l, i) => (i === 0 ? 0 : (script.lines[i - 1]!.pause ?? TTS_LINE_GAP_S) + (l.flash ? (script.flashS ?? 0.3) : 0)));
}

interface LineMeta {
  key: string;
  durationS: number;
  rate: number;
  words: TtsWord[] | null;
}

function readLineMeta(file: string, key: string): LineMeta | null {
  try {
    const m = JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<LineMeta>;
    return m.key === key && typeof m.durationS === 'number' && typeof m.rate === 'number' ? (m as LineMeta) : null;
  } catch {
    return null;
  }
}

/** Lay the lines end to end with their gaps: each line's span and the words shifted to the joined time. */
function joinTimes(metas: LineMeta[], gaps: number[]): { lines: Array<{ start: number; end: number }>; words: TtsWord[] | null; durationS: number } {
  let t = 0;
  const lines: Array<{ start: number; end: number }> = [];
  let words: TtsWord[] | null = [];
  metas.forEach((m, i) => {
    t += gaps[i] ?? 0;
    lines.push({ start: r3(t), end: r3(t + m.durationS) });
    if (!m.words) words = null;
    else words?.push(...m.words.map((w) => ({ w: w.w, start: r3(w.start + t), end: r3(w.end + t) })));
    t += m.durationS;
  });
  return { lines, words, durationS: r3(t) };
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/**
 * The voice track as it would be joined from the cache, without speaking anything: null when a line
 * is not spoken yet. For quick previews (no credits).
 */
export function cachedVoice(script: TtsScript, outDir: string): { durationS: number; words: TtsWord[] | null; lines: Array<{ start: number; end: number }> } | null {
  const plan = ttsLinePlan(script, outDir);
  if (!plan.length || plan.some((p) => !p.cached)) return null;
  const metas = plan.map((p) => readLineMeta(p.meta, p.key)!);
  return joinTimes(metas, ttsGaps(script));
}

/** ElevenLabs' per-character alignment to words: a word runs from its first to its last character. */
export function alignmentToWords(a: { characters: string[]; character_start_times_seconds: number[]; character_end_times_seconds: number[] }): TtsWord[] {
  const out: TtsWord[] = [];
  let cur: TtsWord | null = null;
  a.characters.forEach((ch, i) => {
    if (/^\s*$/.test(ch)) {
      cur = null;
      return;
    }
    const start = a.character_start_times_seconds[i] ?? 0;
    const end = a.character_end_times_seconds[i] ?? start;
    if (!cur) {
      cur = { w: ch, start, end };
      out.push(cur);
    } else {
      cur.w += ch;
      cur.end = Math.max(cur.end, end);
    }
  });
  return out.map((w) => ({ w: w.w, start: Math.round(w.start * 1000) / 1000, end: Math.round(w.end * 1000) / 1000 }));
}

/** 16-bit mono PCM to a WAV file; returns its duration. */
function writePcmWav(file: string, pcm: Buffer, rate: number): number {
  const head = Buffer.alloc(44);
  head.write('RIFF', 0, 'ascii');
  head.writeUInt32LE(36 + pcm.length, 4);
  head.write('WAVEfmt ', 8, 'ascii');
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36, 'ascii');
  head.writeUInt32LE(pcm.length, 40);
  fs.writeFileSync(file, Buffer.concat([head, pcm]));
  return pcm.length / (rate * 2);
}

/** The PCM samples and format of a WAV (fmt + data chunks). */
export function readPcmWav(buf: Buffer): { rate: number; channels: number; bits: number; pcm: Buffer } {
  if (buf.length < 12 || buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('not a WAV file');
  let fmt: { rate: number; channels: number; bits: number } | null = null;
  for (let p = 12; p + 8 <= buf.length; ) {
    const id = buf.toString('ascii', p, p + 4);
    const size = buf.readUInt32LE(p + 4);
    if (id === 'fmt ') fmt = { channels: buf.readUInt16LE(p + 10), rate: buf.readUInt32LE(p + 12), bits: buf.readUInt16LE(p + 22) };
    if (id === 'data') {
      if (!fmt) break;
      // Streams can leave the size at 0 / 0xFFFFFFFF: then the rest of the file is the data.
      const len = size === 0 || size === 0xffffffff || p + 8 + size > buf.length ? buf.length - p - 8 : size;
      return { ...fmt, pcm: buf.subarray(p + 8, p + 8 + len) };
    }
    p += 8 + size + (size % 2);
  }
  throw new Error('WAV without fmt/data chunks');
}

/** Duration of a PCM WAV from its header (fmt byte rate, data size). */
export function wavDurationS(buf: Buffer): number {
  const w = readPcmWav(buf);
  return w.pcm.length / (w.rate * w.channels * (w.bits / 8));
}

async function failure(engine: string, res: { status: number; text(): Promise<string> }): Promise<Error> {
  const body = (await res.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 300);
  return new Error(`${engine} TTS failed (HTTP ${res.status})${body ? `: ${body}` : ''}`);
}

interface Context {
  previous?: string;
  next?: string;
}

async function elevenlabs(tts: TtsOptions, text: string, key: string, wav: string, fetchFn: Fetch, context: Context = {}): Promise<{ durationS: number; words: TtsWord[] | null; rate: number }> {
  const rate = 24000;
  const settings: Record<string, number> = { speed: tts.speed };
  const style = tts.style !== undefined ? Number(tts.style) : NaN;
  if (Number.isFinite(style)) settings.style = Math.min(1, Math.max(0, style));
  if (tts.stability !== undefined) settings.stability = tts.stability;
  if (tts.similarity !== undefined) settings.similarity_boost = tts.similarity;
  const res = await fetchFn(`https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(tts.voice)}/with-timestamps?output_format=pcm_${rate}`, {
    method: 'POST',
    headers: { 'xi-api-key': key, 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({
      text,
      model_id: tts.model ?? TTS_DEFAULT_MODEL.elevenlabs,
      voice_settings: settings,
      ...(context.previous ? { previous_text: context.previous } : {}),
      ...(context.next ? { next_text: context.next } : {}),
    }),
  });
  if (!res.ok) throw await failure('ElevenLabs', res);
  const j = (await res.json()) as {
    audio_base64?: string;
    alignment?: Parameters<typeof alignmentToWords>[0] | null;
    normalized_alignment?: Parameters<typeof alignmentToWords>[0] | null;
  };
  if (!j.audio_base64) throw new Error('ElevenLabs TTS returned no audio');
  const durationS = writePcmWav(wav, Buffer.from(j.audio_base64, 'base64'), rate);
  // The alignment on the text as sent matches the script's words; the normalised one ("sesenta mil") would not.
  const a = j.alignment ?? j.normalized_alignment ?? null;
  const words = a?.characters?.length ? alignmentToWords(a) : null;
  return { durationS, words: words?.length ? words : null, rate };
}

async function gemini(tts: TtsOptions, text: string, key: string, wav: string, fetchFn: Fetch): Promise<{ durationS: number; words: null; rate: number }> {
  const model = tts.model ?? TTS_DEFAULT_MODEL.gemini;
  // Gemini has no speed setting: the pace goes into the style, next to the human's own words.
  const pace = tts.speed === 1 ? '' : tts.speed > 1 ? `speaking about ${Math.round((tts.speed - 1) * 100)}% faster than normal` : `speaking about ${Math.round((1 - tts.speed) * 100)}% slower than normal`;
  const style = [tts.style?.trim(), pace].filter(Boolean).join(', ');
  const res = await fetchFn(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
    method: 'POST',
    headers: { 'x-goog-api-key': key, 'content-type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text, ...(style ? { speech_metadata: { style } } : {}) }] }],
      generationConfig: { responseModalities: ['AUDIO'], speechConfig: { voiceConfig: { voice: tts.voice } } },
    }),
  });
  if (!res.ok) throw await failure('Gemini', res);
  const j = (await res.json()) as { candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { mimeType?: string; data?: string } }> } }> };
  const part = j.candidates?.[0]?.content?.parts?.find((p) => p.inlineData?.data)?.inlineData;
  if (!part?.data) throw new Error('Gemini TTS returned no audio');
  const bytes = Buffer.from(part.data, 'base64');
  // Newer models answer a WAV; older ones raw 16-bit PCM ("audio/L16;codec=pcm;rate=24000").
  if (bytes.toString('ascii', 0, 4) === 'RIFF') {
    const w = readPcmWav(bytes);
    if (w.channels !== 1 || w.bits !== 16) throw new Error(`Gemini TTS returned ${w.channels}-channel ${w.bits}-bit audio; expected 16-bit mono`);
    return { durationS: writePcmWav(wav, w.pcm, w.rate), words: null, rate: w.rate };
  }
  const rate = Number(/rate=(\d+)/i.exec(part.mimeType ?? '')?.[1] ?? 24000);
  return { durationS: writePcmWav(wav, bytes, rate), words: null, rate };
}

/** The API key for an engine from the environment, or a clear error naming the .env variable (never the value). */
export function ttsApiKey(engine: TtsEngine, env: NodeJS.ProcessEnv = process.env): string {
  const name = TTS_KEY_ENV[engine];
  const key = env[name];
  if (!key) throw new Error(`${name} is not set: add it to .env to use tts engine "${engine}"`);
  return key;
}

/**
 * Speak a script's lines into <outDir>/tts.wav: each line from its own cache entry, or spoken now
 * when it has none (only those cost credits), then joined with the gaps of ttsGaps(). The key is
 * only needed when some line must be spoken. Throws when it is missing or the engine answers an error.
 */
export async function speakScript(script: TtsScript, outDir: string, opts: SpeakOpts = {}): Promise<TtsResult> {
  const tts = script.tts;
  if (!tts) throw new Error('script has no tts');
  const plan = ttsLinePlan(script, outDir, opts.cacheDir);
  const fetchFn = opts.fetch ?? (globalThis.fetch as unknown as Fetch);
  const todo = plan.filter((p) => !p.cached);
  const apiKey = todo.length ? ttsApiKey(tts.engine, opts.env) : '';
  fs.mkdirSync(opts.cacheDir ?? path.join(outDir, 'tts'), { recursive: true });
  const metas: LineMeta[] = [];
  let spoken = 0;
  for (const p of plan) {
    let m = p.cached ? readLineMeta(p.meta, p.key) : null;
    if (!m) {
      const context = { previous: plan[p.i - 1]?.text, next: plan[p.i + 1]?.text };
      fs.rmSync(p.meta, { force: true });
      const r = tts.engine === 'elevenlabs' ? await elevenlabs(tts, p.text, apiKey, p.wav, fetchFn, context) : await gemini(tts, p.text, apiKey, p.wav, fetchFn);
      m = { key: p.key, durationS: r.durationS, rate: r.rate, words: r.words };
      fs.writeFileSync(p.meta, JSON.stringify({ ...m, engine: tts.engine, voice: tts.voice, model: tts.model ?? TTS_DEFAULT_MODEL[tts.engine], text: p.text }, null, 1));
      spoken++;
    }
    metas.push(m);
    opts.onLine?.(p.i, p.cached);
  }
  const rate = metas[0]!.rate;
  if (metas.some((m) => m.rate !== rate)) throw new Error('the cached lines have different sample rates: delete work/reels/<id>/tts/ and generate the voice again');
  const gaps = ttsGaps(script);
  const joined = joinTimes(metas, gaps);
  // The joined track: silence, line, silence, line... (16-bit mono at the engine's rate).
  const parts: Buffer[] = [];
  plan.forEach((p, i) => {
    parts.push(Buffer.alloc(Math.round((gaps[i] ?? 0) * rate) * 2));
    parts.push(readPcmWav(fs.readFileSync(p.wav)).pcm);
  });
  const wav = path.join(outDir, 'tts.wav');
  const durationS = writePcmWav(wav, Buffer.concat(parts), rate);
  fs.writeFileSync(path.join(outDir, 'tts.json'), JSON.stringify({ keys: plan.map((p) => p.key), gaps, durationS, lines: joined.lines, words: joined.words }, null, 1));
  return { wav, durationS, words: joined.words, cached: spoken === 0, spoken, lines: joined.lines.map((l, i) => ({ ...l, cached: plan[i]!.cached })) };
}

/** A voice the engine offers. */
export interface TtsVoice {
  id: string;
  name: string;
  /** Accent, gender, use... as the engine labels it. */
  labels: string;
  previewUrl: string | null;
  /** Where it comes from: the account's own voices, or ElevenLabs' public voice library (usable by id on paid plans). */
  source?: 'account' | 'library';
}

/** Gemini's prebuilt voices (no list endpoint): a few known names. */
export const GEMINI_VOICES = ['Kore', 'Puck', 'Charon', 'Fenrir', 'Aoede', 'Zephyr', 'Leda', 'Orus'];

/**
 * Spanish voices are Spain Spanish (castellano, es-ES), never Latin American: the human's call. A
 * voice counts when ElevenLabs tags it with the es-ES locale or a Spain accent ("peninsular",
 * "andalusian"...), on the voice itself or on one of its verified languages. A bare "spanish" accent
 * says nothing about the country, so it does not count.
 */
export const SPAIN_LOCALE = 'es-ES';
const SPAIN_ACCENT = /\b(peninsular|castilian|castellano|spain|españa|espana|european spanish|andalu\w*|madrile\w*|canari\w*)\b/i;

interface ElevenVoice {
  voice_id?: string;
  name?: string;
  category?: string;
  accent?: string;
  locale?: string | null;
  language?: string | null;
  gender?: string;
  age?: string;
  descriptive?: string;
  use_case?: string;
  labels?: Record<string, string>;
  verified_languages?: Array<{ language?: string; accent?: string | null; locale?: string | null }> | null;
  preview_url?: string | null;
}

/** True when ElevenLabs' metadata places the voice in Spain (es-ES locale or a Spain accent). */
export function isSpainSpanish(v: ElevenVoice): boolean {
  const locales = [v.locale, v.labels?.locale, ...(v.verified_languages ?? []).map((l) => l.locale)];
  if (locales.some((l) => typeof l === 'string' && l.replace('_', '-').toLowerCase() === SPAIN_LOCALE.toLowerCase())) return true;
  const accents = [v.accent, v.labels?.accent, ...(v.verified_languages ?? []).filter((l) => !l.language || l.language === 'es').map((l) => l.accent)];
  return accents.some((a) => typeof a === 'string' && !/latin/i.test(a) && SPAIN_ACCENT.test(a));
}

const validVoiceId = (id: string | undefined): id is string => Boolean(id && /^[A-Za-z0-9_-]{1,64}$/.test(id));

function toVoice(v: ElevenVoice, source: 'account' | 'library'): TtsVoice {
  const labels =
    source === 'library'
      ? ['library', v.accent, v.locale, v.gender, v.age, v.descriptive, v.use_case].filter(Boolean).join(' · ')
      : [v.category, ...Object.values(v.labels ?? {})].filter(Boolean).join(' · ');
  return { id: v.voice_id!, name: v.name ?? v.voice_id!, labels, previewUrl: v.preview_url ?? null, source };
}

/**
 * The voices the human can pick: the ElevenLabs account's voices (free call), or Gemini's prebuilt names.
 * With `language` "es" (ElevenLabs), only Spain-Spanish voices: the account's ones first, then the most
 * used es-ES voices of the public voice library. Any other language: every account voice, as before.
 */
export async function listVoices(engine: TtsEngine, opts: SpeakOpts & { language?: string | null } = {}): Promise<TtsVoice[]> {
  if (engine === 'gemini') return GEMINI_VOICES.map((v) => ({ id: v, name: v, labels: '', previewUrl: null }));
  const key = ttsApiKey(engine, opts.env);
  const fetchFn = opts.fetch ?? (globalThis.fetch as unknown as Fetch);
  const headers = { 'xi-api-key': key, accept: 'application/json' };
  const res = await fetchFn('https://api.elevenlabs.io/v1/voices', { method: 'GET', headers });
  if (!res.ok) throw await failure('ElevenLabs voices', res);
  const j = (await res.json()) as { voices?: ElevenVoice[] };
  const spain = opts.language === 'es';
  const own = (j.voices ?? []).filter((v) => validVoiceId(v.voice_id) && (!spain || isSpainSpanish(v))).map((v) => toVoice(v, 'account'));
  if (!spain) return own;
  // The library's es-ES voices (filtered again here, in case the API ignores a filter). A library
  // failure (free plan, network) leaves the account's Spain voices.
  const q = new URLSearchParams({ language: 'es', locale: SPAIN_LOCALE, page_size: '100', sort: 'usage_character_count_1y' });
  const lib = await fetchFn(`https://api.elevenlabs.io/v1/shared-voices?${q}`, { method: 'GET', headers }).catch(() => null);
  const shared = lib?.ok ? (((await lib.json().catch(() => ({}))) as { voices?: ElevenVoice[] }).voices ?? []) : [];
  const seen = new Set(own.map((v) => v.id));
  const extra = shared.filter((v) => validVoiceId(v.voice_id) && !seen.has(v.voice_id) && isSpainSpanish(v) && seen.add(v.voice_id)).map((v) => toVoice(v, 'library'));
  return [...own, ...extra];
}
