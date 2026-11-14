import { runClaudeCode } from './claude_code.js';
import { splitUnits, type Word } from './transcript.js';
import { VIRALITY_MODEL } from './virality.js';

/**
 * The editing half of "optimize to 90+": Claude reads the Virality Predictor's report and turns its
 * fixes into changes the engine can make to a clip (where it starts and ends, the title, the on-screen
 * hook, the mascot intro, captions, B-roll, music). The loop itself (score → edit → re-render → score,
 * stop on two scores at or above the target, keep the best version) lives in the review server.
 */

/** Clip settings the loop may change and restores when an earlier round scored better. */
export const KNOBS = ['start', 'end', 'reframe', 'title', 'headline', 'banner', 'mascotIntro', 'overlays', 'captions', 'broll', 'brollHook', 'brollDensity', 'music'] as const;
export type Knob = (typeof KNOBS)[number];
export const OPTIMIZE_DEFAULTS = { target: 90, rounds: 4 };
/** Seconds of the source around the clip the editor may move the cut into. */
export const CONTEXT_S = 45;
export const CLIP_S = { min: 8, max: 90 };
/** Framings the editor may pick (the ones that suit talking heads). */
export const REFRAMES = ['blur_pad', 'face_track', 'split_face'] as const;

export interface Edits {
  reasoning: string;
  start: number | null;
  end: number | null;
  reframe: (typeof REFRAMES)[number] | null;
  title: string | null;
  headline: string | null;
  banner: string | null;
  introEnabled: boolean | null;
  introText: string | null;
  introContext: string | null;
  hookText: string | null;
  ctaText: string | null;
  captions: boolean | null;
  broll: boolean | null;
  brollHook: boolean | null;
}

const nul = (type: string, description: string) => ({ type: [type, 'null'], description: `${description} null = keep as is.` });
export const EDITS_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['reasoning', 'start', 'end', 'reframe', 'title', 'headline', 'banner', 'introEnabled', 'introText', 'introContext', 'hookText', 'ctaText', 'captions', 'broll', 'brollHook'],
  properties: {
    reasoning: { type: 'string', description: 'One or two sentences: which fixes you apply and why.' },
    start: nul('number', 'New clip start in source seconds: the start time of a sentence from the transcript.'),
    end: nul('number', 'New clip end in source seconds: the end time of a sentence from the transcript.'),
    reframe: { type: ['string', 'null'], enum: [...REFRAMES, null], description: 'How the 16:9 source fills the 9:16 frame: blur_pad = the whole wide shot letterboxed over a blurred copy (small faces); face_track = a full-height crop that follows the speaking face (fills the screen, the strongest fix for "small faces / black bars"); split_face = the two speakers stacked top and bottom. null = keep as is.' },
    title: nul('string', 'New title (the bar on top of the video and the upload title), in the clip language, max 80 chars.'),
    headline: nul('string', 'Boxed headline on top of the frame for the whole clip (full-frame layouts): what a muted scroller reads in frame 1 and anyone arriving mid-clip; max 60 chars, the clip language, [brackets] around 1-2 words to highlight them. "" removes it.'),
    banner: nul('string', 'Card layout banner text (only used when the clip has the card layout), max 120 chars.'),
    introEnabled: nul('boolean', 'Mascot intro in front of the clip (the brand mascot says a hook line), true/false.'),
    introText: nul('string', 'Hook line the mascot says/shows in the intro, max 100 chars, the clip language.'),
    introContext: nul('string', '1-2 short teaser lines (one per line break) the mascot says after the hook in a narrated intro.'),
    hookText: nul('string', 'Short hook text the mascot overlay shows at the start of the clip, max 100 chars.'),
    ctaText: nul('string', 'Call to action the mascot overlay shows at the end, max 100 chars (e.g. "Sígueme para la parte 2").'),
    captions: nul('boolean', 'Burned-in word captions on/off.'),
    broll: nul('boolean', 'Stock B-roll cutaways on/off.'),
    brollHook: nul('boolean', 'A B-roll cutaway over the first seconds (a visual hook), on/off.'),
  },
};

/** The source sentences around the clip, with times, marked when inside the current cut. */
export function sourceContext(words: Word[], start: number, end: number, durationS: number): string {
  const from = Math.max(0, start - CONTEXT_S);
  const to = Math.min(durationS, end + CONTEXT_S);
  return splitUnits(words.filter((w) => w.end > from && w.start < to))
    .map((u) => `${u.start >= start - 0.3 && u.end <= end + 0.3 ? '▶' : ' '} [${u.start.toFixed(2)}-${u.end.toFixed(2)}] ${u.text}`)
    .join('\n');
}

/** Snap a proposed cut to sentence edges and keep it a sane length inside the video. */
export function snapCut(words: Word[], start: number, end: number, durationS: number): { start: number; end: number } {
  const units = splitUnits(words);
  const near = (t: number, pick: (u: { start: number; end: number }) => number) =>
    units.length ? units.reduce((best, u) => (Math.abs(pick(u) - t) < Math.abs(best - t) ? pick(u) : best), pick(units[0]!)) : t;
  let s = Math.max(0, near(start, (u) => u.start) - 0.1);
  let e = Math.min(durationS, near(end, (u) => u.end) + 0.25);
  if (e - s < CLIP_S.min) e = Math.min(durationS, s + CLIP_S.min);
  if (e - s > CLIP_S.max) e = s + CLIP_S.max;
  s = Math.round(s * 100) / 100;
  e = Math.round(e * 100) / 100;
  return { start: s, end: e };
}

