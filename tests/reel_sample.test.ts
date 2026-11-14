import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { exportReel, loadReelScript, REELS_DIR, renderReel } from '../src/reel.js';
import { findBinary } from '../src/tools.js';
import { findWhisper } from '../src/whisper.js';

/**
 * Renders and exports a reel script for the human (skipped in the normal run):
 *   vitest run tests/reel_sample.test.ts --mode reel                 profiles/reels/lavanderias-1.yaml
 *   vitest run tests/reel_sample.test.ts --mode reel-<script id>     profiles/reels/<script id>.yaml
 * Like `npm run clipper -- reel <script id>`, but renders in the OS temp folder (not work/), then
 * exports to exports/<Project>/reels/.
 */
const MODE = (import.meta as unknown as { env?: Record<string, string> }).env?.MODE ?? '';
const id = MODE === 'reel' ? 'lavanderias-1' :MODE.startsWith('reel-') ? MODE.slice('reel-'.length) : null;
const ffmpeg = findBinary('ffmpeg');

it.skipIf(!id || !ffmpeg)('renders and exports a reel script', async () => {
  const script = loadReelScript(path.join(REELS_DIR, `${id}.yaml`));
  const w = findWhisper('ggml-large-v3-turbo.bin');
  const r = await renderReel(script, { ffmpeg: ffmpeg!, ffprobe: findBinary('ffprobe'), whisper: 'missing' in w ? null : w }, path.join(os.tmpdir(), 'clipper-reels', script.id));
  const e = exportReel({ render: r, script });
  console.log(['REEL', r.mp4, `${r.timeline.duration}s (${r.timeline.source})`, ...r.notes.map((n) => `note: ${n}`), ...e.files].join('\n'));
  expect(e.files.some((f) => f.endsWith('.mp4'))).toBe(true);
}, 900_000);
