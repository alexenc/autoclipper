import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { normalizeYoutubeUrl } from '../src/download.js';
import { createProject, loadProjects, projectSlug, updateSidecar } from '../src/projects.js';

describe('projects', () => {
  it('creates projects with unique slugs and refuses duplicate names', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-proj-')), 'projects.json');
    expect(loadProjects(file)).toEqual([]);
    expect(createProject('Reental', file)).toMatchObject({ id: 'reental', name: 'Reental' });
    expect(createProject('Inversión Racional', file).id).toBe('inversion-racional');
    expect(() => createProject('reental', file)).toThrow(/already exists/);
    expect(() => createProject('  ', file)).toThrow(/1-60/);
    expect(loadProjects(file).map((p) => p.id)).toEqual(['reental', 'inversion-racional']);
    expect(projectSlug('¡!')).toBe('project');
  });

  it('edits a sidecar in place, keeping comments and other keys', () => {
    const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-side-')), 'v.yaml');
    fs.writeFileSync(file, 'profile: podcast\n# keep me\nwork_id: abcdefabcdef\n');
    updateSidecar(file, { project: 'reental' });
    let text = fs.readFileSync(file, 'utf8');
    expect(text).toContain('# keep me');
    expect(text).toContain('work_id: abcdefabcdef');
    expect(text).toContain('project: reental');
    updateSidecar(file, { project: null });
    text = fs.readFileSync(file, 'utf8');
    expect(text).not.toContain('project:');
    const fresh = path.join(path.dirname(file), 'new.yaml');
    updateSidecar(fresh, { profile: 'podcast', project: 'x' });
    expect(fs.readFileSync(fresh, 'utf8')).toBe('profile: podcast\nproject: x\n');
  });
});

describe('normalizeYoutubeUrl', () => {
  it('accepts video links and returns the canonical watch URL', () => {
    const want = 'https://www.youtube.com/watch?v=n9dVlkDB9xo';
    expect(normalizeYoutubeUrl('https://www.youtube.com/watch?v=n9dVlkDB9xo&t=120s')).toBe(want);
    expect(normalizeYoutubeUrl('https://youtu.be/n9dVlkDB9xo?si=abc')).toBe(want);
    expect(normalizeYoutubeUrl('https://m.youtube.com/watch?v=n9dVlkDB9xo')).toBe(want);
    expect(normalizeYoutubeUrl('https://www.youtube.com/shorts/n9dVlkDB9xo')).toBe(want);
    expect(normalizeYoutubeUrl('  https://www.youtube.com/live/n9dVlkDB9xo  ')).toBe(want);
  });

  it('rejects other sites, channels, playlists-only and junk', () => {
    for (const bad of [
      'https://vimeo.com/123456',
      'https://www.youtube.com/@somechannel',
      'https://www.youtube.com/playlist?list=PL123',
      'https://evil.example/watch?v=n9dVlkDB9xo',
      'file:///C:/x.mp4',
      'not a url',
      'https://www.youtube.com/watch?v=bad id!',
    ]) {
      expect(normalizeYoutubeUrl(bad)).toBeNull();
    }
  });
});
