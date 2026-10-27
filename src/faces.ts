import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ort from 'onnxruntime-node';
import { runFfmpeg } from './ffmpeg.js';
import { TOOLS_DIR } from './paths.js';

export const ULTRAFACE_MODEL = path.join(TOOLS_DIR, 'models', 'ultraface-rfb-320.onnx');
export const DET_W = 320;
export const DET_H = 240;

/** Face box in normalised frame coordinates (0..1). */
export interface Face {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  score: number;
}

export const faceCenterX = (f: Face) => (f.x1 + f.x2) / 2;
export const faceCenterY = (f: Face) => (f.y1 + f.y2) / 2;

function iou(a: Face, b: Face): number {
  const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
  const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
  const inter = ix * iy;
  const union = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
  return union > 0 ? inter / union : 0;
}

export function nms(faces: Face[], iouThreshold = 0.3, maxFaces = 10): Face[] {
  const kept: Face[] = [];
  for (const f of [...faces].sort((a, b) => b.score - a.score)) {
    if (kept.length >= maxFaces) break;
    if (kept.every((k) => iou(k, f) < iouThreshold)) kept.push(f);
  }
  return kept;
}

let session: Promise<ort.InferenceSession> | null = null;

/** UltraFace RFB-320 (MIT): 320x240 RGB in, 4420 priors with decoded corner boxes out. */
export async function detectFaces(rgb: Uint8Array, threshold = 0.7): Promise<Face[]> {
  if (!fs.existsSync(ULTRAFACE_MODEL)) throw new Error(`face model missing: ${ULTRAFACE_MODEL}`);
  session ??= ort.InferenceSession.create(ULTRAFACE_MODEL, { logSeverityLevel: 3 });
  const s = await session;
  const plane = DET_W * DET_H;
  const input = new Float32Array(3 * plane);
  for (let i = 0; i < plane; i++) {
    input[i] = (rgb[i * 3]! - 127) / 128;
    input[plane + i] = (rgb[i * 3 + 1]! - 127) / 128;
    input[2 * plane + i] = (rgb[i * 3 + 2]! - 127) / 128;
  }
  const out = await s.run({ input: new ort.Tensor('float32', input, [1, 3, DET_H, DET_W]) });
  const scores = out.scores!.data as Float32Array;
  const boxes = out.boxes!.data as Float32Array;
  const faces: Face[] = [];
  for (let i = 0; i < scores.length / 2; i++) {
    const p = scores[i * 2 + 1]!;
    if (p < threshold) continue;
    const clamp = (v: number) => Math.min(1, Math.max(0, v));
    faces.push({ x1: clamp(boxes[i * 4]!), y1: clamp(boxes[i * 4 + 1]!), x2: clamp(boxes[i * 4 + 2]!), y2: clamp(boxes[i * 4 + 3]!), score: p });
  }
  return nms(faces);
}

/**
 * Decode `durS` seconds from `startS` at `fps`, stretched to DET_W x DET_H RGB (detection
 * tolerates the aspect change; boxes are normalised anyway). Returns one buffer per frame.
 */
export async function extractDetFrames(ffmpeg: string, video: string, startS: number, durS: number, fps: number): Promise<Uint8Array[]> {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-frames-')), 'frames.rgb');
  try {
    await runFfmpeg(ffmpeg, [
      '-y', '-ss', startS.toFixed(3), '-i', path.resolve(video), '-t', durS.toFixed(3), '-an',
      '-vf', `fps=${fps},scale=${DET_W}:${DET_H}`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', tmp,
    ]);
    const buf = fs.readFileSync(tmp);
    const size = DET_W * DET_H * 3;
    return Array.from({ length: Math.floor(buf.length / size) }, (_, i) => new Uint8Array(buf.buffer, buf.byteOffset + i * size, size));
  } finally {
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  }
}

/** Gray frames (one byte per pixel) at an explicit size, for lip/head motion at higher resolution. */
export async function extractGrayFrames(ffmpeg: string, video: string, startS: number, durS: number, fps: number, w: number, h: number): Promise<Uint8Array[]> {
  const tmp = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-gray-')), 'frames.gray');
  try {
    await runFfmpeg(ffmpeg, [
      '-y', '-ss', startS.toFixed(3), '-i', path.resolve(video), '-t', durS.toFixed(3), '-an',
      '-vf', `fps=${fps},scale=${w}:${h}`, '-f', 'rawvideo', '-pix_fmt', 'gray', tmp,
    ]);
    const buf = fs.readFileSync(tmp);
    const size = w * h;
    return Array.from({ length: Math.floor(buf.length / size) }, (_, i) => new Uint8Array(buf.buffer, buf.byteOffset + i * size, size));
  } finally {
    fs.rmSync(path.dirname(tmp), { recursive: true, force: true });
  }
}

