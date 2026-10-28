import fs from 'node:fs';
import path from 'node:path';
import chalk from 'chalk';
import { cutClips, cutClipsByContext, mergeHumanEdits, type Clip } from './boundaries.js';
import { buildAss } from './captions.js';
import type { VideoEntry } from './catalog.js';
import { configHash, type ResolvedConfig } from './config.js';
import type { PointEvent, VideoContext } from './detectors/base.js';
import { DETECTORS } from './detectors/index.js';
import { fuse, type Candidate } from './fusion.js';
import { wordFrequencies } from './highlight.js';
import { INGEST_PARAMS, ingestPaths, runIngest } from './ingest.js';
import type { RunLogger } from './log.js';
import { ProgressBar } from './progress.js';
import type { ReframePlan, Reframer } from './reframe/base.js';
import { blurPad } from './reframe/blur_pad.js';
import { faceTrack } from './reframe/face_track.js';
import { makeThumbnail, renderClip, RENDER_PARAMS } from './render.js';
import { loadSignal, loadSignalMeta, saveSignal, writeFloat32 } from './signals.js';
import { ensureLoudness, musicFor, type MusicMix, type Track } from './music.js';
import { loadProjects, projectSettings } from './projects.js';
import { applyInterests, type Interest } from './interests.js';
import { planBroll, stockPath, type BrollInsert } from './broll.js';
import { loadStock, type StockClip } from './stock.js';
import { stageDone, STAGES, type Stage } from './status.js';
import { allWords, loadTranscript, splitUnits, wordsInRange, type Transcript, type Word } from './transcript.js';
import { spanLoudnessDb } from './wav.js';

export interface StageRecord {
  hash: string;
  completedAt: string;
  wallS: number;
  /** Peak RSS of this Node process during the stage (ffmpeg children not included). */
  nodePeakRssMiB: number;
  summary: string;
}
export type StageRecords = Partial<Record<Stage, StageRecord>>;

export interface PipelineContext extends VideoContext {
  cfg: ResolvedConfig;
  ffmpeg: string;
  log: RunLogger;
  /** The video's project music level (dB, project settings in the review UI). */
  projectMusicDb: number;
}

export type StageEvent =
  | { stage: Stage; state: 'start' }
  | { stage: Stage; state: 'cached' | 'done'; summary: string };

export interface PipelineOptions {
  stages: Stage[];
  force: Stage[];
  /** Stage lifecycle notifications (used by the review UI's job status). */
  onStage?: (e: StageEvent) => void;
}

export const REFRAMERS: Record<string, Reframer> = { [blurPad.name]: blurPad, [faceTrack.name]: faceTrack };

/** Extra candidates beyond top_n so merging/limits still leave enough clips. */
const CANDIDATE_FACTOR = 3;

export function buildContext(video: VideoEntry, cfg: ResolvedConfig, workDir: string, ffmpeg: string, log: RunLogger, projectsFile?: string): PipelineContext {
  const p = ingestPaths(workDir);
  const project = video.project ? loadProjects(projectsFile).find((x) => x.id === video.project) : null;
  const settings = projectSettings(project);
  // The project's interest weights reshape the detectors (and so the heatmap and which clips are found).
  const profile = applyInterests(cfg.profile, project ? settings.interests : undefined);
  return { video, profile, workDir, proxyPath: p.proxy, audioPath: p.audio, cfg, ffmpeg, log, projectMusicDb: settings.musicLevelDb };
}

function stagesFile(workDir: string): string {
  return path.join(workDir, 'stages.json');
}

export function readStageRecords(workDir: string): StageRecords {
  const f = stagesFile(workDir);
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as StageRecords) : {};
}

function writeStageRecords(workDir: string, records: StageRecords): void {
  fs.writeFileSync(stagesFile(workDir), JSON.stringify(records, null, 2));
}

function readJson<T>(file: string, what: string): T {
  if (!fs.existsSync(file)) throw new Error(`${what} not found at ${file}; run the earlier stages first.`);
  return JSON.parse(fs.readFileSync(file, 'utf8')) as T;
}

/** Detector options minus the fusion weight (weights only affect fusion, not the signal). */
function detectorOptions(cfg: Record<string, unknown>): Record<string, unknown> {
  const { weight: _weight, ...rest } = cfg;
  return rest;
}

