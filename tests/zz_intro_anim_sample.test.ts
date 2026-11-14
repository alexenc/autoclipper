import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { VideoEntry } from '../src/catalog.js';
import { resolveConfig } from '../src/config.js';
import { projectFolderName, titleFileName } from '../src/export.js';
import { introAnimFrame } from '../src/intro_anim.js';
import type { RunLogger } from '../src/log.js';
import { ROOT } from '../src/paths.js';
import { buildContext, clipIntroAnim, readClipsDoc, renderIntroAnimPreview } from '../src/pipeline.js';
import { loadProjects, projectSettings } from '../src/projects.js';
import { exportBaseName } from '../src/publish/rules.js';
import type { ReframePlan } from '../src/reframe/base.js';
import { exec, findBinary } from '../src/tools.js';

/**
 * Sample render for the human (skipped in the normal run):
 *   vitest run tests/zz_intro_anim_sample.test.ts --mode intro-sample
 * The approved clip c04743 of work/7270fa200582 (read only) with the "Intro retención" preset,
 * whole clip, plus stills of the first seconds, into <tmp>/clipper-intro-retencion/. Named like an
 * export: the project's title variation + {n} (the next free number in its export folder).
 */
const VIDEO = '7270fa200582';
const CLIP = 'c04743';
const OUT = path.join(os.tmpdir(), 'clipper-intro-retencion');
const MODE = (import.meta as unknown as { env?: Record<string, string> }).env?.MODE ?? '';
const ffmpeg = findBinary('ffmpeg');
const work = path.join(ROOT, 'work', VIDEO);
const enabled = MODE === 'intro-sample' && Boolean(ffmpeg) && fs.existsSync(work);

describe.skipIf(!enabled)('intro retención sample on a real approved clip', () => {
  it('renders c04743 with the preset, and stills of its first seconds', async () => {
    fs.mkdirSync(OUT, { recursive: true });
    const meta = JSON.parse(fs.readFileSync(path.join(work, 'meta.json'), 'utf8'));
    const sidecar = meta.source.path.replace(/\.[^.]+$/, '.yaml');
    const cfg = resolveConfig({ profilesDir: path.join(ROOT, 'profiles'), sidecarPath: fs.existsSync(sidecar) ? sidecar : null });
    const stem = path.basename(meta.source.filename, path.extname(meta.source.filename));
    const video: VideoEntry = {
      ...meta.probe,
      formatName: 'mov,mp4',
      bitRate: null,
      index: 1,
      videoId: VIDEO,
      contentId: VIDEO,
      sourceOffsetS: 0,
      project: 'reental',
      filename: meta.source.filename,
      stem,
      path: meta.source.path,
      sizeBytes: meta.source.sizeBytes,
      mtimeMs: meta.source.mtimeMs,
      sidecarPath: sidecar,
      gtPath: null,
      sidecarProfile: 'podcast',
      status: { stagesDone: [], label: 'rendered', clipCount: 0 },
    };
    const quiet = { info: () => {}, warn: () => {}, error: () => {} } as unknown as RunLogger;
    const ctx = buildContext(video, cfg, work, ffmpeg!, quiet);
    const clip = readClipsDoc(work).clips.find((c) => c.id === CLIP)!;
    expect(clip.status).toBe('approved');

    // Export-style name: "<n>- <variation>", n = this clip's number in the project's export folder (else the next free one).
    const project = loadProjects().find((p) => p.id === 'reental') ?? null;
    const rules = projectSettings(project);
    const manifest = path.join(ROOT, 'exports', projectFolderName(project?.name ?? null), 'approved', 'manifest.json');
    const rows: Array<{ videoId?: string; clipId?: string; n?: number }> = fs.existsSync(manifest) ? (JSON.parse(fs.readFileSync(manifest, 'utf8')).clips ?? []) : [];
    const n = rows.find((r) => r.videoId === VIDEO && r.clipId === CLIP)?.n ?? rows.reduce((m, r) => Math.max(m, r.n ?? 0), 0) + 1;
    const name = titleFileName(exportBaseName(rules, { n, title: clip.title, project: project?.name ?? null, video: stem }), 120);
    const out = path.join(OUT, `${name}.mp4`);

    const spec = await renderIntroAnimPreview(ctx, clip, { preset: 'retencion' }, out, { full: true });
    expect(fs.statSync(out).size).toBeGreaterThan(100_000);
    const { plan } = JSON.parse(fs.readFileSync(path.join(work, 'reframe', `${CLIP}.json`), 'utf8')) as { plan: ReframePlan };
    expect(clipIntroAnim(ctx, clip, plan, { preset: 'retencion' })).toEqual(spec);

    // Stills of the finished video (frame 0 = the thumbnail) and of the layer alone.
    const times = [0, 0.4, 0.9, 1.5, 2.1, spec.duration - 0.1, spec.duration + 0.4];
    for (const t of times) {
      const r = await exec(ffmpeg!, ['-v', 'error', '-y', '-ss', t.toFixed(2), '-i', out, '-frames:v', '1', '-vf', 'scale=540:-2', path.join(OUT, `frame-${t.toFixed(2)}.png`)]);
      expect(r.code, r.stderr).toBe(0);
    }
    fs.writeFileSync(path.join(OUT, 'layer-0.00.png'), await introAnimFrame(spec, 0).encode('png'));
    fs.writeFileSync(path.join(OUT, 'spec.json'), JSON.stringify(spec, null, 2));
    console.log(`intro sample: ${out}\n${JSON.stringify({ duration: spec.duration, line: spec.line, beats: spec.beats.map((b) => `${b.start}s ${b.kind}: ${b.text}`), items: spec.items })}`);
  }, 900_000);
});
