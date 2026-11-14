import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas';
import { ROOT } from './paths.js';

/**
 * Looping motion graphics for the bottom half of the split layout. An animation is a small JS
 * program (written by Claude from a text description, or by hand) that draws one frame on a
 * Canvas 2D context as a pure function of the loop phase t in [0, 1): t = 0 and t = 1 are the same
 * frame, so the rendered clip loops without a seam. It runs in a bare vm context (Math and a few
 * helpers, no require/process) and renders to an H.264 loop with ffmpeg.
 */

export const MOTION_DIR = path.join(ROOT, 'motion');
/** The bottom half of the 1080x1920 split layout. */
export const MOTION_SIZE = { w: 1080, h: 960 };
export const MOTION_FPS = 30;
/** Shortest and longest loop (a long loop is just a slower t; it renders in ~1 s per second of loop). */
export const MOTION_SECONDS = { min: 2, max: 60, default: 6 };

export interface MotionParams {
  /** Optional words the animation may show (project name, a keyword...). */
  text?: string;
  /** Loop length asked for, in seconds; overrides the code's SECONDS. */
  seconds?: number;
  /** bg 'transparent' leaves the canvas clear (characters rendered with alpha). */
  palette?: { bg?: string; fg?: string; accent?: string; accent2?: string };
  /** Which of the code's POSES to draw (P.pose). */
  pose?: string;
}

export interface MotionMeta {
  id: string;
  title: string;
  /** The text description it was made from. */
  prompt: string;
  seconds: number;
  created: string;
  /** Who wrote the code: a Claude model id, or "hand". */
  author: string;
  params: MotionParams;
  /** Mean pixel difference between the last frame and the first (0 = seamless). */
  seam: number;
}

export const DEFAULT_PALETTE = { bg: '#0B0B12', fg: '#FFFFFF', accent: '#FFE600', accent2: '#E8102E' };

/**
 * Helpers the animation code can use (documented for the model in MOTION_CONTRACT). Everything
 * random is seeded so a frame never changes between renders.
 */
function helpers() {
  const hash = (n: number) => {
    const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
    return s - Math.floor(s);
  };
  return {
    TAU: Math.PI * 2,
    lerp: (a: number, b: number, k: number) => a + (b - a) * k,
    clamp: (v: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v)),
    /** Smooth 0..1..0 over the loop, peaking at `phase`. */
    wave: (t: number, cycles = 1, phase = 0) => 0.5 - 0.5 * Math.cos((t * cycles + phase) * Math.PI * 2),
    ease: {
      inOut: (k: number) => (k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2),
      out: (k: number) => 1 - Math.pow(1 - k, 3),
      in: (k: number) => k * k * k,
      back: (k: number) => 1 + 2.70158 * Math.pow(k - 1, 3) + 1.70158 * Math.pow(k - 1, 2),
    },
    hash,
    /** Seeded PRNG: const r = rand(42); r() -> 0..1, same sequence every frame. */
    rand: (seed: number) => {
      let i = 0;
      return () => hash(seed * 9973 + i++);
    },
    /** Loop-safe smooth noise: 1-D value noise sampled on a circle, so noiseLoop(t=0) == noiseLoop(t=1). */
    noiseLoop: (t: number, seed = 0, radius = 1) => {
      const a = t * Math.PI * 2;
      const x = Math.cos(a) * radius + seed * 17.3;
      const y = Math.sin(a) * radius + seed * 5.1;
      const v = (i: number, j: number) => hash(i * 57 + j * 131);
      const [i, j] = [Math.floor(x), Math.floor(y)];
      const [fx, fy] = [x - i, y - j];
      const sx = fx * fx * (3 - 2 * fx);
      const sy = fy * fy * (3 - 2 * fy);
      const top = v(i, j) * (1 - sx) + v(i + 1, j) * sx;
      const bot = v(i, j + 1) * (1 - sx) + v(i + 1, j + 1) * sx;
      return top * (1 - sy) + bot * sy;
    },
  };
}

export interface Animation {
  seconds: number;
  /** `const POSES = { idle: 4, wave: 3 }` in the code (a character's poses and their loop seconds), if any. */
  poses?: Record<string, number>;
  /** Draws the frame at loop phase t into ctx (already cleared to the palette background). */
  frame(ctx: SKRSContext2D, t: number): void;
}

/**
 * Load animation code into a fresh vm context. The code must define `function draw(ctx, t, W, H, P)`
 * and may set `const SECONDS = n` (loop length, 2..60 s, default 6; params.seconds wins). Throws on syntax errors, a
 * missing draw(), or a frame that takes longer than `frameTimeoutMs`.
 */