/** Input hash per stage, chained so that a change upstream invalidates everything downstream. */
export function stageHashes(ctx: PipelineContext): { stage: Record<Stage, string>; detectors: Record<string, string> } {
  const p = ctx.profile;
  const ingest = configHash({ videoId: ctx.video.videoId, INGEST_PARAMS });
  const detectors: Record<string, string> = {};
  for (const [name, cfg] of Object.entries(p.detectors)) {
    const impl = DETECTORS[name];
    if (!impl) continue;
    const extra = name === 'transcript' ? { whisper: p.whisper, language: p.language } : {};
    detectors[name] = configHash({ name, version: impl.version, cfg: detectorOptions(cfg), ingest, ...extra });
  }
  const detect = configHash(detectors);
  const weights = Object.fromEntries(Object.entries(p.detectors).map(([k, v]) => [k, v.weight]));
  const fuseH = configHash({ detect, fusion: p.fusion, weights, factor: CANDIDATE_FACTOR, topN: p.boundaries.top_n });
  const cut = configHash({ fuse: fuseH, boundaries: p.boundaries, duration: ctx.video.durationS });
  // Plans are in source pixels and renders read the source file: a new source (e.g. a 1080p copy
  // linked with work_id) must re-plan and re-render, while analysis above stays cached.
  const source = {
    filename: ctx.video.filename,
    sizeBytes: ctx.video.sizeBytes,
    width: ctx.video.width,
    height: ctx.video.height,
    offsetS: ctx.video.sourceOffsetS,
  };
  const reframe = configHash({ cut, reframe: p.reframe, width: source.width, height: source.height });
  const keywords = p.detectors.transcript?.keywords ?? [];
  // B-roll is planned in the caption stage: its settings and the stock library feed this hash.
  const stockIds = loadStock().map((s) => `${s.id}:${s.topic}:${s.sha256.slice(0, 8)}:${(s.tags ?? []).join('|')}:${s.detail?.length ?? 0}${s.terms?.length ? `:${s.terms.join('|')}` : ''}`);
  const caption = configHash({ cut, captions: p.captions, language: p.language, whisper: p.whisper, keywords, broll: p.broll, stockIds, version: 4 });
  const render = configHash({ reframe, caption, RENDER_PARAMS, music: p.music, source });
  return { stage: { ingest, detect, fuse: fuseH, cut, reframe, caption, render }, detectors };
}

class RssSampler {
  private peak = process.memoryUsage().rss;
  private readonly timer = setInterval(() => {
    this.peak = Math.max(this.peak, process.memoryUsage().rss);
  }, 250);
  stop(): number {
    clearInterval(this.timer);
    this.peak = Math.max(this.peak, process.memoryUsage().rss);
    return Math.round(this.peak / 1024 / 1024);
  }
}

// ---------------------------------------------------------------- lock

export interface LockInfo {
  pid: number;
  kind: string;
  startedAt: string;
}

const lockFile = (workDir: string) => path.join(workDir, '.lock');

function pidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The live lock on this work dir, if any (stale locks from dead processes are ignored). */
export function readLock(workDir: string): LockInfo | null {
  const f = lockFile(workDir);
  if (!fs.existsSync(f)) return null;
  const info = JSON.parse(fs.readFileSync(f, 'utf8')) as LockInfo;
  return pidAlive(info.pid) ? info : null;
}

/** A lock left behind by a process that died (crash, server restart): the run was interrupted. */
export function hasStaleLock(workDir: string): boolean {
  return fs.existsSync(lockFile(workDir)) && readLock(workDir) === null;
}

/** Take the per-video lock or throw if another live process (or job) holds it. */
export function acquireLock(workDir: string, kind: string): () => void {
  const held = readLock(workDir);
  if (held) throw new Error(`video is busy: ${held.kind} (pid ${held.pid}) since ${held.startedAt}`);
  fs.mkdirSync(workDir, { recursive: true });
  fs.writeFileSync(lockFile(workDir), JSON.stringify({ pid: process.pid, kind, startedAt: new Date().toISOString() }));
  return () => fs.rmSync(lockFile(workDir), { force: true });
}

// ---------------------------------------------------------------- clips.json

export function clipsFile(workDir: string): string {
  return path.join(workDir, 'clips.json');
}

export interface ClipsDoc {
  videoId: string;
  profile: string;
  configHash: string;
  clips: Clip[];
}

export function readClipsDoc(workDir: string): ClipsDoc {
  return readJson<ClipsDoc>(clipsFile(workDir), 'clips.json');
}

