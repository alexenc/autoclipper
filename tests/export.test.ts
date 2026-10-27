import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Clip } from '../src/boundaries.js';
import { exportApproved, projectFolderName, slug, titleFileName, videoKey } from '../src/export.js';
import { fakeEntry } from './helpers.js';

describe('names', () => {
  it('makes readable, safe file and folder names', () => {
    expect(slug('¿Por qué se llama Rental? La tokenización, explicada')).toBe('por-que-se-llama-rental-la-tokenizacion-explicada');
    expect(slug('!!!')).toBe('clip');
    expect(slug('a'.repeat(80)).length).toBe(50);
    expect(titleFileName('¿Por qué?  Tokenización: "explicada" / 2026.')).toBe('¿Por qué Tokenización explicada 2026');
    expect(titleFileName('???')).toBe('clip');
    expect(titleFileName(`${'palabra '.repeat(20)}fin`).length).toBeLessThanOrEqual(80);
    expect(projectFolderName('Reental')).toBe('Reental');
    expect(projectFolderName('A/B: "x"?')).toBe('AB x');
    expect(projectFolderName(null)).toBe('No project');
    expect(videoKey({ stem: 'Comprar un Piso ya NO es Buena Inversión', videoId: 'ae71894b0852' })).toBe('comprar-un-piso-ya-no-es-bue-ae7189');
  });
});

/** A work dir with rendered clips; `stale` ids have a render whose end differs from clips.json. */
function makeWork(root: string, name: string, clips: Clip[], stale: string[] = []): string {
  const work = path.join(root, name);
  fs.mkdirSync(path.join(work, 'clips'), { recursive: true });
  fs.writeFileSync(path.join(work, 'clips.json'), JSON.stringify({ videoId: name, profile: 'podcast', configHash: 'h', clips }));
  for (const c of clips) {
    fs.writeFileSync(path.join(work, 'clips', `${c.id}.mp4`), `mp4 ${name} ${c.id}`);
    fs.writeFileSync(path.join(work, 'clips', `${c.id}.jpg`), `jpg ${c.id}`);
    const end = stale.includes(c.id) ? c.end - 5 : c.end;
    fs.writeFileSync(path.join(work, 'clips', `${c.id}.meta.json`), JSON.stringify({ start: c.start, end, reframe: 'blur_pad', captions: true, music: null }));
  }
  return work;
}

const clip = (id: string, start: number, end: number, status: Clip['status'], score: number, title: string): Clip => ({
  id, start, end, peak: start + 5, score, reasons: [], contributions: {}, title, status,
});

