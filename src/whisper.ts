import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { TOOLS_DIR } from './paths.js';
import { findBinary } from './tools.js';
import type { Segment, Transcript, Word } from './transcript.js';

export interface WhisperSetup {
  cli: string;
  modelPath: string;
}

export function whisperModelPath(model: string): string {
  return path.isAbsolute(model) ? model : path.join(TOOLS_DIR, 'whisper-models', model);
}

/** Locate whisper-cli and the model file; null with a reason when missing. */
export function findWhisper(model: string): WhisperSetup | { missing: string } {
  const cli = findBinary('whisper-cli') ?? firstExisting([path.join(TOOLS_DIR, 'whisper', exe('whisper-cli'))]);
  if (!cli) return { missing: 'whisper-cli not found (PATH, WHISPER_CLI_PATH, or ./tools/whisper)' };
  const modelPath = whisperModelPath(model);
  if (!fs.existsSync(modelPath)) return { missing: `whisper model not found at ${modelPath}` };
  return { cli, modelPath };
}

const exe = (n: string) => (process.platform === 'win32' ? `${n}.exe` : n);
const firstExisting = (paths: string[]) => paths.find((p) => fs.existsSync(p)) ?? null;

interface WjToken {
  text: string;
  offsets?: { from: number; to: number };
  p?: number;
  t_dtw?: number;
}
interface WjSegment {
  offsets: { from: number; to: number };
  text: string;
  tokens?: WjToken[];
}
interface WhisperJson {
  result?: { language?: string };
  transcription: WjSegment[];
}

const isSpecial = (t: string) => /^\s*(\[_|<\|)/.test(t);

/**
 * Turn whisper.cpp `-ojf` output into words. A token that starts with a space starts a new
 * word; others (sub-words, punctuation) attach to the current one. Word start uses the DTW
 * time when present (centiseconds), otherwise the token offset (ms).
 */
export function parseWhisperJson(json: WhisperJson, model: string, durationS: number): Transcript {
  const segments: Segment[] = [];
  for (const seg of json.transcription) {
    const words: Word[] = [];
    let cur: { text: string; start: number; end: number; ps: number[] } | null = null;
    const push = () => {
      if (cur && cur.text.trim()) {
        words.push({ w: cur.text.trim(), start: cur.start, end: cur.end, p: cur.ps.reduce((a, b) => a + b, 0) / cur.ps.length });
      }
      cur = null;
    };
    for (const tok of seg.tokens ?? []) {
      if (!tok.text || isSpecial(tok.text)) continue;
      const from = (tok.offsets?.from ?? seg.offsets.from) / 1000;
      const to = (tok.offsets?.to ?? seg.offsets.to) / 1000;
      const start = tok.t_dtw !== undefined && tok.t_dtw >= 0 ? tok.t_dtw / 100 : from;
      if (!cur || /^\s/.test(tok.text)) {
        push();
        cur = { text: tok.text, start, end: Math.max(to, start), ps: [tok.p ?? 1] };
      } else {
        cur.text += tok.text;
        cur.end = Math.max(cur.end, to);
        cur.ps.push(tok.p ?? 1);
      }
    }
    push();
    // DTW start times are better than token offsets, so end each word where the next one starts (bounded).
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!;
      const next = words[i + 1];
      if (next && next.start > w.start) w.end = Math.min(Math.max(w.end, w.start + 0.05), next.start);
      if (w.end <= w.start) w.end = w.start + 0.15;
    }
    if (words.length) {
      segments.push({ start: words[0]!.start, end: words[words.length - 1]!.end, text: seg.text.trim(), words });
    }
  }
  return { language: json.result?.language ?? 'unknown', model, durationS, segments };
}

/** Built-in punctuated prompts per language for `whisper.prompt: auto`. */
const AUTO_PROMPTS: Record<string, string> = {
  es: 'Hola, bienvenidos al podcast. Hoy hablamos de inversión. ¿Por qué es importante? Porque cambia todo. Vamos con ello.',
  en: "Hi, welcome to the podcast. Today we're talking about investing. Why does it matter? Because it changes everything. Let's go.",
};

export function resolvePrompt(prompt: string | null, language: string | null): string | null {
  if (prompt !== 'auto') return prompt;
  return language ? (AUTO_PROMPTS[language] ?? null) : null;
}

export interface TranscribeOptions {
  setup: WhisperSetup;
  language: string | null;
  dtw: string | null;
  prompt: string | null;
  maxContext: number;
  durationS: number;
  onProgress?: (fraction: number) => void;
}

/** Run whisper-cli on a 16 kHz mono WAV and parse its full JSON output. */
export async function transcribe(wav: string, outPrefix: string, opts: TranscribeOptions): Promise<Transcript> {
  const args = [
    '-m', opts.setup.modelPath,
    '-f', wav,
    '-l', opts.language ?? 'auto',
    '-ojf', '-of', outPrefix,
    '-pp',
    // DTW word timings are incompatible with flash attention (~20% slower without it).
    ...(opts.dtw ? ['-nfa', '--dtw', opts.dtw] : []),
    ...(opts.prompt ? ['--prompt', opts.prompt] : []),
    '-mc', String(opts.maxContext),
  ];
  const stderrTail: string[] = [];
  const code = await new Promise<number>((resolve, reject) => {
    const child = spawn(opts.setup.cli, args, { windowsHide: true, cwd: path.dirname(opts.setup.cli) });
    child.stdout.resume();
    child.stderr.setEncoding('utf8').on('data', (d: string) => {
      for (const line of d.split(/\r?\n/)) {
        const m = /progress\s*=\s*(\d+)%/.exec(line);
        if (m) opts.onProgress?.(Number(m[1]) / 100);
        else if (line.trim()) stderrTail.push(line);
      }
      if (stderrTail.length > 60) stderrTail.splice(0, stderrTail.length - 60);
    });
    child.on('error', reject);
    child.on('close', (c) => resolve(c ?? -1));
  });
  const jsonFile = `${outPrefix}.json`;
  if (code !== 0 || !fs.existsSync(jsonFile)) {
    throw new Error(`whisper-cli exited with ${code}:\n${stderrTail.join('\n')}`);
  }
  const json = JSON.parse(fs.readFileSync(jsonFile, 'utf8')) as WhisperJson;
  return parseWhisperJson(json, path.basename(opts.setup.modelPath), opts.durationS);
}
