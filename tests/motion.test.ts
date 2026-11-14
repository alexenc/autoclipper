import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isLoopVideo, splitGraph } from '../src/layout.js';
import { checkAnimation, listMotions, loadAnimation, motionLoop, motionPaths } from '../src/motion_gfx.js';
import { defaultBrain, extractCode, findClaudeCode, generateMotion, type MotionBrain } from '../src/motion_gen.js';
import { findBinary } from '../src/tools.js';

const SMALL = { w: 64, h: 48 };

const LOOPING = `// title: Orbit
const SECONDS = 3;
function draw(ctx, t, W, H, P) {
  ctx.fillStyle = P.palette.accent;
  ctx.beginPath(); ctx.arc(W / 2 + 15 * Math.cos(TAU * t), H / 2 + 10 * Math.sin(TAU * t * 2), 6, 0, TAU); ctx.fill();
}`;

describe('animation sandbox', () => {
  it('runs draw() as a pure function of t and reads SECONDS', () => {
    const anim = loadAnimation(LOOPING, {}, SMALL);
    expect(anim.seconds).toBe(3);
    const { seam, blank } = checkAnimation(anim, SMALL);
    expect(seam).toBe(0);
    expect(blank).toBe(false);
  });

  it('takes the requested loop length over the code, up to 60 s', () => {
    expect(loadAnimation(LOOPING, { seconds: 30 }, SMALL).seconds).toBe(30);
    expect(loadAnimation(LOOPING.replace('SECONDS = 3', 'SECONDS = 90'), {}, SMALL).seconds).toBe(60);
    expect(loadAnimation('function draw() {}', {}, SMALL).seconds).toBe(6);
  });

  it('measures a seam when the motion does not come back to the start', () => {
    const drift = 'function draw(ctx, t, W, H) { ctx.fillStyle = "#fff"; ctx.fillRect(t * W * 0.8, 10, 12, 12); }';
    expect(checkAnimation(loadAnimation(drift, {}, SMALL), SMALL).seam).toBeGreaterThan(1);
  });

  it('flags an animation that does not move', () => {
    const still = 'function draw(ctx, t, W, H) { ctx.fillStyle = "#fff"; ctx.fillRect(10, 10, 20, 20); }';
    expect(checkAnimation(loadAnimation(still, {}, SMALL), SMALL).blank).toBe(true);
  });

  it('refuses code without draw(), and chance or the clock inside a frame', () => {
    expect(() => loadAnimation('const x = 1;', {}, SMALL)).toThrow(/draw/);
    const random = loadAnimation('function draw(ctx, t) { ctx.fillRect(Math.random() * 10, 0, 4, 4); }', {}, SMALL);
    expect(() => checkAnimation(random, SMALL)).toThrow(/Math.random/);
    const clock = loadAnimation('function draw(ctx, t) { ctx.fillRect(Date.now() % 10, 0, 4, 4); }', {}, SMALL);
    expect(() => checkAnimation(clock, SMALL)).toThrow();
  });

  it('stops a frame that never finishes', () => {
    const hang = loadAnimation('function draw() { for (;;) {} }', {}, SMALL, 50);
    expect(() => checkAnimation(hang, SMALL)).toThrow(/timed out/i);
  });
});

describe('split layout with a motion loop', () => {
  it('loops the video under the clip and ends with the clip', () => {
    expect(isLoopVideo('motion/x/loop.mp4')).toBe(true);
    expect(isLoopVideo('stock/images/a.jpg')).toBe(false);
    const g = splitGraph(1920, 1080, 30, 0.5, 'C:\\clipper\\motion\\orbit-abc123\\loop.mp4');
    expect(g).toContain("movie='C\\:/clipper/motion/orbit-abc123/loop.mp4':loop=0,setpts=N/(30*TB)");
    expect(g).toContain('overlay=0:960:shortest=1');
    expect(splitGraph(1920, 1080, 30, 0.5, 'C:\\img.jpg')).toContain('eof_action=repeat');
  });

  it('only resolves library ids', () => {
    expect(motionLoop('../../etc')).toBeNull();
    expect(motionLoop(undefined)).toBeNull();
    expect(motionLoop('does-not-exist')).toBeNull();
  });
});

describe('generating from a description', () => {
  it('reads the code block and its title', () => {
    expect(extractCode('Here:\n```js\n// title: Neon Rings\nfunction draw(ctx, t) {}\n```')).toEqual({ code: '// title: Neon Rings\nfunction draw(ctx, t) {}', title: 'Neon Rings' });
    expect(extractCode('no code here')).toBeNull();
  });

  /** A stand-in for Claude that replays canned replies and records what it was sent. */
  function fakeBrain(replies: string[]): MotionBrain & { turns: Array<{ text: string; image?: Buffer }> } {
    const turns: Array<{ text: string; image?: Buffer }> = [];
    return {
      name: 'fake',
      turns,
      send: async (turn) => {
        turns.push(turn);
        return replies.shift() ?? 'OK';
      },
    };
  }

  it.skipIf(!findBinary('ffmpeg'))('sends errors back to fix, shows Claude its frames, and stores the loop', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'motion-'));
    const brain = fakeBrain(['```js\nfunction draw(ctx, t) { undefinedThing(); }\n```', '```js\n' + LOOPING + '\n```', 'OK']);
    const made = await generateMotion(findBinary('ffmpeg')!, 'a yellow dot orbiting', { brain, dir });
    expect(made.title).toBe('Orbit');
    expect(made.seconds).toBe(3);
    expect(made.revised).toBe(false);
    expect(made.author).toBe('fake');
    // The second turn carries the runtime error; the third the rendered frames (a JPEG).
    expect(brain.turns).toHaveLength(3);
    expect(brain.turns[1]!.text).toMatch(/undefinedThing/);
    expect([...brain.turns[2]!.image!.subarray(0, 2)]).toEqual([0xff, 0xd8]);
    const p = motionPaths(made.id, dir);
    expect(fs.existsSync(p.loop) && fs.existsSync(p.poster) && fs.existsSync(p.code)).toBe(true);
    expect(listMotions(dir).map((m) => m.id)).toEqual([made.id]);
    fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);

  it('prefers Claude Code (the subscription) over an API key, and can be forced either way', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cc-'));
    const bin = path.join(dir, process.platform === 'win32' ? 'claude.exe' : 'claude');
    fs.writeFileSync(bin, '');
    const env = { CLAUDE_CODE_BIN: bin, ANTHROPIC_API_KEY: 'test-key', PATH: '', LOCALAPPDATA: dir };
    expect(findClaudeCode(env)).toBe(bin);
    expect(defaultBrain(env)?.name).toMatch(/Claude Code/);
    expect(defaultBrain({ ...env, MOTION_ENGINE: 'api' })?.name).toBe('claude-opus-5-5');
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
