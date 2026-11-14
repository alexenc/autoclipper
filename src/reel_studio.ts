import fs from 'node:fs';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import YAML from 'yaml';
import { projectFolderName } from './export.js';
import { BRANDS_DIR, mascotPaths } from './mascot.js';
import { loadMascotCode, MascotDrawer } from './overlays.js';
import { loadProjects, PROJECTS_FILE } from './projects.js';
import { estimateTimeline, ReelScriptSchema, voiceTimeline, type ReelExportRow, type ReelLine, type ReelScript, type ReelStyle, type ReelTimeline } from './reel.js';
import { ReelScene } from './reel_scene.js';
import { OUT_H, OUT_W } from './reframe/base.js';
import { cachedVoice, ttsLinePlan } from './tts.js';

/**
 * The review UI's Animations studio (explainer reels, src/reel.ts) without the HTTP part: the list
 * of scripts in profiles/reels/, saving an edited script, a starter script from a clip (hook +
 * transcript) or from scratch, the brands that have a mascot (with their poses and palette), and a
 * quick still of any moment that costs nothing (estimated timing, or the voice lines already cached).
 */

const ID_RE = /^[a-z0-9-]{1,60}$/;

export const reelWorkDir = (workRoot: string, id: string) => path.join(workRoot, 'reels', id);

/** Validate an edited script (the editor's JSON); a readable error names the fields. */
export function validateReelScript(raw: unknown): ReelScript {
  const r = ReelScriptSchema.safeParse(raw);
  if (!r.success) throw new Error(`reel script: ${r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`);
  return r.data;
}

/** The reel defaults, read on first use: the pipeline imports this module inside an import cycle (reel -> export -> pipeline). */
let defaults: ReelStyle | null = null;
const defaultStyle = () => (defaults ??= ReelScriptSchema.shape.style.parse(undefined) as ReelStyle);

/** The script without the values that are only defaults, so the saved YAML stays short and readable. */
export function compactScript(s: ReelScript): Record<string, unknown> {
  const out: Record<string, unknown> = { id: s.id, language: s.language, project: s.project, titles: s.titles, brand: s.brand, music: s.music };
  if (s.music !== 'none') out.musicDb = s.musicDb;
  if (s.voice) out.voice = s.voice;
  if (s.tts) out.tts = Object.fromEntries(Object.entries(s.tts).filter(([, v]) => v !== undefined));
  out.wpm = s.wpm;
  if (s.tail !== 1.2) out.tail = s.tail;
  if (s.flashS !== 0.3) out.flashS = s.flashS;
  if (!s.sfx) out.sfx = false;
  const style = Object.fromEntries(Object.entries(s.style).filter(([k, v]) => defaultStyle()[k as keyof ReelStyle] !== v));
  if (Object.keys(style).length) out.style = style;
  out.lines = s.lines.map((l) => {
    const o: Record<string, unknown> = { text: l.text, pose: l.pose };
    if (l.big) o.big = l.big;
    if (l.keep) o.keep = true;
    if (l.qmarks) o.qmarks = true;
    if (l.flash) o.flash = true;
    if (l.pause !== undefined) o.pause = l.pause;
    if (l.cards.length)
      o.cards = l.cards.map((c) => {
        const card: Record<string, unknown> = { type: c.type };
        for (const [k, v] of Object.entries(c)) {
          if (k === 'type' || v === undefined || v === '' || (Array.isArray(v) && !v.length)) continue;
          if ((k === 'icon' || k === 'chart') && v === 'none') continue;
          if (k === 'screen' && v === 'accent') continue;
          card[k] = v;
        }
        return card;
      });
    return o;
  });
  return out;
}

/** The comment block at the top of an existing script (kept when the UI saves it). */
function headerComments(file: string): string {
  if (!fs.existsSync(file)) return '';
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const head: string[] = [];
  for (const l of lines) {
    if (l.startsWith('#')) head.push(l);
    else break;
  }
  return head.length ? `${head.join('\n')}\n` : '';
}

/**
 * Write a script to <dir>/<id>.yaml. `create`: refuse when the id is taken (a new reel must not
 * overwrite another one). Comments at the top of the file are kept; others are lost on save.
 */
