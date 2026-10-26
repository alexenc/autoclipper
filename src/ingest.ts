import fs from 'node:fs';
import path from 'node:path';
import type { VideoEntry } from './catalog.js';
import { runFfmpeg } from './ffmpeg.js';

/** Changing any of these invalidates the ingest cache. */
export const INGEST_PARAMS = {
  version: 1,
  proxyMaxHeight: 720,
  proxyPreset: 'veryfast',
  proxyCrf: 28,
  audioSampleRate: 16000,
};

export interface IngestPaths {
  proxy: string;
  audio: string;
  meta: string;
}

export function ingestPaths(workDir: string): IngestPaths {
  return {
    proxy: path.join(workDir, 'proxy.mp4'),
    audio: path.join(workDir, 'audio.wav'),
    meta: path.join(workDir, 'meta.json'),
  };
}

/**
 * One decode pass, two outputs: an H.264 proxy (max 720p, never upscaled, no audio)
 * and a 16 kHz mono PCM WAV for the audio/speech detectors. Writes to .part files
 * and renames on success so an interrupted run never leaves a half-written proxy.
 */
export async function runIngest(
  ffmpeg: string,
  video: VideoEntry,
  workDir: string,
  onProgress?: (fraction: number) => void,
): Promise<{ proxyHeight: number }> {
  if (video.audioChannels === 0) {
    throw new Error(`${video.filename} has no audio stream; the audio and transcript detectors need one.`);
  }
  fs.mkdirSync(workDir, { recursive: true });
  const p = ingestPaths(workDir);
  const proxyTmp = path.join(workDir, 'proxy.part.mp4');
  const audioTmp = path.join(workDir, 'audio.part.wav');

  const h = Math.min(INGEST_PARAMS.proxyMaxHeight, video.height);
  const proxyHeight = h - (h % 2);
  const args = [
    '-y', '-i', video.path,
    '-map', '0:v:0', '-vf', `scale=-2:${proxyHeight}`,
    '-c:v', 'libx264', '-preset', INGEST_PARAMS.proxyPreset, '-crf', String(INGEST_PARAMS.proxyCrf),
    '-pix_fmt', 'yuv420p', '-an', proxyTmp,
    '-map', '0:a:0', '-ac', '1', '-ar', String(INGEST_PARAMS.audioSampleRate), '-c:a', 'pcm_s16le', '-vn', audioTmp,
  ];
  await runFfmpeg(ffmpeg, args, { durationS: video.durationS, onProgress });

  fs.renameSync(proxyTmp, p.proxy);
  fs.renameSync(audioTmp, p.audio);
  fs.writeFileSync(
    p.meta,
    JSON.stringify(
      {
        videoId: video.videoId,
        source: { path: video.path, filename: video.filename, sizeBytes: video.sizeBytes, mtimeMs: video.mtimeMs },
        probe: {
          durationS: video.durationS,
          width: video.width,
          height: video.height,
          fps: video.fps,
          videoCodec: video.videoCodec,
          audioCodec: video.audioCodec,
          audioChannels: video.audioChannels,
          audioSampleRate: video.audioSampleRate,
        },
        proxy: { file: 'proxy.mp4', height: proxyHeight },
        audio: { file: 'audio.wav', sampleRate: INGEST_PARAMS.audioSampleRate, channels: 1 },
        params: INGEST_PARAMS,
        ingestedAt: new Date().toISOString(),
      },
      null,
      2,
    ),
  );
  return { proxyHeight };
}
