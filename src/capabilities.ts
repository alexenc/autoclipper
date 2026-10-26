import { exec, findBinary, ToolError } from './tools.js';
import { findWhisper } from './whisper.js';

const DEFAULT_WHISPER_MODEL = 'ggml-large-v3-turbo.bin';

export interface ToolInfo {
  path: string;
  version: string;
}

export interface GpuInfo {
  name: string;
  vramMiB: number;
  driver: string;
  cuda: string | null;
}

export interface Capabilities {
  node: string;
  platform: string;
  ffmpeg: ToolInfo | null;
  ffprobe: ToolInfo | null;
  gpu: GpuInfo | null;
  /** ffmpeg was built with the h264_nvenc encoder. */
  nvenc: boolean;
  /** ffmpeg lists `cuda` among its hwaccels. */
  cudaHwaccel: boolean;
  /** whisper.cpp CLI + default model, for the transcript detector. */
  whisper: { cli: string; model: string } | null;
  /** Why something is missing, for the summary. */
  notes: string[];
}

async function probeTool(name: string, notes: string[]): Promise<ToolInfo | null> {
  const bin = findBinary(name);
  if (!bin) {
    notes.push(`${name} not found (PATH, ${name.toUpperCase()}_PATH, or ./tools/ffmpeg/bin)`);
    return null;
  }
  const res = await exec(bin, ['-version']);
  if (res.code !== 0) {
    notes.push(`${name} at ${bin} failed to run: ${res.stderr.trim().split('\n')[0] ?? ''}`);
    return null;
  }
  const version = /version\s+(\S+)/.exec(res.stdout)?.[1] ?? 'unknown';
  return { path: bin, version };
}

async function probeGpu(notes: string[]): Promise<GpuInfo | null> {
  const smi = findBinary('nvidia-smi');
  if (!smi) {
    notes.push('nvidia-smi not found: no NVIDIA GPU, models will run on CPU');
    return null;
  }
  const q = await exec(smi, ['--query-gpu=name,memory.total,driver_version', '--format=csv,noheader,nounits']);
  const line = q.stdout.trim().split(/\r?\n/)[0];
  if (q.code !== 0 || !line) {
    notes.push(`nvidia-smi failed: ${q.stderr.trim()}`);
    return null;
  }
  const [name = 'unknown', vram = '0', driver = 'unknown'] = line.split(',').map((s) => s.trim());
  const full = await exec(smi, []);
  // Older drivers print "CUDA Version: 12.4", newer ones "CUDA UMD Version: 13.3".
  const cuda = /CUDA (?:UMD )?Version:\s*([\d.]+)/.exec(full.stdout)?.[1] ?? null;
  return { name, vramMiB: Number(vram), driver, cuda };
}

export async function detectCapabilities(): Promise<Capabilities> {
  const notes: string[] = [];
  const [ffmpeg, ffprobe, gpu] = await Promise.all([
    probeTool('ffmpeg', notes),
    probeTool('ffprobe', notes),
    probeGpu(notes),
  ]);

  let nvenc = false;
  let cudaHwaccel = false;
  if (ffmpeg) {
    const [enc, hw] = await Promise.all([
      exec(ffmpeg.path, ['-hide_banner', '-encoders']),
      exec(ffmpeg.path, ['-hide_banner', '-hwaccels']),
    ]);
    nvenc = /\bh264_nvenc\b/.test(enc.stdout);
    cudaHwaccel = /^\s*cuda\s*$/m.test(hw.stdout);
  }

  const w = findWhisper(DEFAULT_WHISPER_MODEL);
  const whisper = 'missing' in w ? null : { cli: w.cli, model: w.modelPath };
  if ('missing' in w) notes.push(`${w.missing}: transcript detector and captions unavailable`);

  return { node: process.version, platform: `${process.platform}-${process.arch}`, ffmpeg, ffprobe, gpu, nvenc, cudaHwaccel, whisper, notes };
}

const INSTALL_HINT =
  'Install ffmpeg (e.g. the gyan.dev "release-essentials" build), then add its bin folder to PATH, ' +
  'set FFMPEG_PATH / FFPROBE_PATH, or unzip it into ./tools/ffmpeg.';

export function requireTool(caps: Capabilities, name: 'ffmpeg' | 'ffprobe'): string {
  const info = caps[name];
  if (!info) throw new ToolError(`${name} is required but was not found. ${INSTALL_HINT}`);
  return info.path;
}