/** Atomic write (temp + rename) so a reader never sees half a file. */
export function writeClipsDoc(workDir: string, doc: ClipsDoc): void {
  const tmp = `${clipsFile(workDir)}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(doc, null, 2));
  fs.renameSync(tmp, clipsFile(workDir));
}

// ---------------------------------------------------------------- per-clip steps (shared by stages and the review UI)

function reframerFor(ctx: PipelineContext, clip: Clip): Reframer {
  const strategy = clip.reframe ?? ctx.profile.reframe.strategy;
  const r = REFRAMERS[strategy];
  if (!r) ctx.log.warn(`reframe strategy ${strategy} not implemented; fell back to blur_pad for ${clip.id}`);
  return r ?? blurPad;
}

export async function planClip(ctx: PipelineContext, clip: Clip): Promise<ReframePlan> {
  const { strategy: _s, ...opts } = ctx.profile.reframe;
  const plan = await reframerFor(ctx, clip).plan(ctx, clip, opts);
  const dir = path.join(ctx.workDir, 'reframe');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${clip.id}.json`),
    JSON.stringify({ clip: { id: clip.id, start: clip.start, end: clip.end, framing: clip.framing ?? [] }, plan }, null, 2),
  );
  return plan;
}

export interface CaptionContext {
  words: Word[];
  freq: Map<string, number>;
  keywords: string[];
}

export function captionContext(ctx: PipelineContext, transcript: Transcript): CaptionContext {
  const words = allWords(transcript);
  return { words, freq: wordFrequencies(words), keywords: (ctx.profile.detectors.transcript?.keywords as string[] | undefined) ?? [] };
}

const captionsWanted = (ctx: PipelineContext, clip: Clip) => clip.captions ?? ctx.profile.captions.enabled;
export const brollWanted = (ctx: PipelineContext, clip: Clip) => clip.broll ?? ctx.profile.broll.enabled;

/** The profile's B-roll settings with this clip's review-UI overrides (density, 2-3 s hook). */
export function brollSettings(ctx: PipelineContext, clip: Clip): PipelineContext['profile']['broll'] {
  const b = ctx.profile.broll;
  return { ...b, max_inserts: clip.brollDensity ?? b.max_inserts, hook: { ...b.hook, enabled: clip.brollHook ?? b.hook.enabled } };
}

const brollFile = (ctx: PipelineContext, clipId: string) => path.join(ctx.workDir, 'broll', `${clipId}.json`);

/** Plan stock cutaways for a clip into broll/<id>.json (or remove it when B-roll is off). */
export function writeClipBroll(ctx: PipelineContext, clip: Clip, cc: CaptionContext | null, stock: StockClip[]): BrollInsert[] {
  const file = brollFile(ctx, clip.id);
  if (!brollWanted(ctx, clip) || !cc || !stock.length) {
    fs.rmSync(file, { force: true });
    return [];
  }
  const inserts = planBroll(clip, cc.words, brollSettings(ctx, clip), stock);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ clip: { id: clip.id, start: clip.start, end: clip.end }, inserts }, null, 2));
  return inserts;
}

/**
 * Plan B-roll, then write (or remove, when captions are off for this clip) captions/<id>.ass.
 * Captions grow and centre during cutaways so they stay readable over full-frame stock.
 */
export function writeClipCaptions(
  ctx: PipelineContext,
  clip: Clip,
  cc: CaptionContext | null,
  stock: StockClip[] = loadStock(),
): { lines: number; highlighted: number; broll: number } {
  const inserts = writeClipBroll(ctx, clip, cc, stock);
  const file = path.join(ctx.workDir, 'captions', `${clip.id}.ass`);
  if (!captionsWanted(ctx, clip) || !cc) {
    fs.rmSync(file, { force: true });
    return { lines: 0, highlighted: 0, broll: inserts.length };
  }
  const clipWords = wordsInRange(cc.words, clip.start, clip.end);
  const loudnessDb = spanLoudnessDb(ctx.audioPath, clipWords);
  const res = buildAss(
    {
      words: clipWords,
      clipStart: clip.start,
      clipEnd: clip.end,
      freq: cc.freq,
      totalWords: cc.words.length,
      keywords: cc.keywords,
      loudnessDb,
      ...(inserts.length ? { emphasis: { windows: inserts.map((b) => [b.start, b.end] as [number, number]), scale: ctx.profile.broll.caption_scale } } : {}),
    },
    ctx.profile.captions,
  );
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, res.ass);
  return { lines: res.lines, highlighted: res.highlighted.length, broll: inserts.length };
}

