import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { ROOT } from './paths.js';

/** A group of videos (e.g. one client or one show) shown together in the review UI. */
export interface Project {
  id: string;
  name: string;
  createdAt: string;
  settings?: Partial<ProjectSettings>;
}

/**
 * Per-project rules. Upload templates take {title}, {description}, {hashtags}, {project},
 * {video} and {date}; the server always applies them, so an org's required format can't be skipped.
 */
export interface ProjectSettings {
  /** Hashtags added to every upload (without #). */
  hashtags: string[];
  /** Accounts mentioned on every upload (without @), for {mentions}. */
  mentions: string[];
  /** The one idea every title expresses (a note for whoever writes the variations). */
  titleConcept: string;
  /** Wordings of that idea; clips take them in turn as {variant}. Empty: {variant} is the clip title. */
  titleVariants: string[];
  /** Exported file name; {n} is the clip's number in the project's export folder. */
  exportName: string;
  youtubeTitle: string;
  youtubeDescription: string;
  tiktokCaption: string;
  /** Music bed level for this project's clips, in dB on top of the profile (each clip can add its own). */
  musicLevelDb: number;
}

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  hashtags: [],
  mentions: [],
  titleConcept: '',
  titleVariants: [],
  exportName: '{n}- {variant}',
  youtubeTitle: '{title}',
  youtubeDescription: '{description}\n\n{hashtags}',
  tiktokCaption: '{title} {hashtags}',
  musicLevelDb: 0,
};

export const MUSIC_LEVEL_RANGE_DB = 12;

export function projectSettings(p: Project | null | undefined): ProjectSettings {
  return { ...DEFAULT_PROJECT_SETTINGS, ...(p?.settings ?? {}) };
}

const PLACEHOLDERS = ['title', 'variant', 'n', 'description', 'hashtags', 'mentions', 'project', 'video', 'date'];

/** Placeholders a title variation may use itself (e.g. "Menciona a {mentions}…"). */
const VARIANT_PLACEHOLDERS = ['mentions', 'hashtags', 'project'];

function checkPlaceholders(key: string, v: string, allowed: string[]): void {
  const unknown = [...v.matchAll(/\{(\w+)\}/g)].map((m) => m[1]!).filter((n) => !allowed.includes(n));
  if (unknown.length) throw new Error(`${key}: unknown placeholder {${unknown[0]}} (use ${allowed.map((n) => `{${n}}`).join(', ')})`);
}

const asList = (v: unknown, split: RegExp) => (Array.isArray(v) ? v.map(String) : String(v ?? '').split(split));

/** The variation for clip number n (1-based): they rotate, so neighbouring clips never share a title. */
export function variantFor(s: Pick<ProjectSettings, 'titleVariants'>, n: number, clipTitle: string): string {
  const list = s.titleVariants;
  return list.length ? list[(Math.max(1, n) - 1) % list.length]! : clipTitle;
}

