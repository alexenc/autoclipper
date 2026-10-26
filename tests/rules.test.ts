import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { createProject, DEFAULT_PROJECT_SETTINGS, loadProjects, projectSettings, updateProjectSettings } from '../src/projects.js';
import { applyUploadRules } from '../src/publish/rules.js';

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