/** The cutaways a render should use (files resolved; missing stock files dropped). */
function clipBroll(ctx: PipelineContext, clip: Clip): BrollInsert[] {
  const file = brollFile(ctx, clip.id);
  if (!brollWanted(ctx, clip) || !fs.existsSync(file)) return [];
  const { inserts } = JSON.parse(fs.readFileSync(file, 'utf8')) as { inserts: BrollInsert[] };
  return inserts.map((b) => ({ ...b, file: stockPath(b.file) })).filter((b) => fs.existsSync(b.file));
}

function readManifest(dir: string): Record<string, string> {
  const f = path.join(dir, 'manifest.json');
  return fs.existsSync(f) ? (JSON.parse(fs.readFileSync(f, 'utf8')) as Record<string, string>) : {};
}

function writeManifest(dir: string, manifest: Record<string, string>): void {
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
}

/** Background bed for a clip (or null): clip override first, then the profile; level = project + clip. */
export function clipMusic(ctx: PipelineContext, clip: Clip, tracks: Track[]): MusicMix | null {
  return musicFor(clip.id, clip.end - clip.start, ctx.profile.music, tracks, clip.music, ctx.projectMusicDb + (clip.musicLevel ?? 0));
}

/** Render one clip unless its inputs are unchanged. Returns true when it rendered. */
async function renderOne(
  ctx: PipelineContext,
  clip: Clip,
  renderHash: string,
  manifest: Record<string, string>,
  forced: boolean,
  tracks: Track[],
  onProgress?: (f: number) => void,
): Promise<boolean> {
  const dir = path.join(ctx.workDir, 'clips');
  fs.mkdirSync(dir, { recursive: true });
  const { plan } = readJson<{ plan: ReframePlan }>(path.join(ctx.workDir, 'reframe', `${clip.id}.json`), `reframe/${clip.id}.json`);
  const assFile = path.join(ctx.workDir, 'captions', `${clip.id}.ass`);
  const ass = captionsWanted(ctx, clip) && fs.existsSync(assFile) ? assFile : undefined;
  const music = clipMusic(ctx, clip, tracks);
  const broll = clipBroll(ctx, clip);
  const clipHash = configHash({ renderHash, start: clip.start, end: clip.end, plan, ass: ass ? fs.readFileSync(ass, 'utf8') : null, music, broll });
  const out = path.join(dir, `${clip.id}.mp4`);
  if (!forced && manifest[clip.id] === clipHash && fs.existsSync(out)) return false;
  await renderClip(ctx.ffmpeg, ctx.video.path, clip, plan, out, onProgress, ass, {
    music,
    voiceChannels: ctx.video.audioChannels,
    sourceOffsetS: ctx.video.sourceOffsetS,
    broll,
  });
  await makeThumbnail(ctx.ffmpeg, out, path.join(dir, `${clip.id}.jpg`), (clip.end - clip.start) / 2);
  // What this render actually used, so the review UI can tell when a clip needs re-rendering.
  fs.writeFileSync(
    path.join(dir, `${clip.id}.meta.json`),
    JSON.stringify(
      {
        start: clip.start,
        end: clip.end,
        reframe: plan.strategy,
        captions: Boolean(ass),
        music: music ? path.basename(music.file) : null,
        musicGainDb: music ? music.gainDb : null,
        brollEnabled: brollWanted(ctx, clip),
        brollDensity: brollSettings(ctx, clip).max_inserts,
        brollHook: brollSettings(ctx, clip).hook.enabled,
        broll: broll.map((b) => ({ start: b.start, end: b.end, topic: b.topic, word: b.word, kind: b.kind, concept: b.concept, stockId: b.stockId, ...(b.hook ? { hook: true } : {}) })),
      },
      null,
      2,
    ),
  );
  manifest[clip.id] = clipHash;
  writeManifest(dir, manifest);
  ctx.log.info(
    `rendered ${clip.id} [${clip.start}-${clip.end}]${music ? ` music=${path.basename(music.file)} gain=${music.gainDb}dB` : ''}${broll.length ? ` broll=${broll.map((b) => b.topic).join(',')}` : ''}`,
  );
  return true;
}

/**
 * Review UI "Re-render": reframe + captions + render for a single clip, using the
 * clip's current bounds and overrides from clips.json.
 */
