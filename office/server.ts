import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnv } from '../src/env.js';
import { HttpError, readJsonBody, safeJoin, sendFile, sendJson } from '../src/http-util.js';
import { BRANDS_DIR } from '../src/mascot.js';
import { parseClipCsv } from './brain.js';
import { Office, type Runner } from './office.js';

/**
 * The office's web server: the pixel office page, a live stream of the office state (SSE), and
 * the routes behind its buttons. Binds to localhost only.
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const WEB_DIR = path.join(HERE, 'web');
export const DATA_DIR = path.join(HERE, 'data');

export async function startOfficeServer(opts: { port: number; host?: string; dataDir?: string; runner?: Runner; brandsDir?: string }): Promise<{ server: http.Server; office: Office; port: number; close: () => Promise<void> }> {
  const office = new Office(opts.dataDir ?? DATA_DIR, opts.runner);
  const clients = new Set<http.ServerResponse>();

  // Live updates: the whole (small) state after changes, throttled; events and brain changes as they happen.
  let pending: NodeJS.Timeout | null = null;
  const push = (type: string, data: unknown) => {
    const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
  };
  office.on('change', () => {
    if (pending) return;
    pending = setTimeout(() => {
      pending = null;
      push('state', office.snapshot());
    }, 150);
  });
  office.on('event', (e) => push('event', e));
  office.on('brain', () => push('brain', {}));

  const brainView = () => {
    const d = office.brain.data;
    return { ...d, clips: d.clips.map((c) => ({ ...c, screenshots: c.screenshots.map((s) => ({ name: s, url: `/uploads/${encodeURIComponent(s)}` })) })) };
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const p = url.pathname;
    const m = (re: RegExp) => re.exec(p);
    let r: RegExpExecArray | null;
    try {
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) return sendFile(req, res, path.join(WEB_DIR, 'index.html'));
      if (req.method === 'GET' && (r = m(/^\/web\/([\w.-]+)$/))) return sendFile(req, res, path.join(WEB_DIR, r[1]!));
      if (req.method === 'GET' && (r = m(/^\/uploads\/([^/]+)$/))) {
        const file = safeJoin(office.brain.uploads, decodeURIComponent(r[1]!));
        if (!file || !fs.existsSync(file)) throw new HttpError(404, 'not found');
        return sendFile(req, res, file);
      }
      if (req.method === 'GET' && (r = m(/^\/brands\/(.+)$/))) {
        // The art director's work (logos, mascot sheets and poses) shown in inbox cards.
        const file = safeJoin(opts.brandsDir ?? BRANDS_DIR, decodeURIComponent(r[1]!));
        if (!file || !fs.existsSync(file) || !fs.statSync(file).isFile()) throw new HttpError(404, 'not found');
        return sendFile(req, res, file);
      }
      if (req.method === 'GET' && p === '/api/state') return sendJson(res, 200, office.snapshot());
      if (req.method === 'GET' && p === '/api/stream') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
        res.write(`event: state\ndata: ${JSON.stringify(office.snapshot())}\n\n`);
        clients.add(res);
        const ping = setInterval(() => res.write(': ping\n\n'), 20_000);
        req.on('close', () => {
          clearInterval(ping);
          clients.delete(res);
        });
        return;
      }
      if (req.method === 'POST' && p === '/api/command') {
        const body = await readJsonBody(req);
        const atts = Array.isArray(body.attachments) ? body.attachments.map(String).slice(0, 20) : [];
        return sendJson(res, 200, office.command(String(body.text ?? ''), atts));
      }
      if (req.method === 'POST' && p === '/api/attachments') {
        // A file dropped or pasted in the chat, as a data URL; stored until a message uses it.
        const body = await readJsonBody(req, 22 * 1024 * 1024);
        const data = /^data:[^;,]*(?:;[^;,]*)*;base64,(.*)$/s.exec(String(body.data ?? ''));
        if (!data || typeof body.name !== 'string') throw new HttpError(400, 'send name and data (a base64 data URL)');
        const bytes = Buffer.from(data[1]!, 'base64');
        if (bytes.length > 15 * 1024 * 1024) throw new HttpError(400, 'files up to 15 MB');
        const att = office.brain.saveAttachment(body.name, bytes);
        return sendJson(res, 201, { ...att, url: `/uploads/${encodeURIComponent(att.file)}` });
      }
      if (req.method === 'POST' && p === '/api/control') {
        const { action } = await readJsonBody(req);
        if (action === 'pause') office.pause();
        else if (action === 'stop') office.stopAll();
        else if (action === 'resume') office.resume();
        else throw new HttpError(400, 'action must be pause, stop or resume');
        return sendJson(res, 200, { paused: office.paused });
      }
      if (req.method === 'POST' && (r = m(/^\/api\/tasks\/(task_[0-9a-f]+)\/(retry|cancel)$/))) {
        if (r[2] === 'retry') office.retry(r[1]!);
        else office.cancel(r[1]!);
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && (r = m(/^\/api\/inbox\/(inbox_[0-9a-f]+)$/))) {
        const body = await readJsonBody(req);
        const picked = Array.isArray(body.picked) ? body.picked.map(String) : undefined;
        return sendJson(res, 200, office.answer(r[1]!, { picked, text: typeof body.text === 'string' ? body.text : undefined, dismiss: body.dismiss === true }));
      }

      // ---------------------------------------------------------- the brain
      if (req.method === 'GET' && p === '/api/brain') return sendJson(res, 200, brainView());
      if (req.method === 'POST' && p === '/api/brain/clips') {
        const body = await readJsonBody(req);
        const clip = office.brain.addClip(body);
        if (body.analyze !== false) office.newClips([clip.id]);
        office.emit('brain');
        return sendJson(res, 201, clip);
      }
      if (req.method === 'POST' && p === '/api/brain/import') {
        // Pasted CSV / spreadsheet rows (YouTube Studio or TikTok exports, or a hand-made sheet).
        const body = await readJsonBody(req, 2 * 1024 * 1024);
        const rows = parseClipCsv(String(body.csv ?? ''));
        if (!rows.length) throw new HttpError(400, 'paste a header row and at least one data row');
        const added: string[] = [];
        const skipped: string[] = [];
        for (const [i, row] of rows.entries()) {
          try {
            added.push(office.brain.addClip({ platform: body.platform, project: body.project, ...row }).id);
          } catch (e) {
            skipped.push(`row ${i + 2}: ${(e as Error).message}`);
          }
        }
        if (added.length && body.analyze !== false) office.newClips(added);
        office.emit('brain');
        return sendJson(res, 200, { added, skipped });
      }
      if ((req.method === 'PATCH' || req.method === 'DELETE') && (r = m(/^\/api\/brain\/clips\/(clip_[0-9a-f]+)$/))) {
        if (req.method === 'DELETE') office.brain.deleteClip(r[1]!);
        else office.brain.updateClip(r[1]!, await readJsonBody(req));
        office.emit('brain');
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'POST' && (r = m(/^\/api\/brain\/clips\/(clip_[0-9a-f]+)\/screenshots$/))) {
        const body = await readJsonBody(req, 12 * 1024 * 1024);
        const dataUrl = /^data:image\/(png|jpe?g|webp);base64,(.+)$/.exec(String(body.data ?? ''));
        if (!dataUrl) throw new HttpError(400, 'send the screenshot as a PNG/JPEG/WebP data URL');
        const name = office.brain.addScreenshot(r[1]!, Buffer.from(dataUrl[2]!, 'base64'), dataUrl[1]!);
        if (body.analyze !== false) office.newClips([r[1]!]);
        office.emit('brain');
        return sendJson(res, 201, { name, url: `/uploads/${encodeURIComponent(name)}` });
      }
      if (req.method === 'POST' && (r = m(/^\/api\/brain\/insights\/(ins_[0-9a-f]+)\/retire$/))) {
        office.brain.retireInsight(r[1]!);
        office.brain.save();
        office.emit('brain');
        return sendJson(res, 200, { ok: true });
      }
      throw new HttpError(404, 'not found');
    } catch (err) {
      const status = err instanceof HttpError ? err.status : /^no |only |say |a clip needs|screenshots must|can't attach/.test((err as Error).message) ? 400 : 500;
      if (!res.headersSent) sendJson(res, status, { error: (err as Error).message });
    }
  });

  await new Promise<void>((resolve) => server.listen(opts.port, opts.host ?? '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return {
    server,
    office,
    port,
    close: async () => {
      office.stopAll();
      for (const c of clients) c.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// `tsx office/server.ts [--port 8770]`
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  loadEnv();
  const i = process.argv.indexOf('--port');
  const port = i > 0 ? Number(process.argv[i + 1]) : 8770;
  const { port: bound } = await startOfficeServer({ port });
  console.log(`The office is open: http://localhost:${bound}`);
}
