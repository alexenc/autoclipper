import fs from 'node:fs';
import path from 'node:path';
import type { Clip } from './boundaries.js';
import type { Capabilities } from './capabilities.js';
import { fuseAndSelect, readClipsDoc, readStageRecords, type PipelineContext } from './pipeline.js';
import { ROOT } from './paths.js';
import { loadSignalMeta } from './signals.js';
import { STAGES } from './status.js';
import { exec, findBinary } from './tools.js';
import { formatDuration } from './util.js';

// ---------------------------------------------------------------- ground truth

export interface GtEvent {
  t: number;
  type: string;
  importance: number;
  end?: number;
  note?: string;
}

/** "2311.5", "38:31.5" or "0:38:31.5" -> seconds. */
export function parseTime(s: string): number {
  const parts = s.trim().split(':').map(Number);
  if (!parts.length || parts.some((p) => !Number.isFinite(p))) return NaN;
  return parts.reduce((acc, p) => acc * 60 + p, 0);
}

/** Split one CSV line, honouring double quotes (notes may contain commas). */
function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (ch === '"') {
      if (q && line[i + 1] === '"') {
        cur += '"';
        i++;
      } else q = !q;
    } else if (ch === ',' && !q) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

/**
 * videos/<name>.gt.csv: header `t_seconds,type,importance[,end_seconds][,note]`, `#` comments
 * and blank lines ignored, times as seconds or h:mm:ss. Throws with the line number on bad rows.
 */
export function parseGtCsv(text: string): GtEvent[] {
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  let header: string[] | null = null;
  const events: GtEvent[] = [];
  lines.forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const cells = splitCsv(line);
    if (!header) {
      header = cells.map((c) => c.toLowerCase());
      for (const need of ['t_seconds', 'type', 'importance']) {
        if (!header.includes(need)) throw new Error(`gt.csv line ${i + 1}: header must contain t_seconds,type,importance (got "${line}")`);
      }
      return;
    }
    const get = (k: string) => {
      const idx = header!.indexOf(k);
      return idx >= 0 ? cells[idx] ?? '' : '';
    };
    const t = parseTime(get('t_seconds'));
    const importance = Number(get('importance') || 1);
    const type = get('type').toLowerCase() || 'other';
    if (!Number.isFinite(t) || t < 0) throw new Error(`gt.csv line ${i + 1}: bad t_seconds "${get('t_seconds')}"`);
    if (![1, 2, 3].includes(importance)) throw new Error(`gt.csv line ${i + 1}: importance must be 1, 2 or 3`);
    const endRaw = get('end_seconds');
    const end = endRaw ? parseTime(endRaw) : undefined;
    if (end !== undefined && (!Number.isFinite(end) || end <= t)) throw new Error(`gt.csv line ${i + 1}: end_seconds must be after t_seconds`);
    events.push({ t, type, importance, ...(end !== undefined ? { end } : {}), ...(get('note') ? { note: get('note') } : {}) });
  });
  return events.sort((a, b) => a.t - b.t);
}

// ---------------------------------------------------------------- metrics

export interface ClipLike {
  id: string;
  start: number;
  end: number;
  peak: number;
  score: number;
}

export interface Metrics {
  clips: number;
  events: number;
  /** Clips containing at least one GT event (within tolerance). */
  hitClips: number;
  /** GT events covered by at least one clip. */
  foundEvents: number;
  precision: number;
  recall: number;
  /** Recall weighted by importance (a missed must-have costs 3x a nice-to-have). */
  weightedRecall: number;
  pAt5: number;
  pAt10: number;
  /** |clip peak - event time| for covered events (s). */
  meanOffsetS: number | null;
  medianOffsetS: number | null;
  byType: Record<string, { events: number; found: number; recall: number }>;
  missed: GtEvent[];
  falsePositives: string[];
}

const round = (v: number, d = 3) => Math.round(v * 10 ** d) / 10 ** d;

/**
 * A clip hits an event when the event time (or any part of its [t, end] span) falls inside
 * [clip.start - tol, clip.end + tol].
 */
