import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildAss } from '../src/captions.js';
import { ProfileSchema } from '../src/config.js';
import { introAnimFrame, introBeats, introLayout, introWindow, mandatoryItems, planIntroAnim, withIntroZoom, ensureIntroAnim, type IntroAnimInput } from '../src/intro_anim.js';
import { cardGeometry, SPLIT, splitBannerBox } from '../src/layout.js';
import { OVERLAY_SAFE } from '../src/overlays.js';
import { createProject, loadProjects, projectSettings, updateProjectSettings } from '../src/projects.js';
import type { ReframePlan } from '../src/reframe/base.js';
import { renderClip } from '../src/render.js';
import { exec, findBinary } from '../src/tools.js';

const W = (w: string, start: number, end = start + 0.25) => ({ w, start, end, p: 1 });
/** "¿Hacia dónde va el mundo, la inversión inmobiliaria? ¿Qué va a pasar con Europa?" (clip-relative, the c04743 opening). */
const LINE = [
  W('¿Hacia', 0.25), W('dónde', 0.57), W('crees', 0.73), W('que', 0.91), W('va', 0.99), W('el', 1.09), W('mundo,', 1.27),
  W('la', 1.43), W('inversión', 1.63, 1.83), W('inmobiliaria?', 1.93, 2.51),
  W('¿Qué', 2.97), W('va', 3.1), W('a', 3.17), W('pasar', 3.43), W('con', 3.59), W('Europa?', 3.89, 3.99),
];
const cfg = ProfileSchema.parse({ name: 't', detectors: { a: { weight: 1 } } }).intro_anim;
const card = cardGeometry(1920, 1080);
const cardPlan: ReframePlan = { kind: 'filter', strategy: 'blur_pad', filtergraph: '[0:v]null[v]', card };
const splitPlan: ReframePlan = { kind: 'filter', strategy: 'split_face', filtergraph: '[0:v]null[v]', card: { ...SPLIT.video }, split: { reason: 'x', cx: 0.5, image: null } };
const cropPlan: ReframePlan = { kind: 'crop', strategy: 'face_track', path: { sourceWidth: 1920, sourceHeight: 1080, cropWidth: 608, cropHeight: 1080, keyframes: [[0, 960]] }, transitions: [], blurMax: 0 };
const settings = { mentions: ['reentaltv'], youtubeChannel: 'Reental', brandName: 'Eric - Reental', bannerColor: '#FFD400' };
const input = (o: Partial<IntroAnimInput> = {}): IntroAnimInput => ({ preset: 'retencion', words: LINE, clipLen: 70, cfg: { ...cfg }, plan: splitPlan, banner: 'En qué [país invertir] en vivienda', settings, captionMarginV: 560, ...o });

describe('intro window', () => {
  it('is off by default (today\'s look)', () => {
    expect(cfg.preset).toBe('none');
  });

  it('ends at the first sentence end inside 1-4 s, held until just before the next word', () => {
    expect(introWindow(LINE, 70, cfg)).toBe(2.8);
  });

  it('skips a sentence that ends before min_s and takes the next one', () => {
    const words = [W('Mira.', 0, 0.3), W('Con', 0.5), W('80.000', 0.8), W('euros', 1.2), W('basta.', 1.5, 1.9), W('Y', 2.6)];
    expect(introWindow(words, 30, cfg)).toBe(2.2);
  });

  it('cuts after the last word by max_s when no sentence ends in time, and honours a fixed length', () => {
    const run = Array.from({ length: 30 }, (_, i) => W(`palabra${i}`, i * 0.3, i * 0.3 + 0.25));
    expect(introWindow(run, 30, cfg)).toBe(3.85);
    expect(introWindow(LINE, 70, { ...cfg, duration_s: 1.5 })).toBe(1.5);
    expect(introWindow(LINE, 70, { ...cfg, duration_s: 9 })).toBe(4);
    // Never the whole clip.
    expect(introWindow(run, 3, cfg)).toBe(1.75);
  });
});

