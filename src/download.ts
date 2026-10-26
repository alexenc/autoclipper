import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TOOLS_DIR } from './paths.js';
import { findBinary } from './tools.js';

const YT_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'youtu.be', 'music.youtube.com']);

/** Accept only plain YouTube video links (watch, shorts, live, youtu.be); return the canonical URL. */
export function normalizeYoutubeUrl(input: string): string | null {
  let u: URL;
  try {
    u = new URL(input.trim());
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  if (!YT_HOSTS.has(u.hostname.toLowerCase())) return null;
  let id: string | null = null;
  if (u.hostname === 'youtu.be') id = u.pathname.slice(1).split('/')[0] ?? null;
  else if (u.pathname === '/watch') id = u.searchParams.get('v');
  else {
    const m = /^\/(shorts|live|embed)\/([^/?#]+)/.exec(u.pathname);
    id = m ? m[2]! : null;
  }
  return id && /^[A-Za-z0-9_-]{6,20}$/.test(id) ? `https://www.youtube.com/watch?v=${id}` : null;
}

export function findYtDlp(): string | null {
  return findBinary('yt-dlp') ?? [path.join(TOOLS_DIR, 'yt-dlp', process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')].find((p) => fs.existsSync(p)) ?? null;
}

export class DownloadError extends Error {}

/**
 * Download a YouTube video (<= 1080p, H.264 + AAC merged to mp4) into `<videosDir>/_incoming`,
 * then move it into `videosDir`. Returns the final path. `_incoming` keeps half-written files
 * out of the catalog.
 */
export async function downloadYoutube(opts: {
  url: string;
  videosDir: string;
  ffmpeg: string;
  onProgress?: (fraction: number, label: string) => void;
}): Promise<{ file: string }> {
  const url = normalizeYoutubeUrl(opts.url);
  if (!url) throw new DownloadError('Only YouTube video links are supported (youtube.com/watch?v=…, youtu.be/…, /shorts/…).');
  const ytdlp = findYtDlp();
  if (!ytdlp) throw new DownloadError('yt-dlp not found (expected in ./tools/yt-dlp).');
  const incoming = path.join(opts.videosDir, '_incoming');
  fs.mkdirSync(incoming, { recursive: true });

  const args = [
    '--no-playlist',
    '--js-runtimes', `node:${process.execPath}`,
    '--ffmpeg-location', path.dirname(opts.ffmpeg),
    '-f', 'bv*[height<=1080][ext=mp4][vcodec^=avc1]+ba[ext=m4a]/bv*[height<=1080]+ba/b[height<=1080]',
    '--merge-output-format', 'mp4',
    '--restrict-filenames', '--windows-filenames',
    '--newline',
    '--progress-template', 'download:PROGRESS %(progress._percent_str)s',
    '--print', 'after_move:FINAL %(filepath)s',
    '-o', path.join(incoming, '%(title).70B [%(id)s].%(ext)s'),
    url,
  ];
  let final: string | null = null;
  const tail: string[] = [];
  let part = 0;
  const code = await new Promise<number>((resolve, reject) => {
    const child = spawn(ytdlp, args, { windowsHide: true });
    const onLine = (line: string) => {
      const p = /^PROGRESS\s+([\d.]+)%/.exec(line.trim());
      if (p) {
        const f = Number(p[1]) / 100;
        // yt-dlp downloads video then audio; map them to ~90% / ~10% of the bar.
        opts.onProgress?.(part === 0 ? f * 0.9 : 0.9 + f * 0.08, part === 0 ? 'downloading video' : 'downloading audio');
        if (f >= 0.999) part = 1;
        return;
      }
      const fin = /^FINAL (.+)$/.exec(line.trim());
      if (fin) final = fin[1]!;
      if (/Merging formats/.test(line)) opts.onProgress?.(0.98, 'merging');
      if (line.trim()) tail.push(line.trim());
      if (tail.length > 30) tail.shift();
    };
    let buf = '';
    const feed = (d: string) => {
      buf += d;
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        onLine(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    };
    child.stdout.setEncoding('utf8').on('data', feed);
    child.stderr.setEncoding('utf8').on('data', feed);
    child.on('error', reject);
    child.on('close', (c) => resolve(c ?? -1));
  });
  const log = tail.join('\n');
  if (code !== 0 || !final || !fs.existsSync(final)) {
    if (/Sign in to confirm|429/.test(log)) {
      throw new DownloadError(
        'YouTube is asking this machine to sign in (bot check). Run the download yourself with your browser cookies, e.g. ' +
          `tools\\yt-dlp\\yt-dlp.exe --cookies-from-browser firefox -o "videos/%(title)s [%(id)s].%(ext)s" "${url}"`,
      );
    }
    throw new DownloadError(`yt-dlp failed (exit ${code}):\n${log.slice(-1500)}`);
  }
  // Move into videos/ without clobbering an existing file.
  const ext = path.extname(final);
  const stem = path.basename(final, ext);
  let dest = path.join(opts.videosDir, `${stem}${ext}`);
  for (let n = 2; fs.existsSync(dest); n++) dest = path.join(opts.videosDir, `${stem}-${n}${ext}`);
  fs.renameSync(final, dest);
  opts.onProgress?.(1, 'done');
  return { file: dest };
}
