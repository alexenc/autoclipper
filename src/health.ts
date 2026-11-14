import fs from 'node:fs';
import path from 'node:path';
import type { Capabilities } from './capabilities.js';
import { findClaudeCode } from './claude_code.js';
import { findYtDlp } from './download.js';
import { TOOLS_DIR } from './paths.js';
import { MUSIC_DIR } from './music.js';
import { loadLibrary, STOCK_DIR } from './stock.js';

/** One tool the install needs (required) or can use (optional). `fix` is null when ok. */
export interface ToolHealth {
  name: string;
  ok: boolean;
  required: boolean;
  detail: string;
  fix: string | null;
}

/** An optional feature; ok = configured. Details say "set"/"not set", never a secret's value. */
export interface FeatureHealth {
  name: string;
  ok: boolean;
  detail: string;
  fix: string | null;
}

export interface Health {
  /** Every required tool is present. */
  ok: boolean;
  tools: ToolHealth[];
  features: FeatureHealth[];
}

/** Where to look for things; defaults are the real install (tests point them at fakes). */
export interface HealthLocations {
  ytDlp?: () => string | null;
  claudeCode?: (env: NodeJS.ProcessEnv) => string | null;
  faceModel?: string;
  musicDir?: string;
  stockDir?: string;
}

/** Same file as faces.ts's ULTRAFACE_MODEL; not imported so doctor works even if onnxruntime won't load. */
const ULTRAFACE_MODEL = path.join(TOOLS_DIR, 'models', 'ultraface-rfb-320.onnx');
const SETUP = 'Run scripts\\setup.ps1 again';
const AUDIO = /\.(mp3|ogg|wav|flac|m4a|aac|opus)$/i;
const isSet = (env: NodeJS.ProcessEnv, k: string) => Boolean(env[k]?.trim());
const setWord = (env: NodeJS.ProcessEnv, k: string) => `${k} ${isSet(env, k) ? 'set' : 'not set'}`;

/**
 * What works and what doesn't on this install, with one plain-language fix per gap. Cheap: only
 * file checks on top of the already-detected capabilities (no process is spawned).
 */
