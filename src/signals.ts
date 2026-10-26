import fs from 'node:fs';
import path from 'node:path';
import type { PointEvent, ScoreTimeline } from './detectors/base.js';

/** Cache metadata stored next to the raw timeline in signals/<detector>.json. */
export interface SignalMeta {
  detector: string;
  configHash: string;
  version: number;
  length: number;
  events: PointEvent[];
  wallS: number;
  stats?: Record<string, number>;
}

function signalPaths(workDir: string, name: string): { bin: string; json: string } {
  const dir = path.join(workDir, 'signals');
  return { bin: path.join(dir, `${name}.f32`), json: path.join(dir, `${name}.json`) };
}

export function writeFloat32(file: string, arr: Float32Array): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength));
}

/** Float32 little-endian, one value per second. */
export function readFloat32(file: string): Float32Array {
  const buf = fs.readFileSync(file);
  return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
}

export function saveSignal(workDir: string, timeline: ScoreTimeline, meta: Omit<SignalMeta, 'length' | 'events'>): void {
  const p = signalPaths(workDir, meta.detector);
  writeFloat32(p.bin, timeline.scores);
  const full: SignalMeta = { ...meta, length: timeline.scores.length, events: timeline.events };
  fs.writeFileSync(p.json, JSON.stringify(full, null, 2));
}

export function loadSignalMeta(workDir: string, name: string): SignalMeta | null {
  const p = signalPaths(workDir, name);
  if (!fs.existsSync(p.json) || !fs.existsSync(p.bin)) return null;
  return JSON.parse(fs.readFileSync(p.json, 'utf8')) as SignalMeta;
}

export function loadSignal(workDir: string, name: string): { timeline: ScoreTimeline; meta: SignalMeta } | null {
  const meta = loadSignalMeta(workDir, name);
  if (!meta) return null;
  const scores = readFloat32(signalPaths(workDir, name).bin);
  return { timeline: { scores, events: meta.events }, meta };
}
