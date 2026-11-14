import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { DEFAULT_INTERESTS, normalizeInterests, type Interest } from './interests.js';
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
  /** Accounts mentioned on every upload (without @), for {mentions}; also shown in the clip intro (src/intro_anim.ts). */
  mentions: string[];
  /** The project's YouTube channel handle (without @), shown in the clip intro; '' = none. */
  youtubeChannel: string;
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
  /** Card layout (horizontal videos): name under the video, e.g. the influencer ("Eric Ponce"); empty = no brand line. */
  brandName: string;
  brandIcon: 'youtube' | 'none';
  /** Banner above the video: a template ({title}, {project}, {brand}); each clip can override it. */
  bannerText: string;
  /** Colour of the highlighted banner words ([brackets] or the first amount), #RRGGBB. */
  bannerColor: string;
  /**
   * Named interest presets: each finds its own clip set per video (computed without rendering).
   * The active one also drives Process, and its weights are mirrored in `interests`.
   */
  presets: InterestPreset[];
  activePreset: string;
  /** The active preset's interests (weights 0-10, 5 = normal). */
  interests: Interest[];
}

export interface InterestPreset {
  id: string;
  name: string;
  interests: Interest[];
}

export const DEFAULT_PROJECT_SETTINGS: ProjectSettings = {
  hashtags: [],
  mentions: [],
  youtubeChannel: '',
  titleConcept: '',
  titleVariants: [],
  exportName: '{n}- {variant}',
  youtubeTitle: '{title}',
  youtubeDescription: '{description}\n\n{hashtags}',
  tiktokCaption: '{title} {hashtags}',
  musicLevelDb: 0,
  brandName: '',
  brandIcon: 'youtube',
  bannerText: '{title}',
  bannerColor: '#FFD400',
  presets: [{ id: 'default', name: 'Default', interests: DEFAULT_INTERESTS }],
  activePreset: 'default',
  interests: DEFAULT_INTERESTS,
};

export const MUSIC_LEVEL_RANGE_DB = 12;

export function projectSettings(p: Project | null | undefined): ProjectSettings {
  const s = { ...DEFAULT_PROJECT_SETTINGS, ...(p?.settings ?? {}) };
  return { ...s, ...presetsOf(p?.settings) };
}

/**
 * Presets as stored, or built from the older single `interests` field: a "Default" preset plus,
 * when those interests were customised, a "Custom" one that stays active.
 */
function presetsOf(stored: Partial<ProjectSettings> | undefined): Pick<ProjectSettings, 'presets' | 'activePreset' | 'interests'> {
  let presets = stored?.presets?.length ? stored.presets : null;
  let active = stored?.activePreset;
  if (!presets) {
    const legacy = normalizeInterests(stored?.interests);
    const custom = JSON.stringify(legacy) !== JSON.stringify(normalizeInterests(DEFAULT_INTERESTS));
    presets = [{ id: 'default', name: 'Default', interests: DEFAULT_INTERESTS }, ...(custom ? [{ id: 'custom', name: 'Custom', interests: legacy }] : [])];
    active = custom ? 'custom' : 'default';
  }
  presets = presets.map((x) => ({ ...x, interests: normalizeInterests(x.interests) }));
  const activePreset = presets.some((x) => x.id === active) ? active! : presets[0]!.id;
  return { presets, activePreset, interests: presets.find((x) => x.id === activePreset)!.interests };
}

/** Validate a list of interests (from the settings dialog or the API). */
function validInterests(raw: unknown, where: string): Interest[] {
  if (!Array.isArray(raw) || raw.length > 30) throw new Error(`${where} must be a list of at most 30 topics`);
  const seen = new Set<string>();
  return raw.map((item) => {
    const r = (item ?? {}) as Record<string, unknown>;
    const topic = String(r.topic ?? '').trim().toLowerCase();
    if (!/^[\p{L}\d _-]{1,30}$/u.test(topic)) throw new Error(`${where}: "${topic}" is not a valid topic name (1-30 letters, numbers, spaces)`);
    if (seen.has(topic)) throw new Error(`${where}: "${topic}" appears twice`);
    seen.add(topic);
    const weight = Number(r.weight);
    if (!Number.isFinite(weight) || weight < 0 || weight > 10) throw new Error(`${where}: ${topic} weight must be between 0 and 10`);
    const keywords = [...new Set(asList(r.keywords ?? [], /[,\n]+/).map((k) => k.trim().toLowerCase()).filter(Boolean))];
    if (keywords.length > 200 || keywords.some((k) => k.length > 40)) throw new Error(`${where}: ${topic} has too many or too long keywords (max 200, 40 chars each)`);
    return { topic, weight: Math.round(weight * 2) / 2, ...(keywords.length ? { keywords } : {}) };
  });
}

