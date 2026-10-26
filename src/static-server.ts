import http from 'node:http';
import { safeJoin, sendFile } from './http-util.js';

/**
 * Read-only static server for `root` (work/), bound to localhost. Supports HTTP Range so
 * <video> can seek. Paths outside `root` are refused.
 */
export function serveStatic(root: string, port: number, index: () => string): Promise<http.Server> {
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(req.method === 'HEAD' ? undefined : index());
      return;
    }
    const file = safeJoin(root, decodeURIComponent(url.pathname));
    if (!file) {
      res.writeHead(404, { 'Content-Type': 'text/plain' }).end('not found');
      return;
    }
    sendFile(req, res, file);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => resolve(server));
  });
}
