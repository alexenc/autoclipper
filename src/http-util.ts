import fs from 'node:fs';
import type http from 'node:http';
import path from 'node:path';

export const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.mp4': 'video/mp4',
  '.mkv': 'video/x-matroska',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.wav': 'audio/wav',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ass': 'text/plain; charset=utf-8',
};

export function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  const data = JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': CONTENT_TYPES['.json']!, 'Cache-Control': 'no-store' }).end(data);
}

export async function readJsonBody(req: http.IncomingMessage, limit = 64 * 1024): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'request body too large');
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('not an object');
    return v as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'body must be a JSON object');
  }
}

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Whether a request may change things on a local server listening on `port`. Any website open
 * in the browser can send a "simple" cross-site POST (text/plain, no preflight) to 127.0.0.1, and
 * readJsonBody parses it regardless of content type; so writes must come from our own page.
 * Reads (GET/HEAD) always pass. Browsers send Origin on every non-GET fetch, so when it's there
 * it must be this server; when it's missing (curl, Node, the CLI) Sec-Fetch-Site, if sent, must
 * say the request didn't come from another site.
 */
export function isSameOriginWrite(req: http.IncomingMessage, port: number): boolean {
  if (req.method === 'GET' || req.method === 'HEAD') return true;
  const origin = req.headers.origin;
  if (origin !== undefined) return origin === `http://127.0.0.1:${port}` || origin === `http://localhost:${port}`;
  const site = req.headers['sec-fetch-site'];
  return site === undefined || site === 'same-origin' || site === 'none';
}

/** Resolve `rel` under `base`, refusing anything that escapes it. */
export function safeJoin(base: string, rel: string): string | null {
  const root = path.resolve(base);
  const file = path.resolve(root, `.${path.sep}${rel}`);
  return file === root || file.startsWith(root + path.sep) ? file : null;
}

/** Content-Disposition for a download, with an ASCII fallback and the UTF-8 name. */
function attachment(name: string): string {
  const ascii = name.normalize('NFD').replace(/[^\x20-\x7e]/g, '').replace(/["\\]/g, '');
  return `attachment; filename="${ascii || 'download'}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/**
 * Stream a file with HTTP Range support (needed for <video> seeking). With `downloadName`, the
 * browser saves it under that name instead of playing it.
 */
export function sendFile(req: http.IncomingMessage, res: http.ServerResponse, file: string, downloadName?: string): void {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
    return;
  }
  if (downloadName) res.setHeader('Content-Disposition', attachment(downloadName));
  const size = fs.statSync(file).size;
  const type = CONTENT_TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? '');
  const head = req.method === 'HEAD';
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` }).end();
      return;
    }
    res.writeHead(206, {
      'Content-Type': type,
      'Content-Length': end - start + 1,
      'Content-Range': `bytes ${start}-${end}/${size}`,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-cache',
    });
    if (head) res.end();
    else stream(fs.createReadStream(file, { start, end }), res);
    return;
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': size, 'Accept-Ranges': 'bytes', 'Cache-Control': 'no-cache' });
  if (head) res.end();
  else stream(fs.createReadStream(file), res);
}

/**
 * Pipe a file stream to the response and close the file as soon as the client goes away.
 * Browsers abort media requests all the time when seeking; a plain .pipe() keeps the file
 * handle open, and on Windows an open handle blocks re-rendering (renaming over) that file.
 */
function stream(src: fs.ReadStream, res: http.ServerResponse): void {
  res.on('close', () => src.destroy());
  src.on('error', () => res.destroy());
  src.pipe(res);
}