export function evaluate(clips: ClipLike[], gt: GtEvent[], tolS: number): Metrics {
  const covers = (c: ClipLike, e: GtEvent) => (e.end ?? e.t) >= c.start - tolS && e.t <= c.end + tolS;
  const ranked = [...clips].sort((a, b) => b.score - a.score);
  const isHit = (c: ClipLike) => gt.some((e) => covers(c, e));
  const hits = ranked.filter(isHit);
  const pAt = (k: number) => {
    const top = ranked.slice(0, k);
    return top.length ? top.filter(isHit).length / top.length : 0;
  };

  const offsets: number[] = [];
  const found: GtEvent[] = [];
  const missed: GtEvent[] = [];
  for (const e of gt) {
    const matching = clips.filter((c) => covers(c, e));
    if (matching.length) {
      found.push(e);
      offsets.push(Math.min(...matching.map((c) => Math.abs(c.peak - e.t))));
    } else missed.push(e);
  }
  const byType: Metrics['byType'] = {};
  for (const e of gt) {
    const b = (byType[e.type] ??= { events: 0, found: 0, recall: 0 });
    b.events++;
    if (found.includes(e)) b.found++;
  }
  for (const b of Object.values(byType)) b.recall = round(b.found / b.events);
  const totalW = gt.reduce((s, e) => s + e.importance, 0);
  const foundW = found.reduce((s, e) => s + e.importance, 0);
  const sorted = [...offsets].sort((a, b) => a - b);

  return {
    clips: clips.length,
    events: gt.length,
    hitClips: hits.length,
    foundEvents: found.length,
    precision: clips.length ? round(hits.length / clips.length) : 0,
    recall: gt.length ? round(found.length / gt.length) : 0,
    weightedRecall: totalW ? round(foundW / totalW) : 0,
    pAt5: round(pAt(5)),
    pAt10: round(pAt(10)),
    meanOffsetS: offsets.length ? round(offsets.reduce((a, b) => a + b, 0) / offsets.length, 1) : null,
    medianOffsetS: sorted.length ? round(sorted[sorted.length >> 1]!, 1) : null,
    byType,
    missed,
    falsePositives: ranked.filter((c) => !isHit(c)).map((c) => c.id),
  };
}

// ---------------------------------------------------------------- variants

/** Short names for detector subsets on the command line. */
export const DETECTOR_ALIASES: Record<string, string> = {
  audio: 'audio_energy',
  asr: 'transcript',
  speech: 'transcript',
  cuts: 'scene_cuts',
  ocr: 'scoreboard_ocr',
  chat: 'chat_rate',
};

/** "current" = clips.json as reviewed; "all" = every enabled detector; "audio+asr" = that subset. */
export function parseVariant(v: string, enabled: string[]): { name: string; detectors: string[] | 'current' } {
  if (v === 'current') return { name: 'current', detectors: 'current' };
  if (v === 'all') return { name: 'all', detectors: enabled };
  const dets = v.split('+').map((p) => DETECTOR_ALIASES[p.trim()] ?? p.trim());
  const unknown = dets.filter((d) => !enabled.includes(d));
  if (unknown.length) throw new Error(`variant "${v}": detector(s) ${unknown.join(', ')} not enabled in this profile (enabled: ${enabled.join(', ')})`);
  return { name: v, detectors: dets };
}

// ---------------------------------------------------------------- report

export interface VariantResult {
  name: string;
  detectors: string[];
  metrics: Metrics;
}

export interface BenchReport {
  createdAt: string;
  video: { videoId: string; filename: string; durationS: number };
  profile: string;
  profileHash: string;
  gitCommit: string;
  toleranceS: number;
  gt: { file: string | null; events: number; byType: Record<string, number> };
  variants: VariantResult[];
  performance: {
    stages: Array<{ stage: string; wallS: number; rtf: number; nodePeakRssMiB: number }>;
    totalWallS: number;
    rtf: number;
    /** Each detector's own last computation time (what a cold run pays). */
    detectors?: Array<{ detector: string; wallS: number; rtf: number }>;
    /** Estimated full cold run: non-detect stages + every detector. */
    coldWallS?: number;
    coldRtf?: number;
    gpu: string | null;
    whisperModel: string | null;
    llm: { tokensIn: number; tokensOut: number; costUsd: number; note: string };
  };
  review: { approved: number; rejected: number; pending: number; approvalRate: number | null; framingOverrides: number };
}