/** The edits as a review-server clip PATCH body (only what changes). */
export function editsToPatch(e: Edits, cut: { start: number; end: number } | null): Record<string, unknown> {
  const body: Record<string, unknown> = {};
  if (cut) Object.assign(body, cut);
  if (e.reframe) body.reframe = e.reframe;
  if (e.title?.trim()) body.title = e.title.trim().slice(0, 120);
  if (e.headline !== null) body.headline = e.headline.trim() ? e.headline.trim().slice(0, 80) : null;
  if (e.banner?.trim()) body.banner = e.banner.trim().slice(0, 200);
  const intro: Record<string, unknown> = {};
  if (e.introEnabled !== null) intro.enabled = e.introEnabled;
  if (e.introText?.trim()) intro.text = e.introText.trim().slice(0, 120);
  if (e.introContext?.trim()) intro.context = e.introContext.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).slice(0, 2).join('\n').slice(0, 400);
  if (Object.keys(intro).length) body.mascotIntro = intro;
  const ov: Record<string, unknown> = {};
  if (e.hookText?.trim()) ov.hookText = e.hookText.trim().slice(0, 120);
  if (e.ctaText?.trim()) ov.ctaText = e.ctaText.trim().slice(0, 120);
  if (Object.keys(ov).length) body.overlays = { ...ov, enabled: true };
  for (const k of ['captions', 'broll', 'brollHook'] as const) if (e[k] !== null) body[k] = e[k];
  return body;
}

export interface EditorInput {
  platform: string;
  target: number;
  report: string;
  settings: Record<string, unknown>;
  context: string;
  history: Array<{ round: number; score: number | null; changed: string[] }>;
  sheet?: string;
}

const EDITOR_SYSTEM = `You are the editor in a loop that pushes one short-form clip (cut from a long podcast/interview) to a Virality Score of {target}+ on {platform}.
Each round: the clip is scored, you change its settings, it is re-rendered and scored again. The footage itself can't change: only what the settings below control.

What you can change:
- start / end: move the cut to other sentences of the source (use the exact sentence times from the transcript; ▶ marks the sentences in the current cut). The strongest lever: open on the most surprising/concrete line (mid-story, a number, a bold claim), drop warm-up, end right after the payoff. Keep it 15-60 s, cut on whole sentences, never start mid-answer to an unheard question.
- reframe: how the wide source fills the vertical frame: blur_pad (letterboxed wide shot, small faces), face_track (full-screen crop following the speaker: fixes "black bars / small faces / not native"), split_face (both speakers stacked). See effectiveReframe in the settings for what it uses now.
- title: the bar on top of the video; a hook in itself (curiosity gap, number, direct "you"), max ~60 chars, in the clip's language.
- headline: a boxed text on top for the whole clip (face_track / full-frame layouts): the fix for "no text in the first frame / muted viewers get no reason to stay". State the promise or the number, don't spoil the payoff, [bracket] 1-2 key words.
- banner: card layout text (only matters if the clip uses the card layout).
- introEnabled / introText / introContext: the brand mascot's intro in front of the clip (adds ~2-4 s before the footage): only worth it when it makes the first 2 s stronger.
- hookText / ctaText: short mascot overlay texts at the start / end (ctaText turns comments/follows into an explicit ask).
- captions, broll, brollHook: burned-in captions; stock cutaways; a cutaway over the first seconds as a visual hook.

Settings named in notRendered are not drawn on this clip (switched off in its profile): never use them. The title is the upload title; it shows on screen only when the layout draws a title bar (check the contact sheet).
Rules: change only what the report's fixes point to (1-4 changes per round); don't undo what earlier rounds showed works (see the score history); never invent facts the speaker doesn't say; texts in the clip's language. null = keep.`;

export async function proposeEdits(bin: string, input: EditorInput, cwd: string, signal?: AbortSignal): Promise<Edits> {
  const system = EDITOR_SYSTEM.replace('{target}', String(input.target)).replace('{platform}', input.platform);
  const prompt = [
    `Latest Virality Predictor report:\n${input.report}`,
    `Score history: ${input.history.map((h) => `round ${h.round}: ${h.score ?? '?'}${h.changed.length ? ` (after changing ${h.changed.join(', ')})` : ''}`).join(' · ') || 'first round'}`,
    `Current settings: ${JSON.stringify(input.settings)}`,
    input.sheet ? `Contact sheet of the current render (Read it if you need to see it): ${input.sheet}` : '',
    `Source transcript around the clip (seconds):\n${input.context}`,
  ].filter(Boolean).join('\n\n');
  const args = ['--model', VIRALITY_MODEL, '--effort', 'medium', '--tools', 'Read', '--allowedTools', 'Read', '--strict-mcp-config', '--system-prompt', system, '--json-schema', JSON.stringify(EDITS_SCHEMA)];
  const r = await runClaudeCode(bin, args, prompt, cwd, { signal });
  if (r.is_error) throw new Error(`Claude Code: ${r.result}`);
  return (r.structured_output ?? JSON.parse(r.result)) as Edits;
}
