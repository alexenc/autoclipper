import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import { createCanvas } from '@napi-rs/canvas';
import { cancelled, findClaudeCode, runClaudeCode, type Activity, type PlanUsage, type SendControl } from './claude_code.js';
import { checkAnimation, loadAnimation, MOTION_SIZE, saveMotion, type MotionMeta, type MotionParams } from './motion_gfx.js';

/**
 * Text description -> looping motion graphic. Claude writes the draw() program; it is loaded and
 * test-rendered here, errors go back to Claude to fix, and once it runs Claude sees four frames
 * and may revise it once against the description before it is rendered into the library.
 *
 * Two ways to reach Claude (a "brain"): Claude Code run headless (claude -p), which uses the
 * signed-in Claude subscription, or the API with ANTHROPIC_API_KEY (billed as API credits).
 */

export { findClaudeCode, type Activity, type PlanUsage, type SendControl } from './claude_code.js';

export const MOTION_MODEL = 'claude-opus-5-5';

export const MOTION_CONTRACT = `You write looping motion graphics as a single JavaScript program for an HTML Canvas 2D context.
The loop fills the bottom half of a vertical short-form video (TikTok / YouTube Shorts): the speaker is in the top half, this animation plays under them for the whole clip to keep the eye busy. It must be eye-catching, smooth and satisfying, never distracting enough to compete with the speaker's face.

Reply with exactly one \`\`\`js code block containing:
- A first line comment: // title: <2-4 word name>
- const SECONDS = <loop length in seconds: what the description or the requested length says, else 6 to 8; at most 60>;
- function draw(ctx, t, W, H, P) { ... }

Rules:
- draw() renders ONE frame. t is the loop phase in [0, 1). The frame must be a pure function of t: the same t always gives the same picture, and t = 1 must look exactly like t = 0 so the loop has no seam. Use whole cycles: Math.sin(TAU * t * k) with integer k, positions like (t * k + phase) % 1 with an opacity fade near the wrap, or noiseLoop(t, seed).
- No Math.random, Date, performance, timers, images, fetch, DOM or state kept between calls. Use rand(seed) for fixed random layouts (call it inside draw so every frame gets the same sequence).
- W = ${MOTION_SIZE.w}, H = ${MOTION_SIZE.h}. The background is already filled with P.palette.bg before each call; paint your own background if the style needs it.
- The top ~180 px sit under the video's banner and brand name: keep that strip calm (no key elements, no bright flashes there).
- Fonts: Impact, Arial, Segoe UI (use bold weights). Show text only if the description asks for it; P.text holds optional words to show.
- Keep each frame fast (under ~30 ms): at most ~2000 shapes, no per-pixel loops, no getImageData.
- Constant gentle motion everywhere beats one big event; strong contrast and clean shapes read well on a phone.
- Long loops (15 s and more) must not feel slow: plan several phases or sequences across t (e.g. t in 0-0.25 one beat, 0.25-0.5 the next) and keep background motion going on its own faster cycles (integer multiples of t).

Globals available besides the Canvas 2D API:
TAU, lerp(a, b, k), clamp(v, lo = 0, hi = 1), wave(t, cycles = 1, phase = 0) -> smooth 0..1..0,
ease.inOut(k) / ease.out(k) / ease.in(k) / ease.back(k), hash(n) -> 0..1, rand(seed) -> () => 0..1 seeded,
noiseLoop(t, seed = 0, radius = 1) -> smooth 0..1 noise that loops with t,
P = { text, palette: { bg, fg, accent, accent2 } } (default palette: near-black, white, #FFE600 yellow, #E8102E red).`;