export async function rerenderClip(ctx: PipelineContext, clipId: string, onProgress?: (f: number) => void): Promise<void> {
  const clip = readClipsDoc(ctx.workDir).clips.find((c) => c.id === clipId);
  if (!clip) throw new Error(`clip ${clipId} not found in clips.json`);
  await planClip(ctx, clip);
  const transcript = loadTranscript(ctx.workDir);
  writeClipCaptions(ctx, clip, transcript ? captionContext(ctx, transcript) : null);
  const dir = path.join(ctx.workDir, 'clips');
  fs.mkdirSync(dir, { recursive: true });
  const manifest = readManifest(dir);
  const tracks = await ensureLoudness(ctx.ffmpeg);
  await renderOne(ctx, clip, stageHashes(ctx).stage.render, manifest, true, tracks, onProgress);
}

// ---------------------------------------------------------------- stages

async function stageIngest(ctx: PipelineContext): Promise<string> {
  const bar = new ProgressBar('ingest');
  const { proxyHeight } = await runIngest(ctx.ffmpeg, ctx.video, ctx.workDir, (f) => bar.update(f));
  const wavMiB = fs.statSync(ctx.audioPath).size / 1024 / 1024;
  const summary = `proxy ${proxyHeight}p + audio.wav 16 kHz mono (${wavMiB.toFixed(0)} MiB)`;
  bar.done(summary);
  return summary;
}

async function stageDetect(ctx: PipelineContext, detectorHashes: Record<string, string>, forced: boolean): Promise<string> {
  const ran: string[] = [];
  const cached: string[] = [];
  for (const [name, cfg] of Object.entries(ctx.profile.detectors)) {
    const impl = DETECTORS[name];
    if (!impl) {
      console.log(chalk.dim(`  • ${name}: not implemented yet, skipped`));
      ctx.log.warn(`detector ${name} not implemented; skipped`);
      continue;
    }
    const meta = loadSignalMeta(ctx.workDir, name);
    if (!forced && meta?.configHash === detectorHashes[name]) {
      console.log(chalk.dim(`  • ${name}: cached`));
      cached.push(name);
      continue;
    }
    const bar = new ProgressBar(name);
    const started = Date.now();
    impl.progress = (f) => bar.update(f);
    const timeline = await impl.run(ctx, detectorOptions(cfg));
    const wallS = (Date.now() - started) / 1000;
    saveSignal(ctx.workDir, timeline, { detector: name, configHash: detectorHashes[name]!, version: impl.version, wallS, stats: timeline.stats });
    const stats = timeline.stats ? Object.entries(timeline.stats).map(([k, v]) => `${k}=${Number(v.toFixed(2))}`).join(' ') : '';
    bar.done(stats);
    ctx.log.info(`detector ${name} done in ${wallS.toFixed(1)}s ${stats}`);
    ran.push(name);
  }
  if (ran.length + cached.length === 0) throw new Error('detect: no implemented detector is enabled in this profile');
  return `ran: ${ran.join(', ') || '-'}; cached: ${cached.join(', ') || '-'}`;
}

/** Signals available for fusion: enabled in the profile, implemented, and present on disk. */
export function loadEnabledSignals(ctx: PipelineContext, only?: string[]): Record<string, Float32Array> {
  const out: Record<string, Float32Array> = {};
  for (const name of Object.keys(ctx.profile.detectors)) {
    if (only && !only.includes(name)) continue;
    const s = loadSignal(ctx.workDir, name);
    if (s) out[name] = s.timeline.scores;
  }
  return out;
}

async function stageFuse(ctx: PipelineContext): Promise<string> {
  const signals = loadEnabledSignals(ctx);
  const weights = Object.fromEntries(Object.entries(ctx.profile.detectors).map(([k, v]) => [k, v.weight]));
  const maxCandidates = ctx.profile.boundaries.top_n * CANDIDATE_FACTOR;
  const res = fuse(signals, weights, ctx.profile.fusion, maxCandidates);
  writeFloat32(path.join(ctx.workDir, 'fused.f32'), res.fused);
  fs.writeFileSync(
    path.join(ctx.workDir, 'candidates.json'),
    JSON.stringify({ videoId: ctx.video.videoId, detectors: Object.keys(signals), weights: res.weights, candidates: res.candidates }, null, 2),
  );
  const summary = `${res.candidates.length} candidates from ${Object.keys(signals).join(' + ')}`;
  console.log(`  ${chalk.green('✓')} fuse ${summary}`);
  return summary;
}

