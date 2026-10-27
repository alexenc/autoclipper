import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProfileSchema } from '../src/config.js';
import { topicHits } from '../src/detectors/transcript.js';
import { applyInterests, DEFAULT_INTERESTS, normalizeInterests, type TopicConfig } from '../src/interests.js';
import { createProject, projectSettings, updateProjectSettings, loadProjects } from '../src/projects.js';
import type { Word } from '../src/transcript.js';

const profile = ProfileSchema.parse({
  name: 'p',
  detectors: { audio_energy: { weight: 0.35 }, transcript: { weight: 0.65, keywords: ['importante', 'secreto'] }, scene_cuts: { weight: 0.1 } },
});
const words = (text: string): Word[] => text.split(' ').map((w, i) => ({ w, start: i, end: i + 0.5, p: 1 }));

describe('applyInterests', () => {
  it('leaves the profile untouched with the default interests (nothing gets re-analysed)', () => {
    expect(applyInterests(profile, undefined)).toBe(profile);
    expect(applyInterests(profile, DEFAULT_INTERESTS)).toBe(profile);
  });

  it('turns weights into detector settings: expressiveness scales audio, topics carry their words', () => {
    const p = applyInterests(profile, [
      { topic: 'expressiveness', weight: 10 },
      { topic: 'hooks', weight: 0 },
      { topic: 'places', weight: 9, keywords: ['tulum'] },
      { topic: 'cripto', weight: 5, keywords: ['bitcoin', 'ethereum'] },
    ]);
    expect(p.detectors.audio_energy!.weight).toBeCloseTo(0.7);
    const t = p.detectors.transcript as { topics: TopicConfig[]; rate_weight: number; weight: number };
    expect(t.weight).toBe(0.65);
    expect(t.rate_weight).toBe(2);
    expect(t.topics.map((x) => [x.name, x.weight])).toEqual([['places', 1.8], ['cripto', 1]]); // hooks off, zero-weight built-ins dropped
    const places = t.topics[0]!;
    expect(places.exact).toBe(true);
    expect(places.keywords).toEqual(expect.arrayContaining(['paraguay', 'valencia', 'estados unidos', 'tulum']));
  });

  it('keeps built-ins in order and appends custom topics', () => {
    expect(normalizeInterests([{ topic: 'cripto', weight: 3 }, { topic: 'places', weight: 9 }]).map((i) => i.topic)).toEqual([
      'expressiveness', 'hooks', 'stories', 'facts', 'economy', 'places', 'cripto',
    ]);
  });
});

describe('topicHits', () => {
  it('matches place names exactly (no "médico" for "México"), multi-word places too', () => {
    const t = words('vivo en México y mi médico está en Estados Unidos pero no en Paraguay.');
    const hits = topicHits(t, { keywords: ['méxico', 'estados unidos', 'paraguay'], exact: true }).map((h) => h.keyword);
    expect(hits).toEqual(['méxico', 'estados unidos', 'paraguay']);
  });

  it('counts numbers and percentages for the facts topic', () => {
    const t = words('un 15% de interés en 2024 son 3.000 euros');
    expect(topicHits(t, { keywords: ['interés'], numbers: true }).map((h) => h.keyword).sort()).toEqual(['15%', '2024', '3.000', 'interés'].sort());
  });
});

describe('project interests', () => {
  it('are stored per project and validated', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-interests-')), 'projects.json');
    const p = createProject('Reental', file);
    expect(projectSettings(p).interests).toEqual(normalizeInterests(DEFAULT_INTERESTS));
    updateProjectSettings(p.id, { interests: [{ topic: 'Places', weight: 9.2, keywords: 'Paraguay, Valencia,  ' }, { topic: 'economy', weight: 8 }] }, file);
    const s = projectSettings(loadProjects(file)[0]);
    expect(s.interests.find((i) => i.topic === 'places')).toEqual({ topic: 'places', weight: 9, keywords: ['paraguay', 'valencia'] });
    expect(s.interests.find((i) => i.topic === 'hooks')).toEqual({ topic: 'hooks', weight: 5 }); // untouched built-ins keep defaults
    expect(() => updateProjectSettings(p.id, { interests: [{ topic: 'places', weight: 11 }] }, file)).toThrow(/between 0 and 10/);
    expect(() => updateProjectSettings(p.id, { interests: [{ topic: 'a/b', weight: 1 }] }, file)).toThrow(/not a valid topic/);
    expect(() => updateProjectSettings(p.id, { interests: [{ topic: 'x', weight: 1 }, { topic: 'x', weight: 2 }] }, file)).toThrow(/twice/);
  });
});

describe('interest presets', () => {
  it('migrate older single interests into Default + Custom (Custom stays active)', () => {
    const custom = [{ topic: 'places', weight: 9 }];
    const s = projectSettings({ id: 'r', name: 'R', createdAt: '', settings: { interests: custom } });
    expect(s.presets.map((p) => [p.id, p.name])).toEqual([['default', 'Default'], ['custom', 'Custom']]);
    expect(s.activePreset).toBe('custom');
    expect(s.interests.find((i) => i.topic === 'places')!.weight).toBe(9);
    expect(projectSettings(null).presets.map((p) => p.id)).toEqual(['default']);
  });

  it('are saved as a list with one active preset; `interests` edits the active one', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-presets-')), 'projects.json');
    const p = createProject('Org', file);
    const saved = updateProjectSettings(p.id, {
      presets: [{ id: 'default', name: 'Default', interests: DEFAULT_INTERESTS }, { name: 'Places + economy', interests: [{ topic: 'places', weight: 9 }, { topic: 'economy', weight: 8 }] }],
      activePreset: 'places-economy',
    }, file);
    expect(saved.presets.map((x) => x.id)).toEqual(['default', 'places-economy']);
    expect(saved.interests.find((i) => i.topic === 'economy')!.weight).toBe(8);
    const edited = updateProjectSettings(p.id, { interests: [{ topic: 'stories', weight: 7 }] }, file);
    expect(edited.presets[1]!.interests.find((i) => i.topic === 'stories')!.weight).toBe(7);
    expect(edited.presets[0]!.interests).toEqual(DEFAULT_INTERESTS); // others untouched
    expect(() => updateProjectSettings(p.id, { activePreset: 'ghost' }, file)).toThrow(/unknown preset/);
    expect(() => updateProjectSettings(p.id, { presets: [] }, file)).toThrow(/1-12 presets/);
    expect(() => updateProjectSettings(p.id, { presets: [{ name: 'A' }, { name: 'a' }] }, file)).toThrow(/different/);
  });
});
