import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ANALYTICS_TOKEN_FILE, loadOrCreateToken, validateUpload, writeUpload } from '../src/analytics_upload.js';
import { startReviewServer } from '../src/review/server.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('fake image data')]);
const ok = { run_date: '2026-10-30', platform: 'tiktok', video_id: '7431_abc-X', filename: 'metrics.json' };

describe('validateUpload', () => {
  it('accepts the spec file names', () => {
    for (const filename of ['tiktok_7431_abc-X_overview.png', 'tiktok_7431_abc-X_retention.png', 'tiktok_7431_abc-X_traffic.png', 'raw_item_analytics_1.json', 'metrics.json']) {
      expect(validateUpload({ ...ok, filename }).filename).toBe(filename);
    }
    expect(validateUpload({ ...ok, platform: 'youtube', video_id: 'dQw4w9WgXcQ', filename: 'youtube_dQw4w9WgXcQ_retention.png' }).platform).toBe('youtube');
  });

  it('rejects paths, reserved names, bad dates, platforms and ids', () => {
    for (const filename of ['../x', 'a/b', 'a\\b.json', 'C:x', 'CON.png', 'nul.json', '.hidden', 'youtube_7431_abc-X_overview.png', 'tiktok_other_overview.png', 'raw_.json', 'notes.txt', '']) {
      expect(() => validateUpload({ ...ok, filename }), filename).toThrow();
    }
    for (const run_date of ['2026-02-30', '2026-13-01', '26-10-30', '2026-10-30/..', '']) expect(() => validateUpload({ ...ok, run_date }), run_date).toThrow(/run_date/);
    expect(() => validateUpload({ ...ok, platform: 'instagram' })).toThrow(/platform/);
    for (const video_id of ['a.b', '.x', '..', 'a/b', '', 'x'.repeat(65)]) expect(() => validateUpload({ ...ok, video_id }), video_id).toThrow(/video_id/);
  });
});

describe('writeUpload', () => {
  let root: string;
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-analytics-'));
  });
  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  it('writes into run_date/platform_video_id and never overwrites', () => {
    const fields = validateUpload({ ...ok, filename: 'tiktok_7431_abc-X_overview.png' });
    expect(writeUpload(root, fields, PNG)).toBe('2026-10-30/tiktok_7431_abc-X/tiktok_7431_abc-X_overview.png');
    const other = Buffer.concat([PNG, Buffer.from('second')]);
    expect(writeUpload(root, fields, other)).toBe('2026-10-30/tiktok_7431_abc-X/tiktok_7431_abc-X_overview-2.png');
    const dir = path.join(root, '2026-10-30', 'tiktok_7431_abc-X');
    expect(fs.readFileSync(path.join(dir, 'tiktok_7431_abc-X_overview.png')).equals(PNG)).toBe(true);
    expect(fs.readFileSync(path.join(dir, 'tiktok_7431_abc-X_overview-2.png')).equals(other)).toBe(true);
  });

  it('keeps JSON bytes unchanged and rejects bad JSON or non-PNG bytes', () => {
    const raw = Buffer.from('{ "b": 1,\n  "a": [1, 2] }');
    const rel = writeUpload(root, validateUpload({ ...ok, filename: 'raw_retention.json' }), raw);
    expect(fs.readFileSync(path.join(root, rel)).equals(raw)).toBe(true);
    expect(() => writeUpload(root, validateUpload(ok), Buffer.from('{not json'))).toThrow(/JSON/);
    expect(() => writeUpload(root, validateUpload({ ...ok, filename: 'tiktok_7431_abc-X_traffic.png' }), Buffer.from('GIF89a'))).toThrow(/PNG/);
    expect(() => writeUpload(root, validateUpload(ok), Buffer.alloc(0))).toThrow(/empty/);
  });

  it('refuses a target folder that is a symlink or junction', (ctx) => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-outside-'));
    try {
      fs.mkdirSync(path.join(root, '2026-10-29'), { recursive: true });
      try {
        fs.symlinkSync(outside, path.join(root, '2026-10-29', 'tiktok_linked'), 'junction');
      } catch {
        return ctx.skip();
      }
      expect(() => writeUpload(root, validateUpload({ ...ok, run_date: '2026-10-29', video_id: 'linked' }), Buffer.from('{}'))).toThrow(/link/);
      expect(fs.readdirSync(outside)).toEqual([]);
    } finally {
      fs.rmSync(path.join(root, '2026-10-29'), { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
    }
  });

  it('creates the token once and reuses it', () => {
    const file = path.join(root, 'token', 'analytics-upload-token.txt');
    const token = loadOrCreateToken(file);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(loadOrCreateToken(file)).toBe(token);
  });

  it('keeps the default token in the git-ignored .secrets folder, not office/data', () => {
    expect(path.basename(path.dirname(ANALYTICS_TOKEN_FILE))).toBe('.secrets');
  });
});

