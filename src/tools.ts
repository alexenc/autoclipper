import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TOOLS_DIR } from './paths.js';

export class ToolError extends Error {}

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** Run a binary without a shell and collect its output. Rejects only if it can't start. */
export function exec(cmd: string, args: string[], opts: { timeoutMs?: number } = {}): Promise<ExecResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { windowsHide: true, timeout: opts.timeoutMs });
    let stdout = '';
    let stderr = '';
    child.stdout.setEncoding('utf8').on('data', (d: string) => (stdout += d));
    child.stderr.setEncoding('utf8').on('data', (d: string) => (stderr += d));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }));
  });
}

function exeNames(name: string): string[] {
  return process.platform === 'win32' ? [`${name}.exe`, `${name}.cmd`, `${name}.bat`] : [name];
}

function firstExisting(dirs: string[], name: string): string | null {
  for (const dir of dirs) {
    for (const exe of exeNames(name)) {
      const p = path.join(dir, exe);
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    }
  }
  return null;
}

/**
 * Locate a binary. Order: `<NAME>_PATH` env var, ./tools (portable installs), then PATH.
 */
export function findBinary(name: string): string | null {
  const envKey = `${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}_PATH`;
  const fromEnv = process.env[envKey];
  if (fromEnv && fs.existsSync(fromEnv)) return path.resolve(fromEnv);

  const toolDirs = [
    path.join(TOOLS_DIR, name, 'bin'),
    path.join(TOOLS_DIR, name),
    path.join(TOOLS_DIR, 'ffmpeg', 'bin'),
    path.join(TOOLS_DIR, 'bin'),
  ];
  const fromTools = firstExisting(toolDirs, name);
  if (fromTools) return fromTools;

  const pathDirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  return firstExisting(pathDirs, name);
}