describe('intro beats', () => {
  it('starts on frame 0 and stresses economy words, places, numbers and money', () => {
    const beats = introBeats(LINE, 2.8);
    expect(beats[0]!.start).toBe(0);
    expect(beats[beats.length - 1]!.end).toBe(2.8);
    expect(beats.map((b) => b.text)).toContain('inversión inmobiliaria?');
    expect(beats.find((b) => b.text === 'inversión inmobiliaria?')!.kind).toBe('key');
    // Only the words said before the end (the captions take the rest).
    expect(beats.some((b) => /Europa/.test(b.text))).toBe(false);
    const places = introBeats([W('Invertir', 0.1), W('en', 0.4), W('Estados', 0.6), W('Unidos', 0.9), W('con', 1.2), W('80.000', 1.4), W('euros.', 1.8, 2.1)], 2.3);
    expect(places.map((b) => [b.text, b.kind])).toEqual([
      ['Invertir', 'key'],
      ['en', 'plain'],
      ['Estados Unidos', 'place'],
      ['con', 'plain'],
      ['80.000 euros', 'money'],
    ]);
  });

  it('gives a line with nothing to stress its longest word', () => {
    const beats = introBeats([W('Esto', 0), W('te', 0.3), W('sorprende', 0.5, 1.1)], 1.3);
    expect(beats.find((b) => b.kind !== 'plain')?.text).toBe('sorprende');
  });
});

describe('mandatory items', () => {
  it('shows mentions and the YouTube channel; the brand only when the layout does not draw it', () => {
    expect(mandatoryItems(settings, true)).toEqual([
      { kind: 'mention', text: '@reentaltv' },
      { kind: 'youtube', text: '@Reental' },
    ]);
    expect(mandatoryItems(settings, false).map((i) => i.kind)).toEqual(['mention', 'youtube', 'brand']);
    // Same handle as a mention: shown once, as the channel. Nothing set: nothing shown.
    expect(mandatoryItems({ ...settings, mentions: ['reental'] }, true)).toEqual([{ kind: 'youtube', text: '@Reental' }]);
    expect(mandatoryItems({ mentions: [], youtubeChannel: '', brandName: '' }, false)).toEqual([]);
  });

  it('stores a validated YouTube channel in the project settings', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clipper intro proj ')), 'projects.json');
    const p = createProject('Reental', file);
    expect(projectSettings(p).youtubeChannel).toBe('');
    expect(updateProjectSettings(p.id, { youtubeChannel: 'https://www.youtube.com/@ReentalTV/videos' }, file).youtubeChannel).toBe('ReentalTV');
    expect(updateProjectSettings(p.id, { youtubeChannel: '@reental.co' }, file).youtubeChannel).toBe('reental.co');
    expect(() => updateProjectSettings(p.id, { youtubeChannel: '@no spaces here' }, file)).toThrow(/YouTube handle/);
    expect(updateProjectSettings(p.id, { youtubeChannel: '' }, file).youtubeChannel).toBe('');
    expect(loadProjects(file)[0]!.settings!.youtubeChannel).toBe('');
  });
});