async function gitCommit(): Promise<string> {
  const git = findBinary('git');
  if (!git) return 'nogit';
  const r = await exec(git, ['-C', ROOT, 'rev-parse', '--short', 'HEAD']);
  return r.code === 0 ? r.stdout.trim() : 'nogit';
}

export async function runBenchmark(ctx: PipelineContext, opts: { variants: string[]; toleranceS: number; caps: Capabilities }): Promise<BenchReport> {
  const gtFile = ctx.video.gtPath;
  const gt = gtFile ? parseGtCsv(fs.readFileSync(gtFile, 'utf8')) : [];
  const enabled = Object.keys(ctx.profile.detectors).filter((d) => fs.existsSync(path.join(ctx.workDir, 'signals', `${d}.json`)));

  const variants: VariantResult[] = [];
  for (const v of opts.variants) {
    const parsed = parseVariant(v, enabled);
    let clips: Clip[];
    let detectors: string[];
    if (parsed.detectors === 'current') {
      clips = readClipsDoc(ctx.workDir).clips;
      detectors = enabled;
    } else {
      ({ clips, detectors } = fuseAndSelect(ctx, parsed.detectors));
    }
    variants.push({ name: parsed.name, detectors, metrics: evaluate(clips, gt, opts.toleranceS) });
  }

  const records = readStageRecords(ctx.workDir);
  const stages = STAGES.filter((s) => records[s]).map((stage) => ({
    stage,
    wallS: records[stage]!.wallS,
    rtf: round(records[stage]!.wallS / ctx.video.durationS, 4),
    nodePeakRssMiB: records[stage]!.nodePeakRssMiB,
  }));
  const totalWallS = round(stages.reduce((s, x) => s + x.wallS, 0), 1);
  // stages.json keeps the last run of each stage; a detect run that reused cached detectors is
  // cheap, so take each detector's own recorded time to show what a cold run costs.
  const detectorCosts = Object.keys(ctx.profile.detectors)
    .map((d) => ({ detector: d, wallS: loadSignalMeta(ctx.workDir, d)?.wallS }))
    .filter((d): d is { detector: string; wallS: number } => typeof d.wallS === 'number')
    .map((d) => ({ ...d, wallS: round(d.wallS, 1), rtf: round(d.wallS / ctx.video.durationS, 4) }));
  const coldWallS = round(
    stages.filter((s) => s.stage !== 'detect').reduce((a, s) => a + s.wallS, 0) + detectorCosts.reduce((a, d) => a + d.wallS, 0),
    1,
  );

  const current = readClipsDoc(ctx.workDir).clips;
  const approved = current.filter((c) => c.status === 'approved').length;
  const rejected = current.filter((c) => c.status === 'rejected').length;
  const byType: Record<string, number> = {};
  for (const e of gt) byType[e.type] = (byType[e.type] ?? 0) + 1;

  return {
    createdAt: new Date().toISOString(),
    video: { videoId: ctx.video.videoId, filename: ctx.video.filename, durationS: ctx.video.durationS },
    profile: ctx.cfg.profileName,
    profileHash: ctx.cfg.hash,
    gitCommit: await gitCommit(),
    toleranceS: opts.toleranceS,
    gt: { file: gtFile ? path.basename(gtFile) : null, events: gt.length, byType },
    variants,
    performance: {
      stages,
      totalWallS,
      rtf: round(totalWallS / ctx.video.durationS, 4),
      detectors: detectorCosts,
      coldWallS,
      coldRtf: round(coldWallS / ctx.video.durationS, 4),
      gpu: opts.caps.gpu ? `${opts.caps.gpu.name} (${opts.caps.gpu.vramMiB} MiB)` : null,
      whisperModel: ctx.profile.detectors.transcript ? ctx.profile.whisper.model : null,
      llm: { tokensIn: 0, tokensOut: 0, costUsd: 0, note: 'LLM judge not built yet (milestone 6)' },
    },
    review: {
      approved,
      rejected,
      pending: current.length - approved - rejected,
      approvalRate: approved + rejected ? round(approved / (approved + rejected)) : null,
      framingOverrides: current.reduce((s, c) => s + (c.framing?.length ?? 0), 0),
    },
  };
}

