import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { OVERLAY_VARIANTS, ProfileSchema } from '../src/config.js';
import { cardGeometry, SPLIT } from '../src/layout.js';
import { compose, iconFor, OVERLAY_SAFE, overlayFrame, overlayZone, planOverlays, renderOverlay, type OverlaySpec } from '../src/overlays.js';
import type { ReframePlan } from '../src/reframe/base.js';
import { renderClip, withOverlays } from '../src/render.js';
import { createCanvas } from '@napi-rs/canvas';
import { exec, findBinary } from '../src/tools.js';

/** A stand-in mascot: a green ball that jumps in "surprised". */
const BLOB = `
const POSES = { idle: 1, surprised: 1.5, point: 2 };
function draw(ctx, t, W, H, P) {
  const y = P.pose === 'surprised' ? -80 * wave(t) : 0;
  ctx.fillStyle = '#5fbf3a';
  ctx.strokeStyle = '#111';
  ctx.lineWidth = 12;
  ctx.beginPath();
  ctx.arc(W / 2, H * 0.62 + y, 220, 0, TAU);
  ctx.fill();
  ctx.stroke();
}`;

const profile = (overlays: Record<string, unknown> = {}) => ProfileSchema.parse({ name: 't', detectors: { audio_energy: { weight: 1 } }, overlays });
const card = cardGeometry(1920, 1080);
const cardPlan: ReframePlan = { kind: 'filter', strategy: 'blur_pad', filtergraph: '[0:v]null[v]', card };
const cropPlan: ReframePlan = { kind: 'crop', strategy: 'face_track', path: { sourceWidth: 1920, sourceHeight: 1080, cropWidth: 608, cropHeight: 1080, keyframes: [[0, 960]] }, transitions: [], blurMax: 0 };
const zone = overlayZone(cardPlan, { banner: 'x', captionMarginV: 560 });
const clip = (id: string, len = 40, peak = 20) => ({ id, start: 100, end: 100 + len, peak: 100 + peak });
const plan = (c: ReturnType<typeof clip> & { overlays?: Record<string, unknown> }, cfg = profile({ enabled: true }).overlays, language: string | null = 'es') =>
  planOverlays({ clip: c, seed: 'vid1', cfg, hook: 'Monta una [lavandería] con 60.000€', language, zone });

describe('overlay planning', () => {
  it('is off by default (today\'s look), and per clip it can be switched on', () => {
    expect(plan(clip('c1'), profile().overlays)).toEqual([]);
    expect(plan({ ...clip('c1'), overlays: { enabled: true } }, profile().overlays).map((s) => s.moment)).toEqual(['intro', 'mid', 'outro']);
  });

  it('intro at 0 with the hook, mid just before the peak, outro in the last 3 s with a CTA', () => {
    const [intro, mid, outro] = plan(clip('c1', 40, 20));
    expect(intro).toMatchObject({ moment: 'intro', at: 0, duration: 3, text: 'Monta una [lavandería] con 60.000€', brand: 'ingenio-empresario-v2b' });
    expect(mid).toMatchObject({ moment: 'mid', at: 19.5 });
    expect(outro).toMatchObject({ moment: 'outro', at: 37, duration: 3 });
    expect(profile().overlays.mid.texts.es).toContain(mid!.text);
    expect(profile().overlays.outro.texts.es).toContain(outro!.text);
    // English clip, English texts.
    expect(profile().overlays.outro.texts.en).toContain(plan(clip('c1'), undefined, 'en')[2]!.text);
  });

  it('a peak at the edges puts the mid one in the centre; short clips drop it, very short ones get nothing', () => {
    expect(plan(clip('c1', 40, 2))[1]).toMatchObject({ moment: 'mid', at: 18.7 });
    expect(plan(clip('c1', 14)).map((s) => s.moment)).toEqual(['intro', 'outro']);
    expect(plan(clip('c1', 3.5))).toEqual([]);
  });

  it('rotates variations across clips, stable for the same clip; per-clip picks and none win', () => {
    const intros = new Set(Array.from({ length: 16 }, (_, i) => plan(clip(`c${i}`))[0]!.variant));
    expect(intros.size).toBeGreaterThanOrEqual(3);
    for (const v of intros) expect(OVERLAY_VARIANTS.intro).toContain(v);
    expect(plan(clip('c7'))[0]!.variant).toBe(plan(clip('c7'))[0]!.variant);
    const own = plan({ ...clip('c7'), overlays: { intro: 'meteoro', mid: 'none', outro: 'senala', ctaText: 'Guárdalo ya', hookText: 'Otro gancho' } });
    expect(own.map((s) => [s.moment, s.variant, s.text])).toEqual([
      ['intro', 'meteoro', 'Otro gancho'],
      ['outro', 'senala', 'Guárdalo ya'],
    ]);
    // A profile can fix one variation and switch a moment off.
    const fixed = plan(clip('c1'), profile({ enabled: true, intro: { variant: 'espiral' }, mid: { enabled: false } }).overlays);
    expect(fixed.map((s) => `${s.moment}:${s.variant}`)).toEqual(['intro:espiral', expect.stringMatching(/^outro:/)]);
    expect(() => profile({ intro: { variant: 'nope' } })).toThrow(/rotate, none or one of/);
  });
});

