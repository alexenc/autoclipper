/** A fake YouTube + TikTok API for upload tests: records every request, never touches the network. */
export interface FakeCall {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  bytes: number;
}

export function fakePlatforms() {
  const calls: FakeCall[] = [];
  let statusPolls = 0;
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
  const ok = (data: unknown) => json({ data, error: { code: 'ok', message: '' } });

  const fetchImpl = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = String(input);
    const method = init.method ?? 'GET';
    const body = init.body;
    const text = typeof body === 'string' ? body : '';
    const bytes = body instanceof Uint8Array ? body.byteLength : text.length;
    calls.push({ method, url, headers: Object.fromEntries(Object.entries((init.headers ?? {}) as Record<string, string>)), body: text, bytes });
    const u = new URL(url);

    if (u.host === 'oauth2.googleapis.com') {
      return json({ access_token: 'ya-access', refresh_token: 'ya-refresh', expires_in: 3600, scope: 'youtube.upload youtube.readonly' });
    }
    if (u.pathname === '/youtube/v3/channels') return json({ items: [{ snippet: { title: 'Test Channel' } }] });
    if (u.pathname === '/upload/youtube/v3/videos') return new Response('', { status: 200, headers: { Location: 'https://upload.example/yt-session' } });
    if (url === 'https://upload.example/yt-session') return json({ id: 'yt123', status: { privacyStatus: 'private', uploadStatus: 'uploaded' } });

    if (u.pathname === '/v2/oauth/token/') {
      return json({ access_token: 'tt-access', refresh_token: 'tt-refresh-2', expires_in: 86400, refresh_expires_in: 31536000, open_id: 'oid-1', scope: 'user.info.basic,video.publish', token_type: 'Bearer' });
    }
    if (u.pathname === '/v2/user/info/') return ok({ user: { display_name: 'TT Tester' } });
    if (u.pathname === '/v2/post/publish/creator_info/query/') return ok({ creator_nickname: 'TT Tester', privacy_level_options: ['SELF_ONLY'] });
    if (u.pathname === '/v2/post/publish/video/init/' || u.pathname === '/v2/post/publish/inbox/video/init/') {
      return ok({ publish_id: 'p_1', upload_url: 'https://upload.example/tt' });
    }
    if (url === 'https://upload.example/tt') return new Response(null, { status: 201 });
    if (u.pathname === '/v2/post/publish/status/fetch/') {
      statusPolls++;
      return ok({ status: statusPolls < 2 ? 'PROCESSING_UPLOAD' : 'PUBLISH_COMPLETE' });
    }
    return json({ error: { message: `fake: no route for ${method} ${url}` } }, 404);
  }) as typeof fetch;

  return { fetchImpl, calls };
}

export const FAKE_ENV = { YOUTUBE_CLIENT_ID: 'yt-client', YOUTUBE_CLIENT_SECRET: 'yt-secret', TIKTOK_CLIENT_KEY: 'tt-key', TIKTOK_CLIENT_SECRET: 'tt-secret' };
