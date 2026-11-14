import fs from 'node:fs';
import path from 'node:path';
import type { Illustration } from './intro_illustration.js';
import { BRANDS_DIR, mascotPaths } from './mascot.js';
import { INTRO_VERSION } from './mascot_intro.js';
import { ROOT } from './paths.js';
import { lineWords, plainText, renderReel, ReelScriptSchema, syllables, type ReelLine, type ReelScript, type ReelStyle, type ReelTimeline } from './reel.js';
import type { Narrator, ReelSceneOptions } from './reel_scene.js';
import { readPcmWav, TtsSchema, type SpeakOpts, type TtsOptions } from './tts.js';
import { normalizeWord } from './transcript.js';
import { sha1, stableStringify } from './util.js';

/**
 * The narrated mascot intro: a 4-8 s mini-reel in front of a clip, in the look of the explainer
 * reels (src/reel.ts, the review UI's "Reel from this clip"): the flat page, the caption at the top
 * (the whole hook on screen from frame 0, each word lighting up as it is said), bold centred key
 * words, a card listing what the clip covers, and the brand mascot as the narrator, speaking with
 * an ElevenLabs voice (src/tts.ts, cached per line, word timings for the captions).
 *
 * Two beats, in the clip's language: (a) the hook (the clip's picked hook), (b) 1-2 short lines on
 * what the viewer is about to see. Viewers decide in the first 1-3 s (ins_0b6f7cda), so the hook is
 * spoken and on screen from the first frame. The mascot talks with the voice (its talk pose advanced
 * one mouth open-close per syllable, a bounce with the loudness), gestures between lines and points
 * at the clip when the voice is over; a cartoon picked from the title fills the page's empty middle
 * (src/intro_illustration.ts: a tree chopped down that bursts into money, a house, a chart, a
 * counter); then the usual hand-over (punchslide...) of src/mascot_intro.ts
 * brings the clip in. The voice ends `gap_s` before the hand-over starts, so it never runs into the
 * speaker.
 *
 * The voice is the brand's (brands/<brand>/mascot/voice.json, picked in the review UI), else the
 * profile's `mascot_intro.narrated.voice`.
 */

export interface NarratedSpec {
  kind: 'narrated';
  brand: string;
  language: string;
  /** The hook, spoken first ([brackets] = key words). */
  hook: string;
  /** 0-2 context lines after it. */
  context: string[];
  voice: TtsOptions;
  transition: string;
  transitionS: number;
  /** Silence after the voice before the hand-over. */
  gapS: number;
  poses: { hook: string; context: string; handover: string };
  /** The brand's reel colours (over the reel defaults). */
  palette: Partial<ReelStyle> | null;
  /** The cartoon in the page's empty middle (src/intro_illustration.ts); absent = the empty page. */
  illustration?: Illustration;
}

// ---------------------------------------------------------------- the brand's voice

export const brandVoiceFile = (brand: string, dir = BRANDS_DIR) => path.join(mascotPaths(brand, dir).root, 'voice.json');

/** The mascot's own voice (brands/<brand>/mascot/voice.json), or null when it has none or the file is malformed. */
export function loadBrandVoice(brand: string, dir = BRANDS_DIR): TtsOptions | null {
  try {
    const r = TtsSchema.safeParse(JSON.parse(fs.readFileSync(brandVoiceFile(brand, dir), 'utf8')));
    return r.success ? r.data : null;
  } catch {
    return null;
  }
}

