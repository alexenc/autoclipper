import fs from 'node:fs';
import path from 'node:path';
import { readSidecar } from './config.js';
import { getVideoStatus, type VideoStatus } from './status.js';
import { exec } from './tools.js';
import { sha1 } from './util.js';

export const VIDEO_EXTS = ['.mp4', '.mkv', '.mov', '.webm'];

export interface ProbeInfo {
  durationS: number;
  width: number;
  height: number;
  fps: number;
  videoCodec: string;
  audioCodec: string | null;
  audioChannels: number;
  audioSampleRate: number | null;
  formatName: string;
  bitRate: number | null;
}

export interface VideoEntry extends ProbeInfo {
  /** 1-based position in the catalog (sorted by filename). */
  index: number;
  /** Work-dir key: the file's own id, or the sidecar's `work_id` when linked to an existing analysis. */
  videoId: string;
  /** Id computed from this file (filename|size|mtime), whatever the sidecar says. */
  contentId: string;
  /** Sidecar `source_offset_s`: this file's time = analysed time + offset (renders seek with it). */
  sourceOffsetS: number;
  /** Sidecar `project`: the project (projects.json id) this video belongs to. */
  project: string | null;
  filename: string;
  stem: string;
  path: string;
  sizeBytes: number;
  mtimeMs: number;
  sidecarPath: string | null;
  gtPath: string | null;
  /** `profile:` from the sidecar, if any. */
  sidecarProfile: string | null;
  status: VideoStatus;
}

export interface ScanResult {
  entries: VideoEntry[];
  warnings: string[];
}

/**
 * Stable id: first 12 hex chars of SHA-1 over `filename|size|floor(mtimeMs)`.
 * Cheap (no full-file hash); changes if the file is replaced or touched.
 */
export function computeVideoId(filename: string, sizeBytes: number, mtimeMs: number): string {
  return sha1(`${filename}|${sizeBytes}|${Math.floor(mtimeMs)}`).slice(0, 12);
}

/** Parse ffprobe rates like "30000/1001" or "25". Returns 0 when unknown. */
export function parseFps(rate: string | undefined): number {
  if (!rate) return 0;
  const [num, den] = rate.split('/').map(Number);
  if (num === undefined || !Number.isFinite(num)) return 0;
  const fps = den ? num / den : num;
  return Number.isFinite(fps) ? Math.round(fps * 1000) / 1000 : 0;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  channels?: number;
  sample_rate?: string;
  duration?: string;
  disposition?: { attached_pic?: number };
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { duration?: string; format_name?: string; bit_rate?: string };
}

export function parseProbeJson(json: unknown): ProbeInfo {
  const data = json as FfprobeOutput;
  const streams = data.streams ?? [];
  const video = streams.find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  if (!video) throw new Error('no video stream');
  const audio = streams.find((s) => s.codec_type === 'audio');

  const durationS = Number(data.format?.duration ?? video.duration ?? NaN);
  if (!Number.isFinite(durationS)) throw new Error('unknown duration');

  const avg = parseFps(video.avg_frame_rate);
  return {
    durationS,
    width: video.width ?? 0,
    height: video.height ?? 0,
    fps: avg > 0 ? avg : parseFps(video.r_frame_rate),
    videoCodec: video.codec_name ?? 'unknown',
    audioCodec: audio?.codec_name ?? null,
    audioChannels: audio?.channels ?? 0,
    audioSampleRate: audio?.sample_rate ? Number(audio.sample_rate) : null,
    formatName: data.format?.format_name ?? 'unknown',
    bitRate: data.format?.bit_rate ? Number(data.format.bit_rate) : null,
  };
}

