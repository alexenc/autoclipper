import fs from 'node:fs';
import path from 'node:path';
import type { ClipStatus } from './boundaries.js';
import type { VideoEntry } from './catalog.js';
import { loadTracks } from './music.js';
import { readClipsDoc } from './pipeline.js';
import { formatDuration } from './util.js';

export interface ExportRow {
  file: string;
  video: string;
  videoId: string;
  clipId: string;
  title: string;
  durationS: number;
  sourceStart: string;
  sourceEnd: string;
  reframe: string;
  captions: boolean;
  music: string;
  musicLicense: string;
  exportedAt: string;
}

export interface ExportResult {
  /** exports/<Project>/approved */
  dir: string;
  /** Clips of this video now in the folder (new or already up to date). */
  rows: ExportRow[];
  /** Copied this time (new, changed or renamed). */
  copied: string[];
  /** Removed: no longer approved, renamed, or old-style names. */
  removed: string[];
  skipped: Array<{ clipId: string; reason: string }>;
}

/** Lowercase dash slug (used for URLs/ids, not for exported file names). */
export function slug(title: string, max = 50): string {
  const s = title
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s.slice(0, max).replace(/-+$/, '') || 'clip';
}

/**
 * A clip title as a readable file name: the title itself (accents and spaces kept), minus the
 * characters Windows forbids, trimmed to `max` chars at a word boundary. No ids or dashes added.
 */
export function titleFileName(title: string, max = 80): string {
  let s = title
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (s.length > max) {
    const cut = s.lastIndexOf(' ', max);
    s = s.slice(0, cut > max / 2 ? cut : max);
  }
  s = s.replace(/[. ]+$/, '');
  return s || 'clip';
}

/** Folder name for a project: its display name, made safe for Windows paths. */
export function projectFolderName(name: string | null): string {
  const clean = (name ?? 'No project').replace(/[<>:"/\\|?*\x00-\x1f]/g, '').replace(/[. ]+$/, '').trim();
  return clean || 'No project';
}

/** Old (pre title-names) per-video prefix, used only to clean up files from earlier exports. */
export function videoKey(video: Pick<VideoEntry, 'stem' | 'videoId'>): string {
  return `${slug(video.stem, 28)}-${video.videoId.slice(0, 6)}`;
}

const csvCell = (v: unknown) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

function readManifest(dir: string): ExportRow[] {
  const f = path.join(dir, 'manifest.json');
  if (!fs.existsSync(f)) return [];
  return ((JSON.parse(fs.readFileSync(f, 'utf8')) as { clips?: ExportRow[] }).clips ?? []).filter((r) => r.videoId && r.clipId && r.file);
}

function writeManifest(dir: string, rows: ExportRow[]): void {
  const live = rows.filter((r) => fs.existsSync(path.join(dir, r.file))).sort((a, b) => a.file.localeCompare(b.file));
  const cols: Array<keyof ExportRow> = ['file', 'video', 'videoId', 'clipId', 'title', 'durationS', 'sourceStart', 'sourceEnd', 'reframe', 'captions', 'music', 'musicLicense', 'exportedAt'];
  fs.writeFileSync(path.join(dir, 'manifest.csv'), `${cols.join(',')}\n${live.map((r) => cols.map((k) => csvCell(r[k])).join(',')).join('\n')}${live.length ? '\n' : ''}`);
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ updatedAt: new Date().toISOString(), clips: live }, null, 2));
}

/**
 * Sync a video's approved clips into exports/<Project>/approved/ as "<Title>.mp4": copy approved,
 * up-to-date renders (re-copy when the render changed), remove this video's files that are no
 * longer approved or whose title changed, and keep manifest.json/csv (which file is which clip)
 * for the whole project. Clips whose render is missing or stale are skipped.
 */
export function exportApproved(opts: { video: VideoEntry; workDir: string; exportsRoot: string; projectName: string | null; status?: ClipStatus }): ExportResult {
  const status = opts.status ?? 'approved';
  const dir = path.join(opts.exportsRoot, projectFolderName(opts.projectName), status === 'approved' ? 'approved' : status);
  fs.mkdirSync(dir, { recursive: true });
  const videoId = opts.video.videoId;
  const previous = readManifest(dir);
  const others = previous.filter((r) => r.videoId !== videoId);
  const minePrev = previous.filter((r) => r.videoId === videoId);
  // Names already used by other videos' clips in this folder (case-insensitive, like Windows).
  const taken = new Set(others.map((r) => r.file.toLowerCase()));
  const { clips } = readClipsDoc(opts.workDir);
  const tracks = loadTracks();

  const rows: ExportRow[] = [];
  const copied: string[] = [];
  const skipped: ExportResult['skipped'] = [];

  for (const c of clips.filter((x) => x.status === status).sort((a, b) => b.score - a.score)) {
    const mp4 = path.join(opts.workDir, 'clips', `${c.id}.mp4`);
    const metaFile = path.join(opts.workDir, 'clips', `${c.id}.meta.json`);
    if (!fs.existsSync(mp4) || !fs.existsSync(metaFile)) {
      skipped.push({ clipId: c.id, reason: 'not rendered' });
      continue;
    }
    const meta = JSON.parse(fs.readFileSync(metaFile, 'utf8')) as { start: number; end: number; reframe: string; captions: boolean; music: string | null };
    if (meta.start !== c.start || meta.end !== c.end) {
      skipped.push({ clipId: c.id, reason: 'bounds changed since the last render (Re-render it first)' });
      continue;
    }
    const base = titleFileName(c.title);
    let file = `${base}.mp4`;
    for (let n = 2; taken.has(file.toLowerCase()); n++) file = `${base} (${n}).mp4`;
    taken.add(file.toLowerCase());

    const dest = path.join(dir, file);
    const src = fs.statSync(mp4);
    const same = fs.existsSync(dest) && fs.statSync(dest).size === src.size && fs.statSync(dest).mtimeMs >= src.mtimeMs;
    if (!same) {
      fs.copyFileSync(mp4, dest);
      copied.push(file);
    }
    const track = meta.music ? tracks.find((t) => t.file === meta.music) : undefined;
    rows.push({
      file,
      video: opts.video.filename,
      videoId,
      clipId: c.id,
      title: c.title,
      durationS: Math.round((c.end - c.start) * 10) / 10,
      sourceStart: formatDuration(c.start),
      sourceEnd: formatDuration(c.end),
      reframe: meta.reframe,
      captions: meta.captions,
      music: track ? `${track.title} by ${track.author}` : meta.music ?? '',
      musicLicense: track ? `${track.license} (${track.source})` : '',
      exportedAt: new Date().toISOString(),
    });
  }

  // Remove this video's files that are no longer wanted (un-approved, or renamed by a title change).
  const removed: string[] = [];
  const keep = new Set(rows.map((r) => r.file.toLowerCase()));
  for (const r of minePrev) {
    if (keep.has(r.file.toLowerCase())) continue;
    const f = path.join(dir, r.file);
    if (fs.existsSync(f)) {
      fs.rmSync(f);
      removed.push(r.file);
    }
  }
  // Clean up files from the earlier "<video>-<id>--<clip>--<slug>" naming (plus their .jpg/.json sidecars).
  const legacy = `${videoKey(opts.video)}--`;
  for (const f of fs.readdirSync(dir)) {
    if (!f.startsWith(legacy)) continue;
    fs.rmSync(path.join(dir, f));
    if (f.endsWith('.mp4')) removed.push(f);
  }

  writeManifest(dir, [...others, ...rows]);
  return { dir, rows, copied, removed, skipped };
}
