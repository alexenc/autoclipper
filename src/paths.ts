import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Project root: the folder containing package.json (overridable for tests). */
export const ROOT = process.env.CLIPPER_ROOT
  ? path.resolve(process.env.CLIPPER_ROOT)
  : path.resolve(fileURLToPath(new URL('..', import.meta.url)));

export const VIDEOS_DIR = path.join(ROOT, 'videos');
export const WORK_DIR = path.join(ROOT, 'work');
export const PROFILES_DIR = path.join(ROOT, 'profiles');
export const TOOLS_DIR = path.join(ROOT, 'tools');

export function videoWorkDir(workDir: string, videoId: string): string {
  return path.join(workDir, videoId);
}
