import fs from 'node:fs';
import path from 'node:path';
import { videoWorkDir } from './paths.js';

export const STAGES = ['ingest', 'detect', 'fuse', 'cut', 'reframe', 'caption', 'render'] as const;
export type Stage = (typeof STAGES)[number];

/** A stage counts as done when its marker exists in work/<video_id>/ (a file, or a dir holding files with `ext`). */
const MARKERS: Record<Stage, { path: string; ext?: string }> = {
  ingest: { path: 'meta.json' },
  detect: { path: 'signals', ext: '.json' },
  fuse: { path: 'candidates.json' },
  cut: { path: 'clips.json' },
  reframe: { path: 'reframe', ext: '.json' },
  caption: { path: 'captions', ext: '.ass' },
  render: { path: 'clips', ext: '.mp4' },
};

const DONE_LABEL: Record<Stage, string> = {
  ingest: 'ingested',
  detect: 'detected',
  fuse: 'fused',
  cut: 'cut',
  reframe: 'reframed',
  caption: 'captioned',
  render: 'rendered',
};

export interface VideoStatus {
  stagesDone: Stage[];
  /** 'new' or the furthest completed stage, e.g. 'rendered (10 clips)'. */
  label: string;
  clipCount: number;
}

function countWithExt(dir: string, ext: string): number {
  if (!fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return 0;
  return fs.readdirSync(dir).filter((f) => f.toLowerCase().endsWith(ext)).length;
}

/** Whether the stage's output marker exists in `dir` (= work/<video_id>/). */
export function stageDone(dir: string, stage: Stage): boolean {
  const m = MARKERS[stage];
  const p = path.join(dir, m.path);
  return m.ext ? countWithExt(p, m.ext) > 0 : fs.existsSync(p);
}

export function getVideoStatus(workDir: string, videoId: string): VideoStatus {
  const dir = videoWorkDir(workDir, videoId);
  const stagesDone = STAGES.filter((stage) => stageDone(dir, stage));
  const clipCount = countWithExt(path.join(dir, MARKERS.render.path), '.mp4');
  const last = stagesDone[stagesDone.length - 1];
  let label = last ? DONE_LABEL[last] : 'new';
  if (last === 'render') label += ` (${clipCount} clips)`;
  return { stagesDone, label, clipCount };
}