const pct = (v: number) => `${Math.round(v * 100)}%`;

export function reportMarkdown(r: BenchReport): string {
  const L: string[] = [];
  L.push(`# Benchmark: ${r.video.filename}`, '');
  L.push(`${r.video.videoId} · ${formatDuration(r.video.durationS)} · profile **${r.profile}** (${r.profileHash}) · commit ${r.gitCommit} · tolerance ±${r.toleranceS} s · ${r.createdAt}`, '');
  if (!r.gt.events) {
    L.push(`> **No ground truth yet.** Fill in \`videos/${r.gt.file ?? '<name>.gt.csv'}\` (see the comments at its top), then run \`clipper bench\` again. Detection metrics below are empty until then; performance and review numbers are real.`, '');
  } else {
    L.push(`Ground truth: ${r.gt.events} moments (${Object.entries(r.gt.byType).map(([k, n]) => `${k} ${n}`).join(', ')}) from \`${r.gt.file}\`.`, '');
    L.push('## Detection', '');
    L.push('| variant | detectors | clips | precision | recall | weighted recall | P@5 | P@10 | peak offset (mean / median) |');
    L.push('|---|---|---|---|---|---|---|---|---|');
    for (const v of r.variants) {
      const m = v.metrics;
      const off = m.meanOffsetS === null ? '–' : `${m.meanOffsetS} / ${m.medianOffsetS} s`;
      L.push(`| ${v.name} | ${v.detectors.join(' + ')} | ${m.clips} | ${pct(m.precision)} (${m.hitClips}/${m.clips}) | ${pct(m.recall)} (${m.foundEvents}/${m.events}) | ${pct(m.weightedRecall)} | ${pct(m.pAt5)} | ${pct(m.pAt10)} | ${off} |`);
    }
    const cur = r.variants.find((v) => v.name === 'current') ?? r.variants[0];
    if (cur) {
      L.push('', `### Recall by type (${cur.name})`, '', '| type | found / events | recall |', '|---|---|---|');
      for (const [t, b] of Object.entries(cur.metrics.byType).sort()) L.push(`| ${t} | ${b.found} / ${b.events} | ${pct(b.recall)} |`);
      if (cur.metrics.missed.length) {
        L.push('', `### Missed moments (${cur.name})`, '', '| time | type | importance | note |', '|---|---|---|---|');
        for (const e of cur.metrics.missed) L.push(`| ${formatDuration(e.t)} | ${e.type} | ${e.importance} | ${e.note ?? ''} |`);
      }
      if (cur.metrics.falsePositives.length) L.push('', `Clips with no labelled moment (${cur.name}): ${cur.metrics.falsePositives.join(', ')}`);
    }
  }
  L.push('', '## Performance', '', '| stage | wall | RTF | node RSS |', '|---|---|---|---|');
  for (const s of r.performance.stages) L.push(`| ${s.stage} | ${s.wallS.toFixed(1)} s | ${s.rtf} | ${s.nodePeakRssMiB} MiB |`);
  L.push(`| **total (last run of each stage)** | **${r.performance.totalWallS} s** | **${r.performance.rtf}** | |`);
  if (r.performance.detectors?.length) {
    L.push('', '| detector (cold) | wall | RTF |', '|---|---|---|');
    for (const d of r.performance.detectors) L.push(`| ${d.detector} | ${d.wallS.toFixed(1)} s | ${d.rtf} |`);
    L.push(`| **cold full run (estimate)** | **${r.performance.coldWallS} s** | **${r.performance.coldRtf}** |`);
  }
  L.push('', `GPU: ${r.performance.gpu ?? 'none'} · whisper: ${r.performance.whisperModel ?? '–'} · LLM: ${r.performance.llm.tokensIn + r.performance.llm.tokensOut} tokens, $${r.performance.llm.costUsd} (${r.performance.llm.note})`);
  L.push('', '## Review (human in the loop)', '');
  L.push(`Approved ${r.review.approved} · rejected ${r.review.rejected} · pending ${r.review.pending}` + (r.review.approvalRate !== null ? ` · approval rate ${pct(r.review.approvalRate)}` : '') + ` · framing overrides ${r.review.framingOverrides}`);
  return `${L.join('\n')}\n`;
}