describe('overlay placement', () => {
  it('lives below the video (card, split) or below the captions (full frame), left of the button rail', () => {
    expect(zone.y).toBeGreaterThanOrEqual(card.y + card.h);
    expect(zone.x + zone.w).toBe(OVERLAY_SAFE.right);
    expect(zone.y + zone.h).toBe(OVERLAY_SAFE.bottom);
    const split = overlayZone({ ...cardPlan, card: SPLIT.video, split: { reason: '', cx: 0.5, image: null } }, { banner: 'Un banner de dos líneas para el corte que se parte', captionMarginV: 560 });
    expect(split.y).toBeGreaterThan(SPLIT.seam);
    const full = overlayZone(cropPlan, { banner: '', captionMarginV: 560 });
    expect(full.y).toBeGreaterThan(1920 - 560);
    expect(full.h).toBeGreaterThanOrEqual(OVERLAY_SAFE.minH);
  });

  it('fits the hook in the bubble: big enough to read, inside the band, stacked or side by side', () => {
    const ctx = createCanvas(8, 8).getContext('2d');
    const hook = 'Así se reparten [10.000€] en [10 proyectos] para no perderlo todo';
    for (const variant of OVERLAY_VARIANTS.intro) {
      for (const z of [zone, overlayZone(cropPlan, { banner: '', captionMarginV: 560 })]) {
        const c = compose(ctx, z, hook, variant, false);
        const b = c.bubble!;
        expect(b.font).toBeGreaterThanOrEqual(40);
        expect(b.lines.length).toBeLessThanOrEqual(4);
        expect(b.box.x).toBeGreaterThanOrEqual(z.x);
        expect(b.box.x + b.box.w).toBeLessThanOrEqual(z.x + z.w + 1);
        expect(b.box.y).toBeGreaterThanOrEqual(z.y);
        expect(b.box.y + b.box.h).toBeLessThanOrEqual(z.y + z.h);
        expect(c.size * 0.62).toBeLessThanOrEqual(360); // the character: a third of the width at most
      }
    }
    expect(iconFor('Sigue para más ideas')).toBe('follow');
    expect(iconFor('Guárdalo para luego')).toBe('save');
    expect(iconFor('¿Sí o no? Coméntalo')).toBe('comment');
  });

  it('draws the mascot at frame 0, the bubble by 0.85 s, and nothing over the video once landed', () => {
    for (const variant of OVERLAY_VARIANTS.intro) {
      const spec: OverlaySpec = { moment: 'intro', variant, text: 'Monta una [lavandería] con 60.000€', at: 0, duration: 3, zone, brand: 'x' };
      const alpha = (canvas: ReturnType<typeof overlayFrame>, x: number, y: number) => canvas.getContext('2d').getImageData(x, y, 1, 1).data[3]!;
      const first = overlayFrame(spec, BLOB, 0).getContext('2d').getImageData(0, 0, 1080, 1920).data;
      let drawn = 0;
      for (let i = 3; i < first.length; i += 4 * 97) if (first[i]! > 0) drawn++;
      expect(drawn, variant).toBeGreaterThan(20);
      const ctx = createCanvas(8, 8).getContext('2d');
      const b = compose(ctx, zone, spec.text, variant, false).bubble!;
      const read = overlayFrame(spec, BLOB, 0.85);
      expect(alpha(read, b.box.x + b.box.w / 2, b.box.y + b.box.h / 2), variant).toBe(255);
      const landed = overlayFrame(spec, BLOB, 1.4).getContext('2d').getImageData(0, card.y, 1080, card.h).data;
      let over = 0;
      for (let i = 3; i < landed.length; i += 4 * 13) if (landed[i]! > 0) over++;
      expect(over, `${variant}: pixels over the video at 1.4 s`).toBe(0);
    }
  });

  it('cuts a 3 s land pose at its neutral stance, then holds talk (else point)', () => {
    // Each pose paints the ball its own pure colour, so the frame tells which pose is drawn.
    const painter = (poses: string) => `
const POSES = ${poses};
function draw(ctx, t, W, H, P) {
  ctx.fillStyle = { land: '#ff0000', talk: '#0000ff', point: '#00ff00' }[P.pose] || '#888888';
  ctx.beginPath();
  ctx.arc(W / 2, H * 0.62, 220, 0, TAU);
  ctx.fill();
}`;
    const spec: OverlaySpec = { moment: 'intro', variant: 'cometa', text: 'Monta una [lavandería]', at: 0, duration: 3, zone, brand: 'x' };
    const landAt = 0.55; // cometa's landing
    const drawn = (code: string, τ: number) => {
      const d = overlayFrame(spec, code, τ).getContext('2d').getImageData(zone.x, zone.y, zone.w, zone.h).data;
      const n = { land: 0, talk: 0, point: 0 };
      for (let i = 0; i < d.length; i += 4 * 7) {
        if (d[i + 3]! < 250) continue;
        if (d[i]! > 230 && d[i + 1]! < 25 && d[i + 2]! < 25) n.land++;
        else if (d[i + 2]! > 230 && d[i]! < 25 && d[i + 1]! < 25) n.talk++;
        else if (d[i + 1]! > 230 && d[i]! < 25 && d[i + 2]! < 25) n.point++;
      }
      return Object.entries(n).sort((a, b) => b[1] - a[1])[0]![0];
    };
    const withTalk = painter('{ idle: 3, point: 2, talk: 3, fly: 1, land: 3 }');
    expect(drawn(withTalk, landAt + 0.6)).toBe('land');
    expect(drawn(withTalk, landAt + 1.5)).toBe('talk');
    expect(drawn(painter('{ idle: 3, point: 2, fly: 1, land: 3 }'), landAt + 1.5)).toBe('point');
  });

  it('mid and outro variations draw their bubble with the configured text', () => {
    for (const moment of ['mid', 'outro'] as const) {
      for (const variant of OVERLAY_VARIANTS[moment]) {
        const spec: OverlaySpec = { moment, variant, text: '¿Sí o no? Coméntalo', at: 10, duration: 2.6, zone, brand: 'x' };
        const b = compose(createCanvas(8, 8).getContext('2d'), zone, spec.text, variant, true).bubble!;
        expect(b.icon).toBe('comment');
        const frame = overlayFrame(spec, BLOB, 1.2).getContext('2d');
        expect(frame.getImageData(b.box.x + b.box.w / 2, b.box.y + b.box.h / 2, 1, 1).data[3], `${moment}/${variant}`).toBe(255);
      }
    }
  });
});