/** The code block of a reply and its "// title:" line. */
export function extractCode(text: string): { code: string; title: string | null } | null {
  const m = /```(?:js|javascript)?\s*\n([\s\S]*?)```/.exec(text);
  const code = (m ? m[1]! : text).trim();
  if (!/function\s+draw\s*\(/.test(code)) return null;
  const title = /^\s*\/\/\s*title:\s*(.+)$/m.exec(code)?.[1]?.trim().slice(0, 40) ?? null;
  return { code, title };
}

/** Four frames side by side as a JPEG (what Claude looks at to judge its animation). */
async function contactSheet(code: string, params: MotionParams): Promise<Buffer> {
  const anim = loadAnimation(code, params);
  const frame = createCanvas(MOTION_SIZE.w, MOTION_SIZE.h);
  const fctx = frame.getContext('2d');
  const sw = 540;
  const sh = (MOTION_SIZE.h * sw) / MOTION_SIZE.w;
  const sheet = createCanvas(sw * 4 + 30, sh);
  const sctx = sheet.getContext('2d');
  sctx.fillStyle = '#808080';
  sctx.fillRect(0, 0, sheet.width, sheet.height);
  for (let i = 0; i < 4; i++) {
    anim.frame(fctx, i / 4);
    sctx.drawImage(frame, i * (sw + 10), 0, sw, sh);
  }
  return sheet.encode('jpeg', 80);
}

/** One conversation with Claude: send a turn (text, optionally a JPEG to look at), get its reply text. */
export interface MotionBrain {
  /** Shown as the animation's author. */
  name: string;
  send(turn: { text: string; image?: Buffer }, ctl?: SendControl): Promise<string>;
}


/** Claude through the API (ANTHROPIC_API_KEY; billed as API credits). */
export function apiBrain(client: Anthropic = new Anthropic(), model = MOTION_MODEL): MotionBrain {
  const messages: Anthropic.Beta.BetaMessageParam[] = [];
  return {
    name: model,
    async send(turn, ctl = {}) {
      messages.push({
        role: 'user',
        content: turn.image
          ? [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: turn.image.toString('base64') } }, { type: 'text', text: turn.text }]
          : turn.text,
      });
      const stream = client.beta.messages.stream(
        { model, max_tokens: 32000, system: MOTION_CONTRACT, output_config: { effort: 'high' }, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default', messages },
        { signal: ctl.signal },
      );
      let chars = 0;
      ctl.onActivity?.({ phase: 'thinking', chars: 0 });
      stream.on('text', (d) => {
        chars += d.length;
        ctl.onActivity?.({ phase: 'writing', chars });
      });
      const msg = await stream.finalMessage();
      if (msg.stop_reason === 'refusal') throw new Error('Claude declined this description; try wording it differently');
      messages.push({ role: 'assistant', content: msg.content });
      return msg.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('\n');
    },
  };
}

/**
 * Claude through Claude Code run headless: uses the Claude subscription (Pro/Max usage limits)
 * instead of API credits. One session per animation (--resume for the follow-ups); the only tool
 * is Read, for looking at the frames image written next to it.
 */
export function claudeCodeBrain(bin: string, model = MOTION_MODEL, timeoutMs?: number): MotionBrain {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-motion-'));
  let session: string | null = null;
  let n = 0;
  return {
    name: `${model} (Claude Code)`,
    async send(turn, ctl) {
      let text = turn.text;
      if (turn.image) {
        const file = path.join(work, `frames-${++n}.jpg`);
        fs.writeFileSync(file, turn.image);
        text = `Look at the image ${file} with the Read tool first.\n\n${text}`;
      }
      const args = ['--model', model, '--effort', 'high', '--tools', 'Read', '--allowedTools', 'Read', '--strict-mcp-config'];
      args.push(...(session ? ['--resume', session] : ['--system-prompt', MOTION_CONTRACT]));
      const r = await runClaudeCode(bin, args, text, work, ctl, timeoutMs);
      if (r.is_error) {
        throw new Error(/not logged in|\/login|invalid bearer/i.test(r.result) ? 'Claude Code is not signed in: run "claude setup-token" and put the token in .env as CLAUDE_CODE_OAUTH_TOKEN, then restart the server' : `Claude Code: ${r.result}`);
      }
      session = r.session_id;
      return r.result;
    },
  };
}

/** Claude Code (subscription) when it is installed, else the API when there is a key; null when neither. */
export function defaultBrain(env: NodeJS.ProcessEnv = process.env): MotionBrain | null {
  const engine = env.MOTION_ENGINE;
  const bin = engine === 'api' ? null : findClaudeCode(env);
  if (bin) return claudeCodeBrain(bin);
  if (engine !== 'claude-code' && (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN)) return apiBrain();
  return null;
}