const HISTORY_COLUMNS = ['ts', 'video_id', 'video', 'profile', 'profile_hash', 'git_commit', 'variant', 'detectors', 'tolerance_s', 'gt_events', 'clips', 'precision', 'recall', 'weighted_recall', 'p_at_5', 'p_at_10', 'mean_offset_s', 'total_wall_s', 'rtf'];

/**
 * Write work/<id>/bench/report.{md,json} and append one row per variant to bench/history.csv.
 * Without ground truth there is nothing to compare over time, so history is left alone.
 */
export function writeBenchOutputs(workDir: string, r: BenchReport, historyFile = path.join(ROOT, 'bench', 'history.csv')): { md: string; json: string; history: string | null } {
  const dir = path.join(workDir, 'bench');
  fs.mkdirSync(dir, { recursive: true });
  const md = path.join(dir, 'report.md');
  const json = path.join(dir, 'report.json');
  fs.writeFileSync(md, reportMarkdown(r));
  fs.writeFileSync(json, JSON.stringify(r, null, 2));
  if (!r.gt.events) return { md, json, history: null };

  fs.mkdirSync(path.dirname(historyFile), { recursive: true });
  if (!fs.existsSync(historyFile)) fs.writeFileSync(historyFile, `${HISTORY_COLUMNS.join(',')}\n`);
  const esc = (v: unknown) => {
    const s = v === null || v === undefined ? '' : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const rows = r.variants.map((v) =>
    [r.createdAt, r.video.videoId, r.video.filename, r.profile, r.profileHash, r.gitCommit, v.name, v.detectors.join('+'), r.toleranceS, r.gt.events, v.metrics.clips, v.metrics.precision, v.metrics.recall, v.metrics.weightedRecall, v.metrics.pAt5, v.metrics.pAt10, v.metrics.meanOffsetS, r.performance.totalWallS, r.performance.rtf]
      .map(esc)
      .join(','),
  );
  fs.appendFileSync(historyFile, `${rows.join('\n')}\n`);
  return { md, json, history: historyFile };
}

/** Header + instructions for a new ground-truth file (never overwrites an existing one). */
export function gtTemplate(filename: string, durationS: number, profile: string): string {
  const podcastTypes = 'insight | story | joke | hot_take | number | advice | question | other';
  const footballTypes = 'goal | shot | save | card | foul | var | other';
  return [
    `# Ground truth for ${filename} (${formatDuration(durationS)})`,
    '#',
    '# One row per moment you would want as a short. Lines starting with # are ignored.',
    '#   t_seconds    the key moment: the punchline / core sentence, not the start of the setup.',
    '#                Seconds (2311.5) or h:mm:ss (0:38:31.5).',
    `#   type         ${profile === 'football' ? footballTypes : podcastTypes}`,
    '#   importance   1 = nice to have, 2 = good, 3 = must-have',
    '#   end_seconds  optional: where the moment ends (helps long stories count as covered)',
    '#   note         optional free text; use "quotes" if it contains commas',
    '#',
    '# Aim for 15-25 moments spread over the whole video. A clip counts as a hit when one of these',
    '# moments falls inside it (±10 s by default). Example rows (delete them):',
    '#   0:38:40,insight,3,0:39:10,why tokenisation lowers the entry ticket',
    '#   1:02:15,story,2,,first failed investment',
    't_seconds,type,importance,end_seconds,note',
    '',
  ].join('\n');
}
