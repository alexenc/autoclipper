import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { Publisher } from '../src/publish/index.js';
import { loadTokens, saveTokens } from '../src/publish/oauth.js';
import { tiktokChunks } from '../src/publish/tiktok.js';
import { youtubeTitle } from '../src/publish/youtube.js';
import { FAKE_ENV, fakePlatforms } from './fake-platforms.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-publish-'));
const clipFile = (dir: string, bytes = 1000) => {
  const f = path.join(dir, 'clip.mp4');
  fs.writeFileSync(f, Buffer.alloc(bytes, 7));
  return f;
};
const token = (account: string, expiresIn = 3600_000) => ({ accessToken: 'saved-access', refreshToken: 'saved-refresh', expiresAt: Date.now() + expiresIn, scope: '', account, connectedAt: '' });

describe('helpers', () => {
  it('splits TikTok uploads into 5-64 MB chunks with the remainder in the last one', () => {
    expect(tiktokChunks(3_000_000)).toEqual({ chunkSize: 3_000_000, count: 1 });
    expect(tiktokChunks(64 * 1024 * 1024)).toEqual({ chunkSize: 64 * 1024 * 1024, count: 1 });
    expect(tiktokChunks(105 * 1024 * 1024)).toEqual({ chunkSize: 10 * 1024 * 1024, count: 10 });
  });

  it('keeps YouTube titles legal', () => {
    expect(youtubeTitle('  <b>Hola</b>  mundo ')).toBe('bHola/b mundo');
    expect(youtubeTitle('x'.repeat(150))).toHaveLength(100);
    expect(youtubeTitle('<>')).toBe('Short');
  });
});

