import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

/**
 * The office's shared brain: what was posted and how it did, what the agents learned from it
 * (insights with evidence), hooks and titles they wrote, and research notes. One JSON file,
 * written atomically, so it stays readable and easy to back up.
 */

export type Platform = 'youtube' | 'tiktok' | 'instagram' | 'other';
export const PLATFORMS: Platform[] = ['youtube', 'tiktok', 'instagram', 'other'];

/** Numbers a clip's analytics page shows; all optional because each platform shows different ones. */
export const METRICS = {
  views: 'Views',
  avgViewPct: 'Average % viewed',
  viewedVsSwipedPct: 'Viewed vs swiped away (%)',
  avgWatchS: 'Average watch time (s)',
  completionPct: 'Watched full video (%)',
  likes: 'Likes',
  comments: 'Comments',
  shares: 'Shares',
  saves: 'Saves',
  subsGained: 'Subscribers / followers gained',
} as const;
export type MetricKey = keyof typeof METRICS;

export interface ClipRecord {
  id: string;
  addedAt: string;
  platform: Platform;
  title: string;
  /** The first line / on-screen hook of the clip. */
  hook?: string;
  url?: string;
  project?: string;
  postedAt?: string;
  lengthS?: number;
  metrics: Partial<Record<MetricKey, number>>;
  notes?: string;
  /** Analytics screenshots (file names under data/uploads). */
  screenshots: string[];
  /** The analyst's read of this clip. */
  analysis?: { summary: string; weakestMetric?: string; whatWorked?: string; at: string };
}

export type Confidence = 'low' | 'medium' | 'high';

export interface Insight {
  id: string;
  statement: string;
  /** Clip ids that back it up. */
  evidence: string[];
  metric?: string;
  confidence: Confidence;
  status: 'active' | 'retired';
  by: string;
  at: string;
  updatedAt: string;
}

export interface Hook {
  id: string;
  text: string;
  title?: string;
  /** 1-2 lines the mascot says after the hook in the narrated intro (src/narrated_intro.ts). */
  introContext?: string;
  /** What it was written for (a clip, a topic). */
  forWhat: string;
  rationale: string;
  /** Insight ids it is based on. */
  basedOn: string[];
  status: 'proposed' | 'picked' | 'rejected';
  by: string;
  at: string;
}

export interface ResearchNote {
  id: string;
  title: string;
  body: string;
  by: string;
  at: string;
}

/** A file you attached in the chat (screenshot, CSV, PDF...), stored under data/uploads. */
export interface Attachment {
  id: string;
  name: string;
  /** File name under data/uploads. */
  file: string;
  kind: 'image' | 'pdf' | 'text';
  size: number;
}

/** What can be attached, by extension. Text files are also put straight into the agent's prompt. */
export const ATTACHABLE: Record<string, Attachment['kind']> = {
  png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image',
  pdf: 'pdf',
  csv: 'text', tsv: 'text', txt: 'text', md: 'text', json: 'text',
};

export interface BrainData {
  clips: ClipRecord[];
  insights: Insight[];
  hooks: Hook[];
  research: ResearchNote[];
}

const now = () => new Date().toISOString();
export const newId = (prefix: string) => `${prefix}_${crypto.randomBytes(4).toString('hex')}`;

const num = (v: unknown): number | undefined => {
  if (v === null || v === undefined || v === '') return undefined;
  const n = typeof v === 'number' ? v : Number(String(v).replace(/[%\s,]/g, '').replace(/k$/i, 'e3').replace(/m$/i, 'e6'));
  return Number.isFinite(n) ? n : undefined;
};
const str = (v: unknown, max = 500): string | undefined => {
  const s = typeof v === 'string' ? v.trim() : v === undefined || v === null ? '' : String(v).trim();
  return s ? s.slice(0, max) : undefined;
};

/** A clip record from loose input (form fields, a CSV row): unknown keys are ignored, numbers parsed ("12.3k", "45%"). */
export function clipFromInput(input: Record<string, unknown>): Omit<ClipRecord, 'id' | 'addedAt' | 'screenshots'> {
  const title = str(input.title, 200);
  if (!title) throw new Error('a clip needs at least a title');
  const platform = String(input.platform ?? 'other').toLowerCase();
  const metrics: ClipRecord['metrics'] = {};
  for (const k of Object.keys(METRICS) as MetricKey[]) {
    const v = num(input[k]);
    if (v !== undefined) metrics[k] = v;
  }
  return {
    platform: (PLATFORMS as string[]).includes(platform) ? (platform as Platform) : 'other',
    title,
    hook: str(input.hook, 300),
    url: str(input.url, 500),
    project: str(input.project, 80),
    postedAt: str(input.postedAt, 40),
    lengthS: num(input.lengthS),
    metrics,
    notes: str(input.notes, 3000),
  };
}

