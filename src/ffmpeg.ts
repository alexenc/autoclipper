import { spawn } from 'node:child_process';

export interface FfmpegRunOptions {
  /** Expected output duration, used to turn `out_time_us` into a 0..1 fraction. */
  durationS?: number;
  onProgress?: (fraction: number) => void;
  /** Working directory (lets filters like `subtitles=` take a bare filename). */
  cwd?: string;
}

/**
 * Run ffmpeg with machine-readable progress on stdout. Rejects with the last
 * stderr lines when ffmpeg exits non-zero.
 */
export function runFfmpeg(ffmpeg: string, args: string[], opts: FfmpegRunOptions = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(ffmpeg, ['-hide_banner', '-nostats', '-loglevel', 'error', '-progress', 'pipe:1', ...args], {
      windowsHide: true,
      cwd: opts.cwd,
    });
    let pending = '';
    const errLines: string[] = [];

    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      pending += d;
      let nl: number;
      while ((nl = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, nl).trim();
        pending = pending.slice(nl + 1);
        const m = /^out_time_us=(\d+)/.exec(line);
        if (m && opts.durationS && opts.onProgress) opts.onProgress(Number(m[1]) / 1e6 / opts.durationS);
      }
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      errLines.push(...d.split(/\r?\n/).filter(Boolean));
      if (errLines.length > 40) errLines.splice(0, errLines.length - 40);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with ${code}:\n${errLines.join('\n')}`));
    });
  });
}
