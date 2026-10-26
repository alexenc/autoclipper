import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { ROOT } from '../paths.js';

export type Platform = 'youtube' | 'tiktok';
export const PLATFORMS: Platform[] = ['youtube', 'tiktok'];

/** Saved OAuth tokens for one platform account (.secrets/<platform>.json, git-ignored). */
export interface TokenSet {
  accessToken: string;
  refreshToken: string;
  /** ms since epoch. */
  expiresAt: number;
  scope: string;
  /** Display name of the connected channel / account, so the UI can show which one it is. */
  account: string;
  /** TikTok user id. */
  openId?: string;
  connectedAt: string;
}

export const SECRETS_DIR = path.join(ROOT, '.secrets');

export function loadTokens(platform: Platform, dir = SECRETS_DIR): TokenSet | null {
  const f = path.join(dir, `${platform}.json`);
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as TokenSet) : null;
}

export function saveTokens(platform: Platform, tokens: TokenSet, dir = SECRETS_DIR): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${platform}.json`), JSON.stringify(tokens, null, 2), { mode: 0o600 });
}

export function deleteTokens(platform: Platform, dir = SECRETS_DIR): void {
  fs.rmSync(path.join(dir, `${platform}.json`), { force: true });
}

/** PKCE verifier (43-128 unreserved chars) and its S256 challenge, base64url (Google) or hex (TikTok). */
export function pkce(): { verifier: string; challengeB64: string; challengeHex: string } {
  const verifier = crypto.randomBytes(48).toString('base64url');
  const digest = crypto.createHash('sha256').update(verifier).digest();
  return { verifier, challengeB64: digest.toString('base64url'), challengeHex: digest.toString('hex') };
}

export const randomState = () => crypto.randomBytes(16).toString('hex');

/**
 * One-shot loopback listener for an OAuth redirect (the desktop-app flow both Google and TikTok
 * allow). Listens on 127.0.0.1 (and ::1 when available) on a free port, resolves with the code
 * once the browser comes back with the matching state, then closes.
 */
export async function startLoopback(opts: { host: 'localhost' | '127.0.0.1'; callbackPath: string; state: string; timeoutMs?: number }): Promise<{
  redirectUri: string;
  code: Promise<string>;
  cancel: () => void;
}> {
  const servers: http.Server[] = [];
  let settle!: { resolve: (c: string) => void; reject: (e: Error) => void };
  const code = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
  code.catch(() => {}); // callers may cancel without awaiting
  const close = () => {
    for (const s of servers) {
      s.close();
      s.closeAllConnections();
    }
  };
  const page = (title: string, body: string) =>
    `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;padding:40px;background:#111;color:#eee"><h2>${title}</h2><p>${body}</p>`;

  const handler: http.RequestListener = (req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    if (url.pathname !== opts.callbackPath) {
      res.writeHead(404).end();
      return;
    }
    const err = url.searchParams.get('error');
    const c = url.searchParams.get('code');
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    if (url.searchParams.get('state') !== opts.state) {
      res.end(page('Sign-in failed', 'The response did not match this sign-in attempt. Start again from Clipper.'));
      settle.reject(new Error('OAuth state mismatch'));
    } else if (err || !c) {
      res.end(page('Sign-in cancelled', `The platform returned: ${(err ?? 'no code').replace(/[<>&]/g, '')}. You can close this tab.`));
      settle.reject(new Error(`authorization failed: ${err ?? 'no code'} ${url.searchParams.get('error_description') ?? ''}`.trim()));
    } else {
      res.end(page('Connected', 'Clipper received the authorization. You can close this tab.'));
      settle.resolve(c);
    }
    setTimeout(close, 100);
  };

  const first = http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    first.once('error', reject);
    first.listen(0, '127.0.0.1', () => resolve());
  });
  servers.push(first);
  const port = (first.address() as { port: number }).port;
  // "localhost" may resolve to ::1 in the browser: listen there too when IPv6 is available.
  if (opts.host === 'localhost') {
    const v6 = http.createServer(handler);
    await new Promise<void>((resolve) => {
      v6.once('error', () => resolve());
      v6.listen(port, '::1', () => {
        servers.push(v6);
        resolve();
      });
    });
  }
  const timer = setTimeout(() => {
    settle.reject(new Error('sign-in timed out (10 min)'));
    close();
  }, opts.timeoutMs ?? 10 * 60_000);
  code.finally(() => clearTimeout(timer)).catch(() => {});
  return {
    redirectUri: `http://${opts.host}:${port}${opts.callbackPath}`,
    code,
    cancel: () => {
      settle.reject(new Error('sign-in cancelled'));
      close();
    },
  };
}

export type FetchLike = typeof fetch;

/** POST x-www-form-urlencoded and parse JSON; throws with the platform's error text. */
export async function postForm(fetchImpl: FetchLike, url: string, form: Record<string, string>): Promise<Record<string, unknown>> {
  const res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() });
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok || body.error) {
    const msg = typeof body.error === 'object' ? JSON.stringify(body.error) : [body.error, body.error_description].filter(Boolean).join(': ');
    throw new Error(`${new URL(url).host} token request failed (${res.status}): ${msg || res.statusText}`);
  }
  return body;
}
