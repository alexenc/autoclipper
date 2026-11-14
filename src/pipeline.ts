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
import { blurPad, splitFace, splitScreen } from './reframe/blur_pad.js';
import { faceTrack } from './reframe/face_track.js';
import { actionTrack, ballTrack } from './reframe/action_track.js';
import { makeThumbnail, renderClip, RENDER_PARAMS } from './render.js';
import { loadSignal, loadSignalMeta, saveSignal, writeFloat32 } from './signals.js';
import { ensureLoudness, loadTracks, musicFor, type MusicMix, type Track } from './music.js';
import { bannerFor, loadProjects, projectSettings, type ProjectSettings } from './projects.js';
import type { CardText } from './layout.js';
import { applyInterests, type Interest } from './interests.js';
import { planBroll, stockPath, type BrollInsert } from './broll.js';
import { loadStock, type StockClip } from './stock.js';
import { stageDone, STAGES, type Stage } from './status.js';
import { allWords, loadTranscript, normalizeWord, splitUnits, wordsInRange, type Transcript, type Word } from './transcript.js';
import { spanLoudnessDb } from './wav.js';
import { imageForClip, searchImages } from './stock_images.js';
import { motionLoop } from './motion_gfx.js';
import { suggestTerms } from './stock_search.js';
import { ensureOverlay, loadMascotCode, OVERLAY_VERSION, overlaySummary, overlayZone, planOverlays, type OverlaySpec } from './overlays.js';
import { ensureIntro, handoverWhooshAt, INTRO_VERSION, introLead, introSfx, loadTokens, pickIntroBrand, topicText, type IntroRender, type IntroSpec } from './mascot_intro.js';
import { draftContext, ensureNarratedIntro, introContext, loadBrandVoice, loadPickedHooks, pickedHookFor, type ContextSource, type NarratedSpec } from './narrated_intro.js';
import { brandReelStyle } from './reel_studio.js';
import { loadEnv } from './env.js';
import type { SpeakOpts } from './tts.js';
import type { IntroStyle } from './config.js';
import { pickIllustration } from './intro_illustration.js';
import { ensureIntroAnim, INTRO_ANIM_VERSION, introAnimSummary, introWindow, planIntroAnim, type IntroAnimSpec } from './intro_anim.js';
import { sha1 } from './util.js';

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
  /** The video's project (name + settings; defaults outside a project), for the card layout texts. */
  project: { id: string | null; name: string | null; settings: ProjectSettings };
  /** TTS fetch/env for the narrated intro's voice (tests); default the global fetch and .env. */
  tts?: SpeakOpts;
  /** The office brain whose picked hooks may carry an intro context line (tests); default office/data/brain.json. */
  officeBrain?: string;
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

export const REFRAMERS: Record<string, Reframer> = {
  [blurPad.name]: blurPad,
  [faceTrack.name]: faceTrack,
  [splitScreen.name]: splitScreen,
  [splitFace.name]: splitFace,
  [actionTrack.name]: actionTrack,
  [ballTrack.name]: ballTrack,
};

/** Extra candidates beyond top_n so merging/limits still leave enough clips. */
const CANDIDATE_FACTOR = 3;

