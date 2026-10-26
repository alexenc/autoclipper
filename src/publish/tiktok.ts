import fs from 'node:fs';
import { postForm, type FetchLike, type TokenSet } from './oauth.js';

const AUTH_URL = 'https://www.tiktok.com/v2/auth/authorize/';
const API = 'https://open.tiktokapis.com/v2';
export const TIKTOK_SCOPES = ['user.info.basic', 'video.upload', 'video.publish'];

export interface TiktokCreds {
  clientKey: string;
  clientSecret: string;
}

/** "direct": posted straight to the profile (video.publish). "inbox": sent as a draft to finish in the TikTok app (video.upload). */
export type TiktokMode = 'direct' | 'inbox';

export function tiktokAuthUrl(creds: TiktokCreds, redirectUri: string, state: string, challengeHex: string): string {
  const u = new URL(AUTH_URL);
  u.search = new URLSearchParams({
    client_key: creds.clientKey,
    scope: TIKTOK_SCOPES.join(','),
    response_type: 'code',
    redirect_uri: redirectUri,
    state,
    code_challenge: challengeHex,
    code_challenge_method: 'S256',
  }).toString();
  return u.toString();
}

async function api<T>(fetchImpl: FetchLike, accessToken: string, method: 'GET' | 'POST', p: string, body?: unknown): Promise<T> {
  const res = await fetchImpl(`${API}${p}`, {
    method,
    headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { 'Content-Type': 'application/json; charset=UTF-8' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = (await res.json().catch(() => ({}))) as { data?: T; error?: { code?: string; message?: string } };
  if (!res.ok || (json.error && json.error.code !== 'ok')) {
    throw new Error(`TikTok ${p} failed (${res.status}): ${json.error?.code ?? ''} ${json.error?.message ?? res.statusText}`.trim());
  }
  return json.data as T;
}

function toTokens(t: Record<string, unknown>, account: string): TokenSet {
  return {
    accessToken: String(t.access_token),
    refreshToken: String(t.refresh_token),
    expiresAt: Date.now() + Number(t.expires_in ?? 86400) * 1000,
    scope: String(t.scope ?? ''),
    account,
    openId: String(t.open_id ?? ''),
    connectedAt: new Date().toISOString(),
  };
}

export async function tiktokExchange(fetchImpl: FetchLike, creds: TiktokCreds, code: string, redirectUri: string, verifier: string): Promise<TokenSet> {
  const t = await postForm(fetchImpl, `${API}/oauth/token/`, {
    client_key: creds.clientKey,
    client_secret: creds.clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
    code_verifier: verifier,
  });
  const user = await api<{ user?: { display_name?: string } }>(fetchImpl, String(t.access_token), 'GET', '/user/info/?fields=open_id,display_name').catch(() => ({ user: undefined }));
  return toTokens(t, user.user?.display_name ?? 'TikTok account');
}

export async function tiktokRefresh(fetchImpl: FetchLike, creds: TiktokCreds, tokens: TokenSet): Promise<TokenSet> {
  const t = await postForm(fetchImpl, `${API}/oauth/token/`, { client_key: creds.clientKey, client_secret: creds.clientSecret, grant_type: 'refresh_token', refresh_token: tokens.refreshToken });
  // TikTok may rotate the refresh token: always keep the new one.
  return { ...toTokens(t, tokens.account), connectedAt: tokens.connectedAt };
}

export interface CreatorInfo {
  creator_username?: string;
  creator_nickname?: string;
  privacy_level_options: string[];
  max_video_post_duration_sec?: number;
  comment_disabled?: boolean;
  duet_disabled?: boolean;
  stitch_disabled?: boolean;
}

/** Who will post and which privacy levels they can use (required before every direct post). */
export function tiktokCreatorInfo(fetchImpl: FetchLike, accessToken: string): Promise<CreatorInfo> {
  return api<CreatorInfo>(fetchImpl, accessToken, 'POST', '/post/publish/creator_info/query/', {});
}

/** FILE_UPLOAD chunking: one chunk up to 64 MB; else 10 MB chunks with the remainder merged into the last. */
export function tiktokChunks(size: number): { chunkSize: number; count: number } {
  const MAX_SINGLE = 64 * 1024 * 1024;
  if (size <= MAX_SINGLE) return { chunkSize: size, count: 1 };
  const chunkSize = 10 * 1024 * 1024;
  return { chunkSize, count: Math.floor(size / chunkSize) };
}

export interface TiktokUploadResult {
  publishId: string;
  status: string;
  privacy: string;
  mode: TiktokMode;
  postId?: string;
  url?: string;
}

/**
 * Upload one clip from the local file. Direct posts need a privacy level the creator allows;
 * unaudited apps can only post SELF_ONLY (private) until TikTok audits them.
 */
export async function tiktokUpload(
  fetchImpl: FetchLike,
  accessToken: string,
  opts: {
    file: string;
    title: string;
    privacy: string;
    mode: TiktokMode;
    disableComment?: boolean;
    disableDuet?: boolean;
    disableStitch?: boolean;
    onProgress?: (f: number, label: string) => void;
    /** Status polling (tests shorten it). */
    pollMs?: number;
    pollTimeoutMs?: number;
  },
): Promise<TiktokUploadResult> {
  const size = fs.statSync(opts.file).size;
  const { chunkSize, count } = tiktokChunks(size);
  const source_info = { source: 'FILE_UPLOAD', video_size: size, chunk_size: chunkSize, total_chunk_count: count };

  opts.onProgress?.(0.05, 'starting TikTok upload');
  let init: { publish_id: string; upload_url: string };
  if (opts.mode === 'direct') {
    const creator = await tiktokCreatorInfo(fetchImpl, accessToken);
    if (!creator.privacy_level_options.includes(opts.privacy)) {
      throw new Error(`TikTok does not allow privacy "${opts.privacy}" for this account (allowed: ${creator.privacy_level_options.join(', ')})`);
    }
    init = await api(fetchImpl, accessToken, 'POST', '/post/publish/video/init/', {
      post_info: {
        title: opts.title.slice(0, 2200),
        privacy_level: opts.privacy,
        disable_comment: opts.disableComment ?? false,
        disable_duet: opts.disableDuet ?? false,
        disable_stitch: opts.disableStitch ?? false,
      },
      source_info,
    });
  } else {
    init = await api(fetchImpl, accessToken, 'POST', '/post/publish/inbox/video/init/', { source_info });
  }

  const fd = fs.openSync(opts.file, 'r');
  try {
    for (let i = 0; i < count; i++) {
      const first = i * chunkSize;
      const last = i === count - 1 ? size - 1 : first + chunkSize - 1;
      const buf = Buffer.alloc(last - first + 1);
      fs.readSync(fd, buf, 0, buf.length, first);
      opts.onProgress?.(0.1 + (0.7 * i) / count, `uploading to TikTok (${i + 1}/${count})`);
      const res = await fetchImpl(init.upload_url, {
        method: 'PUT',
        headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(buf.length), 'Content-Range': `bytes ${first}-${last}/${size}` },
        body: buf,
      });
      if (res.status !== 201 && res.status !== 206 && !res.ok) throw new Error(`TikTok chunk ${i + 1}/${count} failed (${res.status})`);
    }
  } finally {
    fs.closeSync(fd);
  }

  // Wait for TikTok to process it (or hand it to the inbox).
  opts.onProgress?.(0.85, 'TikTok is processing the video');
  const deadline = Date.now() + (opts.pollTimeoutMs ?? 120_000);
  let status = 'PROCESSING_UPLOAD';
  let postId: string | undefined;
  while (Date.now() < deadline) {
    const s = await api<{ status: string; fail_reason?: string; publicaly_available_post_id?: Array<string | number> }>(fetchImpl, accessToken, 'POST', '/post/publish/status/fetch/', { publish_id: init.publish_id });
    status = s.status;
    if (status === 'FAILED') throw new Error(`TikTok rejected the post: ${s.fail_reason ?? 'unknown reason'}`);
    postId = s.publicaly_available_post_id?.[0] !== undefined ? String(s.publicaly_available_post_id[0]) : undefined;
    if (status === 'PUBLISH_COMPLETE' || status === 'SEND_TO_USER_INBOX') break;
    await new Promise((r) => setTimeout(r, opts.pollMs ?? 3000));
  }
  opts.onProgress?.(1, status === 'SEND_TO_USER_INBOX' ? 'sent to your TikTok inbox' : 'posted to TikTok');
  return { publishId: init.publish_id, status, privacy: opts.mode === 'inbox' ? 'draft' : opts.privacy, mode: opts.mode, postId };
}