export function loadAnimation(code: string, params: MotionParams = {}, size = MOTION_SIZE, frameTimeoutMs = 2000): Animation {
  const P = { text: params.text ?? '', palette: { ...DEFAULT_PALETTE, ...params.palette }, pose: params.pose ?? '' };
  const clear = P.palette.bg === 'transparent';
  const sandbox: Record<string, unknown> = { ...helpers(), W: size.w, H: size.h, P, console: { log: () => {} } };
  const context = vm.createContext(sandbox, { codeGeneration: { strings: false, wasm: false } });
  // Frames must not depend on chance or the clock (a re-render would change, the loop would seam).
  new vm.Script("Math.random = () => { throw new Error('Math.random is not allowed: use rand(seed)'); }; Date = undefined; globalThis.performance = undefined;").runInContext(context);
  // `const SECONDS` is lexical (not a property of the context), so read it from inside.
  new vm.Script(
    `${code}\n;globalThis.__seconds = typeof SECONDS === 'number' ? SECONDS : undefined; globalThis.__poses = typeof POSES === 'object' && POSES ? JSON.parse(JSON.stringify(POSES)) : undefined; globalThis.__draw = typeof draw === 'function' ? draw : undefined;`,
    { filename: 'animation.js' },
  ).runInContext(context, { timeout: 2000 });
  if (typeof sandbox.__draw !== 'function') throw new Error('the animation code must define function draw(ctx, t, W, H, P)');
  const poses = sandbox.__poses as Record<string, number> | undefined;
  const s = Number(params.seconds ?? (params.pose && poses ? poses[params.pose] : undefined) ?? sandbox.__seconds);
  // A character's poses can be short gestures (1 s); a background loop is at least MOTION_SECONDS.min.
  const seconds = Number.isFinite(s) ? Math.min(MOTION_SECONDS.max, Math.max(poses ? 1 : MOTION_SECONDS.min, s)) : MOTION_SECONDS.default;
  const call = new vm.Script('__draw(__ctx, __t, W, H, P)');
  return {
    seconds,
    ...(poses ? { poses } : {}),
    frame(ctx, t) {
      ctx.save();
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = 'source-over';
      if (clear) ctx.clearRect(0, 0, size.w, size.h);
      else {
        ctx.fillStyle = P.palette.bg;
        ctx.fillRect(0, 0, size.w, size.h);
      }
      ctx.restore();
      ctx.save();
      sandbox.__ctx = ctx;
      sandbox.__t = t;
      try {
        call.runInContext(context, { timeout: frameTimeoutMs });
      } finally {
        ctx.restore();
      }
    },
  };
}

/** Mean absolute RGB difference (0..255) between two RGBA buffers, and how many pixels differ at all. */
function frameDiff(a: Uint8ClampedArray, b: Uint8ClampedArray): { mean: number; changed: number } {
  let sum = 0;
  let changed = 0;
  for (let i = 0; i < a.length; i += 4) {
    const d = Math.abs(a[i]! - b[i]!) + Math.abs(a[i + 1]! - b[i + 1]!) + Math.abs(a[i + 2]! - b[i + 2]!);
    sum += d;
    if (d > 6) changed++;
  }
  return { mean: a.length ? sum / ((a.length / 4) * 3) : 0, changed };
}

/** Render a few frames without encoding: catches runtime errors and measures the loop seam. */
export function checkAnimation(anim: Animation, size = MOTION_SIZE): { seam: number; blank: boolean } {
  const canvas = createCanvas(size.w, size.h);
  const ctx = canvas.getContext('2d');
  const grab = (t: number) => {
    anim.frame(ctx, t);
    return ctx.getImageData(0, 0, size.w, size.h).data;
  };
  const first = grab(0);
  const mid = grab(0.37);
  const last = grab(1);
  return { seam: Math.round(frameDiff(first, last).mean * 100) / 100, blank: frameDiff(first, mid).changed === 0 };
}

/**
 * Render one loop to an H.264 mp4 (frames t = i/N for i < N, so frame N would be frame 0 again)
 * plus a poster (JPEG, or PNG for a .png path). With `alpha` it is a VP9 WebM that keeps
 * transparency, for overlays. Raw RGBA frames are piped to ffmpeg one at a time.
 */