export async function probeVideo(ffprobe: string, file: string): Promise<ProbeInfo> {
  const res = await exec(ffprobe, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', file]);
  if (res.code !== 0) throw new Error(res.stderr.trim() || `ffprobe exited with ${res.code}`);
  return parseProbeJson(JSON.parse(res.stdout));
}

interface CatalogCache {
  version: 1;
  entries: Record<string, { filename: string; probe: ProbeInfo }>;
}

function loadCache(file: string): CatalogCache {
  if (!fs.existsSync(file)) return { version: 1, entries: {} };
  const data = JSON.parse(fs.readFileSync(file, 'utf8')) as CatalogCache;
  return data.version === 1 ? data : { version: 1, entries: {} };
}

/** Scan `videosDir`, probe each video (cached by video_id in work/catalog.json) and attach status. */
export async function scanVideos(opts: { videosDir: string; workDir: string; ffprobe: string }): Promise<ScanResult> {
  const warnings: string[] = [];
  if (!fs.existsSync(opts.videosDir)) return { entries: [], warnings };

  const cacheFile = path.join(opts.workDir, 'catalog.json');
  const cache = loadCache(cacheFile);
  const nextCache: CatalogCache = { version: 1, entries: {} };

  const files = fs
    .readdirSync(opts.videosDir)
    .filter((f) => VIDEO_EXTS.includes(path.extname(f).toLowerCase()))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

  const entries: VideoEntry[] = [];
  for (const filename of files) {
    const file = path.join(opts.videosDir, filename);
    const st = fs.statSync(file);
    if (!st.isFile()) continue;
    const videoId = computeVideoId(filename, st.size, st.mtimeMs);

    let probe = cache.entries[videoId]?.probe;
    if (!probe) {
      try {
        probe = await probeVideo(opts.ffprobe, file);
      } catch (err) {
        warnings.push(`Skipping ${filename}: ffprobe failed (${(err as Error).message})`);
        continue;
      }
    }
    nextCache.entries[videoId] = { filename, probe };

    const stem = path.basename(filename, path.extname(filename));
    const sidecar = path.join(opts.videosDir, `${stem}.yaml`);
    const gt = path.join(opts.videosDir, `${stem}.gt.csv`);
    const sidecarPath = fs.existsSync(sidecar) ? sidecar : null;
    let sidecarProfile: string | null = null;
    let workId: string | null = null;
    let sourceOffsetS = 0;
    let project: string | null = null;
    if (sidecarPath) {
      try {
        const sc = readSidecar(sidecarPath);
        sidecarProfile = sc.profile ?? null;
        if (typeof sc.project === 'string' && sc.project) project = sc.project;
        // `work_id` links this file to an existing analysis (e.g. a higher-quality copy of the
        // same video): reviews, transcript and edits are kept, renders use this file.
        if (sc.work_id !== undefined) {
          if (typeof sc.work_id === 'string' && /^[0-9a-f]{12}$/.test(sc.work_id)) workId = sc.work_id;
          else
            warnings.push(
              typeof sc.work_id === 'string'
                ? `${sidecarPath}: work_id must be a 12-character video_id; ignored`
                : // e.g. work_id: 4825e1934217 is read by YAML as a number (scientific notation)
                  `${sidecarPath}: work_id must be quoted, e.g. work_id: "4825e1934217"; ignored`,
            );
        }
        // Where this file's timeline sits relative to the analysed one (new = old + offset).
        if (sc.source_offset_s !== undefined) {
          if (typeof sc.source_offset_s === 'number' && Math.abs(sc.source_offset_s) <= 10) sourceOffsetS = sc.source_offset_s;
          else warnings.push(`${sidecarPath}: source_offset_s must be a number of seconds (|x| <= 10); ignored`);
        }
      } catch (err) {
        warnings.push((err as Error).message);
      }
    }
    const id = workId ?? videoId;
    if (entries.some((e) => e.videoId === id)) {
      warnings.push(`Skipping ${filename}: video_id ${id} is already used by ${entries.find((e) => e.videoId === id)!.filename}`);
      continue;
    }

    entries.push({
      ...probe,
      index: entries.length + 1,
      videoId: id,
      contentId: videoId,
      filename,
      stem,
      path: file,
      sizeBytes: st.size,
      mtimeMs: st.mtimeMs,
      sidecarPath,
      gtPath: fs.existsSync(gt) ? gt : null,
      sidecarProfile,
      project,
      sourceOffsetS,
      status: getVideoStatus(opts.workDir, id),
    });
  }

  fs.mkdirSync(opts.workDir, { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(nextCache, null, 2));
  return { entries, warnings };
}