describe('intro layout', () => {
  it('keeps words and chips inside the safe zone, below the face, banner and brand line', () => {
    for (const [plan, minTop] of [
      [splitPlan, splitBannerBox('En qué [país invertir] en vivienda')!.y + splitBannerBox('En qué [país invertir] en vivienda')!.h],
      [cardPlan, card.y + card.h],
      [cropPlan, 900],
    ] as const) {
      const l = introLayout(plan, { banner: 'En qué [país invertir] en vivienda', brandName: 'Eric - Reental', captionMarginV: 560 });
      expect(l.zone.y).toBeGreaterThan(minTop);
      expect(l.zone.x).toBeGreaterThanOrEqual(OVERLAY_SAFE.left);
      expect(l.zone.x + l.zone.w).toBeLessThanOrEqual(OVERLAY_SAFE.right);
      expect(l.zone.h).toBeGreaterThanOrEqual(240);
      expect(l.itemsY + 64).toBeLessThanOrEqual(OVERLAY_SAFE.bottom);
    }
  });

  it('punches in on the video unless the layout already zooms', () => {
    const spec = planIntroAnim(input())!;
    expect(spec.zoom).toMatchObject({ peak: cfg.zoom, cx: 540 });
    expect(spec.items.map((i) => i.text)).toEqual(['@reentaltv', '@Reental']);
    const blur: ReframePlan = { kind: 'filter', strategy: 'blur_pad', filtergraph: '[0:v]null[v]', motion: { enabled: true, segments: [] } };
    expect(planIntroAnim(input({ plan: blur }))!.zoom).toBeNull();
    expect(planIntroAnim(input({ cfg: { ...cfg, items: false } }))!.items).toEqual([]);
    expect(planIntroAnim(input({ words: [] }))).toBeNull();
    const g = withIntroZoom('[0:v]null[v]', spec.zoom!, spec.duration, 30);
    expect(g).toMatch(/zoompan=z='if\(lt\(\(on\/30\),2\.8\)/);
    expect(g.endsWith('[v]')).toBe(true);
  });
});

describe('intro drawing', () => {
  it('shows text on frame 0 in its band and leaves the face (top half) clear', () => {
    const spec = planIntroAnim(input())!;
    const px = introAnimFrame(spec, 0).getContext('2d').getImageData(0, 0, 1080, 1920).data;
    const alphaIn = (y0: number, y1: number) => {
      let n = 0;
      for (let y = y0; y < y1; y += 4) for (let x = 0; x < 1080; x += 4) if (px[(y * 1080 + x) * 4 + 3]! > 0) n++;
      return n;
    };
    expect(alphaIn(spec.zone.y, spec.itemsY + 64)).toBeGreaterThan(2000);
    expect(alphaIn(0, SPLIT.seam - 40)).toBe(0);
    // The right-hand button rail stays clear.
    let rail = 0;
    for (let y = 0; y < 1920; y += 4) for (let x = OVERLAY_SAFE.right + 20; x < 1080; x += 4) if (px[(y * 1080 + x) * 4 + 3]! > 0) rail++;
    expect(rail).toBe(0);
  });
});

describe('captions hand-off', () => {
  it('leaves out the words the intro shows, so there are never two captions at once', () => {
    const words = LINE.map((w) => ({ ...w, start: w.start + 100, end: w.end + 100 }));
    const capCfg = ProfileSchema.parse({ name: 't', detectors: { a: { weight: 1 } } }).captions;
    const base = { words, clipStart: 100, clipEnd: 110, freq: new Map<string, number>(), totalWords: words.length, keywords: [] };
    const all = buildAss(base, capCfg).ass;
    const after = buildAss({ ...base, from: 2.8 }, capCfg).ass;
    expect(all).toMatch(/Dialogue: 0,0:00:00\.25/);
    const starts = [...after.matchAll(/Dialogue: 0,0:00:(\d\d\.\d\d)/g)].map((m) => Number(m[1]));
    expect(Math.min(...starts)).toBeGreaterThanOrEqual(2.8);
    expect(after).toMatch(/europa/i);
    expect(after).not.toMatch(/mundo/i);
  });
});

describe('intro render', () => {
  const ffmpeg = findBinary('ffmpeg');
  it.skipIf(!ffmpeg)('renders the layer and the punch-in over the clip from frame 0, then leaves the frame untouched', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper intro anim '));
    try {
      const src = path.join(dir, 'src.mp4');
      expect((await exec(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x3060C0:s=640x360:r=30:d=2.5', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src])).code).toBe(0);
      const spec = { ...planIntroAnim(input({ words: [W('Con', 0.1), W('80.000', 0.4), W('euros.', 0.8, 1.1)], clipLen: 2.5, plan: cropPlan }))!, duration: 1 };
      const mov = await ensureIntroAnim(ffmpeg!, dir, 'c1', spec);
      const out = path.join(dir, 'out.mp4');
      const plain: ReframePlan = { kind: 'filter', strategy: 'blur_pad', filtergraph: '[0:v]fps=30,scale=1080:1920,setsar=1,format=yuv420p[v]' };
      await renderClip(ffmpeg!, src, { id: 'c1', start: 0, end: 2 }, plain, out, undefined, undefined, { overlays: [{ file: mov, at: 0 }], introZoom: { zoom: spec.zoom!, duration: spec.duration } });
      const nonBlue = async (t: number) => {
        const raw = path.join(dir, `f${t}.rgb`);
        expect((await exec(ffmpeg!, ['-v', 'error', '-y', '-ss', String(t), '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw])).code).toBe(0);
        const px = fs.readFileSync(raw);
        let n = 0;
        for (let y = spec.zone.y; y < spec.itemsY; y += 6) for (let x = 40; x < 940; x += 6) {
          const i = (y * 1080 + x) * 3;
          if (Math.abs(px[i]! - 0x30) + Math.abs(px[i + 1]! - 0x60) + Math.abs(px[i + 2]! - 0xc0) > 90) n++;
        }
        return n;
      };
      expect(await nonBlue(0)).toBeGreaterThan(200);
      expect(await nonBlue(1.6)).toBe(0);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
