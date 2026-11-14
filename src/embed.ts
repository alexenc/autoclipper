import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import ort from 'onnxruntime-node';
import { TOOLS_DIR } from './paths.js';

/**
 * Local sentence embeddings for "meaning" search inside a video. The model is multilingual-e5-small
 * (Spanish + English in one space, 384 dims) run on the CPU through onnxruntime-node, which the face
 * tracker already uses: no new dependency and nothing leaves the machine. It is optional: without
 * the files, search falls back to keywords + the concept lists (src/search_lexicon.ts).
 *
 * Files (from huggingface.co/Xenova/multilingual-e5-small) go in tools/models/multilingual-e5-small/:
 * onnx/model_quantized.onnx (or model.onnx) saved as model_quantized.onnx, plus tokenizer.json.
 */
export const EMBED_MODEL_DIR = path.join(TOOLS_DIR, 'models', 'multilingual-e5-small');
/** Bump when tokenisation or pooling changes, so cached vectors are rebuilt. */
export const EMBED_VERSION = 1;
const MAX_TOKENS = 256;
const BATCH = 16;

export interface Embedder {
  /** Identifies the vectors on disk (model + version). */
  name: string;
  /** Unit-length vectors, one per text. */
  embed(texts: string[], kind: 'query' | 'passage'): Promise<Float32Array[]>;
}

export interface EmbedModelFiles {
  model: string;
  tokenizer: string;
}

