import type { VideoEntry } from '../src/catalog.js';

export function fakeEntry(index: number, filename: string, videoId: string): VideoEntry {
  const dot = filename.lastIndexOf('.');
  return {
    index,
    videoId,
    contentId: videoId,
    sourceOffsetS: 0,
    project: null,
    filename,
    stem: dot > 0 ? filename.slice(0, dot) : filename,
    path: `/videos/${filename}`,
    sizeBytes: 1000,
    mtimeMs: 0,
    sidecarPath: null,
    gtPath: null,
    sidecarProfile: null,
    status: { stagesDone: [], label: 'new', clipCount: 0 },
    durationS: 60,
    width: 1920,
    height: 1080,
    fps: 25,
    videoCodec: 'h264',
    audioCodec: 'aac',
    audioChannels: 2,
    audioSampleRate: 48000,
    formatName: 'mov,mp4',
    bitRate: null,
  };
}