/** Set (or with null, remove) the mascot's own voice. Throws a readable error on a bad voice. */
export function saveBrandVoice(brand: string, voice: unknown, dir = BRANDS_DIR): TtsOptions | null {
  const file = brandVoiceFile(brand, dir);
  if (voice === null) {
    fs.rmSync(file, { force: true });
    return null;
  }
  const r = TtsSchema.safeParse(voice);
  if (!r.success) throw new Error(`voice: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  if (!fs.existsSync(path.dirname(file))) throw new Error(`brand "${brand}" has no mascot folder`);
  const clean = Object.fromEntries(Object.entries(r.data).filter(([, v]) => v !== undefined));
  fs.writeFileSync(file, `${JSON.stringify(clean, null, 2)}\n`);
  return r.data;
}

// ---------------------------------------------------------------- the script

const MAX_CONTEXT_LINES = 2;
const MAX_LINE = 200;

/** The context text as lines: one per line break, empty ones dropped, at most 2. */
export function contextLines(text: string | null | undefined): string[] {
  return (text ?? '')
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim().slice(0, MAX_LINE))
    .filter(Boolean)
    .slice(0, MAX_CONTEXT_LINES);
}

const STOP = new Set(
  'sobre como cómo para pero porque cuando donde dónde siempre nunca mucho muchos mucha muchas todo todos esto esta este estos estas eso esa ese hacer tiene tener están estar ahora entonces también about there their these those would could should really because always'.split(' '),
);

/**
 * Up to 3 topic words of a clip for its context line: the detector's keywords ("inversión" in
 * clip.reasons), skipping stop words and words already in the hook, written as the transcript
 * writes them (so "europa" shows as "Europa").
 */
export function topicWords(reasons: string[], hook: string, said: string): string[] {
  const inHook = new Set(lineWords(hook).map((w) => normalizeWord(w.text)));
  const forms = new Map<string, string>();
  for (const w of said.split(/\s+/)) {
    const k = normalizeWord(w);
    const clean = w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
    if (k && clean && (!forms.has(k) || /^\p{Lu}/u.test(clean))) forms.set(k, clean);
  }
  const out: string[] = [];
  for (const r of reasons) {
    const m = /^"(.+)"$/.exec(r.trim());
    if (!m) continue;
    const k = normalizeWord(m[1]!);
    if (!k || k.length < 4 || STOP.has(k) || inHook.has(k) || out.some((o) => normalizeWord(o) === k)) continue;
    out.push(forms.get(k) ?? m[1]!);
    if (out.length === 3) break;
  }
  return out;
}

const join = (ws: string[], and: string) => (ws.length < 2 ? ws.join('') : `${ws.slice(0, -1).join(', ')} ${and} ${ws[ws.length - 1]}`);

/**
 * The twist of a "claim… and a twist" hook (the part after "…" / "..."), as its own sentence, or
 * null when the hook has no such second part (3+ words before it, 2+ after).
 */
export function hookTail(hook: string): string | null {
  const m = /^(.*?)\s*(?:…|\.\.\.)\s*(.+)$/.exec(hook.replace(/\s+/g, ' ').trim());
  if (!m || m[1]!.split(' ').filter(Boolean).length < 3 || m[2]!.split(' ').filter(Boolean).length < 2) return null;
  const tail = m[2]!.trim();
  const up = tail.replace(/^([[¿¡]*)(\p{Ll})/u, (_, pre: string, c: string) => pre + c.toUpperCase());
  return /[.?!…]$/.test(up) ? up : `${up}.`;
}

/**
 * A first context line from the clip (the human edits it in the review UI): the twist of its hook
 * when the spoken hook is only the claim ("…y qué comprar en el más arriesgado"); else what it
 * covers, from two topic words; else the start of what is said (up to 12 words). Short on purpose:
 * the whole intro aims at 4-7 s.
 */
export function draftContext(o: { language: string | null; hook: string; banner?: string; reasons: string[]; said: string }): string {
  const en = o.language === 'en';
  const tail = o.banner ? hookTail(o.banner) : null;
  const flat = (s: string) => lineWords(s).map((w) => normalizeWord(w.text)).join(' ');
  if (tail && !flat(o.hook).includes(flat(tail))) return tail;
  const topics = topicWords(o.reasons, o.hook, o.said).slice(0, 2).map((w) => `[${w}]`);
  if (topics.length >= 2) return en ? `It's about ${join(topics, 'and')}.` : `Habla de ${join(topics, 'y')}.`;
  const words = o.said.replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
  if (!words.length) return en ? 'Watch what comes next.' : 'Mira lo que viene.';
  const first = words.slice(0, 12).join(' ').replace(/[,;:.…]+$/, '');
  return `${first}${words.length > 12 ? '…' : '.'}`;
}

// ---------------------------------------------------------------- the hook writer's context line

/**
 * The office's hooks (office/data/brain.json, read only): the hook writer may give a hook an
 * `introContext`, the 1-2 lines the mascot says after it. A picked one is a better teaser than the
 * rule-based draft, which is plain (ins_0b6f7cda: the 1-3 s hold is the weak spot).
 */
export interface OfficeHook {
  id: string;
  text: string;
  title?: string;
  forWhat?: string;
  status: string;
  introContext?: string;
}

export const OFFICE_BRAIN = path.join(ROOT, 'office', 'data', 'brain.json');

const brainCache = new Map<string, { mtimeMs: number; hooks: OfficeHook[] }>();

/** The picked hooks that carry an intro context, oldest first; [] when the brain is missing or unreadable. */
export function loadPickedHooks(file = OFFICE_BRAIN): OfficeHook[] {
  try {
    const mtimeMs = fs.statSync(file).mtimeMs;
    const hit = brainCache.get(file);
    if (hit && hit.mtimeMs === mtimeMs) return hit.hooks;
    const raw = (JSON.parse(fs.readFileSync(file, 'utf8')) as { hooks?: unknown }).hooks;
    const hooks = (Array.isArray(raw) ? (raw as OfficeHook[]) : []).filter(
      (h) => h && h.status === 'picked' && typeof h.text === 'string' && typeof h.introContext === 'string' && contextLines(h.introContext).length > 0,
    );
    brainCache.set(file, { mtimeMs, hooks });
    return hooks;
  } catch {
    return [];
  }
}

/**
 * The picked hook a clip uses: one whose text or title is the clip's banner, spoken hook or title
 * (compared without brackets, case, accents or punctuation; the human copies a picked hook into the
 * banner). Several: the one written for this video ("work/<id>" in forWhat) and clip, else the latest.
 */
export function pickedHookFor(hooks: OfficeHook[], o: { texts: string[]; videoId?: string; clipId?: string }): OfficeHook | null {
  const want = new Set(o.texts.map((t) => normalizeWord(t)).filter(Boolean));
  if (!want.size) return null;
  const score = (h: OfficeHook) => {
    const f = h.forWhat ?? '';
    return (o.videoId && f.includes(o.videoId) ? 2 : 0) + (o.clipId && new RegExp(`(?<![\\w])${o.clipId}(?![\\w])`).test(f) ? 1 : 0);
  };
  let best: OfficeHook | null = null;
  for (const h of hooks) {
    if (![h.text, h.title ?? ''].some((t) => want.has(normalizeWord(t)))) continue;
    if (!best || score(h) >= score(best)) best = h;
  }
  return best;
}

/** Where the narrated intro's context lines come from: the clip's own, its picked hook's, the draft, or none (switched off). */
export type ContextSource = 'own' | 'hook' | 'draft' | 'off';

/** The context lines by precedence: switched off (none, the hook alone) > the clip's own (edited in the review UI) > the picked hook's > the draft. */
export function introContext(o: { own?: string | null; off?: boolean; hook?: OfficeHook | null; draft: () => string }): { lines: string[]; from: ContextSource; hookId?: string } {
  if (o.off) return { lines: [], from: 'off' };
  const own = contextLines(o.own);
  if (own.length) return { lines: own, from: 'own' };
  const fromHook = contextLines(o.hook?.introContext);
  if (fromHook.length) return { lines: fromHook, from: 'hook', hookId: o.hook!.id };
  return { lines: contextLines(o.draft()), from: 'draft' };
}

/**
 * A line's big centred title: its first [bracketed] words when short enough; with `tail`, a line
 * without brackets shows its last two words instead ("…en el [más arriesgado]").
 */
export function bigWords(text: string, tail = false): string | undefined {
  const m = /\[([^\]]+)\]/.exec(text);
  if (m) return m[1]!.trim().length <= 24 ? `[${m[1]!.trim()}]` : undefined;
  if (!tail) return undefined;
  const last = plainText(text).replace(/[.?!…,;:]+$/, '').split(' ').slice(-2).join(' ');
  return last.length >= 4 && last.length <= 24 ? `[${last}]` : undefined;
}