describe('overlay render', () => {
  it('stacks overlays after the captions through movie=, each delayed to its start', () => {
    const g = withOverlays('[0:v]null[vpre];[vpre]subtitles=c1.ass[v]', [
      { file: 'C:\\work\\a\\overlays\\c1-intro-x.mov', at: 0 },
      { file: 'C:\\work\\a\\overlays\\c1-outro-y.mov', at: 37 },
    ]);
    expect(g).toContain("movie='C\\:/work/a/overlays/c1-intro-x.mov',setpts=PTS-STARTPTS+0.000/TB[ovs0]");
    expect(g).toContain('setpts=PTS-STARTPTS+37.000/TB[ovs1];[ovl1][ovs1]overlay=0:0:eof_action=pass,format=yuv420p[v]');
    expect(g.indexOf('subtitles')).toBeLessThan(g.indexOf('movie='));
    expect(withOverlays('[0:v]null[v]', [])).toBe('[0:v]null[v]');
  });

  const ffmpeg = findBinary('ffmpeg');
  it.skipIf(!ffmpeg)('renders an alpha .mov and burns it over the clip at its start time', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper overlay '));
    try {
      const src = path.join(dir, 'src.mp4');
      expect((await exec(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x3060C0:s=640x360:r=25:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src])).code).toBe(0);
      const spec: OverlaySpec = { moment: 'mid', variant: 'asomo', text: '¿Sí o no?', at: 1, duration: 2.5, zone, brand: 'x' };
      const mov = path.join(dir, 'ov.mov');
      await renderOverlay(ffmpeg!, spec, BLOB, mov, { fps: 10 });
      const out = path.join(dir, 'out.mp4');
      const plain: ReframePlan = { kind: 'filter', strategy: 'blur_pad', filtergraph: '[0:v]fps=30,scale=1080:1920,setsar=1,format=yuv420p[v]', card };
      await renderClip(ffmpeg!, src, { id: 'c1', start: 0, end: 2.8 }, plain, out, undefined, undefined, { overlays: [{ file: mov, at: 1 }] });
      const b = compose(createCanvas(8, 8).getContext('2d'), zone, spec.text, 'asomo', true).bubble!;
      const pixel = async (t: number) => {
        const raw = path.join(dir, `f${t}.rgb`);
        expect((await exec(ffmpeg!, ['-v', 'error', '-y', '-ss', String(t), '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', raw])).code).toBe(0);
        const px = fs.readFileSync(raw);
        const x = Math.round(b.box.x + b.box.w / 2);
        const y = Math.round(b.box.y + 8);
        return [...px.subarray((y * 1080 + x) * 3, (y * 1080 + x) * 3 + 3)];
      };
      const before = await pixel(0.5);
      expect(before[2]!).toBeGreaterThan(before[0]! + 60); // the blue video: overlay not started
      const during = await pixel(2.2);
      expect(Math.min(...during)).toBeGreaterThan(200); // the white bubble
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 60_000);
});
