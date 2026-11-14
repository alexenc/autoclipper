import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import type { Clip } from '../src/boundaries.js';
import { ProfileSchema } from '../src/config.js';
import { formatNumber, illustrationTiming, pickIllustration, restingAngle, titleNumber } from '../src/intro_illustration.js';
import { narratedKey, narratedScript, type NarratedSpec } from '../src/narrated_intro.js';
import { loadMascotCode } from '../src/overlays.js';
import { clipNarratedIntro, type PipelineContext } from '../src/pipeline.js';
import { projectSettings } from '../src/projects.js';
import { estimateTimeline, ReelScriptSchema } from '../src/reel.js';
import { ReelScene } from '../src/reel_scene.js';

const PISTACHO = '1500 millones vendiendo pistachos? asi lo tiene pensado conseguir nacho';

describe('intro illustration: picked from the title', () => {
  it('crops get the tree with their fruit, real estate the house, growth the chart, the rest money', () => {
    expect(pickIllustration([PISTACHO, '1500 millones vendiendo pistachos', '¿Euro pistacho cuánto puede llegar a facturar?'])).toMatchObject({ kind: 'tree', fruit: 'pistachio', currency: '€' });
    expect(pickIllustration([PISTACHO]).why).toContain('pistachos');
    expect(pickIllustration(['Así gana dinero con sus olivos'])).toMatchObject({ kind: 'tree', fruit: 'olive' });
    expect(pickIllustration(['Compró una finca y mira lo que gana'])).toMatchObject({ kind: 'tree', fruit: 'coin' });
    expect(pickIllustration(['Cómo invertir en vivienda tokenizada desde cero'])).toMatchObject({ kind: 'house' });
    expect(pickIllustration(['El gran negocio de las churrerías'])).toMatchObject({ kind: 'chart' });
    expect(pickIllustration(['Así este abogado gana más de 700k desde Andorra'])).toMatchObject({ kind: 'money', number: { value: 700, unit: 'k' } });
    // Nothing to go on: the money fallback (a bag, no number).
    expect(pickIllustration(['Lo que nadie te cuenta'])).toMatchObject({ kind: 'money', number: null });
    // The human's pick wins; English titles get dollar bills.
    expect(pickIllustration([PISTACHO], 'house')).toMatchObject({ kind: 'house', why: ['picked'] });
    expect(pickIllustration(['He made a million'], 'auto', 'en').currency).toBe('$');
  });

  it("reads the title's number as written, for the counter", () => {
    expect(titleNumber('1500 millones vendiendo')).toMatchObject({ value: 1500, unit: 'millones', group: '', decimals: 0 });
    const n = titleNumber('con 80.000 euros')!;
    expect(n).toMatchObject({ value: 80000, group: '.', unit: 'euros' });
    expect(formatNumber(n, 1234)).toBe('1.234');
    expect(formatNumber(titleNumber('1,5 millones')!, 0.75)).toBe('0,8');
    expect(titleNumber('sin números')).toBeNull();
  });
});