describe('POST /api/analytics/upload', () => {
  let root: string;
  let base: string;
  let token: string;
  let tokenFile: string;
  let close: () => Promise<void>;
  const start = () =>
    startReviewServer({
      videosDir: path.join(root, 'videos'),
      workDir: path.join(root, 'work'),
      profilesDir: path.join(root, 'profiles'),
      ffmpeg: 'ffmpeg',
      ffprobe: 'ffprobe',
      port: 0,
      projectsFile: path.join(root, 'projects.json'),
      exportsDir: path.join(root, 'exports'),
      stockDir: path.join(root, 'stock'),
      analyticsDir: path.join(root, 'analytics'),
      analyticsTokenFile: tokenFile,
    });
  beforeAll(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-analytics-http-'));
    tokenFile = path.join(root, 'secrets', 'analytics-upload-token.txt');
    const srv = await start();
    token = fs.readFileSync(tokenFile, 'utf8').trim();
    base = `http://127.0.0.1:${srv.port}`;
    close = srv.close;
  });
  afterAll(async () => {
    await close?.();
    fs.rmSync(root, { recursive: true, force: true });
  });

  const upload = (headers: Record<string, string>, filename = 'metrics.json', body: string | Buffer = '{"views": null}') =>
    fetch(`${base}/api/analytics/upload?${new URLSearchParams({ ...ok, filename })}`, { method: 'POST', headers, body });
  const ext = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

  it('creates the token on first start and reuses it on the next', async () => {
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const again = await start();
    await again.close();
    expect(fs.readFileSync(tokenFile, 'utf8').trim()).toBe(token);
  });

  it('needs the extension Origin and the token', async () => {
    expect((await upload({ Origin: ext })).status).toBe(401);
    expect((await upload({ Origin: ext, 'X-Clipper-Token': 'f'.repeat(64) })).status).toBe(401);
    expect((await upload({ Origin: 'https://evil.example', 'X-Clipper-Token': token })).status).toBe(403);
    expect((await upload({ 'X-Clipper-Token': token })).status).toBe(403);
    expect(fs.existsSync(path.join(root, 'analytics'))).toBe(false);
  });

  it('writes the file and returns its path; bad names get a plain 400', async () => {
    const res = await upload({ Origin: ext, 'X-Clipper-Token': token });
    expect(res.status).toBe(201);
    const { path: rel } = (await res.json()) as { path: string };
    expect(rel).toBe('2026-10-30/tiktok_7431_abc-X/metrics.json');
    expect(fs.readFileSync(path.join(root, 'analytics', rel), 'utf8')).toBe('{"views": null}');
    expect(res.headers.get('access-control-allow-origin')).toBeNull();
    const bad = await upload({ Origin: ext, 'X-Clipper-Token': token }, '../evil.json');
    expect(bad.status).toBe(400);
    expect(((await bad.json()) as { error: string }).error).toBe('filename not allowed');
  });
});
