import fs from 'node:fs';

export interface WavInfo {
  audioFormat: number;
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
  dataOffset: number;
  dataBytes: number;
}

/** Parse RIFF/WAVE headers (fmt + data chunks), skipping LIST and other chunks. */
export function readWavInfo(file: string): WavInfo {
  const fileSize = fs.statSync(file).size;
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(Math.min(65536, fileSize));
  try {
    fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  if (head.toString('ascii', 0, 4) !== 'RIFF' || head.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error(`${file} is not a RIFF/WAVE file`);
  }

  let fmt: Omit<WavInfo, 'dataOffset' | 'dataBytes'> | null = null;
  let off = 12;
  while (off + 8 <= head.length) {
    const id = head.toString('ascii', off, off + 4);
    const size = head.readUInt32LE(off + 4);
    if (id === 'fmt ') {
      fmt = {
        audioFormat: head.readUInt16LE(off + 8),
        channels: head.readUInt16LE(off + 10),
        sampleRate: head.readUInt32LE(off + 12),
        bitsPerSample: head.readUInt16LE(off + 22),
      };
    } else if (id === 'data') {
      if (!fmt) throw new Error(`${file}: data chunk before fmt chunk`);
      const dataOffset = off + 8;
      // Streamed WAVs may leave the size as 0 or 0xFFFFFFFF; fall back to the file size.
      const dataBytes = size === 0 || size === 0xffffffff ? fileSize - dataOffset : Math.min(size, fileSize - dataOffset);
      return { ...fmt, dataOffset, dataBytes };
    }
    off += 8 + size + (size % 2);
  }
  throw new Error(`${file}: no data chunk found`);
}

/** Read the 16-bit mono samples between `startS` and `endS` (clamped to the file). */
export function readPcmRange(file: string, startS: number, endS: number): { samples: Int16Array; sampleRate: number } {
  const info = readWavInfo(file);
  const first = Math.max(0, Math.floor(startS * info.sampleRate));
  const last = Math.min(info.dataBytes / 2, Math.ceil(endS * info.sampleRate));
  const count = Math.max(0, last - first);
  const buf = Buffer.alloc(count * 2);
  const fd = fs.openSync(file, 'r');
  try {
    fs.readSync(fd, buf, 0, buf.length, info.dataOffset + first * 2);
  } finally {
    fs.closeSync(fd);
  }
  return { samples: new Int16Array(buf.buffer, buf.byteOffset, count), sampleRate: info.sampleRate };
}

/** Loudness (dBFS RMS) of each [start, end] span, read from one contiguous slice of the WAV. */
export function spanLoudnessDb(file: string, spans: Array<{ start: number; end: number }>): number[] {
  if (!spans.length) return [];
  const lo = Math.min(...spans.map((s) => s.start));
  const hi = Math.max(...spans.map((s) => s.end));
  const { samples, sampleRate } = readPcmRange(file, lo, hi);
  return spans.map((s) => {
    const a = Math.max(0, Math.floor((s.start - lo) * sampleRate));
    const b = Math.min(samples.length, Math.max(a + 1, Math.ceil((s.end - lo) * sampleRate)));
    let acc = 0;
    for (let i = a; i < b; i++) {
      const v = samples[i]! / 32768;
      acc += v * v;
    }
    const rms = Math.sqrt(acc / Math.max(1, b - a));
    return rms > 0 ? Math.max(-90, 20 * Math.log10(rms)) : -90;
  });
}

/**
 * Stream a 16-bit PCM mono WAV and return the RMS (full scale = 1) of each
 * consecutive `windowS`-second window. The last window may be partial.
 */
export async function rmsWindows(file: string, windowS: number): Promise<{ rms: Float64Array; sampleRate: number }> {
  const info = readWavInfo(file);
  if (info.audioFormat !== 1 || info.bitsPerSample !== 16 || info.channels !== 1) {
    throw new Error(
      `${file}: expected 16-bit PCM mono, got format=${info.audioFormat} bits=${info.bitsPerSample} channels=${info.channels}`,
    );
  }
  const win = Math.max(1, Math.round(info.sampleRate * windowS));
  const out = new Float64Array(Math.ceil(info.dataBytes / 2 / win) + 1);
  let idx = 0;
  let acc = 0;
  let cnt = 0;
  let carry: Buffer | null = null;

  const stream = fs.createReadStream(file, {
    start: info.dataOffset,
    end: info.dataOffset + info.dataBytes - 1,
    highWaterMark: 1 << 20,
  });
  for await (const raw of stream as AsyncIterable<Buffer>) {
    const chunk: Buffer = carry ? Buffer.concat([carry, raw]) : raw;
    const usable = chunk.length - (chunk.length % 2);
    carry = usable < chunk.length ? chunk.subarray(usable) : null;
    // Copy into an aligned buffer so we can view it as Int16.
    const samples = new Int16Array(chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + usable));
    for (let i = 0; i < samples.length; i++) {
      const v = samples[i]! / 32768;
      acc += v * v;
      if (++cnt === win) {
        out[idx++] = Math.sqrt(acc / cnt);
        acc = 0;
        cnt = 0;
      }
    }
  }
  if (cnt > 0) out[idx++] = Math.sqrt(acc / cnt);
  return { rms: out.subarray(0, idx), sampleRate: info.sampleRate };
}
