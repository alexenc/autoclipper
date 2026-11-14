import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createScheduler, createWorker, OEM, PSM } from 'tesseract.js';

export { PSM };
import { TOOLS_DIR } from './paths.js';

export const TESSDATA_DIR = path.join(TOOLS_DIR, 'tessdata');

export interface OcrResult {
  text: string;
  confidence: number;
}

export interface Ocr {
  recognize(image: string): Promise<OcrResult>;
  close(): Promise<void>;
}

/**
 * Tesseract (WASM, CPU) with local trained data from ./tools/tessdata, so nothing is downloaded
 * at runtime. Several workers share one scheduler for throughput.
 */
export async function createOcr(opts: { workers?: number; whitelist?: string; lang?: string; /** Page layout; default one line of text. */ psm?: PSM } = {}): Promise<Ocr> {
  const lang = opts.lang ?? 'eng';
  if (!fs.existsSync(path.join(TESSDATA_DIR, `${lang}.traineddata`))) {
    throw new Error(`OCR data missing: ${path.join(TESSDATA_DIR, `${lang}.traineddata`)} (see README: tessdata_fast)`);
  }
  const n = Math.max(1, Math.min(opts.workers ?? Math.min(4, os.cpus().length), 8));
  const scheduler = createScheduler();
  for (let i = 0; i < n; i++) {
    const worker = await createWorker(lang, OEM.LSTM_ONLY, { langPath: TESSDATA_DIR, gzip: false, cacheMethod: 'none' });
    await worker.setParameters({
      tessedit_pageseg_mode: opts.psm ?? PSM.SINGLE_LINE,
      ...(opts.whitelist ? { tessedit_char_whitelist: opts.whitelist } : {}),
    });
    scheduler.addWorker(worker);
  }
  return {
    async recognize(image) {
      const res = await scheduler.addJob('recognize', image);
      return { text: res.data.text.trim(), confidence: res.data.confidence };
    },
    close: () => scheduler.terminate(),
  };
}