/** Mean absolute difference inside a normalised rect between two gray frames of size w x h. */
export function grayMotion(a: Uint8Array, b: Uint8Array, w: number, h: number, rx1: number, ry1: number, rx2: number, ry2: number): number {
  const x1 = Math.max(0, Math.floor(rx1 * w));
  const x2 = Math.min(w, Math.ceil(rx2 * w));
  const y1 = Math.max(0, Math.floor(ry1 * h));
  const y2 = Math.min(h, Math.ceil(ry2 * h));
  let sum = 0;
  let n = 0;
  for (let y = y1; y < y2; y++) {
    const row = y * w;
    for (let x = x1; x < x2; x++) {
      sum += Math.abs(a[row + x]! - b[row + x]!);
      n++;
    }
  }
  return n ? sum / n : 0;
}

/**
 * Lip activity of one face between two gray frames: motion in the mouth area minus a share of
 * the motion in the eyes/forehead area, so head turns and nods don't count as talking.
 */
export function lipActivity(a: Uint8Array, b: Uint8Array, w: number, h: number, f: Face, headRatio: number): number {
  const fw = f.x2 - f.x1;
  const fh = f.y2 - f.y1;
  const mouth = grayMotion(a, b, w, h, f.x1 + 0.25 * fw, f.y1 + 0.62 * fh, f.x2 - 0.25 * fw, f.y1 + 0.95 * fh);
  const head = grayMotion(a, b, w, h, f.x1 + 0.2 * fw, f.y1 + 0.15 * fh, f.x2 - 0.2 * fw, f.y1 + 0.45 * fh);
  return Math.max(0, mouth - headRatio * head);
}

/**
 * Gesture (hand) activity of one face's person between two gray frames: motion in the area below
 * and beside the face, where the hands are when someone talks with them, minus a share of the
 * head-area motion (body sway, camera shake). The area stops halfway to the neighbouring faces so
 * one person's hands don't count for the other. Used only to decide who speaks, never where to frame.
 */
export function handActivity(a: Uint8Array, b: Uint8Array, w: number, h: number, f: Face, others: Face[], headRatio: number): number {
  const fw = f.x2 - f.x1;
  const fh = f.y2 - f.y1;
  const cx = (f.x1 + f.x2) / 2;
  let left = f.x1 - 1.2 * fw;
  let right = f.x2 + 1.2 * fw;
  for (const o of others) {
    const ox = (o.x1 + o.x2) / 2;
    if (ox < cx) left = Math.max(left, (ox + cx) / 2);
    else if (ox > cx) right = Math.min(right, (ox + cx) / 2);
  }
  const top = f.y2 + 0.1 * fh;
  const bottom = Math.min(1, f.y2 + 2.5 * fh);
  if (bottom - top < 0.02 || right - left < 0.02) return 0;
  const hands = grayMotion(a, b, w, h, left, top, right, bottom);
  const head = grayMotion(a, b, w, h, f.x1 + 0.2 * fw, f.y1 + 0.15 * fh, f.x2 - 0.2 * fw, f.y1 + 0.45 * fh);
  return Math.max(0, hands - headRatio * head);
}

/** Mean absolute luma difference inside a normalised rect between two RGB frames. */
export function regionMotion(a: Uint8Array, b: Uint8Array, rx1: number, ry1: number, rx2: number, ry2: number): number {
  const x1 = Math.max(0, Math.floor(rx1 * DET_W));
  const x2 = Math.min(DET_W, Math.ceil(rx2 * DET_W));
  const y1 = Math.max(0, Math.floor(ry1 * DET_H));
  const y2 = Math.min(DET_H, Math.ceil(ry2 * DET_H));
  let sum = 0;
  let n = 0;
  for (let y = y1; y < y2; y++) {
    for (let x = x1; x < x2; x++) {
      const i = (y * DET_W + x) * 3;
      const la = 0.299 * a[i]! + 0.587 * a[i + 1]! + 0.114 * a[i + 2]!;
      const lb = 0.299 * b[i]! + 0.587 * b[i + 1]! + 0.114 * b[i + 2]!;
      sum += Math.abs(la - lb);
      n++;
    }
  }
  return n ? sum / n : 0;
}

/** Whole-frame mean luma difference (shot-change fallback when no scene_cuts signal exists). */
export function frameDiff(a: Uint8Array, b: Uint8Array): number {
  return regionMotion(a, b, 0, 0, 1, 1);
}