export interface GenerateOptions {
  title?: string;
  params?: MotionParams;
  /** Who writes the code (default: defaultBrain()). */
  brain?: MotionBrain;
  /** Let Claude look at rendered frames and revise once (default true). */
  review?: boolean;
  /** A new phase starts (writing, fixing, reviewing, rendering). */
  onStep?: (step: MotionStep) => void;
  /** Claude is thinking / writing (and how much so far). */
  onActivity?: (a: Activity) => void;
  onUsage?: (u: PlanUsage) => void;
  /** Rendering progress, 0..1. */
  onRender?: (fraction: number) => void;
  /** Cancels whatever is running (Claude or the render). */
  signal?: AbortSignal;
  /** Library folder (default motion/). */
  dir?: string;
}

export type MotionStep = 'writing' | 'fixing' | 'reviewing' | 'revising' | 'rendering';

/** Why the code can't be used (runtime error, no motion, a seam), or null when it works. */
function problemWith(code: string, params: MotionParams): string | null {
  try {
    const { seam, blank } = checkAnimation(loadAnimation(code, params));
    if (blank) return 'It renders but nothing moves: the frames at t=0 and t=0.37 are identical.';
    if (seam > 4) return `The loop has a seam: frame t=1 differs from t=0 by ${seam.toFixed(1)}/255 on average. Make every motion complete whole cycles.`;
    return null;
  } catch (e) {
    return `Running it failed: ${(e as Error).message}`;
  }
}

/** Generate, test, optionally revise, render and store an animation from a text description. */
export async function generateMotion(ffmpeg: string, prompt: string, o: GenerateOptions = {}): Promise<MotionMeta & { attempts: number; revised: boolean }> {
  const brain = o.brain ?? defaultBrain();
  if (!brain) throw new Error('No way to reach Claude: install Claude Code (signed in with your plan) or add ANTHROPIC_API_KEY to .env');
  const params = o.params ?? {};
  const step = o.onStep ?? (() => {});
  const ctl: SendControl = { signal: o.signal, onActivity: o.onActivity, onUsage: o.onUsage };
  const length = params.seconds ? `\n\nLoop length: ${params.seconds} seconds (set SECONDS = ${params.seconds}).` : '';
  let turn: { text: string; image?: Buffer } = { text: `Animation description:\n${prompt.trim()}${length}${params.text ? `\n\nP.text = ${JSON.stringify(params.text)}` : ''}` };

  let good: { code: string; title: string | null } | null = null;
  let attempts = 0;
  while (attempts < 3 && !good) {
    step(attempts ? 'fixing' : 'writing');
    attempts++;
    const got = extractCode(await brain.send(turn, ctl));
    const problem = got ? problemWith(got.code, params) : 'Your reply had no ```js block defining function draw(ctx, t, W, H, P).';
    if (got && !problem) good = got;
    else turn = { text: `${problem} Reply with the full corrected program.` };
  }
  if (!good) throw new Error(`no working animation after ${attempts} tries`);

  let revised = false;
  if (o.review !== false) {
    step('reviewing');
    const reply = await brain.send(
      {
        image: await contactSheet(good.code, params),
        text: 'These are your frames at t = 0, 0.25, 0.5 and 0.75. Compare them with the description and the rules. If it already looks right and polished, reply with just OK. Otherwise reply with the full improved program.',
      },
      {
        ...ctl,
        // Code coming back after the frames means it is revising.
        onActivity: (a) => {
          if (a.phase === 'writing' && a.chars > 40 && !revised) {
            revised = true;
            step('revising');
          }
          o.onActivity?.(a);
        },
      },
    );
    revised = false;
    const better = /^\s*OK\.?\s*$/i.test(reply) ? null : extractCode(reply);
    if (better && !problemWith(better.code, params)) {
      good = { code: better.code, title: better.title ?? good.title };
      revised = true;
    }
  }

  if (o.signal?.aborted) throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
  step('rendering');
  const meta = await saveMotion(ffmpeg, { code: good.code, title: o.title ?? good.title ?? 'Motion', prompt, author: brain.name, params, dir: o.dir, onProgress: o.onRender });
  return { ...meta, attempts, revised };
}