/** Validate and store a project's settings (merged over what it had). Returns the full settings. */
export function updateProjectSettings(id: string, patch: Record<string, unknown>, file = PROJECTS_FILE): ProjectSettings {
  const projects = loadProjects(file);
  const p = projects.find((x) => x.id === id);
  if (!p) throw new Error(`unknown project "${id}"`);
  const next: Partial<ProjectSettings> = { ...(p.settings ?? {}) };
  if (patch.hashtags !== undefined) {
    const list = Array.isArray(patch.hashtags) ? patch.hashtags : String(patch.hashtags).split(/[\s,]+/);
    next.hashtags = [...new Set(list.map((t) => String(t).replace(/^#+/, '').trim()).filter(Boolean))].slice(0, 30);
  }
  if (patch.mentions !== undefined) {
    const list = [...new Set(asList(patch.mentions, /[\s,]+/).map((t) => t.replace(/^@+/, '').trim()).filter(Boolean))];
    const bad = list.find((t) => !/^[\w.]{1,30}$/.test(t));
    if (bad) throw new Error(`mentions: "@${bad}" is not a valid handle (letters, numbers, _ and . only)`);
    next.mentions = list.slice(0, 10);
  }
  if (patch.titleConcept !== undefined) {
    if (typeof patch.titleConcept !== 'string' || patch.titleConcept.length > 300) throw new Error('titleConcept must be text (max 300 chars)');
    next.titleConcept = patch.titleConcept.trim();
  }
  if (patch.titleVariants !== undefined) {
    const list = [...new Set(asList(patch.titleVariants, /\n/).map((t) => t.replace(/\s+/g, ' ').trim()).filter(Boolean))];
    if (list.length > 100) throw new Error('titleVariants: at most 100 variations');
    for (const v of list) {
      if (v.length > 150) throw new Error(`titleVariants: "${v.slice(0, 40)}…" is longer than 150 chars`);
      checkPlaceholders('titleVariants', v, VARIANT_PLACEHOLDERS);
    }
    next.titleVariants = list;
  }
  const templates: Array<[keyof ProjectSettings, number]> = [['youtubeTitle', 300], ['youtubeDescription', 5000], ['tiktokCaption', 2200], ['exportName', 200]];
  for (const [key, max] of templates) {
    const v = patch[key];
    if (v === undefined) continue;
    if (typeof v !== 'string' || v.length > max) throw new Error(`${key} must be text (max ${max} chars)`);
    checkPlaceholders(key, v, PLACEHOLDERS);
    if (key === 'exportName' && !v.trim()) throw new Error('exportName must not be empty');
    (next as Record<string, unknown>)[key] = v;
  }
  if (patch.musicLevelDb !== undefined) {
    const v = Number(patch.musicLevelDb);
    if (!Number.isFinite(v) || Math.abs(v) > MUSIC_LEVEL_RANGE_DB) throw new Error(`musicLevelDb must be between -${MUSIC_LEVEL_RANGE_DB} and ${MUSIC_LEVEL_RANGE_DB}`);
    next.musicLevelDb = Math.round(v * 10) / 10;
  }
  p.settings = next;
  fs.writeFileSync(file, JSON.stringify({ projects }, null, 2));
  return projectSettings(p);
}

export const PROJECTS_FILE = path.join(ROOT, 'projects.json');

export function projectSlug(name: string): string {
  return (
    name
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'project'
  );
}

export function loadProjects(file = PROJECTS_FILE): Project[] {
  if (!fs.existsSync(file)) return [];
  const data = JSON.parse(fs.readFileSync(file, 'utf8')) as { projects?: Project[] };
  return data.projects ?? [];
}

export function createProject(name: string, file = PROJECTS_FILE): Project {
  const clean = name.trim();
  if (!clean || clean.length > 60) throw new Error('project name must be 1-60 characters');
  const projects = loadProjects(file);
  if (projects.some((p) => p.name.toLowerCase() === clean.toLowerCase())) throw new Error(`project "${clean}" already exists`);
  let id = projectSlug(clean);
  for (let n = 2; projects.some((p) => p.id === id); n++) id = `${projectSlug(clean)}-${n}`;
  const p: Project = { id, name: clean, createdAt: new Date().toISOString() };
  fs.writeFileSync(file, JSON.stringify({ projects: [...projects, p] }, null, 2));
  return p;
}

/** Remove a project from projects.json (its videos are re-assigned by the caller first). */
export function deleteProject(id: string, file = PROJECTS_FILE): Project {
  const projects = loadProjects(file);
  const p = projects.find((x) => x.id === id);
  if (!p) throw new Error(`unknown project "${id}"`);
  fs.writeFileSync(file, JSON.stringify({ projects: projects.filter((x) => x !== p) }, null, 2));
  return p;
}

/**
 * Set (or clear with null) keys in a video's sidecar YAML, creating it if needed. Uses the YAML
 * document API so existing comments and other keys survive.
 */
export function updateSidecar(sidecarPath: string, values: Record<string, string | number | null>): void {
  let doc = fs.existsSync(sidecarPath) ? YAML.parseDocument(fs.readFileSync(sidecarPath, 'utf8')) : new YAML.Document({});
  if (doc.errors.length) throw new Error(`${sidecarPath}: ${doc.errors[0]!.message}`);
  // Empty or non-mapping file: start a fresh mapping (keeps nothing to lose).
  if (!YAML.isMap(doc.contents)) doc = new YAML.Document({});
  for (const [k, v] of Object.entries(values)) {
    if (v === null) doc.delete(k);
    else doc.set(k, v);
  }
  fs.writeFileSync(sidecarPath, String(doc));
}