export function checkHealth(caps: Capabilities, env: NodeJS.ProcessEnv = process.env, loc: HealthLocations = {}): Health {
  const tool = (name: string, required: boolean, ok: boolean, detail: string, fix: string): ToolHealth => ({ name, ok, required, detail, fix: ok ? null : fix });
  const feature = (name: string, ok: boolean, detail: string, fix: string): FeatureHealth => ({ name, ok, detail, fix: ok ? null : fix });

  const nodeMajor = Number(/^v?(\d+)/.exec(caps.node)?.[1] ?? 0);
  const ytDlp = (loc.ytDlp ?? findYtDlp)();
  const faceModel = loc.faceModel ?? ULTRAFACE_MODEL;
  const gpu = caps.gpu ? `${caps.gpu.name}` : 'no NVIDIA GPU, transcription uses the CPU (slower)';
  const tools: ToolHealth[] = [
    tool('Node.js 22+', true, nodeMajor >= 22, `${caps.node} (${caps.platform})`,
      `Install Node.js 22 or newer (INSTALL.md, "Download the tools") or ${SETUP.toLowerCase()} to put it in tools\\node.`),
    tool('ffmpeg', true, Boolean(caps.ffmpeg), caps.ffmpeg ? `${caps.ffmpeg.version} at ${caps.ffmpeg.path}` : 'not found',
      `${SETUP} (or follow INSTALL.md, "Download the tools") so tools\\ffmpeg\\bin\\ffmpeg.exe exists.`),
    tool('ffprobe', true, Boolean(caps.ffprobe), caps.ffprobe ? `${caps.ffprobe.version} at ${caps.ffprobe.path}` : 'not found',
      `${SETUP} (or follow INSTALL.md, "Download the tools") so tools\\ffmpeg\\bin\\ffprobe.exe exists.`),
    tool('whisper.cpp + model (captions, transcript cuts)', true, Boolean(caps.whisper),
      caps.whisper ? `${path.basename(caps.whisper.model)} with ${caps.whisper.cli}` : (caps.notes.find((n) => /whisper/.test(n)) ?? 'not found').replace(/: transcript detector.*$/, ''),
      `${SETUP} (or follow INSTALL.md, "Download the tools") to get tools\\whisper\\whisper-cli.exe and tools\\whisper-models\\ggml-large-v3-turbo.bin.`),
    tool('yt-dlp ("Add video from YouTube")', false, Boolean(ytDlp), ytDlp ?? 'not found',
      `${SETUP} (or follow INSTALL.md, "Download the tools") so tools\\yt-dlp\\yt-dlp.exe exists.`),
    tool('Face model (follow-the-speaker framing)', false, fs.existsSync(faceModel), fs.existsSync(faceModel) ? faceModel : `missing ${faceModel}`,
      `${SETUP} (or follow INSTALL.md, "Download the tools") to save the face model as tools\\models\\ultraface-rfb-320.onnx.`),
    tool('NVIDIA GPU (faster transcription)', false, Boolean(caps.gpu), gpu,
      'Nothing to do unless this PC has an NVIDIA card: then update its driver from nvidia.com; clipper works without one.'),
  ];

  const claude = (loc.claudeCode ?? findClaudeCode)(env);
  const musicDir = loc.musicDir ?? MUSIC_DIR;
  const music = fs.existsSync(musicDir) ? fs.readdirSync(musicDir).filter((f) => AUDIO.test(f)).length : 0;
  const stock = loadLibrary(loc.stockDir ?? STOCK_DIR).length;
  const either = (a: string, b: string) => isSet(env, a) || isSet(env, b);
  const both = (a: string, b: string) => isSet(env, a) && isSet(env, b);
  const keys = 'add it to the .env file in the clipper folder (INSTALL.md, "Settings and keys")';
  const features: FeatureHealth[] = [
    feature('Stock B-roll search', either('PIXABAY_API_KEY', 'PEXELS_API_KEY'), `${setWord(env, 'PIXABAY_API_KEY')}, ${setWord(env, 'PEXELS_API_KEY')}`,
      `Get a free Pixabay or Pexels API key and ${keys}.`),
    feature('YouTube upload', both('YOUTUBE_CLIENT_ID', 'YOUTUBE_CLIENT_SECRET'), `${setWord(env, 'YOUTUBE_CLIENT_ID')}, ${setWord(env, 'YOUTUBE_CLIENT_SECRET')}`,
      `Create the YouTube client described in docs\\UPLOAD.md and ${keys}.`),
    feature('TikTok upload', both('TIKTOK_CLIENT_KEY', 'TIKTOK_CLIENT_SECRET'), `${setWord(env, 'TIKTOK_CLIENT_KEY')}, ${setWord(env, 'TIKTOK_CLIENT_SECRET')}`,
      `Create the TikTok app described in docs\\UPLOAD.md and ${keys}.`),
    feature('Claude features (virality score, optimize, motion studio)', Boolean(claude),
      `${claude ? `Claude Code at ${claude}` : 'Claude Code not found'}; ${setWord(env, 'CLAUDE_CODE_OAUTH_TOKEN')}${isSet(env, 'CLAUDE_CODE_OAUTH_TOKEN') ? '' : ' (signing in with `claude` also works)'}`,
      'Install Claude Code from claude.com/claude-code and sign in once by running `claude`, or set CLAUDE_CODE_BIN in .env to where claude.exe is.'),
    feature('Voice for narrated intros', either('ELEVENLABS_API_KEY', 'GEMINI_API_KEY'), `${setWord(env, 'ELEVENLABS_API_KEY')}, ${setWord(env, 'GEMINI_API_KEY')}`,
      `Get an ElevenLabs or Gemini API key and ${keys}.`),
    feature('Background music', music > 0, `${music} track file(s) in ${musicDir}`,
      'Download the tracks listed in music\\tracks.json into the music folder (INSTALL.md, "Media that isn\'t in git").'),
    feature('Stock library', stock > 0, `${stock} clip(s) in ${loc.stockDir ?? STOCK_DIR}`,
      'Run `npm run clipper -- stock fetch` once a stock key is set (INSTALL.md, "Media that isn\'t in git").'),
  ];

  return { ok: tools.every((t) => t.ok || !t.required), tools, features };
}