describe('Publisher', () => {
  it('reports what is missing before anything is configured', async () => {
    const p = new Publisher({ secretsDir: tmp(), env: {}, fetchImpl: fakePlatforms().fetchImpl });
    const accounts = await p.accounts();
    expect(accounts.map((a) => [a.platform, a.configured, a.connected])).toEqual([
      ['youtube', false, false],
      ['tiktok', false, false],
    ]);
    expect(accounts[0]!.needs).toEqual(['YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET']);
    await expect(p.connect('youtube')).rejects.toThrow(/YOUTUBE_CLIENT_ID/);
  });

  it('connects YouTube through the loopback redirect with PKCE and saves the tokens', async () => {
    const secrets = tmp();
    const fake = fakePlatforms();
    const p = new Publisher({ secretsDir: secrets, env: FAKE_ENV, fetchImpl: fake.fetchImpl });
    const { authUrl, done } = await p.connect('youtube');
    const q = new URL(authUrl).searchParams;
    expect(q.get('client_id')).toBe('yt-client');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('access_type')).toBe('offline');
    expect(q.get('redirect_uri')).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback\/$/);
    expect((await p.accounts())[0]!.pending).toBe(true);

    // The browser comes back from Google's consent page.
    const page = await fetch(`${q.get('redirect_uri')}?state=${q.get('state')}&code=auth-code`);
    expect(await page.text()).toContain('Connected');
    const tokens = await done;
    expect(tokens.account).toBe('Test Channel');
    expect(loadTokens('youtube', secrets)).toMatchObject({ accessToken: 'ya-access', refreshToken: 'ya-refresh' });
    const exchange = fake.calls.find((c) => c.url.includes('oauth2.googleapis.com'))!;
    expect(exchange.body).toContain('code=auth-code');
    expect(exchange.body).toContain('code_verifier=');
    expect((await p.accounts())[0]).toMatchObject({ connected: true, account: 'Test Channel', pending: false, privacyOptions: ['private', 'unlisted', 'public'] });
  });

  it('rejects a redirect whose state does not match', async () => {
    const p = new Publisher({ secretsDir: tmp(), env: FAKE_ENV, fetchImpl: fakePlatforms().fetchImpl });
    const { authUrl, done } = await p.connect('tiktok');
    const q = new URL(authUrl).searchParams;
    expect(q.get('code_challenge')).toMatch(/^[0-9a-f]{64}$/); // TikTok wants hex SHA-256
    expect(q.get('redirect_uri')).toMatch(/^http:\/\/localhost:\d+\/callback\/$/);
    const redirect = q.get('redirect_uri')!.replace('localhost', '127.0.0.1');
    await fetch(`${redirect}?state=forged&code=x`).then((r) => r.text());
    await expect(done).rejects.toThrow(/state mismatch/);
    expect((await p.accounts())[1]!.error).toMatch(/state mismatch/);
  });

  it('uploads to YouTube as a resumable upload with the chosen privacy', async () => {
    const dir = tmp();
    const fake = fakePlatforms();
    saveTokens('youtube', token('Test Channel'), dir);
    const p = new Publisher({ secretsDir: dir, env: FAKE_ENV, fetchImpl: fake.fetchImpl });
    const rec = await p.publish('youtube', { file: clipFile(dir), title: 'Mi título', description: 'desc #Shorts', tags: ['inversion'], privacy: 'private' });
    expect(rec).toMatchObject({ platform: 'youtube', ok: true, id: 'yt123', url: 'https://youtube.com/shorts/yt123', privacy: 'private', account: 'Test Channel' });
    const init = fake.calls.find((c) => c.url.includes('/upload/youtube/v3/videos'))!;
    expect(init.headers.Authorization).toBe('Bearer saved-access');
    expect(init.headers['X-Upload-Content-Length']).toBe('1000');
    expect(JSON.parse(init.body)).toMatchObject({ snippet: { title: 'Mi título', tags: ['inversion'] }, status: { privacyStatus: 'private', selfDeclaredMadeForKids: false } });
    expect(fake.calls.find((c) => c.method === 'PUT')!.bytes).toBe(1000);
    expect((await p.publish('youtube', { file: clipFile(dir), title: 't', description: '', tags: [], privacy: 'everyone' })).error).toMatch(/privacy/);
  });

  it('refreshes an expired token before uploading', async () => {
    const dir = tmp();
    const fake = fakePlatforms();
    saveTokens('youtube', token('Test Channel', -1000), dir);
    const p = new Publisher({ secretsDir: dir, env: FAKE_ENV, fetchImpl: fake.fetchImpl });
    expect((await p.publish('youtube', { file: clipFile(dir), title: 't', description: '', tags: [], privacy: 'private' })).ok).toBe(true);
    expect(fake.calls[0]!.body).toContain('grant_type=refresh_token');
    expect(loadTokens('youtube', dir)!.accessToken).toBe('ya-access');
  });

  it('direct-posts to TikTok: creator info, init, chunk upload, status polling', async () => {
    const dir = tmp();
    const fake = fakePlatforms();
    saveTokens('tiktok', token('TT Tester'), dir);
    const p = new Publisher({ secretsDir: dir, env: FAKE_ENV, fetchImpl: fake.fetchImpl });
    expect((await p.accounts())[1]).toMatchObject({ connected: true, privacyOptions: ['SELF_ONLY'], mode: 'direct' });

    const rec = await p.publish('tiktok', { file: clipFile(dir, 2048), title: 'Hola', description: '', tags: ['inversion inmobiliaria'], privacy: 'SELF_ONLY' }, { pollMs: 1 });
    expect(rec).toMatchObject({ platform: 'tiktok', ok: true, privacy: 'SELF_ONLY', status: 'PUBLISH_COMPLETE', id: 'p_1' });
    const init = JSON.parse(fake.calls.find((c) => c.url.endsWith('/video/init/'))!.body);
    expect(init).toMatchObject({
      post_info: { title: 'Hola #inversioninmobiliaria', privacy_level: 'SELF_ONLY' },
      source_info: { source: 'FILE_UPLOAD', video_size: 2048, chunk_size: 2048, total_chunk_count: 1 },
    });
    expect(fake.calls.find((c) => c.method === 'PUT')!.headers['Content-Range']).toBe('bytes 0-2047/2048');

    // Privacy levels the account doesn't offer are refused before uploading.
    const bad = await p.publish('tiktok', { file: clipFile(dir), title: 'x', description: '', tags: [], privacy: 'PUBLIC_TO_EVERYONE' }, { pollMs: 1 });
    expect(bad).toMatchObject({ ok: false });
    expect(bad.error).toMatch(/does not allow privacy/);
  });

  it('sends TikTok drafts to the inbox in inbox mode', async () => {
    const dir = tmp();
    const fake = fakePlatforms();
    saveTokens('tiktok', token('TT Tester'), dir);
    const p = new Publisher({ secretsDir: dir, env: { ...FAKE_ENV, TIKTOK_POST_MODE: 'inbox' }, fetchImpl: fake.fetchImpl });
    expect((await p.accounts())[1]!.privacyOptions).toEqual(['draft']);
    const rec = await p.publish('tiktok', { file: clipFile(dir), title: 'x', description: '', tags: [], privacy: 'draft' }, { pollMs: 1 });
    expect(rec).toMatchObject({ ok: true, privacy: 'draft' });
    expect(fake.calls.some((c) => c.url.endsWith('/inbox/video/init/'))).toBe(true);
  });

  it('disconnect deletes the saved tokens', async () => {
    const dir = tmp();
    saveTokens('tiktok', token('TT Tester'), dir);
    new Publisher({ secretsDir: dir, env: FAKE_ENV, fetchImpl: fakePlatforms().fetchImpl }).disconnect('tiktok');
    expect(loadTokens('tiktok', dir)).toBeNull();
  });
});
