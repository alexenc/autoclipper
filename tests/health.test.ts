import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { Capabilities } from '../src/capabilities.js';
import { checkHealth, type HealthLocations } from '../src/health.js';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-health-'));
afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

const caps = (over: Partial<Capabilities> = {}): Capabilities => ({
  node: 'v22.11.0', platform: 'win32-x64',
  ffmpeg: { path: 'C:/t/ffmpeg.exe', version: '7.1' }, ffprobe: { path: 'C:/t/ffprobe.exe', version: '7.1' },
  gpu: null, nvenc: false, cudaHwaccel: false,
  whisper: { cli: 'C:/t/whisper-cli.exe', model: 'C:/t/ggml-large-v3-turbo.bin' }, notes: [],
  ...over,
});
/** Nothing optional installed: empty music/stock folders, no yt-dlp, no Claude Code, no face model. */
const bare: HealthLocations = {
  ytDlp: () => null, claudeCode: () => null, faceModel: path.join(root, 'none.onnx'),
  musicDir: path.join(root, 'music'), stockDir: path.join(root, 'stock'),
};

describe('checkHealth', () => {
  it('is ok with the required tools, optional gaps get a fix', () => {
    const h = checkHealth(caps(), {}, bare);
    expect(h.ok).toBe(true);
    expect(h.tools.filter((t) => t.required).every((t) => t.ok && t.fix === null)).toBe(true);
    const yt = h.tools.find((t) => t.name.startsWith('yt-dlp'))!;
    expect(yt).toMatchObject({ ok: false, required: false });
    expect(yt.fix).toMatch(/setup\.ps1/);
    expect(h.features.every((f) => !f.ok && typeof f.fix === 'string' && f.fix.length > 0)).toBe(true);
  });

  it('missing ffmpeg or an old Node is not ok, with a plain fix', () => {
    const h = checkHealth(caps({ ffmpeg: null, node: 'v20.5.0' }), {}, bare);
    expect(h.ok).toBe(false);
    const ff = h.tools.find((t) => t.name === 'ffmpeg')!;
    expect(ff).toMatchObject({ ok: false, required: true, detail: 'not found' });
    expect(ff.fix).toMatch(/INSTALL\.md|setup\.ps1/);
    expect(h.tools.find((t) => t.name.startsWith('Node'))!.ok).toBe(false);
  });

  it('missing whisper is a required gap', () => {
    const h = checkHealth(caps({ whisper: null, notes: ['whisper-cli not found (PATH, WHISPER_CLI_PATH, or ./tools/whisper): transcript detector and captions unavailable'] }), {}, bare);
    expect(h.ok).toBe(false);
    expect(h.tools.find((t) => t.name.startsWith('whisper'))!.detail).toBe('whisper-cli not found (PATH, WHISPER_CLI_PATH, or ./tools/whisper)');
  });

  it('features turn on from env keys and files, and never echo a secret', () => {
    fs.mkdirSync(bare.musicDir!, { recursive: true });
    fs.writeFileSync(path.join(bare.musicDir!, 'a.ogg'), '');
    fs.mkdirSync(path.join(bare.stockDir!, 'work'), { recursive: true });
    fs.writeFileSync(path.join(bare.stockDir!, 'work', 'c.mp4'), '');
    fs.writeFileSync(path.join(bare.stockDir!, 'library.json'), JSON.stringify([{ id: 'c', topic: 'work', file: 'work/c.mp4' }]));
    const env = {
      PEXELS_API_KEY: 'sk-pexels-v4lu31', YOUTUBE_CLIENT_ID: 'yt-id-v4lu32', YOUTUBE_CLIENT_SECRET: 'yt-v4lu33',
      TIKTOK_CLIENT_KEY: 'tt-v4lu34', CLAUDE_CODE_OAUTH_TOKEN: 'oauth-v4lu35', GEMINI_API_KEY: 'gem-v4lu36',
    };
    const h = checkHealth(caps(), env, { ...bare, claudeCode: () => 'C:/claude.exe' });
    const by = (n: string) => h.features.find((f) => f.name.startsWith(n))!;
    expect(by('Stock B-roll')).toMatchObject({ ok: true, fix: null, detail: 'PIXABAY_API_KEY not set, PEXELS_API_KEY set' });
    expect(by('YouTube').ok).toBe(true);
    expect(by('TikTok').ok).toBe(false); // secret missing
    expect(by('Claude').ok).toBe(true);
    expect(by('Voice').ok).toBe(true);
    expect(by('Background music').ok).toBe(true);
    expect(by('Stock library').ok).toBe(true);
    expect(JSON.stringify(h)).not.toMatch(/v4lu3/);
  });
});