export function saveReelScript(dir: string, raw: unknown, opts: { create?: boolean } = {}): ReelScript {
  const s = validateReelScript(raw);
  const file = path.join(dir, `${s.id}.yaml`);
  if (opts.create && fs.existsSync(file)) throw new Error(`a reel called "${s.id}" already exists`);
  if (!opts.create && !fs.existsSync(file)) throw new Error(`no reel called "${s.id}"`);
  fs.mkdirSync(dir, { recursive: true });
  const header = headerComments(file) || `# Explainer reel script (src/reel.ts), edited in the review UI > Animations. CLI: npm run clipper -- reel ${s.id}\n`;
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, header + YAML.stringify(compactScript(s), { lineWidth: 0 }));
  fs.renameSync(tmp, file);
  return s;
}

export function readReelScript(dir: string, id: string): ReelScript {
  if (!ID_RE.test(id)) throw new Error('bad reel id');
  const file = path.join(dir, `${id}.yaml`);
  if (!fs.existsSync(file)) throw new Error(`no reel called "${id}"`);
  const s = validateReelScript(YAML.parse(fs.readFileSync(file, 'utf8')));
  if (s.id !== id) throw new Error(`${id}.yaml has id "${s.id}": the id must match the file name`);
  return s;
}

/** A free id from a title: "Las cuentas de una lavandería" -> "las-cuentas-de-una-lavanderia" (-2, -3... when taken). */
export function newReelId(dir: string, from: string): string {
  const base =
    from
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48)
      .replace(/-+$/, '') || 'reel';
  let id = base;
  for (let n = 2; fs.existsSync(path.join(dir, `${id}.yaml`)); n++) id = `${base}-${n}`;
  return id;
}

// ---------------------------------------------------------------- list and status

export interface ReelRenderInfo {
  renderedAt: string;
  durationS: number | null;
  timing: ReelTimeline['source'] | null;
  notes: string[];
}

export interface ReelSummary {
  id: string;
  project: string | null;
  title: string;
  lines: number;
  brand: string | null;
  voice: 'tts' | 'recorded' | 'none';
  updatedAt: string;
  /** Last render in work/reels/<id>/ (null = never rendered). */
  render: ReelRenderInfo | null;
  /** The script changed after the last render. */
  stale: boolean;
  /** The exported file (exports/<Project>/reels/<name>.mp4), when exported. */
  exported: ReelExportRow | null;
  /** The script doesn't parse (hand-edited YAML): shown, not editable until fixed. */
  error?: string;
}

/** What the last render left in the work folder (render.json written by the studio, else the files). */
export function renderInfo(workDir: string): ReelRenderInfo | null {
  const mp4 = path.join(workDir, 'reel.mp4');
  if (!fs.existsSync(mp4)) return null;
  const info = path.join(workDir, 'render.json');
  if (fs.existsSync(info)) {
    try {
      return JSON.parse(fs.readFileSync(info, 'utf8')) as ReelRenderInfo;
    } catch {
      // fall through to the files
    }
  }
  let durationS: number | null = null;
  let timing: ReelTimeline['source'] | null = null;
  try {
    const tl = JSON.parse(fs.readFileSync(path.join(workDir, 'timeline.json'), 'utf8')) as { duration?: number; source?: ReelTimeline['source'] };
    durationS = tl.duration ?? null;
    timing = tl.source ?? null;
  } catch {
    // no timeline
  }
  return { renderedAt: fs.statSync(mp4).mtime.toISOString(), durationS, timing, notes: [] };
}

/** The export row for a reel, from exports/<Project>/reels/reels.json. */
export function exportedReel(script: Pick<ReelScript, 'id' | 'project'>, exportsRoot: string, projectsFile = PROJECTS_FILE): ReelExportRow | null {
  const project = script.project ? loadProjects(projectsFile).find((p) => p.id === script.project) ?? null : null;
  const manifest = path.join(exportsRoot, projectFolderName(project?.name ?? null), 'reels', 'reels.json');
  if (!fs.existsSync(manifest)) return null;
  try {
    return ((JSON.parse(fs.readFileSync(manifest, 'utf8')) as { reels?: ReelExportRow[] }).reels ?? []).find((r) => r.id === script.id) ?? null;
  } catch {
    return null;
  }
}

