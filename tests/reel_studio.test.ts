import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseReelScript } from '../src/reel.js';
import { brandReelStyle, draftLines, draftReelScript, listReelBrands, listReels, newReelId, previewFrame, readReelScript, saveReelScript, voiceStatus } from '../src/reel_studio.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-studio-'));

describe('reel studio', () => {
  it('splits a transcript into lines: sentences, long ones cut at a comma, short ones merged', () => {
    const long = 'Primero montas el local en una calle con mucho paso, compras las máquinas industriales que necesitas y luego esperas a que lleguen los clientes del barrio cada día de la semana sin parar nunca.';
    const lines = draftLines(`Con 60.000 euros te montas una lavandería. Sí. ${long}`);
    expect(lines[0]).toBe('Con 60.000 euros te montas una lavandería. Sí.');
    expect(lines[1]).toBe('Primero montas el local en una calle con mucho paso,');
    expect(lines.length).toBe(4);
    for (const l of lines.slice(1)) expect(l.split(' ').length).toBeGreaterThanOrEqual(4);
    for (const l of lines) expect(l.split(' ').length).toBeLessThanOrEqual(22);
  });

  it('drafts a script from a hook and a transcript, with poses that fit and a comment CTA', () => {
    const poses = ['idle', 'talk', 'point', 'thinking', 'surprised', 'cta', 'hook'];
    const s = draftReelScript({ id: 'x', project: 'eric-ponce', language: 'es', title: 'Las cuentas', hook: 'Las cuentas de una [lavandería]', transcript: '¿Cuánto cuesta montarla hoy? Unos 60.000 euros de inversión.' }, poses);
    expect(s.lines.map((l) => l.pose)).toEqual(['surprised', 'thinking', 'point', 'cta']);
    expect(s.lines[0]!.text).toBe('Las cuentas de una [lavandería]');
    expect(s.lines[3]).toMatchObject({ flash: true, cards: [{ type: 'comment', items: ['SÍ', 'NO'] }] });
    expect(s).toMatchObject({ project: 'eric-ponce', titles: ['Las cuentas'], tts: null, brand: 'ingenio-empresario-anime' });
    // From scratch: the topic, then the CTA (English here).
    const e = draftReelScript({ id: 'y', project: null, language: 'en', topic: 'Laundromat maths' });
    expect(e.lines.map((l) => l.text)).toEqual(['Laundromat maths', 'Would you do it? Tell me in the [comments].']);
  });

  it('saves a short YAML that reads back the same, keeps the header comments, refuses taken ids', () => {
    const dir = tmp();
    const s = draftReelScript({ id: 'mi-reel', project: null, topic: 'Tema [uno]' });
    saveReelScript(dir, s, { create: true });
    const yaml = fs.readFileSync(path.join(dir, 'mi-reel.yaml'), 'utf8');
    expect(yaml).not.toContain("label: ''"); // defaults left out
    expect(yaml.startsWith('# Explainer reel script')).toBe(true);
    expect(readReelScript(dir, 'mi-reel')).toEqual(s);
    expect(() => saveReelScript(dir, s, { create: true })).toThrow(/already exists/);
    fs.writeFileSync(path.join(dir, 'mi-reel.yaml'), `# my notes\n${yaml.split('\n').slice(1).join('\n')}`);
    const edited = { ...s, tts: { engine: 'elevenlabs' as const, voice: 'abc', speed: 1.1 }, style: { ...s.style, accent: '#FF0000' } };
    saveReelScript(dir, edited);
    const again = fs.readFileSync(path.join(dir, 'mi-reel.yaml'), 'utf8');
    expect(again.startsWith('# my notes\n')).toBe(true);
    expect(readReelScript(dir, 'mi-reel')).toEqual(parseReelScript(again));
    expect(readReelScript(dir, 'mi-reel').style.accent).toBe('#FF0000');
    expect(() => saveReelScript(dir, { ...s, id: 'nope' })).toThrow(/no reel/);
    expect(() => saveReelScript(dir, { ...s, lines: [] })).toThrow(/lines/);
    expect(newReelId(dir, 'Mi Reel')).toBe('mi-reel-2');
    expect(newReelId(dir, '¿Cuánto cuesta una lavandería?')).toBe('cuanto-cuesta-una-lavanderia');
    const rows = listReels(dir, path.join(dir, 'work'), path.join(dir, 'exports'));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: 'mi-reel', voice: 'tts', render: null, exported: null });
    expect(voiceStatus(readReelScript(dir, 'mi-reel'), path.join(dir, 'work'))).toMatchObject({ engine: 'elevenlabs', lines: [false, false], missing: 2 });
  });

  it('lists brands with a mascot, their poses and their palette', () => {
    const brands = listReelBrands();
    expect(brands.map((b) => b.id)).toContain('ingenio-empresario-anime');
    expect(brands.find((b) => b.id === 'ingenio-empresario-anime')!.poses).toContain('fistpump');
    expect(brandReelStyle('ingenio-empresario-anime')).toEqual({ ink: '#161616', accent: '#F7A21B', card: '#FFFFFF', panel: '#2C3846' });
    expect(brandReelStyle('no-such-brand')).toBeNull();
  });

  it('draws a half-size still of any moment, with estimated timing while the voice is missing', async () => {
    const s = { ...draftReelScript({ id: 'z', project: null, topic: 'Una [lavandería]' }), tts: { engine: 'elevenlabs' as const, voice: 'abc', speed: 1 } };
    const f = await previewFrame(s, tmp(), 999);
    expect(f.jpeg.subarray(0, 2).toString('hex')).toBe('ffd8');
    expect(f.timeline.source).toBe('estimate');
    expect(f.t).toBeLessThan(f.timeline.duration);
    expect(f.notes.join(' ')).toMatch(/voice not generated for 2 lines/);
  });
});