describe('intro illustration: timing and drawing', () => {
  it('chops, falls and bursts inside the voice, short or long', () => {
    for (const span of [1.8, 3, 5.2]) {
      const T = illustrationTiming('tree', span);
      expect(T.chops).toHaveLength(3);
      expect(T.chops[0]!).toBeGreaterThan(0.25);
      expect(T.chops[1]!).toBeGreaterThan(T.chops[0]!);
      expect(T.fallStart).toBeGreaterThan(T.chops[2]!);
      expect(T.climax).toBeGreaterThan(T.fallStart);
      expect(T.climax).toBeLessThan(Math.max(span, 1.5) + 0.2);
    }
    for (const k of ['house', 'chart', 'money'] as const) expect(illustrationTiming(k, 3).climax).toBeLessThan(3);
    // The tree lies on the ground, past horizontal but not upside down.
    expect(restingAngle()).toBeGreaterThan(1.3);
    expect(restingAngle()).toBeLessThan(1.9);
  });

  const BRAND = 'ingenio-empresario-anime';
  const code = loadMascotCode(BRAND);
  const script = (lines: Array<Record<string, unknown>>) => ReelScriptSchema.parse({ id: 'intro', titles: ['t'], brand: BRAND, tail: 0.6, lines });
  /** Non-background pixels in a band of the frame. */
  const changed = (a: SKRSContext2D, b: SKRSContext2D, y0: number, y1: number) => {
    const da = a.getImageData(0, y0, 1080, y1 - y0).data;
    const db = b.getImageData(0, y0, 1080, y1 - y0).data;
    let n = 0;
    for (let i = 0; i < da.length; i += 4) if (Math.abs(da[i]! - db[i]!) + Math.abs(da[i + 1]! - db[i + 1]!) + Math.abs(da[i + 2]! - db[i + 2]!) > 30) n++;
    return n;
  };

  it('fills the empty middle of the page, never the caption, for every kind and through the whole intro', () => {
    const s = script([{ text: PISTACHO, pose: 'hook' }]);
    const tl = estimateTimeline(s);
    const plain = createCanvas(1080, 1920).getContext('2d');
    const withArt = createCanvas(1080, 1920).getContext('2d');
    const bare = new ReelScene(s, tl, code, plain);
    for (const kind of ['tree', 'house', 'chart', 'money'] as const) {
      const scene = new ReelScene(s, tl, code, withArt, { illustration: pickIllustration([PISTACHO], kind) });
      const art = scene.art!;
      expect(art).not.toBeNull();
      // The stage sits under the caption and above the mascot's head.
      expect(art.area.stage.y).toBeGreaterThan(380);
      expect(art.area.stage.y + art.area.stage.h).toBeLessThanOrEqual(1250);
      for (const t of [0, art.timing.climax * 0.5, art.timing.climax + 0.4, tl.duration - 0.1]) {
        bare.draw(plain, t);
        scene.draw(withArt, t);
        expect(changed(plain, withArt, 0, art.area.stage.y)).toBe(0);
        expect(changed(plain, withArt, art.area.stage.y, 1250)).toBeGreaterThan(5000);
      }
      // Something moves between frames (the swing, the fall, the burst).
      scene.draw(withArt, art.timing.climax - 0.3);
      const before = createCanvas(1080, 1920).getContext('2d');
      scene.draw(before, art.timing.climax + 0.3);
      expect(changed(before, withArt, art.area.stage.y, 1640)).toBeGreaterThan(2000);
      // It adds its own sounds: a knock per chop, the landing, the burst.
      expect(scene.sfxEvents().length).toBe(kind === 'tree' ? 5 : 1);
    }
  });

  it('steps aside when a card comes up early, and leaves the first scene before a later card', () => {
    const card = { type: 'checklist', label: '// en este clip', items: ['uno', 'dos'] };
    const early = script([{ text: PISTACHO, pose: 'hook', cards: [card] }]);
    const scene = new ReelScene(early, estimateTimeline(early), code, createCanvas(8, 8).getContext('2d'), { illustration: pickIllustration([PISTACHO]) });
    expect(scene.art).toBeNull();
    expect(scene.notes.join(' ')).toMatch(/illustration left out/);
    const later = script([{ text: PISTACHO, pose: 'hook' }, { text: 'Habla de [uno] y [dos].', pose: 'present', cards: [card] }]);
    const tl = estimateTimeline(later);
    const s2 = new ReelScene(later, tl, code, createCanvas(8, 8).getContext('2d'), { illustration: pickIllustration([PISTACHO]) });
    expect(s2.art!.when.until).toBeCloseTo(tl.lines[1]!.start, 2);
    expect(s2.art!.when.fade).toBe(true);
  });
});

describe('intro illustration: in the narrated intro', () => {
  const base: NarratedSpec = {
    kind: 'narrated',
    brand: 'ingenio-empresario-anime',
    language: 'es',
    hook: PISTACHO,
    context: [],
    voice: { engine: 'elevenlabs', voice: 'v', speed: 1.1 },
    transition: 'punchslide',
    transitionS: 0.3,
    gapS: 0.15,
    poses: { hook: 'hook', context: 'present', handover: 'point' },
    palette: null,
  };

  it('is on by default (auto), off with none, per clip over the profile, and part of the cache key', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-art-'));
    const ctx = (narrated: Record<string, unknown> = {}) =>
      ({
        video: { videoId: 'ea083e2ced67' },
        profile: ProfileSchema.parse({ name: 'x', detectors: {}, language: 'es', mascot_intro: { style: 'narrated', narrated } }),
        workDir: dir,
        project: { id: null, name: null, settings: projectSettings(null) },
        officeBrain: path.join(dir, 'none.json'),
      }) as unknown as PipelineContext;
    const clip = { id: 'c02753', start: 0, end: 30, peak: 10, score: 0, title: '¿Euro pistacho cuánto puede llegar a facturar?', banner: '1500 millones vendiendo pistachos', status: 'approved', reasons: [] } as unknown as Clip;
    const on = { enabled: true, text: PISTACHO, contextOff: true };
    if (!loadMascotCode('ingenio-empresario-anime') && !loadMascotCode('ingenio-empresario-v2b')) return;
    expect(clipNarratedIntro(ctx(), clip, on)!.illustration).toMatchObject({ kind: 'tree', fruit: 'pistachio' });
    expect(clipNarratedIntro(ctx({ illustration: 'none' }), clip, on)!.illustration).toBeUndefined();
    expect(clipNarratedIntro(ctx({ illustration: 'none' }), clip, { ...on, illustration: 'chart' })!.illustration).toMatchObject({ kind: 'chart' });
    expect(clipNarratedIntro(ctx(), clip, { ...on, illustration: 'none' })!.illustration).toBeUndefined();
    // The script (what is spoken) doesn't change; the rendered file does.
    const art = { ...base, illustration: pickIllustration([PISTACHO]) };
    expect(narratedScript(art)).toEqual(narratedScript(base));
    expect(narratedKey(art, 'code')).not.toBe(narratedKey(base, 'code'));
  });
});
