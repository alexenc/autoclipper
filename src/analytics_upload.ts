import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { safeJoin } from './http-util.js';
import { SECRETS_DIR } from './publish/oauth.js';

/**
 * Where the analytics Chrome extension drops its files. The extension can only save into
 * Downloads, so instead it POSTs each screenshot / raw JSON / metrics.json to the review server,
 * which writes it into office/data/analytics/{run_date}/{platform}_{video_id}/ for the analyst.
 * Everything the client sends is checked against a strict allowlist before it becomes a path,
 * folders that are symlinks or junctions are refused, and nothing is ever overwritten: earlier
 * snapshots are evidence.
 */

export const UPLOAD_PLATFORMS = ['tiktok', 'youtube'] as const;
export type UploadPlatform = (typeof UPLOAD_PLATFORMS)[number];

export interface UploadFields {
  run_date: string;
  platform: UploadPlatform;
  video_id: string;
  filename: string;
}

/** Largest file the route accepts (a full-page PNG stays well below this). */
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export class UploadError extends Error {}

/** Check the four client fields; returns them typed, or throws UploadError with a plain reason. */
export function validateUpload(raw: Record<string, unknown>): UploadFields {
  const str = (k: string) => (typeof raw[k] === 'string' ? (raw[k] as string) : '');
  const run_date = str('run_date');
  const platform = str('platform');
  const video_id = str('video_id');
  const filename = str('filename');

  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(run_date);
  if (!dm) throw new UploadError('run_date must be YYYY-MM-DD');
  const d = new Date(Date.UTC(Number(dm[1]), Number(dm[2]) - 1, Number(dm[3])));
  if (d.toISOString().slice(0, 10) !== run_date) throw new UploadError('run_date is not a real date');
  if (!(UPLOAD_PLATFORMS as readonly string[]).includes(platform)) throw new UploadError('platform must be tiktok or youtube');
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(video_id)) throw new UploadError('video_id may only contain letters, digits, - and _');

  for (const part of [video_id, filename]) {
    if (part.includes('..') || /[/\\:]/.test(part) || part.startsWith('.') || RESERVED.test(part)) {
      throw new UploadError(part === filename ? 'filename not allowed' : 'video_id not allowed');
    }
  }
  const shots = new RegExp(`^${platform}_${video_id}_(overview|retention|traffic)\\.png$`);
  if (!shots.test(filename) && !/^raw_[A-Za-z0-9_-]{1,80}\.json$/.test(filename) && filename !== 'metrics.json') {
    throw new UploadError('filename not allowed');
  }
  return { run_date, platform: platform as UploadPlatform, video_id, filename };
}

/** Refuse a folder level that is a symlink or junction; create it if missing. */
function ensurePlainDir(dir: string): void {
  let st: fs.Stats | null = null;
  try {
    st = fs.lstatSync(dir);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
  }
  if (st?.isSymbolicLink()) throw new UploadError('target folder is a link; refusing to write');
  if (st && !st.isDirectory()) throw new UploadError('target folder is not a folder');
  if (!st) fs.mkdirSync(dir);
}

/**
 * Write one uploaded file under `root` and return its path relative to root (with '/').
 * JSON must parse and PNGs must carry the PNG signature; the bytes are written unchanged.
 * An existing name becomes name-2.ext, name-3.ext... (exclusive create, so uploads can't race).
 */
export function writeUpload(root: string, fields: UploadFields, bytes: Buffer): string {
  if (!bytes.length) throw new UploadError('empty file');
  if (fields.filename.endsWith('.json')) {
    try {
      JSON.parse(bytes.toString('utf8').replace(/^﻿/, ''));
    } catch {
      throw new UploadError('file is not valid JSON');
    }
  } else if (!bytes.subarray(0, PNG_SIGNATURE.length).equals(PNG_SIGNATURE)) {
    throw new UploadError('file is not a PNG');
  }

  const relDir = `${fields.run_date}/${fields.platform}_${fields.video_id}`;
  const dir = safeJoin(root, relDir);
  if (!dir) throw new UploadError('path not allowed');
  fs.mkdirSync(root, { recursive: true });
  ensurePlainDir(path.dirname(dir));
  ensurePlainDir(dir);
  const realRoot = fs.realpathSync(root);
  const realDir = fs.realpathSync(dir);
  if (!realDir.startsWith(realRoot + path.sep)) throw new UploadError('target folder escapes the analytics folder');

  const ext = path.extname(fields.filename);
  const stem = fields.filename.slice(0, -ext.length);
  for (let n = 1; n <= 1000; n++) {
    const name = n === 1 ? fields.filename : `${stem}-${n}${ext}`;
    let fd: number;
    try {
      fd = fs.openSync(path.join(realDir, name), 'wx');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw err;
    }
    try {
      fs.writeSync(fd, bytes);
    } finally {
      fs.closeSync(fd);
    }
    return `${relDir}/${name}`;
  }
  throw new UploadError('too many copies of this file already');
}

/**
 * Default home of the extension's upload token: .secrets/ (git-ignored, next to the OAuth tokens),
 * not office/data/, so it never sits in the folder the office agents work in.
 */
export const ANALYTICS_TOKEN_FILE = path.join(SECRETS_DIR, 'analytics-upload-token.txt');

/** The shared secret the extension sends in X-Clipper-Token; created (32 random bytes, hex) on first use. */
export function loadOrCreateToken(file: string): string {
  if (!fs.existsSync(file)) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    try {
      fs.writeFileSync(file, crypto.randomBytes(32).toString('hex') + '\n', { flag: 'wx', mode: 0o600 });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    }
  }
  const token = fs.readFileSync(file, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error(`${file} does not hold a valid upload token; delete it to make a new one`);
  return token;
}

/** Constant-time token check (hashing first so different lengths don't short-circuit). */
export function tokenMatches(sent: string | undefined, token: string): boolean {
  if (!sent) return false;
  const h = (s: string) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(h(sent), h(token));
}