export function buildContext(video: VideoEntry, cfg: ResolvedConfig, workDir: string, ffmpeg: string, log: RunLogger, projectsFile?: string): PipelineContext {
  const p = ingestPaths(workDir);
  const project = video.project ? loadProjects(projectsFile).find((x) => x.id === video.project) : null;
  const settings = projectSettings(project);
  // The project's interest weights reshape the detectors (and so the heatmap and which clips are found).
  const profile = applyInterests(cfg.profile, project ? settings.interests : undefined);
  return { video, profile, workDir, proxyPath: p.proxy, audioPath: p.audio, cfg, ffmpeg, log, projectMusicDb: settings.musicLevelDb, project: { id: project?.id ?? null, name: project?.name ?? null, settings } };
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
  const s = ctx.project.settings;
  const card = { brandName: s.brandName, brandIcon: s.brandIcon, bannerText: s.bannerText, bannerColor: s.bannerColor };
  // The animated intro moves where captions start: counted only while the profile turns it on (per-clip picks re-render that clip).
  const introAnim = p.intro_anim.preset !== 'none' ? { intro_anim: p.intro_anim, introChannel: s.youtubeChannel, introMentions: s.mentions } : {};
  const caption = configHash({ cut, captions: p.captions, language: p.language, whisper: p.whisper, keywords, broll: p.broll, stockIds, card, version: 5, ...introAnim });
  // Mascot overlays count only while the profile has them on (per-clip choices are in each clip's render hash).
  const overlays = p.overlays.enabled ? { overlays: p.overlays, mascot: sha1(loadMascotCode(p.overlays.brand) ?? '') } : {};
  // Same for the mascot intro (each clip's own spec, mascot code and tokens are in its render hash).
  const intro = p.mascot_intro.enabled ? { mascot_intro: p.mascot_intro } : {};
  const render = configHash({ reframe, caption, RENDER_PARAMS, music: p.music, source, ...overlays, ...intro });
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
  // The project's campaign image fills the bottom half of the split layout.
  // Only reframers that go split call this (it may search stock photos).
  const plan = await reframerFor(ctx, clip).plan(ctx, clip, { ...opts, split_image: () => splitImageFor(ctx, clip) });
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
  const res = clipAss(ctx, clip, cc, inserts);
  if (!res) {
    fs.rmSync(file, { force: true });
    return { lines: 0, highlighted: 0, broll: inserts.length };
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, res.ass);
  return { lines: res.lines, highlighted: res.highlighted.length, broll: inserts.length };
}

/**
 * A clip's subtitle file (captions + the card's banner and brand), or null when there is nothing
 * to draw. `introAnim` previews another intro pick than the clip's own (captions start after it).
 */
export function clipAss(ctx: PipelineContext, clip: Clip, cc: CaptionContext | null, inserts: Array<Pick<BrollInsert, 'start' | 'end'>>, introAnim?: Clip['introAnim']): ReturnType<typeof buildAss> | null {
  // Card layout: the banner and brand are drawn with the captions, so the file is needed even
  // when captions are off for this clip.
  const box = cardBox(ctx, clip.id);
  const card = box ? { box: box.box, text: cardText(ctx, clip), split: box.split } : undefined;
  const withCaptions = captionsWanted(ctx, clip) && Boolean(cc);
  const headline = clipHeadline(clip, Boolean(card));
  if (!withCaptions && !card && !headline) return null;
  // The animated intro shows the first line itself: captions take over where it ends.
  const from = withCaptions ? clipIntroAnimEnd(ctx, clip, cc!.words, introAnim) : null;
  const clipWords = withCaptions ? wordsInRange(cc!.words, clip.start, clip.end).filter((w) => from === null || w.start - clip.start >= from) : [];
  const loudnessDb = withCaptions ? spanLoudnessDb(ctx.audioPath, clipWords) : [];
  return buildAss(
    {
      words: clipWords,
      clipStart: clip.start,
      clipEnd: clip.end,
      freq: cc?.freq ?? new Map(),
      totalWords: cc?.words.length ?? 0,
      keywords: cc?.keywords ?? [],
      loudnessDb,
      ...(inserts.length ? { emphasis: { windows: inserts.map((b) => [b.start, b.end] as [number, number]), scale: ctx.profile.broll.caption_scale } } : {}),
      ...(card ? { card } : {}),
      ...(from !== null ? { from } : {}),
      ...(headline ? { headline: { text: headline } } : {}),
    },
    ctx.profile.captions,
  );
}

/** The clip's headline when its layout draws one (full-frame layouts; the card shows its banner instead). */
export function clipHeadline(clip: Pick<Clip, 'headline'>, card: boolean): string | null {
  return !card && clip.headline?.trim() ? clip.headline.trim() : null;
}

/** The video box when this clip's plan uses the card layout (blur_pad's default), else null. */
export function cardBox(ctx: PipelineContext, clipId: string): { box: { x: number; y: number; w: number; h: number }; split: boolean } | null {
  const f = path.join(ctx.workDir, 'reframe', `${clipId}.json`);
  if (!fs.existsSync(f)) return null;
  const { plan } = JSON.parse(fs.readFileSync(f, 'utf8')) as { plan: ReframePlan };
  return plan.kind === 'filter' && plan.card ? { box: plan.card, split: Boolean(plan.split) } : null;
}

