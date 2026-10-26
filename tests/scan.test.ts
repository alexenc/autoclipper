import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import { scanVideos } from '../src/catalog.js';
import { getVideoStatus } from '../src/status.js';
import { makeSyntheticVideo } from '../src/synth.js';
import { findBinary } from '../src/tools.js';

const ffmpeg = findBinary('ffmpeg');
const ffprobe = findBinary('ffprobe');

describe('getVideoStatus', () => {
  it('derives status from work dir markers', () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-status-'));
    expect(getVideoStatus(work, 'abc').label).toBe('new');
    fs.mkdirSync(path.join(work, 'abc', 'clips'), { recursive: true });
    fs.writeFileSync(path.join(work, 'abc', 'meta.json'), '{}');
    expect(getVideoStatus(work, 'abc').label).toBe('ingested');
    fs.writeFileSync(path.join(work, 'abc', 'clips', 'c1.mp4'), '');
    fs.writeFileSync(path.join(work, 'abc', 'clips', 'c2.mp4'), '');
    expect(getVideoStatus(work, 'abc').label).toBe('rendered (2 clips)');
  });
});

describe.skipIf(!ffmpeg || !ffprobe)('scanVideos (real ffmpeg)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-scan-'));
  const videosDir = path.join(root, 'videos');
  const workDir = path.join(root, 'work');

  beforeAll(async () => {
    await makeSyntheticVideo(ffmpeg!, path.join(videosDir, 'b_clip.mp4'), { durationS: 3, beepAtS: 1 });
    await makeSyntheticVideo(ffmpeg!, path.join(videosDir, 'a_clip.mkv'), { durationS: 2, width: 640, height: 360, fps: 25 });
    fs.writeFileSync(path.join(videosDir, 'b_clip.yaml'), 'profile: football\n');
    fs.writeFileSync(path.join(videosDir, 'b_clip.gt.csv'), 't_seconds,type,importance\n1,goal,3\n');
    fs.writeFileSync(path.join(videosDir, 'notes.txt'), 'ignored');
    fs.writeFileSync(path.join(videosDir, 'broken.mp4'), 'not a video');
  }, 60_000);

  it('lists videos sorted by name with probe data, sidecar and gt', async () => {
    const { entries, warnings } = await scanVideos({ videosDir, workDir, ffprobe: ffprobe! });
    expect(entries.map((e) => e.filename)).toEqual(['a_clip.mkv', 'b_clip.mp4']);
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/broken\.mp4/);

    const [a, b] = entries;
    expect(a).toMatchObject({ index: 1, width: 640, height: 360, fps: 25, sidecarProfile: null, gtPath: null });
    expect(b).toMatchObject({ index: 2, width: 1280, height: 720, fps: 30, audioChannels: 1, sidecarProfile: 'football' });
    expect(b!.durationS).toBeGreaterThan(2.9);
    expect(b!.durationS).toBeLessThan(3.2);
    expect(b!.gtPath).not.toBeNull();
    expect(b!.status.label).toBe('new');

    const cache = JSON.parse(fs.readFileSync(path.join(workDir, 'catalog.json'), 'utf8'));
    expect(Object.keys(cache.entries).sort()).toEqual([a!.videoId, b!.videoId].sort());
  });

  it('links a file to an existing analysis with work_id, and refuses a second claim', async () => {
    const before = await scanVideos({ videosDir, workDir, ffprobe: ffprobe! });
    const a = before.entries.find((e) => e.filename === 'a_clip.mkv')!;
    // Pretend c_clip.mp4 is a better copy of a_clip: link it to a_clip's work dir.
    fs.copyFileSync(path.join(videosDir, 'b_clip.mp4'), path.join(videosDir, 'c_clip.mp4'));
    fs.writeFileSync(path.join(videosDir, 'c_clip.yaml'), `profile: generic\nwork_id: "${a.videoId}"\n`);
    try {
      const after = await scanVideos({ videosDir, workDir, ffprobe: ffprobe! });
      // a_clip.mkv sorts first and keeps its id; c_clip claims the same id and is skipped.
      expect(after.entries.map((e) => e.filename)).toEqual(['a_clip.mkv', 'b_clip.mp4']);
      expect(after.warnings.some((w) => /c_clip\.mp4: video_id .* already used by a_clip\.mkv/.test(w))).toBe(true);

      // Move the original away: now c_clip takes over a_clip's analysis, with its own content id.
      fs.renameSync(path.join(videosDir, 'a_clip.mkv'), path.join(root, 'a_clip.mkv'));
      const swapped = await scanVideos({ videosDir, workDir, ffprobe: ffprobe! });
      const c = swapped.entries.find((e) => e.filename === 'c_clip.mp4')!;
      expect(c.videoId).toBe(a.videoId);
      expect(c.contentId).not.toBe(a.videoId);
      expect(c.width).toBe(1280); // probed from the new file
    } finally {
      fs.rmSync(path.join(videosDir, 'c_clip.mp4'), { force: true });
      fs.rmSync(path.join(videosDir, 'c_clip.yaml'), { force: true });
      if (fs.existsSync(path.join(root, 'a_clip.mkv'))) fs.renameSync(path.join(root, 'a_clip.mkv'), path.join(videosDir, 'a_clip.mkv'));
    }
  });

  it('warns when an unquoted work_id was read as a number', async () => {
    fs.writeFileSync(path.join(videosDir, 'b_clip.yaml'), 'profile: football\nwork_id: 4825e1934217\n');
    try {
      const res = await scanVideos({ videosDir, workDir, ffprobe: ffprobe! });
      expect(res.warnings.some((w) => /work_id must be quoted/.test(w))).toBe(true);
      expect(res.entries.find((e) => e.filename === 'b_clip.mp4')!.videoId).not.toBe('4825e1934217');
    } finally {
      fs.writeFileSync(path.join(videosDir, 'b_clip.yaml'), 'profile: football\n');
    }
  });

  it('reuses the probe cache and keeps ids stable', async () => {
    const first = await scanVideos({ videosDir, workDir, ffprobe: ffprobe! });
    const second = await scanVideos({ videosDir, workDir, ffprobe: 'definitely-not-ffprobe' });
    expect(second.entries.map((e) => e.videoId)).toEqual(first.entries.map((e) => e.videoId));
  });
});
