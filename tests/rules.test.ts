import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProject, DEFAULT_PROJECT_SETTINGS, loadProjects, projectSettings, updateProjectSettings } from '../src/projects.js';
import { applyUploadRules, clipVariant, exportBaseName } from '../src/publish/rules.js';

const input = { title: 'Me volví casi un bitcoin maximalista', description: 'Clip del podcast', tags: ['#bitcoin', 'cripto'], project: 'Reental', video: 'podcast-2', date: '2026-10-26T10:00:00Z' };

describe('applyUploadRules', () => {
  it('passes the dialog text through with the default rules', () => {
    const t = applyUploadRules(DEFAULT_PROJECT_SETTINGS, input);
    expect(t.youtube).toMatchObject({ title: input.title, description: 'Clip del podcast\n\n#bitcoin #cripto\n\n#Shorts', tags: ['bitcoin', 'cripto'], titleCut: false });
    expect(t.tiktok.caption).toBe('Me volví casi un bitcoin maximalista #bitcoin #cripto');
  });

  it("fills an org's templates, merges project hashtags first and dedupes", () => {
    const rules = {
      ...DEFAULT_PROJECT_SETTINGS,
      hashtags: ['reental', 'bitcoin'],
      youtubeTitle: '{title} | {project}',
      youtubeDescription: '{description}\n\nAviso: esto no es asesoramiento financiero.\nMás en reental.co ({date})\n\n{hashtags} #Shorts',
      tiktokCaption: '{title} 👉 {project}\n{hashtags}',
    };
    const t = applyUploadRules(rules, input);
    expect(t.hashtags).toEqual(['reental', 'bitcoin', 'cripto']);
    expect(t.youtube.title).toBe('Me volví casi un bitcoin maximalista | Reental');
    expect(t.youtube.description).toBe('Clip del podcast\n\nAviso: esto no es asesoramiento financiero.\nMás en reental.co (2026-10-26)\n\n#reental #bitcoin #cripto #Shorts');
    expect(t.tiktok.caption).toBe('Me volví casi un bitcoin maximalista 👉 Reental\n#reental #bitcoin #cripto');
  });

  it('cuts long YouTube titles to 100 chars and says so; empty description lines collapse', () => {
    const t = applyUploadRules({ ...DEFAULT_PROJECT_SETTINGS, youtubeTitle: '{title} — {title} — {title}' }, { ...input, description: '' });
    expect(t.youtube.title.length).toBeLessThanOrEqual(100);
    expect(t.youtube.titleCut).toBe(true);
    expect(t.youtube.description).toBe('#bitcoin #cripto\n\n#Shorts');
  });
});

describe('project settings', () => {
  it('validates and stores rules per project', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-rules-')), 'projects.json');
    const p = createProject('Reental', file);
    expect(projectSettings(p)).toEqual(DEFAULT_PROJECT_SETTINGS);
    const s = updateProjectSettings(p.id, { hashtags: '#reental, inversion  #reental', youtubeTitle: '{title} | {project}', musicLevelDb: 3.04 }, file);
    expect(s).toMatchObject({ hashtags: ['reental', 'inversion'], youtubeTitle: '{title} | {project}', musicLevelDb: 3, tiktokCaption: DEFAULT_PROJECT_SETTINGS.tiktokCaption });
    expect(projectSettings(loadProjects(file)[0])).toEqual(s);
    expect(() => updateProjectSettings(p.id, { youtubeTitle: '{titel}' }, file)).toThrow(/unknown placeholder \{titel\}/);
    expect(() => updateProjectSettings(p.id, { musicLevelDb: 20 }, file)).toThrow(/between -12 and 12/);
    expect(() => updateProjectSettings('nope', {}, file)).toThrow(/unknown project/);
  });
});

describe('title variations', () => {
  const rules = {
    ...DEFAULT_PROJECT_SETTINGS,
    hashtags: ['reental'],
    mentions: ['reental.co'],
    titleVariants: ['Invierte con poco capital', 'Menciona a {mentions} si quieres invertir', 'Ladrillo desde 100 € {hashtags}'],
  };

  it('rotates through the variations by clip number and fills their placeholders', () => {
    expect([1, 2, 3, 4].map((n) => clipVariant(rules, n, 'Clip', 'Reental'))).toEqual([
      'Invierte con poco capital',
      'Menciona a @reental.co si quieres invertir',
      'Ladrillo desde 100 € #reental',
      'Invierte con poco capital',
    ]);
    expect(clipVariant(DEFAULT_PROJECT_SETTINGS, 5, 'Su propio título', null)).toBe('Su propio título');
  });

  it('names exports "{n}- {variant}" by default and follows a custom template', () => {
    const base = { title: 'Clip', project: 'Reental', video: 'v', date: '2026-10-27T00:00:00Z' };
    expect(exportBaseName(rules, { ...base, n: 2 })).toBe('2- Menciona a @reental.co si quieres invertir');
    expect(exportBaseName(DEFAULT_PROJECT_SETTINGS, { ...base, n: 7 })).toBe('7- Clip');
    expect(exportBaseName({ ...rules, exportName: '{project} {n} - {variant} {mentions}' }, { ...base, n: 1 })).toBe('Reental 1 - Invierte con poco capital @reental.co');
  });

  it('uploads use the same variation and the fixed mentions', () => {
    const t = applyUploadRules({ ...rules, youtubeTitle: '{variant}', tiktokCaption: '{variant} {mentions} {hashtags}' }, { ...input, n: 3 });
    expect(t.youtube.title).toBe('Ladrillo desde 100 € #reental');
    expect(t.tiktok.caption).toBe('Ladrillo desde 100 € #reental @reental.co #reental #bitcoin #cripto');
  });

  it('validates variations, mentions and the export name', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-rules-')), 'projects.json');
    const p = createProject('Org', file);
    const s = updateProjectSettings(p.id, { mentions: '@reental.co, @@reentaltv', titleConcept: ' Invertir con poco ', titleVariants: 'Uno\n\n  Dos  \nUno\nMenciona a {mentions}', exportName: '{n}. {variant}' }, file);
    expect(s).toMatchObject({ mentions: ['reental.co', 'reentaltv'], titleConcept: 'Invertir con poco', titleVariants: ['Uno', 'Dos', 'Menciona a {mentions}'], exportName: '{n}. {variant}' });
    expect(() => updateProjectSettings(p.id, { mentions: '@bad handle!' }, file)).toThrow(/not a valid handle/);
    expect(() => updateProjectSettings(p.id, { titleVariants: 'Hola {variant}' }, file)).toThrow(/unknown placeholder \{variant\}/);
    expect(() => updateProjectSettings(p.id, { exportName: '  ' }, file)).toThrow(/must not be empty/);
  });
});