/** Banner and brand for a clip in the card layout (project settings + the clip's own banner). */
export function cardText(ctx: PipelineContext, clip: Clip): CardText {
  const s = ctx.project.settings;
  return { banner: bannerFor(s, clip, ctx.project.name), brandName: s.brandName, brandIcon: s.brandIcon, highlight: s.bannerColor };
}

/** The cutaways a render should use (files resolved; missing stock files dropped). */
export function clipBroll(ctx: PipelineContext, clip: Clip): BrollInsert[] {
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

/** The language overlay texts are picked in: the profile/sidecar's, else what whisper detected. */
export function clipLanguage(ctx: PipelineContext): string | null {
  return ctx.profile.language ?? loadTranscript(ctx.workDir)?.language ?? null;
}

/**
 * Whether a mascot layer (overlays / intro) is on for a clip: the clip's own switch wins while the
 * profile allows it (`per_clip`), else the profile's `enabled`. An explicit override (a preview) always counts.
 */
export function mascotLayerOn(cfg: { enabled: boolean; per_clip: boolean }, own: { enabled?: boolean } | undefined, explicit = false): boolean {
  return cfg.per_clip || explicit ? (own?.enabled ?? cfg.enabled) : cfg.enabled;
}

/**
 * The mascot overlays a render of this clip draws (profile `overlays` + the clip's own choices).
 * The hook bubble says the clip's banner text. Empty when overlays are off for the clip.
 */
export function clipOverlays(ctx: PipelineContext, clip: Clip, plan: ReframePlan, language?: string | null, override?: Clip['overlays']): OverlaySpec[] {
  const own = override ?? clip.overlays;
  const cfg = ctx.profile.overlays;
  if (!mascotLayerOn(cfg, own, override !== undefined)) return [];
  const hook = cardText(ctx, clip).banner;
  const zone = overlayZone(plan, { banner: hook, captionMarginV: ctx.profile.captions.margin_v });
  const specs = planOverlays({ clip: { ...clip, overlays: own }, seed: ctx.video.videoId, cfg, hook, language: language === undefined ? clipLanguage(ctx) : language, zone });
  // The mascot intro already opens the reel: no second entrance at second 0.
  return clipAnyIntro(ctx, clip) ? specs.filter((s) => s.moment !== 'intro') : specs;
}

/** Which intro look a clip uses: its own pick, else the profile's `mascot_intro.style`. */
export const clipIntroStyle = (ctx: PipelineContext, clip: Clip, override?: Clip['mascotIntro']): IntroStyle => (override ?? clip.mascotIntro)?.style ?? ctx.profile.mascot_intro.style;

/** Either intro a render of this clip puts in front (sticker or narrated), or null. */
export function clipAnyIntro(ctx: PipelineContext, clip: Clip, override?: Clip['mascotIntro']): IntroSpec | NarratedSpec | null {
  return clipIntroStyle(ctx, clip, override) === 'narrated' ? clipNarratedIntro(ctx, clip, override) : clipIntro(ctx, clip, override);
}

/** The voice the narrated intro of `brand` speaks with: the mascot's own (voice.json), else the profile's for the clip's language, else its default (Spain Spanish). */
export const introVoice = (ctx: PipelineContext, brand: string, language?: string | null) => {
  const n = ctx.profile.mascot_intro.narrated;
  return loadBrandVoice(brand) ?? (language ? n.voices[language] : undefined) ?? n.voice;
};

/**
 * The narrated intro of this clip (profile `mascot_intro` + `narrated`, the clip's own switch, hook
 * and context), or null when it's off, the clip uses the sticker look, or no listed brand has a
 * mascot. Hook: the clip's own intro text, else its hook's claim (the banner, the picked hook or the
 * title, up to its "…"). Context: none when the clip switched it off (`contextOff`), else the clip's own
 * lines, else the intro context the hook writer gave its picked hook (office brain), else a draft: the
 * hook's twist, else its keywords, else its transcript.
 */
export function clipNarratedIntro(ctx: PipelineContext, clip: Clip, override?: Clip['mascotIntro']): NarratedSpec | null {
  return narratedIntroWithSource(ctx, clip, override)?.spec ?? null;
}

/** The narrated intro and where its context lines came from (the review UI shows it): own, the picked hook's (with its id), the draft. */
export function narratedIntroWithSource(
  ctx: PipelineContext,
  clip: Clip,
  override?: Clip['mascotIntro'],
): { spec: NarratedSpec; contextFrom: ContextSource; contextHook: string | null } | null {
  const own = override ?? clip.mascotIntro;
  const cfg = ctx.profile.mascot_intro;
  if (clipIntroStyle(ctx, clip, override) !== 'narrated' || !mascotLayerOn(cfg, own, override !== undefined)) return null;
  const brand = pickIntroBrand(cfg.narrated.brands);
  if (!brand) return null;
  // The spoken hook: the clip's own intro text, else the claim of its hook (before "…"); its twist then opens the context.
  const banner = cardText(ctx, clip).banner || clip.title;
  const hook = own?.text?.trim() || topicText(banner);
  if (!hook) return null;
  const language = ctx.profile.language ?? cachedTranscript(ctx.workDir).language ?? 'es';
  const picked = pickedHookFor(loadPickedHooks(ctx.officeBrain), { texts: [banner, hook, clip.title], videoId: ctx.video.videoId, clipId: clip.id });
  const ctxLines = introContext({
    own: own?.context,
    off: own?.contextOff === true,
    hook: picked,
    draft: () => draftContext({ language, hook, banner, reasons: clip.reasons ?? [], said: wordsInRange(transcriptWords(ctx.workDir), clip.start, clip.end).map((w) => w.w).join(' ') }),
  });
  const spec: NarratedSpec = {
    kind: 'narrated',
    brand,
    language,
    hook,
    context: ctxLines.lines,
    voice: introVoice(ctx, brand, language),
    transition: own?.transition ?? cfg.transition,
    transitionS: cfg.transition_s,
    gapS: cfg.narrated.gap_s,
    poses: cfg.narrated.poses,
    palette: brandReelStyle(brand),
  };
  // The cartoon in the page's middle: the clip's pick, else the profile's (auto = from the title's words).
  const art = own?.illustration ?? cfg.narrated.illustration;
  if (art !== 'none') spec.illustration = pickIllustration([hook, banner, clip.title], art, language);
  return { spec, contextFrom: ctxLines.from, contextHook: ctxLines.hookId ?? null };
}

/**
 * The sticker mascot intro a render of this clip puts in front (profile `mascot_intro` + the clip's own
 * switch and text), or null when it's off, the clip uses the narrated look, or no listed brand has a mascot. The topic is the clip's
 * own intro text, else the first part of its hook (the banner: the picked hook or the title).
 */
export function clipIntro(ctx: PipelineContext, clip: Clip, override?: Clip['mascotIntro']): IntroSpec | null {
  const own = override ?? clip.mascotIntro;
  const cfg = ctx.profile.mascot_intro;
  if (clipIntroStyle(ctx, clip, override) !== 'sticker' || !mascotLayerOn(cfg, own, override !== undefined)) return null;
  const brand = pickIntroBrand(cfg.brands);
  if (!brand) return null;
  const text = own?.text?.trim() || topicText(cardText(ctx, clip).banner) || clip.title;
  if (!text) return null;
  return {
    brand,
    text,
    duration: cfg.duration_s,
    pose: cfg.pose,
    transition: own?.transition ?? cfg.transition,
    transitionS: Math.min(cfg.transition_s, cfg.duration_s - 1),
    background: cfg.background,
    sound: cfg.sound,
    tokens: loadTokens(brand),
  };
}

/**
 * The intro as the render needs it, or null: the sticker's alpha layer, or the narrated mini-reel
 * (rendered or reused; its new voice lines are spoken now, ElevenLabs credits). `dir` = where the
 * files go (the video's overlays/ for renders), `fileId` = their clip prefix.
 */
export async function introRender(ctx: PipelineContext, clipId: string, spec: IntroSpec | NarratedSpec | null, dir = overlaysDir(ctx.workDir)): Promise<IntroRender | null> {
  if (!spec) return null;
  const code = loadMascotCode(spec.brand);
  if (!code) return null;
  if ('kind' in spec) {
    if (!ctx.tts?.env) loadEnv();
    const r = await ensureNarratedIntro(spec, dir, clipId, code, { ffmpeg: ctx.ffmpeg, tts: ctx.tts });
    if (r.spoken) ctx.log.info(`narrated intro ${clipId}: ${r.spoken} voice line(s) spoken (${spec.voice.engine} "${spec.voice.voice}")`);
    const timing = { duration: r.duration, transition: spec.transition, transitionS: spec.transitionS };
    return { file: r.file, ...timing, background: 'brand', backgroundColor: spec.palette?.background ?? '#EDE3CF', dingAt: null, whooshAt: handoverWhooshAt(timing), audio: true };
  }
  return {
    file: await ensureIntro(ctx.ffmpeg, overlaysDir(ctx.workDir), clipId, spec, code),
    duration: spec.duration,
    transition: spec.transition,
    transitionS: spec.transitionS,
    background: spec.background,
    backgroundColor: spec.tokens.colors.background,
    ...introSfx(spec),
  };
}

/** The animated intro preset a clip uses: its own pick, else the profile's ('none' = off). */
export const introAnimPreset = (ctx: PipelineContext, clip: Clip, override?: Clip['introAnim']) => (override ?? clip.introAnim)?.preset ?? ctx.profile.intro_anim.preset;

/** Transcript words per work dir, re-read when the file changes (the review UI lists many clips). */
const wordsCache = new Map<string, { mtimeMs: number; words: Word[]; language: string | null }>();
function cachedTranscript(workDir: string): { words: Word[]; language: string | null } {
  const f = path.join(workDir, 'transcript.json');
  if (!fs.existsSync(f)) return { words: [], language: null };
  const mtimeMs = fs.statSync(f).mtimeMs;
  const hit = wordsCache.get(workDir);
  if (hit && hit.mtimeMs === mtimeMs) return hit;
  const t = loadTranscript(workDir);
  const entry = { mtimeMs, words: t ? allWords(t) : [], language: t?.language ?? null };
  wordsCache.set(workDir, entry);
  return entry;
}
function transcriptWords(workDir: string): Word[] {
  return cachedTranscript(workDir).words;
}

/** The clip's words around its start, clip-relative (what the animated intro is made of). */
function introWords(clip: Clip, words: Word[]): Word[] {
  return wordsInRange(words, clip.start, Math.min(clip.end, clip.start + 6)).map((w) => ({ ...w, start: w.start - clip.start, end: w.end - clip.start }));
}

const introAnimCfg = (ctx: PipelineContext, own: Clip['introAnim']) => ({ ...ctx.profile.intro_anim, duration_s: own?.duration ?? ctx.profile.intro_anim.duration_s });

/** Where the animated intro ends and captions start (clip-relative seconds), or null when the clip has none. */
export function clipIntroAnimEnd(ctx: PipelineContext, clip: Clip, words?: Word[], override?: Clip['introAnim']): number | null {
  if (introAnimPreset(ctx, clip, override) === 'none') return null;
  const ws = introWords(clip, words ?? transcriptWords(ctx.workDir));
  if (!ws.length) return null;
  return introWindow(ws, clip.end - clip.start, introAnimCfg(ctx, override ?? clip.introAnim));
}

/**
 * The animated intro a render of this clip draws over its first seconds (profile `intro_anim` +
 * the clip's own preset/length), placed around the clip's layout, with the project's mandatory
 * items; null when it's off or the clip has no words at its start.
 */
export function clipIntroAnim(ctx: PipelineContext, clip: Clip, plan: ReframePlan, override?: Clip['introAnim']): IntroAnimSpec | null {
  const preset = introAnimPreset(ctx, clip, override);
  if (preset === 'none') return null;
  const words = introWords(clip, transcriptWords(ctx.workDir));
  if (!words.length) return null;
  return planIntroAnim({
    preset,
    words,
    clipLen: clip.end - clip.start,
    cfg: introAnimCfg(ctx, override ?? clip.introAnim),
    plan,
    banner: plan.kind === 'filter' && plan.card ? cardText(ctx, clip).banner : '',
    settings: ctx.project.settings,
    captionMarginV: ctx.profile.captions.margin_v,
  });
}

/**
 * The clip rendered with an intro pick (its layout, captions from where the intro ends, the intro
 * layer and punch-in) into `out`, without touching the clip's own files: the first seconds for the
 * review UI's preview, or the whole clip (`full`, with its music and B-roll) for a sample render.
 * The subtitle file and the layer are written next to `out`.
 */
export async function renderIntroAnimPreview(ctx: PipelineContext, clip: Clip, override: Clip['introAnim'], out: string, opts: { full?: boolean; tailS?: number } = {}): Promise<IntroAnimSpec> {
  const { plan } = readJson<{ plan: ReframePlan }>(path.join(ctx.workDir, 'reframe', `${clip.id}.json`), `reframe/${clip.id}.json`);
  const spec = clipIntroAnim(ctx, clip, plan, override);
  if (!spec) throw new Error(`no words at the start of ${clip.id}: the intro has nothing to show`);
  const dir = path.dirname(out);
  fs.mkdirSync(dir, { recursive: true });
  const t = loadTranscript(ctx.workDir);
  const inserts = clipBroll(ctx, clip);
  const ass = clipAss(ctx, clip, t ? captionContext(ctx, t) : null, inserts, override);
  const assFile = ass ? path.join(dir, `${path.basename(out, '.mp4')}.ass`) : undefined;
  if (assFile) fs.writeFileSync(assFile, ass!.ass);
  const range = opts.full ? clip : { ...clip, end: Math.min(clip.end, clip.start + spec.duration + (opts.tailS ?? 1.5)) };
  await renderClip(ctx.ffmpeg, ctx.video.path, range, plan, out, undefined, assFile, {
    // Read-only track list (loudness as measured by the last render): a preview never writes music/.
    music: opts.full ? clipMusic(ctx, clip, loadTracks()) : null,
    voiceChannels: ctx.video.audioChannels,
    sourceOffsetS: ctx.video.sourceOffsetS,
    broll: opts.full ? inserts : [],
    overlays: [{ file: await ensureIntroAnim(ctx.ffmpeg, dir, `p_${clip.id}`, spec), at: 0 }],
    introZoom: spec.zoom ? { zoom: spec.zoom, duration: spec.duration } : null,
  });
  return spec;
}

/**
 * What a render drew as its intro, for clips/<id>.meta.json and the review UI (stale check). The
 * narrated one's length is only known once its voice exists: the render records it apart (introLead).
 */
export function introSummary(s: IntroSpec | NarratedSpec | null) {
  if (!s) return null;
  if ('kind' in s) return { style: 'narrated' as const, brand: s.brand, text: s.hook, context: s.context, voice: s.voice.voice, transition: s.transition, ...(s.illustration ? { illustration: s.illustration.kind } : {}) };
  return { brand: s.brand, text: s.text, duration: s.duration, lead: introLead(s), transition: s.transition };
}

export const overlaysDir = (workDir: string) => path.join(workDir, 'overlays');

/** Render (or reuse) the overlay files for these specs; [] and a warning when the brand has no mascot. */
export async function overlayFiles(ctx: PipelineContext, clipId: string, specs: OverlaySpec[]): Promise<Array<{ file: string; at: number }>> {
  const out: Array<{ file: string; at: number }> = [];
  for (const s of specs) {
    const code = loadMascotCode(s.brand);
    if (!code) {
      ctx.log.warn(`overlays: brand ${s.brand} has no mascot (brands/${s.brand}/mascot/mascot.js); ${clipId} renders without it`);
      continue;
    }
    out.push({ file: await ensureOverlay(ctx.ffmpeg, overlaysDir(ctx.workDir), clipId, s, code), at: s.at });
  }
  return out;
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
  // Written only when there is something to draw (captions, or the card's banner and brand).
  const ass = fs.existsSync(assFile) ? assFile : undefined;
  const card = plan.kind === 'filter' && plan.card ? cardText(ctx, clip) : null;
  const music = clipMusic(ctx, clip, tracks);
  const broll = clipBroll(ctx, clip);
  const wanted = clipOverlays(ctx, clip, plan);
  const overlays = wanted.filter((s) => loadMascotCode(s.brand) !== null);
  if (overlays.length < wanted.length) ctx.log.warn(`overlays: brand ${wanted[0]!.brand} has no mascot (brands/<brand>/mascot/mascot.js); ${clip.id} renders without them`);
  const overlayHash = overlays.length ? { overlays, mascot: sha1(overlays.map((s) => loadMascotCode(s.brand)).join('\n')), overlayVersion: OVERLAY_VERSION } : {};
  const intro = clipAnyIntro(ctx, clip);
  const introHash = intro ? { intro, introMascot: sha1(loadMascotCode(intro.brand) ?? ''), introVersion: INTRO_VERSION } : {};
  const introAnim = clipIntroAnim(ctx, clip, plan);
  const introAnimHash = introAnim ? { introAnim, introAnimVersion: INTRO_ANIM_VERSION } : {};
  const clipHash = configHash({ renderHash, start: clip.start, end: clip.end, plan, ass: ass ? fs.readFileSync(ass, 'utf8') : null, music, broll, ...overlayHash, ...introHash, ...introAnimHash });
  const out = path.join(dir, `${clip.id}.mp4`);
  if (!forced && manifest[clip.id] === clipHash && fs.existsSync(out)) return false;
  const preroll = await introRender(ctx, clip.id, intro);
  const lead = preroll ? introLead(preroll) : 0;
  await renderClip(ctx.ffmpeg, ctx.video.path, clip, plan, out, onProgress, ass, {
    music,
    voiceChannels: ctx.video.audioChannels,
    sourceOffsetS: ctx.video.sourceOffsetS,
    broll,
    // The animated intro goes on top of everything, from frame 0.
    overlays: [...(await overlayFiles(ctx, clip.id, overlays)), ...(introAnim ? [{ file: await ensureIntroAnim(ctx.ffmpeg, overlaysDir(ctx.workDir), clip.id, introAnim), at: 0 }] : [])],
    intro: preroll,
    introZoom: introAnim?.zoom ? { zoom: introAnim.zoom, duration: introAnim.duration } : null,
  });
  await makeThumbnail(ctx.ffmpeg, out, path.join(dir, `${clip.id}.jpg`), lead + (clip.end - clip.start) / 2);
  // What this render actually used, so the review UI can tell when a clip needs re-rendering.
  fs.writeFileSync(
    path.join(dir, `${clip.id}.meta.json`),
    JSON.stringify(
      {
        start: clip.start,
        end: clip.end,
        reframe: plan.strategy,
        captions: Boolean(ass) && captionsWanted(ctx, clip),
        // The banner and brand drawn (card layout): a change makes the clip need a re-render.
        card,
        // The headline on top for the whole clip (full-frame layouts), or null.
        headline: clipHeadline(clip, Boolean(card)),
        music: music ? path.basename(music.file) : null,
        musicGainDb: music ? music.gainDb : null,
        brollEnabled: brollWanted(ctx, clip),
        brollDensity: brollSettings(ctx, clip).max_inserts,
        brollHook: brollSettings(ctx, clip).hook.enabled,
        broll: broll.map((b) => ({ start: b.start, end: b.end, topic: b.topic, word: b.word, kind: b.kind, concept: b.concept, stockId: b.stockId, ...(b.hook ? { hook: true } : {}) })),
        // Mascot overlays drawn (moment, variation, text, start): a change makes the clip need a re-render.
        overlays: overlaySummary(overlays),
        // Mascot intro in front (topic text, length, how much later the clip starts), or null.
        intro: introSummary(intro),
        // Seconds the clip starts later (the intro in front), for the review UI's playhead.
        introLead: lead,
        introDuration: preroll ? preroll.duration : 0,
        // Animated intro over the first seconds (preset, length, its line and the project items shown), or null.
        introAnim: introAnimSummary(introAnim),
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
  // Overlay files are named <clip>-<moment>-<key>.mov.
  const odir = overlaysDir(ctx.workDir);
  if (fs.existsSync(odir)) for (const f of fs.readdirSync(odir)) if (f.endsWith('.mov') && !ids.has(f.split('-')[0]!)) fs.rmSync(path.join(odir, f), { force: true });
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

/**
 * The split layout's bottom image for a clip: the one picked in the review UI, else the first stock
 * image found for one of the clip's words (places, economy, B-roll concepts), else none.
 */
/**
 * The looping motion graphic for the split's bottom half: the clip's pick ('none' = use an image),
 * else the profile's `reframe.split_motion` unless the clip has its own image.
 */
export function splitMotionFor(ctx: PipelineContext, clip: Clip): string | null {
  if (clip.splitMotion === 'none') return null;
  if (clip.splitMotion) return motionLoop(clip.splitMotion);
  if (clip.splitImage) return null;
  return motionLoop((ctx.profile.reframe as { split_motion?: string }).split_motion);
}

export function knownSplitImage(ctx: PipelineContext, clip: Clip): string | null {
  const own = imageForClip(clip.splitImage, clipTerms(ctx, clip).map((x) => x.word));
  if (own) return own;
  // A photo picked for another clip of this video (same subject).
  const doc = fs.existsSync(clipsFile(ctx.workDir)) ? readClipsDoc(ctx.workDir).clips : [];
  for (const other of doc) if (other.splitImage && other.id !== clip.id) return imageForClip(other.splitImage, []);
  return null;
}

/** Search words for a clip (places, topics, B-roll concepts), best first. */
function clipTerms(ctx: PipelineContext, clip: Clip) {
  const t = loadTranscript(ctx.workDir);
  return t ? suggestTerms(wordsInRange(allWords(t), clip.start, clip.end), ctx.project.settings.interests, ctx.profile.broll, []) : [];
}

const TITLE_STOP = new Set('horas como cuando porque desde hasta sobre entre nuestro nuestra mejor nuevo nueva todos todas tiene funciona hacer puede quiere'.split(' '));

/** Key words of the video title for an image search ("24 Horas con un Cirujano Plástico" -> "cirujano plastico"). */
export function titleQuery(stem: string): string {
  const words = stem
    .replace(/\[[^\]]*\]|\([^)]*\)/g, ' ')
    .split(/[^\p{L}]+/u)
    .map((w) => normalizeWord(w))
    .filter((w) => w.length >= 5 && !TITLE_STOP.has(w));
  return [...words].sort((a, b) => b.length - a.length).slice(0, 2).sort((a, b) => words.indexOf(a) - words.indexOf(b)).join(' ');
}

/**
 * The split layout's bottom image, always trying to end with one: the known one (above), else a
 * stock photo search for the clip's place/topic words or, failing that, the video title's key
 * words, taking the first result. Null only without API keys or results (then the video, blurred).
 */
export async function splitImageFor(ctx: PipelineContext, clip: Clip): Promise<string | null> {
  const motion = splitMotionFor(ctx, clip);
  if (motion) return motion;
  const known = knownSplitImage(ctx, clip);
  if (known) return known;
  const pixabayKey = process.env.PIXABAY_API_KEY;
  const pexelsKey = process.env.PEXELS_API_KEY;
  if (!pixabayKey && !pexelsKey) return null;
  const topic = clipTerms(ctx, clip).find((t) => t.from !== 'broll');
  const title = titleQuery(ctx.video.stem);
  const queries = [...(topic ? [{ word: topic.word, query: topic.query, lang: topic.lang }] : []), ...(title ? [{ word: title, query: title, lang: 'es' as const }] : [])];
  for (const q of queries) {
    const [res] = await searchImages({ terms: [q], pixabayKey, pexelsKey, perTerm: 3 }).catch(() => []);
    const first = res?.added[0];
    if (first) {
      ctx.log.info(`split image for ${clip.id}: searched "${q.query}" -> ${first}`);
      return imageForClip(first, []);
    }
  }
  return null;
}