/** Common CSV header spellings -> field names (YouTube/TikTok exports and hand-made sheets). */
const CSV_ALIASES: Record<string, string> = {
  title: 'title', 'video title': 'title', titulo: 'title', 'título': 'title',
  platform: 'platform', plataforma: 'platform',
  hook: 'hook', gancho: 'hook',
  url: 'url', link: 'url', enlace: 'url',
  project: 'project', proyecto: 'project',
  date: 'postedAt', posted: 'postedAt', 'publish time': 'postedAt', fecha: 'postedAt',
  length: 'lengthS', duration: 'lengthS', 'duration (s)': 'lengthS', duracion: 'lengthS', 'duración': 'lengthS',
  views: 'views', visualizaciones: 'views', vistas: 'views',
  'average percentage viewed (%)': 'avgViewPct', 'average percentage viewed': 'avgViewPct', 'avg % viewed': 'avgViewPct',
  'viewed vs swiped away': 'viewedVsSwipedPct', 'stayed to watch (%)': 'viewedVsSwipedPct',
  'average view duration': 'avgWatchS', 'average watch time': 'avgWatchS', 'avg watch time': 'avgWatchS',
  'watched full video': 'completionPct', 'completion rate': 'completionPct',
  likes: 'likes', 'me gusta': 'likes', comments: 'comments', comentarios: 'comments',
  shares: 'shares', compartidos: 'shares', saves: 'saves', guardados: 'saves',
  'subscribers gained': 'subsGained', 'subscribers': 'subsGained', 'new followers': 'subsGained',
  notes: 'notes', notas: 'notes',
};

