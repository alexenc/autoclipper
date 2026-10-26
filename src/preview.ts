import fs from 'node:fs';
import path from 'node:path';
import type { Clip } from './boundaries.js';
import type { VideoEntry } from './catalog.js';
import { readFloat32 } from './signals.js';
import { formatDuration } from './util.js';

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Max-pool a per-second series into `buckets` points so spikes survive downsampling. */
function downsample(x: Float32Array, buckets: number): number[] {
  const n = Math.min(buckets, x.length);
  const out: number[] = [];
  for (let b = 0; b < n; b++) {
    const lo = Math.floor((b * x.length) / n);
    const hi = Math.max(lo + 1, Math.floor(((b + 1) * x.length) / n));
    let m = 0;
    for (let i = lo; i < hi; i++) m = Math.max(m, x[i]!);
    out.push(m);
  }
  return out;
}

function timelineSvg(fused: Float32Array, clips: Clip[], durationS: number): string {
  const W = 1000;
  const H = 120;
  const pts = downsample(fused, W);
  const line = pts.map((v, i) => `${((i / (pts.length - 1)) * W).toFixed(1)},${(H - v * (H - 10)).toFixed(1)}`).join(' ');
  const marks = clips
    .map((c, rank) => {
      const x0 = (c.start / durationS) * W;
      const w = Math.max(2, ((c.end - c.start) / durationS) * W);
      return `<a href="#${c.id}"><rect class="mark" x="${x0.toFixed(1)}" y="0" width="${w.toFixed(1)}" height="${H}"><title>#${rank + 1} ${c.id} · ${formatDuration(c.start)}</title></rect>` +
        `<text class="rank" x="${(x0 + w / 2).toFixed(1)}" y="12" text-anchor="middle">${rank + 1}</text></a>`;
    })
    .join('');
  const ticks = Array.from({ length: Math.floor(durationS / 600) + 1 }, (_, k) => k * 600)
    .map((t) => `<text class="tick" x="${((t / durationS) * W).toFixed(1)}" y="${H + 14}">${formatDuration(t)}</text>`)
    .join('');
  return `<svg viewBox="0 0 ${W} ${H + 18}" preserveAspectRatio="none" role="img" aria-label="Fused score over the video">${marks}<polyline class="line" points="${line}"/>${ticks}</svg>`;
}

/** Write work/<id>/preview.html: score timeline + playable clips. Paths are relative, so open it from disk. */
export function writePreview(workDir: string, video: VideoEntry): string {
  const clipsFile = path.join(workDir, 'clips.json');
  if (!fs.existsSync(clipsFile)) throw new Error(`No clips.json in ${workDir}; run the pipeline first.`);
  const { clips, profile } = JSON.parse(fs.readFileSync(clipsFile, 'utf8')) as { clips: Clip[]; profile: string };
  const fusedFile = path.join(workDir, 'fused.f32');
  const fused = fs.existsSync(fusedFile) ? readFloat32(fusedFile) : new Float32Array(Math.ceil(video.durationS));

  const cards = clips
    .map((c, rank) => {
      const mp4 = `clips/${c.id}.mp4`;
      const has = fs.existsSync(path.join(workDir, mp4));
      const chips = c.reasons.map((r) => `<span class="chip">${esc(r)}</span>`).join('');
      return `<article id="${c.id}" class="card">
  ${has ? `<video controls preload="none" poster="clips/${c.id}.jpg" src="${mp4}"></video>` : '<div class="missing">not rendered</div>'}
  <div class="meta"><strong>#${rank + 1} · ${esc(c.title)}</strong>
  <div class="sub">${formatDuration(c.start)}–${formatDuration(c.end)} · ${(c.end - c.start).toFixed(0)} s · score ${c.score.toFixed(3)} · ${c.status}</div>
  <div class="chips">${chips}</div></div>
</article>`;
    })
    .join('\n');

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Clip Preview</title>
<style>
:root{--bg:#f7f7f5;--fg:#1d1d1b;--muted:#6b6b66;--card:#fff;--line:#2563eb;--mark:rgba(234,88,12,.18);--chip:#eef2ff;--chipfg:#3730a3;--border:#e5e5e0}
@media (prefers-color-scheme:dark){:root{--bg:#141414;--fg:#ededea;--muted:#9a9a94;--card:#1e1e1e;--line:#60a5fa;--mark:rgba(251,146,60,.22);--chip:#262a40;--chipfg:#c7d2fe;--border:#2c2c2c}}
*{box-sizing:border-box}body{margin:0;padding:24px 16px;background:var(--bg);color:var(--fg);font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif}
header{max-width:1200px;margin:0 auto 16px}h1{font-size:18px;margin:0 0 4px}.sub{color:var(--muted);font-size:12.5px}
.timeline{max-width:1200px;margin:0 auto 24px;background:var(--card);border:1px solid var(--border);border-radius:10px;padding:12px}
svg{width:100%;height:150px;display:block}.line{fill:none;stroke:var(--line);stroke-width:1.2;vector-effect:non-scaling-stroke}
.mark{fill:var(--mark)}.rank{font-size:10px;fill:var(--muted)}.tick{font-size:10px;fill:var(--muted)}
.grid{max-width:1200px;margin:0 auto;display:grid;grid-template-columns:repeat(auto-fill,minmax(220px,1fr));gap:16px}
.card{background:var(--card);border:1px solid var(--border);border-radius:10px;overflow:hidden}
video,.missing{display:block;width:100%;aspect-ratio:9/16;background:#000}.missing{display:grid;place-items:center;color:#aaa}
.meta{padding:10px 12px}.chips{margin-top:6px;display:flex;flex-wrap:wrap;gap:4px}.chip{background:var(--chip);color:var(--chipfg);border-radius:999px;padding:1px 8px;font-size:12px}
</style></head><body>
<header><h1>${esc(video.filename)}</h1>
<div class="sub">${video.videoId} · ${formatDuration(video.durationS)} · ${video.width}×${video.height} · profile ${esc(profile)} · ${clips.length} clips · preview only (review UI comes in milestone 6)</div></header>
<section class="timeline"><div class="sub">Fused score over the whole video; shaded bands are the clips (click to jump)</div>${timelineSvg(fused, clips, video.durationS)}</section>
<main class="grid">
${cards}
</main></body></html>`;
  const out = path.join(workDir, 'preview.html');
  fs.writeFileSync(out, html);
  return out;
}