/**
 * Candidates -> clips with the profile's boundary rules (context-aware when a transcript exists),
 * plus keyword reason chips. Pure with respect to the work dir (reads only), so the benchmark can
 * run it for detector subsets without touching clips.json.
 */
/** A preset's clip list for one video: what Process would pick with those interests, not rendered. */
export interface ClipSet {
  presetId: string;
  name: string;
  /** Changes when the interests, the profile or the analysis change (then the set is recomputed). */
  key: string;
  computedAt: string;
  clips: Clip[];
  /** The fused interest curve (1 value/s) behind this set: the heatmap for this preset. */
  fused: number[];
}

const setsDir = (workDir: string) => path.join(workDir, 'sets');

/**
 * The clip set for an interest preset, from cache when still valid. Re-scores the transcript with
 * the preset's topics in memory and reuses the cached audio/scene signals, so it takes seconds and
 * never touches clips.json, the saved signals or the renders. Needs a processed video.
 */
export async function clipSet(ctx: PipelineContext, preset: { id: string; name: string; interests: Interest[] }): Promise<ClipSet> {
  const profile = applyInterests(ctx.cfg.profile, preset.interests);
  const pctx: PipelineContext = { ...ctx, profile };
  const key = stageHashes(pctx).stage.cut;
  const file = path.join(setsDir(ctx.workDir), `${preset.id}.json`);
  if (fs.existsSync(file)) {
    const cached = JSON.parse(fs.readFileSync(file, 'utf8')) as ClipSet;
    if (cached.key === key) return { ...cached, name: preset.name };
  }
  if (!fs.existsSync(path.join(ctx.workDir, 'clips.json'))) throw new Error('process the video first');
  const tcfg = profile.detectors.transcript;
  const signals = loadEnabledSignals(pctx);
  let events: PointEvent[] | undefined;
  if (tcfg && DETECTORS.transcript && loadTranscript(ctx.workDir)) {
    const tl = await DETECTORS.transcript.run(pctx, tcfg);
    signals.transcript = tl.scores;
    events = tl.events;
  }
  const weights = Object.fromEntries(Object.entries(profile.detectors).map(([k, v]) => [k, v.weight]));
  const res = fuse(signals, weights, profile.fusion, profile.boundaries.top_n * CANDIDATE_FACTOR);
  const set: ClipSet = { presetId: preset.id, name: preset.name, key, computedAt: new Date().toISOString(), clips: selectClips(pctx, res.candidates, events).clips, fused: Array.from(res.fused, (v) => Math.round(v * 1000) / 1000) };
  fs.mkdirSync(setsDir(ctx.workDir), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(set, null, 2));
  return set;
}

export function selectClips(ctx: PipelineContext, candidates: Candidate[], transcriptEvents?: PointEvent[]): { clips: Clip[]; how: string } {
  const b = ctx.profile.boundaries;
  const transcript = b.mode === 'fixed' ? null : loadTranscript(ctx.workDir);
  if (b.mode === 'transcript' && !transcript) throw new Error('boundaries.mode is "transcript" but there is no transcript.json; enable the transcript detector.');

  const sceneCuts = loadSignal(ctx.workDir, 'scene_cuts')?.timeline.events.map((e) => e.t) ?? [];
  let clips: Clip[];
  let how: string;
  if (transcript) {
    const units = splitUnits(allWords(transcript));
    clips = cutClipsByContext(candidates, b, ctx.video.durationS, units, sceneCuts);
    how = `context-aware (${units.length} sentence units${sceneCuts.length && b.snap_to_scene_cut ? `, ${sceneCuts.length} scene cuts` : ''})`;
  } else {
    clips = cutClips(candidates, b, ctx.video.durationS, sceneCuts);
    how = sceneCuts.length ? 'fixed window, snapped to scene cuts' : 'fixed window';
  }

  // Keyword chips (e.g. "dinero") from the transcript detector's events inside each clip.
  const kwEvents = transcriptEvents ?? loadSignal(ctx.workDir, 'transcript')?.timeline.events ?? [];
  for (const clip of clips) {
    const kws = [...new Set(kwEvents.filter((e) => e.t >= clip.start && e.t <= clip.end).map((e) => String(e.meta?.keyword ?? e.label)))];
    clip.reasons.push(...kws.slice(0, 3).map((k) => `"${k}"`));
  }
  return { clips, how };
}