/** A question or a teaser ("qué / cómo / cuánto…"): loose "?" marks around the page. */
const QUESTION = /[¿?]|(?<!\p{L})(qué|cómo|cuánto|cuánta|cuántos|dónde|cuál|por qué|what|how|which|why|where)(?!\p{L})/iu;

const CARD_LABEL: Record<string, string> = { es: '// en este clip', en: '// in this clip' };

/** A checklist of the context line's [key words] (2-3 of them): what the viewer will find. */
function contextCard(text: string, language: string): ReelLine['cards'] {
  const items = [...text.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]!.trim()).filter(Boolean).slice(0, 3);
  if (items.length < 2) return [];
  return [{ type: 'checklist', label: CARD_LABEL[language] ?? CARD_LABEL.es!, items: items.map((i) => i.slice(0, 60)), text: '', value: '', unit: '', tag: '', badge: '', title: '', icon: 'none', chart: 'none', screen: 'accent' }];
}

/** The intro as a reel script: hook line, context line(s), the brand's voice, no music (the clip's bed plays under it). */
export function narratedScript(spec: NarratedSpec): ReelScript {
  const lines = [
    { text: spec.hook.slice(0, 240), pose: spec.poses.hook, big: bigWords(spec.hook), pause: 0.25 },
    ...spec.context.map((c, i) => {
      const cards = i === 0 ? contextCard(c, spec.language) : [];
      // No card: the line's key words big in the middle, "?" marks on a teaser, so the page is never bare.
      return { text: c.slice(0, 240), pose: spec.poses.context, cards, pause: 0.2, ...(cards.length ? {} : { big: bigWords(c, true), qmarks: QUESTION.test(c) }) };
    }),
  ];
  return ReelScriptSchema.parse({
    id: 'intro',
    language: spec.language,
    project: null,
    titles: [plainText(spec.hook).slice(0, 150) || 'intro'],
    brand: spec.brand,
    music: 'none',
    tts: spec.voice,
    tail: 0,
    sfx: true,
    style: spec.palette ?? {},
    lines,
  });
}