/** Every script in `dir`, newest first, with its render and export state. */
export function listReels(dir: string, workRoot: string, exportsRoot: string, projectsFile = PROJECTS_FILE): ReelSummary[] {
  if (!fs.existsSync(dir)) return [];
  const out: ReelSummary[] = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.yaml'))) {
    const id = f.slice(0, -5);
    const file = path.join(dir, f);
    const mtime = fs.statSync(file).mtime;
    const render = ID_RE.test(id) ? renderInfo(reelWorkDir(workRoot, id)) : null;
    try {
      const s = readReelScript(dir, id);
      out.push({
        id,
        project: s.project,
        title: s.titles[0]!,
        lines: s.lines.length,
        brand: s.brand,
        voice: s.voice ? 'recorded' : s.tts ? 'tts' : 'none',
        updatedAt: mtime.toISOString(),
        render,
        stale: Boolean(render && new Date(render.renderedAt) < mtime),
        exported: exportedReel(s, exportsRoot, projectsFile),
      });
    } catch (e) {
      out.push({ id, project: null, title: id, lines: 0, brand: null, voice: 'none', updatedAt: mtime.toISOString(), render, stale: false, exported: null, error: (e as Error).message });
    }
  }
  return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

/** Per line: is its generated voice cached (free), and how many characters would be sent for the rest. */
export function voiceStatus(script: ReelScript, workDir: string): { engine: string | null; lines: boolean[]; missing: number; chars: number } {
  if (!script.tts || script.voice) return { engine: script.voice ? 'recorded' : null, lines: [], missing: 0, chars: 0 };
  const plan = ttsLinePlan(script, workDir);
  const todo = plan.filter((p) => !p.cached);
  return { engine: script.tts.engine, lines: plan.map((p) => p.cached), missing: todo.length, chars: todo.reduce((n, p) => n + p.text.length, 0) };
}

/** The cached WAV of one spoken line (to listen to it in the UI), or null. */
export function cachedLineWav(script: ReelScript, workDir: string, i: number): string | null {
  const p = ttsLinePlan(script, workDir)[i];
  return p?.cached ? p.wav : null;
}

// ---------------------------------------------------------------- brands

export interface ReelBrand {
  id: string;
  poses: string[];
  /** Reel colours from the brand's files (only the ones it defines), or null. */
  palette: Partial<ReelStyle> | null;
}

const HEX = /^#[0-9a-fA-F]{6}$/;

/**
 * The reel palette a brand defines: brands/<brand>/reel-style.json (the script's `style` keys), else
 * its design-system tokens (color.ink / orange / white / navy as ink / accent / card / panel), else
 * the intro tokens (tokens.json colors.ink / accent). The page colour stays the reference beige
 * unless reel-style.json sets it.
 */
export function brandReelStyle(brand: string, dir = BRANDS_DIR): Partial<ReelStyle> | null {
  const read = (f: string): Record<string, unknown> | null => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, brand, f), 'utf8')) as Record<string, unknown>;
    } catch {
      return null;
    }
  };
  const pick = (pairs: Array<[keyof ReelStyle, unknown]>): Partial<ReelStyle> | null => {
    const out: Partial<ReelStyle> = {};
    for (const [k, v] of pairs) if (typeof v === 'string' && HEX.test(v)) out[k] = v;
    return Object.keys(out).length ? out : null;
  };
  const own = read('reel-style.json');
  if (own) return pick(Object.keys(defaultStyle()).map((k) => [k as keyof ReelStyle, own[k]]));
  const ds = read(path.join('design-system', 'tokens.json'));
  const c = ds?.color as Record<string, unknown> | undefined;
  if (c) return pick([['ink', c.ink], ['accent', c.orange ?? c.accent], ['card', c.white], ['panel', c.navy]]);
  const t = read('tokens.json');
  const tc = (t?.colors ?? t) as Record<string, unknown> | undefined;
  return tc ? pick([['ink', tc.ink], ['accent', tc.accent]]) : null;
}