const PLACEHOLDERS = ['title', 'variant', 'n', 'description', 'hashtags', 'mentions', 'project', 'video', 'date'];

/** Placeholders a title variation may use itself (e.g. "Menciona a {mentions}…"). */
const VARIANT_PLACEHOLDERS = ['mentions', 'hashtags', 'project'];

/** Placeholders the card banner may use. */
const BANNER_PLACEHOLDERS = ['title', 'project', 'brand'];

/** The banner text for a clip: its own override, else the project template filled in. */
export function bannerFor(s: Pick<ProjectSettings, 'bannerText' | 'brandName'>, clip: { title: string; banner?: string }, project: string | null): string {
  if (clip.banner !== undefined) return clip.banner;
  const values: Record<string, string> = { title: clip.title, project: project ?? '', brand: s.brandName };
  return s.bannerText.replace(/\{(\w+)\}/g, (m, k: string) => values[k] ?? m).replace(/\s+/g, ' ').trim();
}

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
  if (patch.youtubeChannel !== undefined) {
    // "@Handle", "youtube.com/@Handle" or "Handle"; stored without the @. YouTube handles: 3-30 letters, numbers, _ - .
    if (typeof patch.youtubeChannel !== 'string' || patch.youtubeChannel.length > 200) throw new Error('youtubeChannel must be text');
    const handle = patch.youtubeChannel.trim().replace(/^(https?:\/\/)?(www\.|m\.)?youtube\.com\//i, '').replace(/[/?#].*$/, '').replace(/^@+/, '');
    if (handle && !/^[\w.-]{3,30}$/.test(handle)) throw new Error(`youtubeChannel: "@${handle}" is not a valid YouTube handle (3-30 letters, numbers, _ - . only)`);
    next.youtubeChannel = handle;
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
  // Presets: a full list replaces the stored one; `interests` alone edits the active preset.
  const current = presetsOf(p.settings);
  let presets = current.presets;
  let activePreset = current.activePreset;
  if (patch.presets !== undefined) {
    if (!Array.isArray(patch.presets) || !patch.presets.length || patch.presets.length > 12) throw new Error('presets must be a list of 1-12 presets');
    const ids = new Set<string>();
    presets = patch.presets.map((raw, i) => {
      const r = (raw ?? {}) as Record<string, unknown>;
      const name = String(r.name ?? '').trim();
      if (!name || name.length > 40) throw new Error(`presets[${i}]: name must be 1-40 characters`);
      let id = typeof r.id === 'string' && /^[a-z0-9-]{1,40}$/.test(r.id) ? r.id : projectSlug(name);
      for (let k = 2; ids.has(id); k++) id = `${projectSlug(name)}-${k}`;
      ids.add(id);
      return { id, name, interests: normalizeInterests(validInterests(r.interests ?? [], `presets[${i}] "${name}"`)) };
    });
    if (new Set(presets.map((x) => x.name.toLowerCase())).size !== presets.length) throw new Error('presets: names must be different');
  }
  if (patch.activePreset !== undefined) activePreset = String(patch.activePreset);
  if (!presets.some((x) => x.id === activePreset)) {
    if (patch.activePreset !== undefined) throw new Error(`activePreset: unknown preset "${activePreset}"`);
    activePreset = presets[0]!.id;
  }
  if (patch.interests !== undefined) {
    const interests = normalizeInterests(validInterests(patch.interests, 'interests'));
    presets = presets.map((x) => (x.id === activePreset ? { ...x, interests } : x));
  }
  if (patch.presets !== undefined || patch.activePreset !== undefined || patch.interests !== undefined) {
    next.presets = presets;
    next.activePreset = activePreset;
    delete next.interests;
  }
  if (patch.brandName !== undefined) {
    if (typeof patch.brandName !== 'string' || patch.brandName.trim().length > 40) throw new Error('brandName must be text (max 40 chars)');
    next.brandName = patch.brandName.trim();
  }
  if (patch.brandIcon !== undefined) {
    if (patch.brandIcon !== 'youtube' && patch.brandIcon !== 'none') throw new Error('brandIcon must be "youtube" or "none"');
    next.brandIcon = patch.brandIcon;
  }
  if (patch.bannerText !== undefined) {
    if (typeof patch.bannerText !== 'string' || patch.bannerText.length > 200) throw new Error('bannerText must be text (max 200 chars)');
    checkPlaceholders('bannerText', patch.bannerText, BANNER_PLACEHOLDERS);
    next.bannerText = patch.bannerText.trim();
  }
  if (patch.bannerColor !== undefined) {
    if (typeof patch.bannerColor !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(patch.bannerColor)) throw new Error('bannerColor must be a colour like #FFD400');
    next.bannerColor = patch.bannerColor.toUpperCase();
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