// ---------------------------------------------------------------- the narrator's motion

/**
 * The talk pose's mouth: the anime mascot's opens on |sin(2π·7t)|, 14 open-closes per loop, but
 * shuts at the loop's ends and for a breath + blink mid-loop (0.47-0.57). These are the open-closes
 * that are fully free of both: a syllable plays one of them. Other mascots' talk poses flap often
 * enough for this to read as a syllable each.
 */
export const TALK_SYLLABLES_PER_LOOP = 14;
export const TALK_SLOTS = [2, 3, 4, 5, 8, 9, 10, 11];

/**
 * The talk pose's loop phase at any time: across each spoken syllable it plays one mouth
 * open-close (the next TALK_SLOTS one), and it stands still between words, so the mouth opens once
 * per syllable and is shut in the pauses (a slot boundary is a shut mouth).
 */
export function talkPhase(words: Array<{ text: string; start: number; end: number }>, slots = TALK_SLOTS, perLoop = TALK_SYLLABLES_PER_LOOP): (t: number) => number {
  const steps = words.map((w) => ({ start: w.start, end: Math.max(w.end, w.start + 0.02), n: syllables(w.text) }));
  const toPhase = (n: number) => {
    const k = Math.floor(n);
    const loop = Math.floor(k / slots.length);
    return loop + (slots[k % slots.length]! + (n - k)) / perLoop;
  };
  return (t) => {
    let n = 0;
    for (const s of steps) {
      if (t >= s.end) n += s.n;
      else {
        if (t > s.start) n += (s.n * (t - s.start)) / (s.end - s.start);
        break;
      }
    }
    return toPhase(n);
  };
}

/**
 * Loudness per video frame (0..1) of a 16-bit WAV: RMS over each frame, -45..-10 dBFS mapped to
 * 0..1, fast attack and slower release so the bounce follows syllables without jitter.
 */
export function voiceEnvelope(wav: Buffer, fps: number): Float32Array {
  const w = readPcmWav(wav);
  if (w.bits !== 16) throw new Error(`voice envelope: expected 16-bit audio, got ${w.bits}-bit`);
  const total = Math.floor(w.pcm.length / 2 / w.channels);
  const hop = w.rate / fps;
  const n = Math.ceil(total / hop);
  const out = new Float32Array(n);
  let y = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.floor(i * hop);
    const b = Math.min(total, Math.floor((i + 1) * hop));
    let sum = 0;
    for (let j = a; j < b; j++) {
      const v = w.pcm.readInt16LE(j * 2 * w.channels) / 32768;
      sum += v * v;
    }
    const rms = b > a ? Math.sqrt(sum / (b - a)) : 0;
    const db = rms > 0 ? 20 * Math.log10(rms) : -120;
    const x = Math.min(1, Math.max(0, (db + 45) / 35));
    y += (x - y) * (x > y ? 0.7 : 0.3);
    out[i] = y;
  }
  return out;
}

/** The narrator for a timed script: talk phase from the words, loudness from the voice track. */
export function narratorFor(tl: ReelTimeline, voiceWav: string | null, handoverAt: number, handoverPose: string, fps = 30): Narrator {
  const phase = talkPhase(tl.lines.flatMap((l) => l.words));
  const env = voiceWav && fs.existsSync(voiceWav) ? voiceEnvelope(fs.readFileSync(voiceWav), fps) : null;
  return {
    talkPhase: phase,
    level: (t) => (env ? (env[Math.min(env.length - 1, Math.max(0, Math.floor(t * fps)))] ?? 0) : 0),
    handoverAt,
    handoverPose,
  };
}