/** Brands with a mascot (brands/<brand>/mascot/mascot.js), with its poses and palette. */
export function listReelBrands(dir = BRANDS_DIR): ReelBrand[] {
  if (!fs.existsSync(dir)) return [];
  const out: ReelBrand[] = [];
  for (const id of fs.readdirSync(dir).sort()) {
    if (!/^[a-z0-9-]+$/.test(id) || !fs.existsSync(mascotPaths(id, dir).code)) continue;
    let poses: string[] = [];
    try {
      poses = Object.keys(new MascotDrawer(loadMascotCode(id, dir)!).poses);
    } catch {
      // a broken mascot: listed without poses
    }
    out.push({ id, poses, palette: brandReelStyle(id, dir) });
  }
  return out;
}

// ---------------------------------------------------------------- starter scripts

export interface DraftInput {
  id: string;
  project: string | null;
  language?: string | null;
  /** A title for the export name (the clip's title, the hook's title, or the topic). */
  title?: string | null;
  /** The opening line (a picked hook); [brackets] = key words. */
  hook?: string | null;
  /** What was said (a clip's transcript): split into lines. */
  transcript?: string | null;
  /** From scratch: what the reel is about. */
  topic?: string | null;
  brand?: string | null;
  music?: string;
}

/** Most lines a draft takes from a transcript (the human trims or adds). */
const DRAFT_MAX_LINES = 10;
const MAX_LINE_WORDS = 22;

/**
 * Sentences of a transcript, long ones cut into even parts (at the comma nearest the even cut when
 * there is one) so each fits a line on screen and no part is a stray word or two.
 */
export function draftLines(transcript: string): string[] {
  const clean = transcript.replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  const sentences = clean.split(/(?<=[.?!…])\s+/).filter(Boolean);
  const out: string[] = [];
  for (const s of sentences) {
    let words = s.split(' ');
    while (words.length > MAX_LINE_WORDS) {
      const target = Math.ceil(words.length / Math.ceil(words.length / MAX_LINE_WORDS));
      let cut = target;
      let best = Infinity;
      for (let k = 6; k <= Math.min(MAX_LINE_WORDS, words.length - 4); k++) {
        if (/[,;:]$/.test(words[k - 1]!) && Math.abs(k - target) < best) {
          best = Math.abs(k - target);
          cut = k;
        }
      }
      out.push(words.slice(0, cut).join(' '));
      words = words.slice(cut);
    }
    const rest = words.join(' ');
    // A 1-3 word sentence goes with the one before ("Sí. Claro.").
    if (out.length && words.length < 4 && out[out.length - 1]!.split(' ').length + words.length <= MAX_LINE_WORDS) out[out.length - 1] += ` ${rest}`;
    else out.push(rest);
  }
  return out.map((l) => l.slice(0, 240));
}

/** A pose that fits what the line does: question = thinking, a number = point, else alternate. */
function poseFor(text: string, i: number, poses: string[]): string {
  const want = /[¿?]/.test(text) ? ['thinking'] : /\d/.test(text) ? ['point'] : i % 2 ? ['talk', 'point'] : ['hook', 'point'];
  return want.find((p) => !poses.length || poses.includes(p)) ?? poses[0] ?? 'talk';
}

const CTA: Record<string, { text: string; items: string[] }> = {
  es: { text: '¿Tú lo harías? Te leo en [comentarios].', items: ['SÍ', 'NO'] },
  en: { text: 'Would you do it? Tell me in the [comments].', items: ['YES', 'NO'] },
};

/**
 * A starter script: the hook (if any) as the opening line, then the transcript's sentences (or the
 * topic), then a comment CTA after a dark flash. Poses fit each line; the human edits the rest.
 */
