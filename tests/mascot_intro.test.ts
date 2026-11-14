import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { ProfileSchema, resolveConfig } from '../src/config.js';
import { cardGeometry } from '../src/layout.js';
import { mascotPaths } from '../src/mascot.js';
import {
  DEFAULT_TOKENS,
  ensureIntro,
  introFrame,
  INTRO_TRANSITION_LABELS,
  INTRO_TRANSITIONS,
  introLayout,
  introLead,
  introSfx,
  introTiming,
  introVideoGraph,
  isPunch,
  loadTokens,
  pickIntroBrand,
  topicText,
  type IntroRender,
  type IntroSpec,
} from '../src/mascot_intro.js';
import { ROOT } from '../src/paths.js';
import { mascotLayerOn } from '../src/pipeline.js';
import type { ReframePlan } from '../src/reframe/base.js';
import { renderArgs, renderClip } from '../src/render.js';
import { exec, findBinary } from '../src/tools.js';

/** A stand-in mascot: a green ball. */
const BLOB = `
const POSES = { idle: 1, surprised: 1.5, talk: 2 };
function draw(ctx, t, W, H, P) {
  ctx.fillStyle = '#5fbf3a';
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 12;
  ctx.beginPath();
  ctx.arc(W / 2, H * 0.62, 220, 0, TAU);
  ctx.fill();
  ctx.stroke();
}`;

const spec = (o: Partial<IntroSpec> = {}): IntroSpec => ({
  brand: 'x',
  text: 'En qué [país invertir] en vivienda los próximos años',
  duration: 2,
  pose: 'talk',
  transition: 'zoomin',
  transitionS: 0.3,
  background: 'frame',
  sound: 'ding',
  tokens: DEFAULT_TOKENS,
  ...o,
});