/** Split one CSV line (quotes, commas or semicolons or tabs). */
function csvCells(line: string, sep: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (q) {
      if (ch === '"' && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else if (ch === '"') q = false;
      else cur += ch;
    } else if (ch === '"') q = true;
    else if (ch === sep) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

/** Rows of a pasted CSV / spreadsheet copy, keyed by field name. */
export function parseClipCsv(text: string): Array<Record<string, string>> {
  const lines = text.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];
  const first = lines[0]!;
  const sep = first.includes('\t') ? '\t' : first.split(';').length > first.split(',').length ? ';' : ',';
  const header = csvCells(first, sep).map((h) => CSV_ALIASES[h.toLowerCase()] ?? h);
  return lines.slice(1).map((l) => {
    const cells = csvCells(l, sep);
    return Object.fromEntries(header.map((h, i) => [h, cells[i] ?? '']));
  });
}

export class Brain {
  data: BrainData;
  readonly uploads: string;

  constructor(readonly dir: string) {
    fs.mkdirSync(dir, { recursive: true });
    this.uploads = path.join(dir, 'uploads');
    fs.mkdirSync(this.uploads, { recursive: true });
    const file = this.file;
    this.data = fs.existsSync(file) ? { clips: [], insights: [], hooks: [], research: [], ...JSON.parse(fs.readFileSync(file, 'utf8')) } : { clips: [], insights: [], hooks: [], research: [] };
  }

  get file(): string {
    return path.join(this.dir, 'brain.json');
  }

  save(): void {
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2));
    fs.renameSync(tmp, this.file);
  }

  addClip(input: Record<string, unknown>): ClipRecord {
    const clip: ClipRecord = { id: newId('clip'), addedAt: now(), screenshots: [], ...clipFromInput(input) };
    this.data.clips.push(clip);
    this.save();
    return clip;
  }

  updateClip(id: string, input: Record<string, unknown>): ClipRecord {
    const clip = this.clip(id);
    const next = clipFromInput({ ...clip, ...clip.metrics, ...input });
    Object.assign(clip, next);
    this.save();
    return clip;
  }

  deleteClip(id: string): void {
    const clip = this.clip(id);
    for (const s of clip.screenshots) fs.rmSync(path.join(this.uploads, s), { force: true });
    this.data.clips = this.data.clips.filter((c) => c.id !== id);
    this.save();
  }

  clip(id: string): ClipRecord {
    const c = this.data.clips.find((x) => x.id === id);
    if (!c) throw new Error(`no clip ${id}`);
    return c;
  }

  /** Save an analytics screenshot for a clip (PNG/JPEG/WebP bytes). */
  addScreenshot(clipId: string, bytes: Buffer, ext: string): string {
    const clip = this.clip(clipId);
    if (!/^(png|jpe?g|webp)$/.test(ext)) throw new Error('screenshots must be PNG, JPEG or WebP');
    const name = `${clipId}-${clip.screenshots.length + 1}.${ext === 'jpeg' ? 'jpg' : ext}`;
    fs.writeFileSync(path.join(this.uploads, name), bytes);
    clip.screenshots.push(name);
    this.save();
    return name;
  }

  /** Store a chat attachment (the file name is kept readable, prefixed with its id). */
  saveAttachment(name: string, bytes: Buffer): Attachment {
    const ext = path.extname(name).slice(1).toLowerCase();
    const kind = ATTACHABLE[ext];
    if (!kind) throw new Error(`can't attach .${ext || '?'} files: use images, PDF, CSV, TSV, TXT, MD or JSON`);
    const id = newId('att');
    const safe = path.basename(name).replace(/[^\w.\- ]+/g, '_').slice(-80);
    const file = `${id}-${safe}`;
    fs.writeFileSync(path.join(this.uploads, file), bytes);
    return { id, name: path.basename(name).slice(0, 120), file, kind, size: bytes.length };
  }

  /** An attachment by id (its record is rebuilt from the file name). */
  attachment(id: string): Attachment | null {
    if (!/^att_[0-9a-f]{8}$/.test(id)) return null;
    const file = fs.readdirSync(this.uploads).find((f) => f.startsWith(`${id}-`));
    if (!file) return null;
    const kind = ATTACHABLE[path.extname(file).slice(1).toLowerCase()];
    return kind ? { id, name: file.slice(id.length + 1), file, kind, size: fs.statSync(path.join(this.uploads, file)).size } : null;
  }

  /** Make a clip record's screenshot from an attached image. */
  screenshotFromAttachment(clipId: string, att: Attachment): void {
    if (att.kind !== 'image') return;
    const ext = path.extname(att.file).slice(1).toLowerCase();
    if (!/^(png|jpe?g|webp)$/.test(ext)) return;
    this.addScreenshot(clipId, fs.readFileSync(path.join(this.uploads, att.file)), ext);
  }

  setAnalysis(clipId: string, a: { summary: string; weakestMetric?: string; whatWorked?: string }): void {
    const clip = this.data.clips.find((c) => c.id === clipId);
    if (!clip) return;
    clip.analysis = { ...a, at: now() };
  }

  /** Add an insight, or update the one it replaces (same id). */
  upsertInsight(i: { id?: string; statement: string; evidence: string[]; metric?: string; confidence: Confidence }, by: string): Insight {
    const known = new Set(this.data.clips.map((c) => c.id));
    const evidence = i.evidence.filter((e) => known.has(e));
    const old = i.id ? this.data.insights.find((x) => x.id === i.id) : undefined;
    if (old) {
      Object.assign(old, { statement: i.statement, evidence, metric: i.metric, confidence: i.confidence, status: 'active', updatedAt: now() });
      return old;
    }
    const ins: Insight = { id: newId('ins'), statement: i.statement, evidence, metric: i.metric, confidence: i.confidence, status: 'active', by, at: now(), updatedAt: now() };
    this.data.insights.push(ins);
    return ins;
  }

  retireInsight(id: string): void {
    const ins = this.data.insights.find((x) => x.id === id);
    if (ins) Object.assign(ins, { status: 'retired', updatedAt: now() });
  }

  addHooks(hooks: Array<{ text: string; title?: string; introContext?: string; rationale: string; basedOn: string[] }>, forWhat: string, by: string): Hook[] {
    const made = hooks.map((h) => ({ id: newId('hook'), text: h.text, title: h.title, ...(h.introContext?.trim() ? { introContext: h.introContext.trim() } : {}), forWhat, rationale: h.rationale, basedOn: h.basedOn, status: 'proposed' as const, by, at: now() }));
    this.data.hooks.push(...made);
    return made;
  }

  setHookStatus(ids: string[], status: Hook['status']): void {
    for (const h of this.data.hooks) if (ids.includes(h.id)) h.status = status;
  }

  addResearch(n: { title: string; body: string }, by: string): ResearchNote {
    const note = { id: newId('note'), title: n.title, body: n.body, by, at: now() };
    this.data.research.push(note);
    return note;
  }

  /**
   * What an agent gets to read: every clip with its numbers (screenshots as absolute paths for the
   * Read tool), active insights, recent hooks with their outcome, recent research.
   */
  snapshot(opts: { clips?: string[] } = {}): string {
    const clips = opts.clips?.length ? this.data.clips.filter((c) => opts.clips!.includes(c.id)) : this.data.clips;
    const view = {
      clips: clips.map((c) => ({ ...c, screenshots: c.screenshots.map((s) => path.join(this.uploads, s)) })),
      otherClips: opts.clips?.length ? this.data.clips.filter((c) => !opts.clips!.includes(c.id)).map((c) => ({ id: c.id, title: c.title, platform: c.platform, metrics: c.metrics, analysis: c.analysis?.summary })) : undefined,
      insights: this.data.insights.filter((i) => i.status === 'active'),
      hooks: this.data.hooks.slice(-40).map(({ id, text, title, introContext, forWhat, status }) => ({ id, text, title, introContext, forWhat, status })),
      research: this.data.research.slice(-10),
    };
    return JSON.stringify(view, null, 1);
  }
}
