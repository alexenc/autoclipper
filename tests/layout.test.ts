import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildAss } from '../src/captions.js';
import { ProfileSchema } from '../src/config.js';
import { bannerParts, cardEvents, cardGeometry, cardGraph, textWidth } from '../src/layout.js';
import { bannerFor, createProject, projectSettings, updateProjectSettings, loadProjects } from '../src/projects.js';
import { renderClip } from '../src/render.js';
import { exec, findBinary } from '../src/tools.js';
import type { Word } from '../src/transcript.js';

const text = { banner: 'Así es una operación de cirugía estética de 15.000 dólares desde dentro', brandName: 'Eric Ponce', brandIcon: 'youtube' as const, highlight: '#FFD400' };

describe('card layout', () => {
  it('puts a 16:9 video full width, above centre, leaving room for banner and brand', () => {
    const g = cardGeometry(1920, 1080);
    expect(g).toEqual({ x: 0, y: 586, w: 1080, h: 608 });
    expect(cardGraph(1920, 1080, 30)).toContain('scale=1080:608');
    expect(cardGraph(1920, 1080, 30)).toContain('pad=1080:1920:0:586:black');
  });

  it('highlights [brackets], else the first amount', () => {
    expect(bannerParts(text.banner)).toEqual([
      { text: 'Así es una operación de cirugía estética de ', hi: false },
      { text: '15.000 dólares', hi: true },
      { text: ' desde dentro', hi: false },
    ]);
    expect(bannerParts('Lo que [nadie te cuenta] de invertir')).toEqual([
      { text: 'Lo que ', hi: false },
      { text: 'nadie te cuenta', hi: true },
      { text: ' de invertir', hi: false },
    ]);
    expect(bannerParts('Sin números aquí').find((p) => p.hi)?.text).toBe('números'); // always something highlighted
    expect(bannerParts('Rentabilidad del 15% en México')[1]).toEqual({ text: '15%', hi: true });
  });

  it('draws the banner above the video and the YouTube icon + name centred below it', () => {
    const g = cardGeometry(1920, 1080);
    const ev = cardEvents(text, g, 30);
    expect(ev[0]).toContain(`\\pos(540,${g.y - 44})`);
    expect(ev[0]).toContain('{\\c&H0000D4FF&}15.000 dólares{\\c&H00FFFFFF&}');
    expect(ev.some((e) => e.includes('\\c&H0000FF&') && e.includes('\\p1'))).toBe(true); // red logo
    const name = ev.find((e) => e.endsWith('Eric Ponce'))!;
    const x = Number(/\\pos\((\d+),/.exec(name)![1]);
    const iconLeft = Number(/\\pos\((\d+),/.exec(ev[1]!)![1]);
    expect(Math.abs(iconLeft + (x - iconLeft + textWidth('Eric Ponce', 70)) / 2 - 540)).toBeLessThan(3); // centred
    expect(ev[1]).toContain('\\fscx130\\fscy130'); // logo 30% bigger
    expect(cardEvents({ ...text, brandName: '', banner: '' }, g, 30)).toEqual([]);
  });

  it('captions in the card: plain white, outlined, on the bottom edge of the video; wraps the banner', () => {
    const words: Word[] = 'esto es una prueba de subtítulos'.split(' ').map((w, i) => ({ w, start: i * 0.4, end: i * 0.4 + 0.3, p: 1 }));
    const cfg = ProfileSchema.parse({ name: 't', detectors: { audio_energy: { weight: 1 } } }).captions;
    const g = cardGeometry(1920, 1080);
    const { ass } = buildAss({ words, clipStart: 0, clipEnd: 3, freq: new Map(), totalWords: 6, keywords: ['prueba'], card: { box: g, text } }, { ...cfg, highlight_ratio: 1 });
    expect(ass).toContain('WrapStyle: 0');
    expect(ass).toContain(`Style: Default,Arial,54,&H00FFFFFF&,&H00FFFFFF&,&H00000000&,&H80000000&,-1,0,0,0,100,100,0,0,1,4,0,2,70,70,${1920 - (g.y + g.h) + 36},1`);
    expect(ass).not.toContain('\\c&H0000E6FF&'); // no yellow caption words
    expect(ass).toContain('Style: Banner');
    // Captions off: only the banner and brand.
    const overlay = buildAss({ words: [], clipStart: 0, clipEnd: 3, freq: new Map(), totalWords: 0, keywords: [], card: { box: g, text } }, cfg).ass;
    expect(overlay.split('\n').filter((l) => l.startsWith('Dialogue:'))).toHaveLength(4);
  });

  it('headline (full-frame layouts): a boxed line on top for the whole clip, [brackets] highlighted', () => {
    const cfg = ProfileSchema.parse({ name: 't', detectors: { audio_energy: { weight: 1 } } }).captions;
    const base = { words: [], clipStart: 100, clipEnd: 120, freq: new Map(), totalWords: 0, keywords: [] };
    expect(buildAss(base, cfg).ass).not.toContain('Headline');
    const { ass } = buildAss({ ...base, headline: { text: '+1.000 españoles a [Andorra] {x}' } }, cfg);
    expect(ass).toMatch(new RegExp(`^Style: Headline,${cfg.font},76,.*,3,18,0,8,90,90,250,1$`, 'm')); // opaque box, top centre
    const ev = ass.split('\n').filter((l) => l.startsWith('Dialogue:'));
    expect(ev).toEqual(['Dialogue: 1,0:00:00.00,0:00:20.00,Headline,,0,0,0,,{\\q0}+1.000 españoles a {\\c&H0000E6FF&}Andorra{\\c&H00FFFFFF&} x']);
    // A shorter one (seconds) fades out; it never outlasts the clip.
    expect(buildAss({ ...base, headline: { text: 'Hola', seconds: 3.5 } }, cfg).ass).toContain('0:00:00.00,0:00:03.50,Headline,,0,0,0,,{\\q0\\fad(0,300)}Hola');
    expect(buildAss({ ...base, clipEnd: 102, headline: { text: 'Hola', seconds: 3.5 } }, cfg).ass).toContain('0:00:00.00,0:00:02.00,Headline,,0,0,0,,{\\q0}Hola');
  });

  it('banner text and brand are project settings; a clip can override the banner', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-card-')), 'projects.json');
    const p = createProject('Cirugía', file);
    expect(projectSettings(p)).toMatchObject({ brandName: '', brandIcon: 'youtube', bannerText: '{title}', bannerColor: '#FFD400' });
    const s = updateProjectSettings(p.id, { brandName: ' Eric Ponce ', bannerText: '{brand}: {title}', bannerColor: '#ff0000' }, file);
    expect(s).toMatchObject({ brandName: 'Eric Ponce', bannerText: '{brand}: {title}', bannerColor: '#FF0000' });
    expect(bannerFor(s, { title: 'Dentro del quirófano' }, 'Cirugía')).toBe('Eric Ponce: Dentro del quirófano');
    expect(bannerFor(s, { title: 'x', banner: 'Mi [hook]' }, null)).toBe('Mi [hook]');
    expect(() => updateProjectSettings(p.id, { bannerText: '{variant}' }, file)).toThrow(/unknown placeholder/);
    expect(() => updateProjectSettings(p.id, { brandIcon: 'tiktok' }, file)).toThrow(/youtube/);
    expect(projectSettings(loadProjects(file)[0]).brandName).toBe('Eric Ponce');
  });
});

const ffmpeg = findBinary('ffmpeg');

describe.skipIf(!ffmpeg)('card render', () => {
  it('renders black bars, the full frame in the box, the banner above and the brand below', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-cardrender-'));
    const src = path.join(dir, 'src.mp4');
    expect((await exec(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0x3060C0:s=640x360:r=25:d=3', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src])).code).toBe(0);
    const g = cardGeometry(640, 360);
    const assFile = path.join(dir, 'c.ass');
    const cfg = ProfileSchema.parse({ name: 't', detectors: { audio_energy: { weight: 1 } } }).captions;
    fs.writeFileSync(assFile, buildAss({ words: [], clipStart: 0, clipEnd: 3, freq: new Map(), totalWords: 0, keywords: [], card: { box: g, text } }, cfg).ass);
    const out = path.join(dir, 'out.mp4');
    await renderClip(ffmpeg!, src, { id: 'c1', start: 0, end: 2 }, { kind: 'filter', strategy: 'blur_pad', filtergraph: cardGraph(640, 360, 30), card: g }, out, undefined, assFile);
    const raw = path.join(dir, 'f.gray');
    expect((await exec(ffmpeg!, ['-v', 'error', '-y', '-ss', '1', '-i', out, '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'gray', raw])).code).toBe(0);
    const px = fs.readFileSync(raw);
    const at = (x: number, y: number) => px[y * 1080 + x]!;
    const rowMax = (y0: number, y1: number) => {
      let m = 0;
      for (let y = y0; y < y1; y++) for (let x = 0; x < 1080; x++) m = Math.max(m, at(x, y));
      return m;
    };
    expect(at(540, g.y + g.h / 2)).toBeGreaterThan(60); // the blue video
    expect(at(10, 40)).toBeLessThan(20); // black bar
    expect(rowMax(g.y - 200, g.y - 30)).toBeGreaterThan(200); // white banner text above the video
    expect(rowMax(g.y + g.h + 40, g.y + g.h + 120)).toBeGreaterThan(200); // brand below
    expect(rowMax(1850, 1920)).toBeLessThan(20); // nothing at the very bottom
    fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);
});

describe('automatic banner highlight', () => {
  const hi = (t: string) => bannerParts(t).find((p) => p.hi)?.text;
  it('picks amounts, then CAPITALS, names, topic words, strong words, else the longest word', () => {
    expect(hi('Así es una operación de cirugía estética de 15.000 dólares desde dentro')).toBe('15.000 dólares');
    expect(hi('He sustituido 3 trabajos de mi empresa por IA')).toBe('3 trabajos');
    expect(hi('La Mujer que Salvó de la RUINA a José Elías (PARTE 2)')).toBe('RUINA'); // "PARTE 2" is no amount
    expect(hi('Le pregunto a Marc Urgell cómo factura su empresa')).toBe('Marc Urgell');
    expect(hi('Por qué invertir en Paraguay es más rentable que en España')).toBe('Paraguay');
    expect(hi('Cuánto tarda el banco en darte la hipoteca')).toBe('banco');
    expect(hi('Lo que nadie te cuenta de comprar un piso')).toBe('nadie');
    expect(hi('Así Funciona un Concesionario de Coches de Lujo')).toBe('Concesionario'); // Title Case: no "name" rule
    expect(hi('Mira esto')).toBe('Mira');
  });
});