describe('mascot intro: settings and text', () => {
  it('is off by default, hands over with the punchy slide; the podcast profile lets each clip switch it on', () => {
    const p = ProfileSchema.parse({ name: 't', detectors: { audio_energy: { weight: 1 } } });
    expect(p.mascot_intro).toMatchObject({ enabled: false, per_clip: false, duration_s: 2, pose: 'talk', transition: 'punchslide', brands: ['ingenio-empresario-v3', 'ingenio-empresario-v2b'] });
    expect(p.overlays).toMatchObject({ enabled: false, per_clip: false });
    expect(() => ProfileSchema.parse({ name: 't', detectors: {}, mascot_intro: { duration_s: 4 } })).toThrow();
    expect(() => ProfileSchema.parse({ name: 't', detectors: {}, mascot_intro: { transition: 'spin' } })).toThrow();
    const podcast = resolveConfig({ profilesDir: path.join(ROOT, 'profiles'), profileFlag: 'podcast' }).profile;
    expect(podcast.mascot_intro).toMatchObject({ enabled: false, per_clip: true, transition: 'punchslide', pose: 'present' });
    expect(podcast.overlays).toMatchObject({ enabled: false, per_clip: false });
    // Off unless the clip's own switch (review UI) turns it on.
    expect(mascotLayerOn(podcast.mascot_intro, undefined)).toBe(false);
    expect(mascotLayerOn(podcast.mascot_intro, { enabled: true })).toBe(true);
    expect(mascotLayerOn({ enabled: false, per_clip: false }, { enabled: true })).toBe(false);
    expect(mascotLayerOn({ enabled: false, per_clip: true }, { enabled: true })).toBe(true);
    expect(mascotLayerOn({ enabled: true, per_clip: false }, { enabled: false })).toBe(true);
  });

  it('takes the topic from the hook: the part before "…" when it has 3+ words', () => {
    expect(topicText('En qué [lugar invertir] en vivienda los próximos años… y qué comprar en el más arriesgado')).toBe('En qué [lugar invertir] en vivienda los próximos años');
    expect(topicText('Ojo... esto  cambia todo')).toBe('Ojo... esto cambia todo');
    expect(topicText('Monta una [lavandería] con 60.000€')).toBe('Monta una [lavandería] con 60.000€');
  });

  it('uses the first brand with a mascot, and its design tokens over the defaults', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'intro-brand-'));
    try {
      const p = mascotPaths('b-two', dir);
      fs.mkdirSync(p.root, { recursive: true });
      fs.writeFileSync(p.code, BLOB);
      expect(pickIntroBrand(['b-one', 'b-two'], dir)).toBe('b-two');
      expect(pickIntroBrand(['b-one'], dir)).toBeNull();
      fs.writeFileSync(path.join(dir, 'b-two', 'tokens.json'), JSON.stringify({ colors: { panel: '#112233', text: 'red' }, font: 'Bangers' }));
      const t = loadTokens('b-two', dir);
      expect(t.colors.panel).toBe('#112233');
      expect(t.colors.text).toBe(DEFAULT_TOKENS.colors.text); // not a #RRGGBB: ignored
      expect(t.font).toBe('Bangers');
      expect(loadTokens('b-one', dir)).toBe(DEFAULT_TOKENS);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('mascot intro: drawing', () => {
  it('fits a long topic big, above the mascot, inside the safe area', () => {
    const ctx = createCanvas(8, 8).getContext('2d');
    const L = introLayout(ctx, 'Dónde invertir en vivienda los próximos años y qué comprar en el más arriesgado de todos', DEFAULT_TOKENS);
    expect(L.font).toBeGreaterThanOrEqual(56);
    expect(L.lines.length).toBeLessThanOrEqual(4);
    expect(L.panel.x).toBeGreaterThanOrEqual(40);
    expect(L.panel.x + L.panel.w).toBeLessThanOrEqual(1040);
    expect(L.panel.y).toBeGreaterThanOrEqual(300);
    expect(L.feet.y).toBeLessThanOrEqual(1700);
    expect(L.panel.y + L.panel.h).toBeLessThan(L.feet.y - L.size * 0.85);
    expect(introLayout(ctx, 'Lavanderías', DEFAULT_TOKENS).font).toBe(132);
    // The human's example hook: big (80+ px) in at most 4 lines.
    const pist = introLayout(ctx, 'Esta es la razón por la que los [pistachos] son tan caros', DEFAULT_TOKENS);
    expect(pist.font).toBeGreaterThanOrEqual(80);
    expect(pist.lines.length).toBeLessThanOrEqual(4);
    expect(pist.lines.flat().find((w) => w.hi)?.text).toBe('pistachos');
    // Saved without [brackets] (c00668's banner): the key word is still highlighted (layout.ts autoHighlight).
    const bare = (t: string) => introLayout(ctx, topicText(t), DEFAULT_TOKENS).lines.flat().filter((w) => w.hi).map((w) => w.text);
    expect(bare('Esta es la razon por la que los pistachos son tan caros')).toEqual(['pistachos']);
    expect(bare('Monta una lavandería con 60.000€')).toEqual(['60.000€']);
  });

  it('mascot first (on frame 0), then the whole hook pops in and is readable well before 1 s', () => {
    const s = spec();
    const T = introTiming(s.duration, s.transitionS);
    const L = introLayout(createCanvas(8, 8).getContext('2d'), s.text, s.tokens);
    const panelPx = (t: number) => [...introFrame(s, BLOB, t).getContext('2d').getImageData(L.panel.x + 22, Math.round(L.panel.y + L.panel.h / 2), 1, 1).data];
    const first = introFrame(s, BLOB, 0).getContext('2d');
    // The mascot is already on screen (mid-flight, lower left)...
    const lower = first.getImageData(0, L.panel.y + L.panel.h + 80, 540, 1920 - (L.panel.y + L.panel.h + 80)).data;
    let green = 0;
    for (let i = 0; i < lower.length; i += 4 * 7) if (lower[i + 1]! > 150 && lower[i]! < 140 && lower[i + 3] === 255) green++;
    expect(green).toBeGreaterThan(100);
    // ...the hook isn't yet: it comes out of the mascot, whole (no typewriter), settled by hookFull.
    expect(panelPx(0)[3]).toBe(0);
    expect(T.hookIn).toBeGreaterThan(0);
    expect(T.hookFull).toBeLessThanOrEqual(0.6);
    expect(panelPx(T.hookFull)).toEqual([0xff, 0xe0, 0x00, 255]); // brand yellow, opaque
    expect(panelPx(1.0)).toEqual([0xff, 0xe0, 0x00, 255]);
    // The panel's far side is there too: it pops whole, nothing types in.
    const mid = introFrame(s, BLOB, T.hookFull).getContext('2d');
    const right = mid.getImageData(L.panel.x + L.panel.w - 30, Math.round(L.panel.y + L.panel.h / 2), 1, 1).data;
    expect(right[3]).toBe(255);
    // Landed: the ball sits under the panel, centred.
    const landed = introFrame(s, BLOB, 1.2).getContext('2d');
    const body = landed.getImageData(540, Math.round(L.feet.y - L.size * 0.38), 1, 1).data;
    expect(body[1]).toBeGreaterThan(150);
    expect(body[3]).toBe(255);
  });

  it('presents the topic in the configured pose, falling back to talk when the mascot lacks it', () => {
    // talk = green ball, wave = red ball: the colour shows which pose was drawn.
    const POSED = BLOB.replace('{ idle: 1, surprised: 1.5, talk: 2 }', '{ idle: 1, surprised: 1.5, talk: 2, wave: 2 }').replace("ctx.fillStyle = '#5fbf3a';", "ctx.fillStyle = P.pose === 'wave' ? '#d02020' : '#5fbf3a';");
    const at = (pose: string) => {
      const s = spec({ pose });
      const L = introLayout(createCanvas(8, 8).getContext('2d'), s.text, s.tokens);
      return [...introFrame(s, POSED, 1.2).getContext('2d').getImageData(540, Math.round(L.feet.y - L.size * 0.38), 1, 1).data];
    };
    const wave = at('wave');
    expect(wave[0]).toBeGreaterThan(180);
    expect(wave[1]).toBeLessThan(80);
    const missing = at('no-such-pose'); // -> talk (green)
    expect(missing[1]).toBeGreaterThan(150);
    expect(missing[0]).toBeLessThan(140);
    expect(() => ProfileSchema.parse({ name: 't', detectors: {}, mascot_intro: { pose: '../x' } })).toThrow();
  });

  it('times the landing "ding" before the hand-over, and the clip starts duration - transition later', () => {
    const t = introTiming(2, 0.3);
    expect(t.arrive).toBeLessThan(t.touch);
    expect(t.touch).toBeLessThan(2 - 0.3);
    expect(t.exit).toBeGreaterThanOrEqual(t.landEnd);
    expect(introLead(spec())).toBe(1.7);
    expect(introLead(spec({ duration: 3, transitionS: 0.5 }))).toBe(2.5);
    expect(t.seam).toBe(1.85);
  });

  it('adds a whoosh peaking on the seam for the punchy hand-overs only; sound none = silent', () => {
    const punchy = introSfx(spec({ transition: 'punchslide' }));
    expect(punchy.dingAt).toBe(introTiming(2, 0.3).touch);
    expect(punchy.whooshAt).toBeCloseTo(1.85 - 0.26, 3);
    expect(introSfx(spec({ transition: 'circleopen' })).whooshAt).toBeNull();
    expect(introSfx(spec({ transition: 'whipup', sound: 'none' }))).toEqual({ dingAt: null, whooshAt: null });
    for (const t of INTRO_TRANSITIONS) expect(INTRO_TRANSITION_LABELS[t]).toBeTruthy();
    expect(isPunch('punchslide') && isPunch('whipup') && isPunch('flashzoom')).toBe(true);
    expect(isPunch('fade') || isPunch('toString')).toBe(false);
  });
});

describe('mascot intro: render', () => {
  const card = cardGeometry(1920, 1080);
  const plain: ReframePlan = { kind: 'filter', strategy: 'blur_pad', filtergraph: '[0:v]fps=30,scale=1080:1920,setsar=1,format=yuv420p[v]', card };
  const render: IntroRender = { file: 'C:\\w\\o\\c1-preroll-k.mov', duration: 2, transition: 'zoomin', transitionS: 0.3, background: 'frame', backgroundColor: '#FFE000', dingAt: 0.69 };

  it('freezes the clip\'s first frame before captions as the background and crossfades into the clip at the lead', () => {
    const args = renderArgs('src.mp4', { id: 'c1', start: 10, end: 40 }, plain, 'out.mp4', { assName: 'c1.ass', intro: render, voiceChannels: 1 });
    const graph = args[args.indexOf('-filter_complex') + 1]!;
    expect(graph).toContain('[vraw]split=2[ifrz][vpre]');
    expect(graph.indexOf('[ifrz][vpre]')).toBeLessThan(graph.indexOf('subtitles='));
    expect(graph).toContain("movie='C\\:/w/o/c1-preroll-k.mov'");
    expect(graph).toContain('xfade=transition=zoomin:duration=0.300:offset=1.700[v]');
    // Voice 1.7 s later, the ding mixed on top; output = clip + lead.
    expect(graph).toContain('adelay=delays=1700:all=1[amain]');
    expect(graph).toMatch(/aevalsrc=.*adelay=delays=690:all=1\[ding\];\[amain\]\[ding\]amix/);
    expect(args[args.indexOf('-t', args.indexOf('-filter_complex')) + 1]).toBe('31.700');
    // Brand-colour background instead of the frame.
    expect(introVideoGraph('[0:v]split=2[ifrz][v]', { ...render, background: 'brand' }, 30)).toContain('drawbox=c=0xFFE000:t=fill');
    // Punchy hand-over: zoom punch on the intro from 0.25 s before the lead, push left, whip blur mid-push, flash on the seam.
    const punch = introVideoGraph('[0:v]split=2[ifrz][v]', { ...render, transition: 'punchslide' }, 30);
    expect(punch).toMatch(/fps=30,zoompan=z='if\(lt\(on\/30,1\.450\),1,1\+0\.120\*/);
    expect(punch).toContain('xfade=transition=slideleft:duration=0.300:offset=1.700,avgblur=sizeX=42:sizeY=1:');
    expect(punch).toContain("eq=brightness='0.50*exp(-abs(t-1.850)*16)':eval=frame:enable='between(t,1.750,2.130)'[v]");
    expect(introVideoGraph('[0:v]split=2[ifrz][v]', { ...render, transition: 'whipup' }, 30)).toContain('slideup:duration=0.300:offset=1.700,avgblur=sizeX=1:sizeY=42');
    const fz = introVideoGraph('[0:v]split=2[ifrz][v]', { ...render, transition: 'flashzoom' }, 30);
    expect(fz).toContain('xfade=transition=zoomin:duration=0.300:offset=1.700,eq=brightness=');
    expect(fz).not.toContain('avgblur');
    // The whoosh joins the voice and the ding.
    const withWhoosh = renderArgs('src.mp4', { id: 'c1', start: 10, end: 40 }, plain, 'out.mp4', { intro: { ...render, transition: 'punchslide', whooshAt: 1.59 }, voiceChannels: 1 });
    const ag = withWhoosh[withWhoosh.indexOf('-filter_complex') + 1]!;
    expect(ag).toMatch(/anoisesrc=.*adelay=delays=1590:all=1\[whoosh\];\[amain\]\[ding\]\[whoosh\]amix=inputs=3/);
    // No voice, no music: the two sounds alone, padded to the output length.
    const silent = renderArgs('src.mp4', { id: 'c1', start: 10, end: 40 }, plain, 'out.mp4', { intro: { ...render, whooshAt: 1.59 }, voiceChannels: 0 });
    expect(silent[silent.indexOf('-filter_complex') + 1]).toMatch(/\[ding\]\[whoosh\]amix=inputs=2:duration=longest:dropout_transition=0:normalize=0,apad=whole_dur=31\.700\[aout\]$/);
    // Without an intro nothing changes.
    const plainArgs = renderArgs('src.mp4', { id: 'c1', start: 10, end: 40 }, plain, 'out.mp4', {});
    expect(plainArgs.join(' ')).not.toMatch(/xfade|split=2\[ifrz\]/);
    expect(plainArgs[plainArgs.indexOf('-t', plainArgs.indexOf('-filter_complex')) + 1]).toBe('30.000');
  });

  const ffmpeg = findBinary('ffmpeg');
  it.skipIf(!ffmpeg)('renders the intro in front of a clip: hook by 0.8 s, a flash on the punchy hand-over, then the clip, longer by the lead', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper intro '));
    try {
      const src = path.join(dir, 'src.mp4');
      const mk = await exec(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x3060C0:s=640x360:r=25:d=3', '-f', 'lavfi', '-i', 'sine=f=440:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', src]);
      expect(mk.code).toBe(0);
      const s = spec({ duration: 1.5, transition: 'punchslide' });
      const file = await ensureIntro(ffmpeg!, path.join(dir, 'overlays'), 'c1', s, BLOB);
      expect(path.basename(file)).toMatch(/^c1-preroll-[0-9a-f]{10}\.mov$/);
      const out = path.join(dir, 'out.mp4');
      await renderClip(ffmpeg!, src, { id: 'c1', start: 0, end: 3 }, plain, out, undefined, undefined, {
        voiceChannels: 1,
        intro: { ...render, file, duration: 1.5, transition: 'punchslide', ...introSfx(s) },
      });
      const probe = await exec(ffmpeg!, ['-hide_banner', '-i', out]);
      const m = /Duration: (\d+):(\d+):([\d.]+)/.exec(probe.stderr)!;
      expect(Number(m[3])).toBeCloseTo(3 + 1.2, 0);
      expect(probe.stderr).toMatch(/Audio: aac/);
      const L = introLayout(createCanvas(8, 8).getContext('2d'), s.text, s.tokens);
      const pixel = async (t: number, x: number, y: number) => {
        const raw = path.join(dir, `f${t}.rgb`);
        expect((await exec(ffmpeg!, ['-v', 'error', '-y', '-ss', String(t), '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw])).code).toBe(0);
        const px = fs.readFileSync(raw);
        return [...px.subarray((y * 1080 + x) * 3, (y * 1080 + x) * 3 + 3)];
      };
      const [r, g, b] = await pixel(0.8, L.panel.x + 22, Math.round(L.panel.y + L.panel.h / 2));
      expect(r!).toBeGreaterThan(200); // yellow hook panel
      expect(g!).toBeGreaterThan(180);
      expect(b!).toBeLessThan(80);
      // The flash on the seam (lead 1.2 + 0.15) lights up the top of the frame.
      const sum = (p: number[]) => p[0]! + p[1]! + p[2]!;
      expect(sum(await pixel(1.35, 540, 200))).toBeGreaterThan(sum(await pixel(0.8, 540, 200)) + 150);
      const clip = await pixel(3.5, 540, 200);
      expect(clip[2]!).toBeGreaterThan(clip[0]! + 60); // the blue clip after the hand-over
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
