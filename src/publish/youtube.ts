import fs from 'node:fs';
import { postForm, type FetchLike, type TokenSet } from './oauth.js';

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const UPLOAD_URL = 'https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status';
/** Upload, plus read-only so we can show which channel is connected. */
export const YOUTUBE_SCOPES = ['https://www.googleapis.com/auth/youtube.upload', 'https://www.googleapis.com/auth/youtube.readonly'];

export const YOUTUBE_PRIVACY = ['private', 'unlisted', 'public'] as const;
export type YoutubePrivacy = (typeof YOUTUBE_PRIVACY)[number];

export interface YoutubeCreds {
  clientId: string;
  clientSecret: string;
}

export function youtubeAuthUrl(creds: YoutubeCreds, redirectUri: string, state: string, challenge: string): string {
  const u = new URL(AUTH_URL);
  u.search = new URLSearchParams({
    client_id: creds.clientId,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: YOUTUBE_SCOPES.join(' '),
    access_type: 'offline',
    prompt: 'consent select_account',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  }).toString();
  return u.toString();
}

async function channelName(fetchImpl: FetchLike, accessToken: string): Promise<string> {
  const res = await fetchImpl('https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true', { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) return 'YouTube channel';
  const body = (await res.json()) as { items?: Array<{ snippet?: { title?: string } }> };
  return body.items?.[0]?.snippet?.title ?? 'YouTube account (no channel yet)';
}

export async function youtubeExchange(fetchImpl: FetchLike, creds: YoutubeCreds, code: string, redirectUri: string, verifier: string): Promise<TokenSet> {
  const t = await postForm(fetchImpl, TOKEN_URL, {
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    code,
    code_verifier: verifier,
    grant_type: 'authorization_code',
    redirect_uri: redirectUri,
  });
  if (!t.refresh_token) throw new Error('Google returned no refresh token; remove Clipper from your Google account permissions and connect again');
  const accessToken = String(t.access_token);
  return {
    accessToken,
    refreshToken: String(t.refresh_token),
    expiresAt: Date.now() + Number(t.expires_in ?? 3600) * 1000,
    scope: String(t.scope ?? ''),
    account: await channelName(fetchImpl, accessToken),
    connectedAt: new Date().toISOString(),
  };
}

export async function youtubeRefresh(fetchImpl: FetchLike, creds: YoutubeCreds, tokens: TokenSet): Promise<TokenSet> {
  const t = await postForm(fetchImpl, TOKEN_URL, { client_id: creds.clientId, client_secret: creds.clientSecret, refresh_token: tokens.refreshToken, grant_type: 'refresh_token' });
  return { ...tokens, accessToken: String(t.access_token), expiresAt: Date.now() + Number(t.expires_in ?? 3600) * 1000 };
}

/** YouTube titles: max 100 chars, no angle brackets. */
export function youtubeTitle(title: string): string {
  const clean = title.replace(/[<>]/g, '').replace(/\s+/g, ' ').trim() || 'Short';
  return clean.length > 100 ? `${clean.slice(0, 99).trimEnd()}…` : clean;
}

export interface YoutubeUploadResult {
  id: string;
  url: string;
  privacy: string;
  uploadStatus: string;
}

/**
 * Resumable upload of one vertical clip (≤ 3 min, 9:16, so YouTube lists it as a Short).
 * Unverified API projects can only upload private videos until Google audits them.
 */
export async function youtubeUpload(
  fetchImpl: FetchLike,
  accessToken: string,
  opts: { file: string; title: string; description: string; tags: string[]; privacy: YoutubePrivacy; language?: string; onProgress?: (f: number, label: string) => void },
): Promise<YoutubeUploadResult> {
  const size = fs.statSync(opts.file).size;
  opts.onProgress?.(0.05, 'starting YouTube upload');
  const init = await fetchImpl(UPLOAD_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json; charset=UTF-8',
      'X-Upload-Content-Length': String(size),
      'X-Upload-Content-Type': 'video/mp4',
    },
    body: JSON.stringify({
      snippet: {
        title: youtubeTitle(opts.title),
        description: opts.description.slice(0, 5000),
        tags: opts.tags.slice(0, 30),
        categoryId: '22',
        ...(opts.language ? { defaultLanguage: opts.language, defaultAudioLanguage: opts.language } : {}),
      },
      status: { privacyStatus: opts.privacy, selfDeclaredMadeForKids: false },
    }),
  });
  if (!init.ok) throw new Error(`YouTube upload init failed (${init.status}): ${await errorText(init)}`);
  const location = init.headers.get('location');
  if (!location) throw new Error('YouTube upload init returned no upload URL');

  opts.onProgress?.(0.2, `uploading ${(size / 1e6).toFixed(1)} MB to YouTube`);
  const put = await fetchImpl(location, { method: 'PUT', headers: { 'Content-Type': 'video/mp4', 'Content-Length': String(size) }, body: fs.readFileSync(opts.file) });
  if (!put.ok) throw new Error(`YouTube upload failed (${put.status}): ${await errorText(put)}`);
  const video = (await put.json()) as { id: string; status?: { privacyStatus?: string; uploadStatus?: string } };
  opts.onProgress?.(1, 'uploaded to YouTube');
  return { id: video.id, url: `https://youtube.com/shorts/${video.id}`, privacy: video.status?.privacyStatus ?? opts.privacy, uploadStatus: video.status?.uploadStatus ?? 'uploaded' };
}

async function errorText(res: Response): Promise<string> {
  const text = await res.text().catch(() => '');
  try {
    const e = (JSON.parse(text) as { error?: { message?: string; errors?: Array<{ reason?: string }> } }).error;
    if (e) return [e.errors?.[0]?.reason, e.message].filter(Boolean).join(': ');
  } catch {
    /* not JSON */
  }
  return text.slice(0, 300) || res.statusText;
}