export async function renderLoop(ffmpeg: string, anim: Animation, outMp4: string, opts: { size?: typeof MOTION_SIZE; fps?: number; poster?: string; posterAt?: number; alpha?: boolean; onProgress?: (fraction: number) => void } = {}): Promise<void> {
  const size = opts.size ?? MOTION_SIZE;
  const fps = opts.fps ?? MOTION_FPS;
  const n = Math.round(anim.seconds * fps);
  const posterFrame = Math.min(n - 1, Math.floor((opts.posterAt ?? 0) * n));
  const canvas = createCanvas(size.w, size.h);
  const ctx = canvas.getContext('2d');
  fs.mkdirSync(path.dirname(outMp4), { recursive: true });
  const tmp = `${outMp4}.part${path.extname(outMp4)}`;
  const codec = opts.alpha
    ? ['-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '28', '-row-mt', '1', '-auto-alt-ref', '0']
    : ['-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-movflags', '+faststart'];
  const args = ['-hide_banner', '-loglevel', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${size.w}x${size.h}`, '-r', String(fps), '-i', 'pipe:0', ...codec, '-g', String(fps), tmp];
  const child = spawn(ffmpeg, args, { windowsHide: true, stdio: ['pipe', 'ignore', 'pipe'] });
  const err: string[] = [];
  child.stderr.setEncoding('utf8').on('data', (d: string) => err.push(d));
  const done = new Promise<void>((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exited with ${code}: ${err.join('').slice(-800)}`))));
  });
  try {
    for (let i = 0; i < n; i++) {
      anim.frame(ctx, i / n);
      if (i === posterFrame && opts.poster) fs.writeFileSync(opts.poster, opts.poster.endsWith('.png') ? await canvas.encode('png') : await canvas.encode('jpeg', 85));
      const px = Buffer.from(ctx.getImageData(0, 0, size.w, size.h).data.buffer);
      if (!child.stdin.write(px)) await new Promise((r) => child.stdin.once('drain', r));
      if (opts.onProgress && i % 10 === 0) opts.onProgress(i / n);
    }
  } catch (e) {
    child.stdin.destroy();
    child.kill();
    await done.catch(() => {});
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  child.stdin.end();
  await done;
  fs.renameSync(tmp, outMp4);
}

const slug = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 32) || 'motion';

export const motionPaths = (id: string, dir = MOTION_DIR) => ({
  dir: path.join(dir, id),
  code: path.join(dir, id, 'animation.js'),
  meta: path.join(dir, id, 'meta.json'),
  loop: path.join(dir, id, 'loop.mp4'),
  poster: path.join(dir, id, 'poster.jpg'),
});

/** Every rendered animation in the library, newest first. */
export function listMotions(dir = MOTION_DIR): MotionMeta[] {
  if (!fs.existsSync(dir)) return [];
  const out: MotionMeta[] = [];
  for (const id of fs.readdirSync(dir)) {
    const p = motionPaths(id, dir);
    if (!fs.existsSync(p.meta) || !fs.existsSync(p.loop)) continue;
    try {
      out.push(JSON.parse(fs.readFileSync(p.meta, 'utf8')) as MotionMeta);
    } catch {
      /* half-written entry */
    }
  }
  return out.sort((a, b) => b.created.localeCompare(a.created));
}

/** The loop video of a library animation, or null. */
export function motionLoop(id: string | undefined, dir = MOTION_DIR): string | null {
  if (!id || !/^[a-z0-9-]+$/.test(id)) return null;
  const p = motionPaths(id, dir).loop;
  return fs.existsSync(p) ? p : null;
}

/** Check, render and store an animation in the library. */
export async function saveMotion(ffmpeg: string, o: { code: string; title: string; prompt: string; author: string; params?: MotionParams; dir?: string; onProgress?: (fraction: number) => void }): Promise<MotionMeta> {
  const params = o.params ?? {};
  const anim = loadAnimation(o.code, params);
  const { seam, blank } = checkAnimation(anim);
  if (blank) throw new Error('the animation does not move (frames at t=0 and t=0.37 are the same)');
  const id = `${slug(o.title)}-${crypto.createHash('sha1').update(o.code).digest('hex').slice(0, 6)}`;
  const p = motionPaths(id, o.dir);
  fs.mkdirSync(p.dir, { recursive: true });
  fs.writeFileSync(p.code, o.code);
  await renderLoop(ffmpeg, anim, p.loop, { poster: p.poster, onProgress: o.onProgress });
  const meta: MotionMeta = { id, title: o.title, prompt: o.prompt, seconds: anim.seconds, created: new Date().toISOString(), author: o.author, params, seam };
  fs.writeFileSync(p.meta, JSON.stringify(meta, null, 2));
  return meta;
}

/** Remove an animation from the library (clips that used it fall back to their image). */
export function deleteMotion(id: string, dir = MOTION_DIR): boolean {
  if (!/^[a-z0-9-]+$/.test(id)) return false;
  const p = motionPaths(id, dir);
  if (!fs.existsSync(p.meta)) return false;
  fs.rmSync(p.dir, { recursive: true, force: true });
  return true;
}