/** The model files when installed, else null. */
export function findEmbedModel(dir = EMBED_MODEL_DIR): EmbedModelFiles | null {
  const tokenizer = path.join(dir, 'tokenizer.json');
  const model = ['model_quantized.onnx', 'model.onnx'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
  return model && fs.existsSync(tokenizer) ? { model, tokenizer } : null;
}

// ---------------------------------------------------------------- tokenizer (SentencePiece unigram)

interface TokenizerJson {
  model: { type: string; vocab: Array<[string, number]>; unk_id?: number };
}

/**
 * XLM-RoBERTa's SentencePiece unigram tokenizer, read from a Hugging Face tokenizer.json: NFKC,
 * spaces become "▁" (one in front of every word), then the highest-scoring split of each word into
 * vocabulary pieces (Viterbi). Wrapped in <s> ... </s>.
 */
export class UnigramTokenizer {
  private pieces = new Map<string, { id: number; score: number }>();
  private maxPieceLen = 1;
  private unkScore: number;
  readonly bos: number;
  readonly eos: number;
  readonly pad: number;
  readonly unk: number;

  constructor(json: TokenizerJson) {
    if (json.model?.type !== 'Unigram') throw new Error(`expected a Unigram tokenizer, got ${json.model?.type}`);
    let min = 0;
    json.model.vocab.forEach(([piece, score], id) => {
      this.pieces.set(piece, { id, score });
      this.maxPieceLen = Math.max(this.maxPieceLen, [...piece].length);
      min = Math.min(min, score);
    });
    this.maxPieceLen = Math.min(this.maxPieceLen, 32);
    this.unkScore = min - 10;
    const id = (p: string, d: number) => this.pieces.get(p)?.id ?? d;
    this.bos = id('<s>', 0);
    this.pad = id('<pad>', 1);
    this.eos = id('</s>', 2);
    this.unk = json.model.unk_id ?? id('<unk>', 3);
  }

  static fromFile(file: string): UnigramTokenizer {
    return new UnigramTokenizer(JSON.parse(fs.readFileSync(file, 'utf8')) as TokenizerJson);
  }

  /** Token ids with <s> and </s>, at most `maxLen` in total. */
  encode(text: string, maxLen = MAX_TOKENS): number[] {
    const clean = text.normalize('NFKC').replace(/\s+/g, ' ').trim();
    const ids: number[] = [this.bos];
    if (clean) {
      for (const word of `▁${clean.replace(/ /g, '▁')}`.split(/(?=▁)/)) {
        for (const id of this.viterbi(word)) {
          if (ids.length >= maxLen - 1) break;
          ids.push(id);
        }
      }
    }
    ids.push(this.eos);
    return ids;
  }

  private viterbi(word: string): number[] {
    const chars = [...word];
    const n = chars.length;
    const best = new Float64Array(n + 1).fill(-Infinity);
    const from = new Int32Array(n + 1).fill(-1);
    const idAt = new Int32Array(n + 1).fill(-1);
    best[0] = 0;
    for (let i = 0; i < n; i++) {
      if (best[i] === -Infinity) continue;
      let piece = '';
      for (let j = i; j < Math.min(n, i + this.maxPieceLen); j++) {
        piece += chars[j];
        const p = this.pieces.get(piece);
        if (p && best[i]! + p.score > best[j + 1]!) {
          best[j + 1] = best[i]! + p.score;
          from[j + 1] = i;
          idAt[j + 1] = p.id;
        }
      }
      // A character no piece covers becomes <unk>.
      if (best[i]! + this.unkScore > best[i + 1]!) {
        best[i + 1] = best[i]! + this.unkScore;
        from[i + 1] = i;
        idAt[i + 1] = this.unk;
      }
    }
    const out: number[] = [];
    for (let k = n; k > 0; k = from[k]!) out.push(idAt[k]!);
    out.reverse();
    // Consecutive unknowns are one <unk>, as in SentencePiece.
    return out.filter((id, i) => id !== this.unk || out[i - 1] !== this.unk);
  }
}

// ---------------------------------------------------------------- model

/** Load multilingual-e5-small (mean-pooled, normalised; "query: " / "passage: " prefixes). */
export async function loadE5Embedder(files: EmbedModelFiles): Promise<Embedder> {
  const tok = UnigramTokenizer.fromFile(files.tokenizer);
  // Half the cores: searches run while renders may be using the rest.
  const session = await ort.InferenceSession.create(files.model, { logSeverityLevel: 3, intraOpNumThreads: Math.max(1, Math.floor(os.cpus().length / 2)) });
  const hash = crypto.createHash('sha1').update(`${fs.statSync(files.model).size}`).digest('hex').slice(0, 8);
  const name = `e5small-${path.basename(files.model, '.onnx')}-${hash}-v${EMBED_VERSION}`;
  const embedBatch = async (texts: string[]): Promise<Float32Array[]> => {
    const enc = texts.map((t) => tok.encode(t));
    const len = Math.max(...enc.map((e) => e.length));
    const ids = new BigInt64Array(texts.length * len).fill(BigInt(tok.pad));
    const mask = new BigInt64Array(texts.length * len);
    enc.forEach((e, b) => e.forEach((id, i) => {
      ids[b * len + i] = BigInt(id);
      mask[b * len + i] = 1n;
    }));
    const dims = [texts.length, len];
    const feeds: Record<string, ort.Tensor> = {};
    for (const n of session.inputNames) {
      if (n === 'input_ids') feeds[n] = new ort.Tensor('int64', ids, dims);
      else if (n === 'attention_mask') feeds[n] = new ort.Tensor('int64', mask, dims);
      else if (n === 'token_type_ids') feeds[n] = new ort.Tensor('int64', new BigInt64Array(texts.length * len), dims);
      else throw new Error(`embedding model wants an unknown input "${n}"`);
    }
    const out = await session.run(feeds);
    const hidden = (out.last_hidden_state ?? out[session.outputNames[0]!])!;
    const [, seq, dim] = hidden.dims as number[];
    const data = hidden.data as Float32Array;
    return enc.map((e, b) => {
      // Mean over the real tokens, then unit length.
      const v = new Float32Array(dim!);
      for (let i = 0; i < e.length; i++) for (let d = 0; d < dim!; d++) v[d]! += data[(b * seq! + i) * dim! + d]!;
      return normalize(v);
    });
  };
  return {
    name,
    async embed(texts, kind) {
      const prefixed = texts.map((t) => `${kind}: ${t}`);
      const out: Float32Array[] = [];
      for (let i = 0; i < prefixed.length; i += BATCH) out.push(...(await embedBatch(prefixed.slice(i, i + BATCH))));
      return out;
    },
  };
}

export function normalize(v: Float32Array): Float32Array {
  let n = 0;
  for (const x of v) n += x * x;
  n = Math.sqrt(n) || 1;
  for (let i = 0; i < v.length; i++) v[i]! /= n;
  return v;
}

export function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

// ---------------------------------------------------------------- vectors on disk

/**
 * Passage vectors for one video, cached in `<dir>/<embedder>.f32` (+ .json with the key). The key
 * is a hash of the passage texts: a new transcript or a different split re-embeds, nothing else does.
 */
export async function cachedVectors(dir: string, embedder: Embedder, texts: string[], onProgress?: (f: number) => void): Promise<Float32Array[]> {
  const key = crypto.createHash('sha1').update(texts.join('\n')).digest('hex');
  const bin = path.join(dir, `${embedder.name}.f32`);
  const meta = path.join(dir, `${embedder.name}.json`);
  if (fs.existsSync(bin) && fs.existsSync(meta)) {
    const m = JSON.parse(fs.readFileSync(meta, 'utf8')) as { key: string; count: number; dims: number };
    if (m.key === key && m.count === texts.length) {
      const buf = fs.readFileSync(bin);
      const all = new Float32Array(buf.buffer, buf.byteOffset, buf.byteLength / 4);
      if (all.length === m.count * m.dims) return Array.from({ length: m.count }, (_, i) => all.slice(i * m.dims, (i + 1) * m.dims));
    }
  }
  const out: Float32Array[] = [];
  const step = 64;
  for (let i = 0; i < texts.length; i += step) {
    out.push(...(await embedder.embed(texts.slice(i, i + step), 'passage')));
    onProgress?.(Math.min(1, (i + step) / texts.length));
  }
  const dims = out[0]?.length ?? 0;
  const all = new Float32Array(out.length * dims);
  out.forEach((v, i) => all.set(v, i * dims));
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(`${bin}.tmp`, Buffer.from(all.buffer, all.byteOffset, all.byteLength));
  fs.renameSync(`${bin}.tmp`, bin);
  fs.writeFileSync(meta, JSON.stringify({ key, count: out.length, dims, at: new Date().toISOString() }));
  return out;
}