/** Scene options for the intro: the whole line on screen from its start, the mascot narrating. */
export function introSceneOptions(tl: ReelTimeline, voiceWav: string | null, handoverAt: number, handoverPose: string, illustration: Illustration | null = null): ReelSceneOptions {
  return { readAhead: 'line', narrator: narratorFor(tl, voiceWav, handoverAt, handoverPose), illustration };
}

/** Where the voice ends: the last word's end. */
export const voiceEndOf = (tl: ReelTimeline) => tl.lines[tl.lines.length - 1]?.end ?? 0;

// ---------------------------------------------------------------- render

export interface NarratedRender {
  /** The intro (1080x1920, 30 fps, H.264 + AAC: voice + card pops). */
  file: string;
  /** Whole intro, hand-over included. */
  duration: number;
  /** Where the voice ends. */
  voiceEnd: number;
  /** Lines sent to the TTS engine this time (each one costs credits); 0 = all from the cache. */
  spoken: number;
  notes: string[];
}

/** Cache key of a rendered intro: what it says and shows (the spec and the script built from it) + the mascot code + the drawing version. */
export const narratedKey = (spec: NarratedSpec, mascotCode: string) => sha1(stableStringify({ spec, script: narratedScript(spec), code: sha1(mascotCode), v: INTRO_VERSION })).slice(0, 10);

/** The intro's voice-line cache in an overlays dir: shared by renders and previews of every clip, so a line is paid for once. */
export const narratedTtsDir = (dir: string) => path.join(dir, 'narrated', 'tts');

/**
 * The intro for a clip in `dir` (<dir>/<clip>-narrated-<key>.mp4 + .json), rendered when missing:
 * speaks the lines not in the cache (ElevenLabs credits), times the captions to the engine's words,
 * draws the reel frames with the narrating mascot and ends `gapS` + the hand-over after the voice.
 */
export async function ensureNarratedIntro(
  spec: NarratedSpec,
  dir: string,
  clipId: string,
  mascotCode: string,
  tools: { ffmpeg: string; ffprobe?: string | null; tts?: SpeakOpts },
): Promise<NarratedRender> {
  const file = path.join(dir, `${clipId}-narrated-${narratedKey(spec, mascotCode)}.mp4`);
  const metaFile = `${file}.json`;
  if (fs.existsSync(file) && fs.existsSync(metaFile)) {
    try {
      const m = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as Omit<NarratedRender, 'file' | 'spoken'>;
      return { file, duration: m.duration, voiceEnd: m.voiceEnd, notes: m.notes ?? [], spoken: 0 };
    } catch {
      // re-render below
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  for (const f of fs.readdirSync(dir)) {
    if (!f.startsWith(`${clipId}-narrated-`)) continue;
    try {
      fs.rmSync(path.join(dir, f), { force: true });
    } catch {
      /* in use by a running render (Windows): left for the next prune */
    }
  }
  const script = narratedScript(spec);
  const work = path.join(dir, 'narrated', clipId);
  let spoken = 0;
  let voiceEnd = 0;
  const r = await renderReel(
    script,
    { ffmpeg: tools.ffmpeg, ffprobe: tools.ffprobe ?? null, whisper: null, tts: { ...tools.tts, cacheDir: narratedTtsDir(dir), onLine: (_i, cached) => (spoken += cached ? 0 : 1) } },
    work,
    {
      duration: (tl) => {
        voiceEnd = voiceEndOf(tl);
        return voiceEnd + spec.gapS + spec.transitionS;
      },
      scene: (tl, voice) => introSceneOptions(tl, voice, voiceEnd, spec.poses.handover, spec.illustration ?? null),
    },
  );
  fs.renameSync(r.mp4, file);
  const out = { duration: r.timeline.duration, voiceEnd: Math.round(voiceEnd * 1000) / 1000, notes: r.notes };
  fs.writeFileSync(metaFile, JSON.stringify({ ...out, lines: r.timeline.lines.map((l) => ({ start: l.start, end: l.end, text: l.line.text })) }, null, 1));
  return { file, ...out, spoken };
}

/** Rough length before the voice exists (estimated pace at the voice's speed), for the review UI. */
export function estimateNarratedS(spec: NarratedSpec): number {
  const words = [spec.hook, ...spec.context].flatMap((l) => lineWords(l));
  const syl = words.reduce((s, w) => s + syllables(w.text), 0);
  // ~5.5 syllables/s for a lively Spanish voice at speed 1, plus the pauses between lines.
  const speech = syl / (5.5 * spec.voice.speed);
  return Math.round((speech + 0.25 * spec.context.length + spec.gapS + spec.transitionS) * 10) / 10;
}
