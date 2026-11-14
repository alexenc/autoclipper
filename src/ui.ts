import chalk from 'chalk';
import Table from 'cli-table3';
import type { Capabilities } from './capabilities.js';
import type { Health } from './health.js';
import type { VideoEntry } from './catalog.js';
import type { StageRecords } from './pipeline.js';
import type { Stage } from './status.js';
import { formatBytes, formatDuration } from './util.js';

const ok = (s: string) => `${chalk.green('✓')} ${s}`;
const bad = (s: string) => `${chalk.red('✗')} ${s}`;
const meh = (s: string) => `${chalk.yellow('•')} ${s}`;

export function printCapabilities(caps: Capabilities): void {
  console.log(chalk.bold('Capabilities'));
  console.log(`  ${ok(`node ${caps.node} (${caps.platform})`)}`);
  console.log(`  ${caps.ffmpeg ? ok(`ffmpeg ${caps.ffmpeg.version}`) : bad('ffmpeg')}`);
  console.log(`  ${caps.ffprobe ? ok(`ffprobe ${caps.ffprobe.version}`) : bad('ffprobe')}`);
  if (caps.gpu) {
    const cuda = caps.gpu.cuda ? `, CUDA ${caps.gpu.cuda}` : '';
    console.log(`  ${ok(`GPU ${caps.gpu.name} (${caps.gpu.vramMiB} MiB, driver ${caps.gpu.driver}${cuda})`)}`);
  } else {
    console.log(`  ${meh('GPU: none, CPU fallback')}`);
  }
  if (caps.ffmpeg) {
    console.log(`  ${caps.nvenc ? ok('ffmpeg h264_nvenc') : meh('ffmpeg h264_nvenc unavailable (libx264 used)')}`);
    console.log(`  ${caps.cudaHwaccel ? ok('ffmpeg cuda hwaccel') : meh('ffmpeg cuda hwaccel unavailable')}`);
  }
  console.log(`  ${caps.whisper ? ok(`whisper.cpp (${caps.whisper.model.split(/[\\/]/).pop()})`) : meh('whisper.cpp unavailable')}`);
  for (const note of caps.notes) console.log(chalk.dim(`    ${note}`));
  console.log();
}

export function printCatalog(entries: VideoEntry[]): void {
  const table = new Table({
    head: ['#', 'video_id', 'name', 'duration', 'resolution', 'fps', 'codec', 'audio', 'size', 'profile', 'gt', 'status'].map(
      (h) => chalk.cyan(h),
    ),
    style: { head: [] }, // cli-table3 colours headers red by default, overriding chalk
  });
  for (const e of entries) {
    table.push([
      String(e.index),
      e.videoId,
      e.filename,
      formatDuration(e.durationS),
      `${e.width}×${e.height}`,
      String(e.fps),
      e.videoCodec,
      e.audioCodec ? `${e.audioCodec} ${e.audioChannels}ch` : chalk.red('none'),
      formatBytes(e.sizeBytes),
      e.sidecarProfile ?? chalk.dim('—'),
      e.gtPath ? chalk.green('yes') : chalk.dim('no'),
      e.status.label === 'new' ? chalk.dim('new') : chalk.green(e.status.label),
    ]);
  }
  console.log(table.toString());
}

/** Per-stage wall time and real-time factor (wall / video duration) for the stages requested in this run. */
export function printStageSummary(records: StageRecords, stages: Stage[], durationS: number, runWallS: number): void {
  const table = new Table({
    head: ['stage', 'wall', 'RTF', 'node RSS', 'summary'].map((h) => chalk.cyan(h)),
    style: { head: [] },
  });
  for (const stage of stages) {
    const r = records[stage];
    if (!r) continue;
    table.push([stage, `${r.wallS.toFixed(1)} s`, (r.wallS / durationS).toFixed(4), `${r.nodePeakRssMiB} MiB`, r.summary]);
  }
  console.log(table.toString());
  console.log(`  this run: ${runWallS.toFixed(1)} s for ${formatDuration(durationS)} of video (RTF ${(runWallS / durationS).toFixed(4)})`);
}

export function printWarnings(warnings: string[]): void {
  for (const w of warnings) console.log(chalk.yellow(`warning: ${w}`));
}

/** The install check: Required / Optional tools / Optional features, a fix under each gap, then the verdict. */
export function printHealth(h: Health): void {
  const line = (x: { name: string; ok: boolean; detail: string; fix: string | null }, optional: boolean) => {
    console.log(`  ${x.ok ? ok(x.name) : optional ? `${chalk.yellow('✗')} ${x.name}` : bad(x.name)} ${chalk.dim(x.detail)}`);
    if (x.fix) console.log(`      ${chalk.cyan('fix:')} ${x.fix}`);
  };
  const group = (title: string, items: Array<{ name: string; ok: boolean; detail: string; fix: string | null }>, optional: boolean) => {
    console.log(chalk.bold(title));
    for (const x of items) line(x, optional);
    console.log();
  };
  group('Required', h.tools.filter((t) => t.required), false);
  group('Optional tools', h.tools.filter((t) => !t.required), true);
  group('Optional features', h.features, true);
  const missing = h.tools.filter((t) => t.required && !t.ok).length;
  console.log(missing ? chalk.red.bold(`${missing} required item(s) missing`) : chalk.green.bold('Ready to clip'));
}