/** Fuse cached signals of a detector subset and select clips (benchmark ablations). */
export function fuseAndSelect(ctx: PipelineContext, detectors?: string[]): { clips: Clip[]; detectors: string[] } {
  const signals = loadEnabledSignals(ctx, detectors);
  const weights = Object.fromEntries(Object.entries(ctx.profile.detectors).map(([k, v]) => [k, v.weight]));
  const res = fuse(signals, weights, ctx.profile.fusion, ctx.profile.boundaries.top_n * CANDIDATE_FACTOR);
  return { clips: selectClips(ctx, res.candidates).clips, detectors: Object.keys(signals) };
}

async function stageCut(ctx: PipelineContext): Promise<string> {
  const { candidates } = readJson<{ candidates: Candidate[] }>(path.join(ctx.workDir, 'candidates.json'), 'candidates.json');
  const { clips, how } = selectClips(ctx, candidates);

  // Keep review work (approvals, rejections, edits) from the previous clips.json.
  const previous = fs.existsSync(clipsFile(ctx.workDir)) ? readClipsDoc(ctx.workDir).clips : [];
  const merged = mergeHumanEdits(clips, previous);
  const keptHuman = merged.filter((c) => c.edited || c.status !== 'pending').length;

  writeClipsDoc(ctx.workDir, { videoId: ctx.video.videoId, profile: ctx.cfg.profileName, configHash: ctx.cfg.hash, clips: merged });
  const lens = merged.map((c) => c.end - c.start);
  const summary =
    `${merged.length} clips, ${Math.min(...lens).toFixed(0)}-${Math.max(...lens).toFixed(0)} s, ${how}` +
    (keptHuman ? `, ${keptHuman} reviewed clips kept` : '');
  console.log(`  ${chalk.green('✓')} cut ${summary}`);
  return summary;
}

/** Captions and stock B-roll plans (cutaways need the transcript too, and captions grow during them). */
async function stageCaption(ctx: PipelineContext): Promise<string> {
  const clips = readClipsDoc(ctx.workDir).clips;
  const dir = path.join(ctx.workDir, 'captions');
  const anyCaptions = clips.some((c) => captionsWanted(ctx, c));
  const anyBroll = clips.some((c) => brollWanted(ctx, c));
  if (!anyCaptions) fs.rmSync(dir, { recursive: true, force: true });
  if (!anyBroll) fs.rmSync(path.join(ctx.workDir, 'broll'), { recursive: true, force: true });
  if (!anyCaptions && !anyBroll) return 'disabled';

  const transcript = loadTranscript(ctx.workDir);
  if (!transcript && anyCaptions) throw new Error('captions need transcript.json; enable the transcript detector or set captions.enabled: false.');
  const cc = transcript ? captionContext(ctx, transcript) : null;
  const stock = loadStock();
  let highlighted = 0;
  let lines = 0;
  let broll = 0;
  for (const clip of clips) {
    const r = writeClipCaptions(ctx, clip, cc, stock);
    highlighted += r.highlighted;
    lines += r.lines;
    broll += r.broll;
  }
  const ids = new Set(clips.map((c) => c.id));
  pruneStale(dir, ids, ['.ass']);
  pruneStale(path.join(ctx.workDir, 'broll'), ids, ['.json']);
  const parts = [`${clips.length} clips`];
  if (anyCaptions) parts.push(`${lines} lines, ${highlighted} highlighted words (${ctx.profile.captions.highlight_color})`);
  if (anyBroll) parts.push(stock.length ? `${broll} stock cutaways` : 'B-roll on but stock library is empty');
  const summary = parts.join(', ');
  console.log(`  ${chalk.green('✓')} caption ${summary}`);
  return summary;
}

/** Remove files in `dir` with `ext` whose clip id is no longer in `ids` (our own outputs only). */
function pruneStale(dir: string, ids: Set<string>, exts: string[]): void {
  if (!fs.existsSync(dir)) return;
  for (const f of fs.readdirSync(dir)) {
    const ext = exts.find((e) => f.endsWith(e));
    if (ext && !ids.has(f.slice(0, -ext.length))) fs.rmSync(path.join(dir, f));
  }
}