describe('exportApproved', () => {
  it('syncs approved clips into exports/<Project>/approved, skips stale ones, keeps a project manifest', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-export-'));
    const exportsRoot = path.join(root, 'exports');
    const clips1 = [
      clip('c00100', 100, 130, 'approved', 0.6, 'Second best'),
      clip('c00200', 200, 240, 'approved', 0.9, '¿La mejor?'),
      clip('c00300', 300, 330, 'approved', 0.8, 'Edited after render'),
      clip('c00400', 400, 430, 'pending', 0.99, 'Not approved'),
    ];
    const work1 = makeWork(root, 'v1', clips1, ['c00300']);
    const video1 = { ...fakeEntry(1, 'podcast one.mp4', 'aaaaaaaaaaaa'), project: 'reental' };

    const r1 = exportApproved({ video: video1, workDir: work1, exportsRoot, projectName: 'Reental' });
    expect(r1.dir).toBe(path.join(exportsRoot, 'Reental', 'approved'));
    expect(r1.rows.map((r) => r.file)).toEqual(['¿La mejor.mp4', 'Second best.mp4']);
    expect(r1.copied).toHaveLength(2);
    expect(r1.skipped).toEqual([{ clipId: 'c00300', reason: 'bounds changed since the last render (Re-render it first)' }]);
    expect(fs.readFileSync(path.join(r1.dir, '¿La mejor.mp4'), 'utf8')).toBe('mp4 v1 c00200');
    expect(fs.readdirSync(r1.dir).filter((f) => !f.startsWith('manifest.')).every((f) => f.endsWith('.mp4'))).toBe(true); // no sidecars

    // Same again: nothing re-copied.
    expect(exportApproved({ video: video1, workDir: work1, exportsRoot, projectName: 'Reental' }).copied).toEqual([]);

    // A second podcast in the same project lands in the same folder; the manifest lists both.
    // Its clip titled like one of video 1's gets a " (2)" suffix instead of overwriting it.
    const work2 = makeWork(root, 'v2', [clip('c00050', 50, 80, 'approved', 0.7, 'Second best')]);
    const r2 = exportApproved({ video: { ...fakeEntry(2, 'podcast two.mp4', 'bbbbbbbbbbbb'), project: 'reental' }, workDir: work2, exportsRoot, projectName: 'Reental' });
    expect(r2.rows.map((r) => r.file)).toEqual(['Second best (2).mp4']);
    const csv = fs.readFileSync(path.join(r1.dir, 'manifest.csv'), 'utf8').trim().split('\n');
    expect(csv).toHaveLength(4); // header + 3 clips
    expect(fs.readFileSync(path.join(r1.dir, 'Second best.mp4'), 'utf8')).toBe('mp4 v1 c00100');

    // Un-approve one clip of video 1 and retitle the other: one file is removed, the rest move to
    // their new names (video 2's clip no longer clashes, so it drops its " (2)").
    clips1[0]!.status = 'pending';
    clips1[1]!.title = 'La mejor, retitulada';
    fs.writeFileSync(path.join(work1, 'clips.json'), JSON.stringify({ videoId: 'v1', profile: 'podcast', configHash: 'h', clips: clips1 }));
    const r3 = exportApproved({ video: video1, workDir: work1, exportsRoot, projectName: 'Reental' });
    expect(r3.removed).toEqual(['Second best.mp4']);
    expect(r3.renamed.sort()).toEqual(['Second best (2).mp4 → Second best.mp4', '¿La mejor.mp4 → La mejor, retitulada.mp4']);
    expect(r3.copied).toEqual([]);
    const mp4s = fs.readdirSync(r1.dir).filter((f) => f.endsWith('.mp4')).sort((a, b) => a.localeCompare(b));
    expect(mp4s).toEqual(['La mejor, retitulada.mp4', 'Second best.mp4']);
    expect(fs.readFileSync(path.join(r1.dir, 'Second best.mp4'), 'utf8')).toBe('mp4 v2 c00050');
    const manifest = JSON.parse(fs.readFileSync(path.join(r1.dir, 'manifest.json'), 'utf8')) as { clips: Array<{ file: string; n: number }> };
    expect(manifest.clips.map((c) => [c.n, c.file])).toEqual([[1, 'La mejor, retitulada.mp4'], [2, 'Second best.mp4']]);
  });

  it('numbers clips across the project folder and names them with nameFor, renumbering when a clip leaves', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-export-'));
    const exportsRoot = path.join(root, 'exports');
    const variants = ['Invierte con poco', 'Ladrillo desde 100 €', 'Tu primer piso tokenizado'];
    const nameFor = (n: number) => `${n}- ${variants[(n - 1) % variants.length]}`;
    const clips1 = [clip('c00100', 100, 130, 'approved', 0.6, 'B'), clip('c00200', 200, 240, 'approved', 0.9, 'A')];
    const work1 = makeWork(root, 'v1', clips1);
    const video1 = fakeEntry(1, 'one.mp4', 'aaaaaaaaaaaa');
    const r1 = exportApproved({ video: video1, workDir: work1, exportsRoot, projectName: 'Org', nameFor });
    expect(r1.rows.map((r) => [r.n, r.clipId, r.file])).toEqual([[1, 'c00200', '1- Invierte con poco.mp4'], [2, 'c00100', '2- Ladrillo desde 100 €.mp4']]);

    // The next video continues the numbering; its clips go after the ones already exported.
    const work2 = makeWork(root, 'v2', [clip('c00050', 50, 80, 'approved', 0.99, 'C'), clip('c00060', 60, 90, 'approved', 0.1, 'D')]);
    const video2 = fakeEntry(2, 'two.mp4', 'bbbbbbbbbbbb');
    const r2 = exportApproved({ video: video2, workDir: work2, exportsRoot, projectName: 'Org', nameFor });
    expect(r2.rows.map((r) => r.file)).toEqual(['3- Tu primer piso tokenizado.mp4', '4- Invierte con poco.mp4']);
    expect(exportApproved({ video: video2, workDir: work2, exportsRoot, projectName: 'Org', nameFor }).renamed).toEqual([]); // stable

    // Clip 1 is un-approved: everything after it moves up one number and takes that number's variation.
    clips1[1]!.status = 'rejected';
    fs.writeFileSync(path.join(work1, 'clips.json'), JSON.stringify({ videoId: 'v1', profile: 'podcast', configHash: 'h', clips: clips1 }));
    const r3 = exportApproved({ video: video1, workDir: work1, exportsRoot, projectName: 'Org', nameFor });
    expect(r3.removed).toEqual(['1- Invierte con poco.mp4']);
    expect(r3.copied).toEqual([]);
    const files = fs.readdirSync(r1.dir).filter((f) => f.endsWith('.mp4')).sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    expect(files).toEqual(['1- Invierte con poco.mp4', '2- Ladrillo desde 100 €.mp4', '3- Tu primer piso tokenizado.mp4']);
    expect(files.map((f) => fs.readFileSync(path.join(r1.dir, f), 'utf8'))).toEqual(['mp4 v1 c00100', 'mp4 v2 c00050', 'mp4 v2 c00060']);
    expect(fs.readdirSync(r1.dir).some((f) => f.endsWith('.tmp'))).toBe(false);
  });

  it('cleans up files from the old "<video>--<clip>--<slug>" naming', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-export-'));
    const video = fakeEntry(1, 'podcast one.mp4', 'aaaaaaaaaaaa');
    const work = makeWork(root, 'v', [clip('c00010', 10, 40, 'approved', 0.5, 'Solo: "uno"?')]);
    const dir = path.join(root, 'exports', 'Reental', 'approved');
    fs.mkdirSync(dir, { recursive: true });
    for (const ext of ['mp4', 'jpg', 'json']) fs.writeFileSync(path.join(dir, `podcast-one-aaaaaa--c00010--solo.${ext}`), 'old');
    const r = exportApproved({ video, workDir: work, exportsRoot: path.join(root, 'exports'), projectName: 'Reental' });
    expect(r.removed).toEqual(['podcast-one-aaaaaa--c00010--solo.mp4']);
    expect(fs.readdirSync(dir).sort()).toEqual(['manifest.csv', 'manifest.json', 'Solo uno.mp4'].sort());
  });

  it('uses "No project" for videos outside a project', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-export-'));
    const work = makeWork(root, 'v', [clip('c00010', 10, 40, 'approved', 0.5, 'Solo')]);
    const r = exportApproved({ video: fakeEntry(1, 'x.mp4', 'cccccccccccc'), workDir: work, exportsRoot: path.join(root, 'exports'), projectName: null });
    expect(r.dir).toBe(path.join(root, 'exports', 'No project', 'approved'));
  });
});