export function draftReelScript(input: DraftInput, poses: string[] = []): ReelScript {
  const lang = input.language && CTA[input.language] ? input.language : 'es';
  const lines: Array<Partial<ReelLine>> = [];
  const hook = input.hook?.replace(/\s+/g, ' ').trim();
  if (hook) lines.push({ text: hook.slice(0, 240), pose: poses.includes('surprised') || !poses.length ? 'surprised' : poseFor(hook, 0, poses) });
  const body = draftLines(input.transcript ?? '');
  for (const t of body.slice(0, DRAFT_MAX_LINES)) lines.push({ text: t, pose: poseFor(t, lines.length, poses) });
  if (!body.length && input.topic?.trim()) lines.push({ text: input.topic.trim().slice(0, 240), pose: poseFor(input.topic, lines.length, poses) });
  if (!lines.length) lines.push({ text: lang === 'en' ? 'Your first line: say the [hook] here.' : 'Tu primera frase: di aquí el [gancho].', pose: poseFor('', 0, poses) });
  const cta = CTA[lang]!;
  lines.push({ text: cta.text, pose: poses.includes('cta') || !poses.length ? 'cta' : poseFor(cta.text, 1, poses), flash: true, cards: [{ type: 'comment', value: cta.items.join(' '), items: cta.items } as ReelLine['cards'][number]] });
  const title = (input.title || hook || input.topic || (lang === 'en' ? 'New reel' : 'Nuevo reel')).replace(/\s+/g, ' ').trim().slice(0, 150);
  return validateReelScript({
    id: input.id,
    language: lang,
    project: input.project,
    titles: [title],
    brand: input.brand === undefined ? 'ingenio-empresario-anime' : input.brand,
    music: input.music ?? 'none',
    lines,
  });
}

// ---------------------------------------------------------------- quick preview

/**
 * The timing a preview can have for free: the generated voice when every line is already cached
 * (ElevenLabs word times), else the estimated pace, with a note saying why.
 */
export function studioTimeline(script: ReelScript, workDir: string): { timeline: ReelTimeline; note: string | null } {
  if (script.voice) return { timeline: estimateTimeline(script), note: 'recorded voice-over: the preview uses an estimated pace; the render aligns the voice with whisper' };
  if (script.tts) {
    const v = cachedVoice(script, workDir);
    if (!v) {
      const missing = ttsLinePlan(script, workDir).filter((p) => !p.cached).length;
      return { timeline: estimateTimeline(script), note: `voice not generated for ${missing} line${missing === 1 ? '' : 's'}: estimated timing` };
    }
    if (v.words) return { timeline: { ...voiceTimeline(script, v.words, v.durationS), source: 'tts' }, note: null };
    return { timeline: estimateTimeline(script), note: `${script.tts.engine} gives no word times: the preview uses an estimated pace; the render aligns the voice with whisper` };
  }
  return { timeline: estimateTimeline(script), note: null };
}

export interface FramePreview {
  /** JPEG at half size (540x960). */
  jpeg: Buffer;
  t: number;
  timeline: { duration: number; source: ReelTimeline['source']; lines: Array<{ start: number; end: number; flashAt: number | null }> };
  notes: string[];
}

/** One still of the reel at time `t` (clamped to the reel), drawn exactly as the render draws it. */
export async function previewFrame(script: ReelScript, workDir: string, t: number, brandsDir = BRANDS_DIR): Promise<FramePreview> {
  const { timeline, note } = studioTimeline(script, workDir);
  const notes = note ? [note] : [];
  let mascot: string | null = null;
  if (script.brand) {
    mascot = loadMascotCode(script.brand, brandsDir);
    if (!mascot) notes.push(`brand "${script.brand}" has no mascot: rendered without one`);
  }
  const full = createCanvas(OUT_W, OUT_H);
  const ctx = full.getContext('2d');
  const scene = new ReelScene(script, timeline, mascot, ctx);
  notes.push(...scene.notes);
  const at = Math.max(0, Math.min(timeline.duration - 1 / 30, Number.isFinite(t) ? t : 0));
  scene.draw(ctx, at);
  const half = createCanvas(OUT_W / 2, OUT_H / 2);
  half.getContext('2d').drawImage(full, 0, 0, OUT_W / 2, OUT_H / 2);
  return {
    jpeg: await half.encode('jpeg', 85),
    t: Math.round(at * 1000) / 1000,
    timeline: { duration: timeline.duration, source: timeline.source, lines: timeline.lines.map((l) => ({ start: l.start, end: l.end, flashAt: l.flashAt })) },
    notes,
  };
}
