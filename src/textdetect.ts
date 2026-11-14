import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runFfmpeg } from './ffmpeg.js';
import { createOcr, PSM, type OcrResult } from './ocr.js';

/**
 * Burned-in text where our captions go: the bottom band of the source frame (lower thirds,
 * "Total intervenciones: 3.000€"). Captions on top of it are unreadable, so such clips use the
 * split layout, whose captions sit higher and whose banner covers that band.
 */
export interface BurnedText {
  found: boolean;
  /** Frames (of `samples`) where text was read. */
  hits: number;
  samples: number;
  /** The clearest text read, for the review UI. */
  example: string;
}

/** Bottom band of the frame checked for text (fractions of the height). */
export const TEXT_BAND = { top: 0.7, bottom: 0.97 };

/** Is this OCR result real text: at least 2 words of 3+ letters, read with confidence? */
export function looksLikeText(r: OcrResult, minConfidence = 55): boolean {
  const words = r.text.split(/\s+/).filter((w) => /[A-Za-zÀ-ÿ]{3,}/.test(w));
  return words.length >= 2 && r.confidence >= minConfidence;
}

/** Sample `samples` frames across [start, end) of `video` and look for text in the bottom band. */
export async function detectBurnedText(ffmpeg: string, video: string, start: number, end: number, samples = 6): Promise<BurnedText> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-text-'));
  const ocr = await createOcr({ workers: 2, psm: PSM.SPARSE_TEXT });
  try {
    const len = end - start;
    const files: string[] = [];
    for (let i = 0; i < samples; i++) {
      const t = start + (len * (i + 0.5)) / samples;
      const file = path.join(dir, `f${i}.png`);
      const crop = `crop=iw:ih*${(TEXT_BAND.bottom - TEXT_BAND.top).toFixed(2)}:0:ih*${TEXT_BAND.top},scale=iw*2:-2,format=gray`;
      await runFfmpeg(ffmpeg, ['-y', '-ss', t.toFixed(2), '-i', video, '-frames:v', '1', '-vf', crop, file]);
      if (fs.existsSync(file)) files.push(file);
    }
    const results = await Promise.all(files.map((f) => ocr.recognize(f)));
    const texts = results.filter((r) => looksLikeText(r));
    const best = [...texts].sort((a, b) => b.confidence - a.confidence)[0];
    return { found: texts.length >= 2, hits: texts.length, samples: files.length, example: best ? best.text.replace(/\s+/g, ' ').slice(0, 80) : '' };
  } finally {
    await ocr.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