async function stageReframe(ctx: PipelineContext): Promise<string> {
  const clips = readClipsDoc(ctx.workDir).clips;
  const used = new Set<string>();
  for (const clip of clips) {
    await planClip(ctx, clip);
    used.add(reframerFor(ctx, clip).name);
  }
  pruneStale(path.join(ctx.workDir, 'reframe'), new Set(clips.map((c) => c.id)), ['.json']);
  const summary = `${clips.length} plans (${[...used].join(', ')})`;
  console.log(`  ${chalk.green('✓')} reframe ${summary}`);
  return summary;
}

async function stageRender(ctx: PipelineContext, renderHash: string, forced: boolean): Promise<string> {
  const clips = readClipsDoc(ctx.workDir).clips;
  const dir = path.join(ctx.workDir, 'clips');
  fs.mkdirSync(dir, { recursive: true });
  const manifest = readManifest(dir);

  const tracks = await ensureLoudness(ctx.ffmpeg);
  const bar = new ProgressBar(`render ${clips.length} clips`);
  const total = clips.reduce((s, c) => s + (c.end - c.start), 0);
  let doneS = 0;
  let rendered = 0;
  for (const clip of clips) {
    const len = clip.end - clip.start;
    if (await renderOne(ctx, clip, renderHash, manifest, forced, tracks, (f) => bar.update((doneS + f * len) / total))) rendered++;
    doneS += len;
  }
  const ids = new Set(clips.map((c) => c.id));
  pruneStale(dir, ids, ['.mp4', '.jpg', '.meta.json']);
  for (const id of Object.keys(manifest)) if (!ids.has(id)) delete manifest[id];
  writeManifest(dir, manifest);

  const summary = `${rendered} rendered, ${clips.length - rendered} cached → clips/`;
  bar.done(summary);
  return summary;
}

// ---------------------------------------------------------------- orchestration

export async function runPipeline(ctx: PipelineContext, opts: PipelineOptions): Promise<StageRecords> {
  const release = acquireLock(ctx.workDir, 'pipeline');
  try {
    return await runStages(ctx, opts);
  } finally {
    release();
  }
}

async function runStages(ctx: PipelineContext, opts: PipelineOptions): Promise<StageRecords> {
  const records = readStageRecords(ctx.workDir);
  const hashes = stageHashes(ctx);
  let upstreamRan = false;

  for (const stage of STAGES) {
    if (!opts.stages.includes(stage)) continue;
    const hash = hashes.stage[stage];
    const forced = opts.force.includes(stage);
    const rec = records[stage];
    // Disabled captions legitimately leave no output files behind.
    const outputsOk = stage === 'caption' && !ctx.profile.captions.enabled ? true : stageDone(ctx.workDir, stage);
    if (!forced && !upstreamRan && rec?.hash === hash && outputsOk) {
      console.log(chalk.dim(`  • ${stage}: cached (${rec.summary})`));
      opts.onStage?.({ stage, state: 'cached', summary: rec.summary });
      continue;
    }

    ctx.log.info(`stage ${stage} start hash=${hash}${forced ? ' (forced)' : ''}`);
    opts.onStage?.({ stage, state: 'start' });
    const rss = new RssSampler();
    const started = Date.now();
    let summary: string;
    let peakRss: number;
    try {
      switch (stage) {
        case 'ingest':
          summary = await stageIngest(ctx);
          break;
        case 'detect':
          summary = await stageDetect(ctx, hashes.detectors, forced);
          break;
        case 'fuse':
          summary = await stageFuse(ctx);
          break;
        case 'cut':
          summary = await stageCut(ctx);
          break;
        case 'reframe':
          summary = await stageReframe(ctx);
          break;
        case 'caption':
          summary = await stageCaption(ctx);
          break;
        case 'render':
          summary = await stageRender(ctx, hash, forced);
          break;
      }
    } catch (err) {
      ctx.log.error(`stage ${stage} failed: ${(err as Error).stack ?? String(err)}`);
      throw err;
    } finally {
      peakRss = rss.stop();
    }
    const wallS = (Date.now() - started) / 1000;
    records[stage] = {
      hash,
      completedAt: new Date().toISOString(),
      wallS: Math.round(wallS * 100) / 100,
      nodePeakRssMiB: peakRss,
      summary,
    };
    writeStageRecords(ctx.workDir, records);
    ctx.log.info(`stage ${stage} done in ${wallS.toFixed(1)}s: ${summary}`);
    opts.onStage?.({ stage, state: 'done', summary });
    upstreamRan = true;
  }
  return records;
}
