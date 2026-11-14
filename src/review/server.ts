import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { truncateTitle, type Clip, type ClipIntro, type ClipIntroAnim, type ClipOverlays, type ClipStatus } from '../boundaries.js';
import { INTRO_ANIM_LABELS, introAnimSummary } from '../intro_anim.js';
import { ensureIntro, INTRO_TRANSITION_LABELS, introAudioSource, introLead, introVideoGraph, pickIntroBrand, type IntroRender } from '../mascot_intro.js';
import { scanVideos, type VideoEntry } from '../catalog.js';
import {
  ILLUSTRATION_CHOICES,
  INTRO_ANIM_PRESETS,
  INTRO_STYLES,
  INTRO_TRANSITIONS,
  listProfiles,
  OVERLAY_VARIANTS,
  resolveConfig,
  type IllustrationChoice,
  type IntroStyle,
  type IntroTransition,
  type OverlayMoment,
} from '../config.js';
import { estimateNarratedS, loadBrandVoice, saveBrandVoice } from '../narrated_intro.js';
import { loadMascotCode, overlaySummary, VARIANT_LABELS } from '../overlays.js';
import { runFfmpeg } from '../ffmpeg.js';
import { withOverlays } from '../render.js';
import type { ReframePlan } from '../reframe/base.js';
import { downloadYoutube, normalizeYoutubeUrl } from '../download.js';
import { exportApproved, projectFolderName, titleFileName } from '../export.js';
import { ROOT } from '../paths.js';
import { bannerFor, createProject, DEFAULT_PROJECT_SETTINGS, deleteProject, loadProjects, MUSIC_LEVEL_RANGE_DB, projectSettings, updateProjectSettings, updateSidecar } from '../projects.js';
import { ANALYTICS_TOKEN_FILE, loadOrCreateToken, MAX_UPLOAD_BYTES, tokenMatches, UploadError, validateUpload, writeUpload, type UploadFields } from '../analytics_upload.js';
import { HttpError, isSameOriginWrite, readJsonBody, safeJoin, sendFile, sendJson } from '../http-util.js';
import { RunLogger } from '../log.js';
import { videoWorkDir } from '../paths.js';
import {
  acquireLock,
  buildContext,
  cardText,
  clipHeadline,
  clipLanguage,
  clipOverlays,
  clipIntro,
  clipAnyIntro,
  clipIntroStyle,
  clipNarratedIntro,
  narratedIntroWithSource,
  introRender,
  clipIntroAnim,
  introAnimPreset,
  renderIntroAnimPreview,
  introSummary,
  mascotLayerOn,
  overlayFiles,
  overlaysDir,
  knownSplitImage,
  splitMotionFor,
  clipSet,
  type ClipSet,
  hasStaleLock,
  readClipsDoc,
  readLock,
  REFRAMERS,
  clipMusic,
  rerenderClip,
  runPipeline,
  writeClipsDoc,
  type PipelineContext,
  type StageEvent,
} from '../pipeline.js';
import { setProgressListener } from '../progress.js';
import { detectFaces, extractDetFrames } from '../faces.js';
import { loadTracks } from '../music.js';
import { loadLibrary, loadStock, STOCK_DIR } from '../stock.js';
import { reviewStock, searchStock, suggestTerms, type SearchResult } from '../stock_search.js';
import { loadImages, searchImages } from '../stock_images.js';
import { allWords, loadTranscript, wordsInRange } from '../transcript.js';
import { bannerParts, isLoopVideo, type CardText } from '../layout.js';
import { deleteMotion, listMotions, MOTION_SECONDS, motionPaths, type MotionMeta } from '../motion_gfx.js';
import { defaultBrain, generateMotion, type Activity, type MotionBrain, type MotionStep, type PlanUsage } from '../motion_gen.js';
import { PLATFORMS, Publisher, type Platform, type PublishRecord } from '../publish/index.js';
import { applyUploadRules, exportBaseName } from '../publish/rules.js';
import { BUILTIN_TOPICS } from '../interests.js';
import { clipRangeAt, SearchService, type SearchFilter, type SearchMode, type SearchSort } from '../search.js';
import { readFloat32 } from '../signals.js';
import { STAGES } from '../status.js';
import { loadEnv } from '../env.js';
import { BRANDS_DIR } from '../mascot.js';
import { CARD_ICONS, CARD_TYPES, exportReel, renderReel, ReelScriptSchema, type ReelScript } from '../reel.js';
import { CARD_MAX_W, CARD_WIDTH } from '../reel_scene.js';
import {
  draftReelScript,
  listReelBrands,
  listReels,
  newReelId,
  previewFrame,
  readReelScript,
  reelWorkDir,
  saveReelScript,
  validateReelScript,
  voiceStatus,
  cachedLineWav,
  type DraftInput,
  type ReelRenderInfo,
} from '../reel_studio.js';
import { listVoices, speakScript, TTS_DEFAULT_MODEL, TTS_ENGINES, TTS_KEY_ENV, type SpeakOpts, type TtsEngine } from '../tts.js';
import type { WhisperSetup } from '../whisper.js';
import type { Capabilities } from '../capabilities.js';
import { checkHealth, type Health } from '../health.js';
import { PLATFORM_NAME as VIRALITY_PLATFORM_NAME, PLATFORMS as VIRALITY_PLATFORMS, predictVirality, type Platform as ViralityPlatform } from '../virality.js';
import { watchVideo } from '../watch.js';
import { HEADLINE } from '../captions.js';
import { editsToPatch, KNOBS, OPTIMIZE_DEFAULTS, proposeEdits, snapCut, sourceContext, type EditorInput, type Edits, type Knob } from '../optimize.js';
import { findClaudeCode } from '../claude_code.js';

const STATIC_DIR = fileURLToPath(new URL('./static/', import.meta.url));

export interface ReviewServerOptions {
  videosDir: string;
  workDir: string;
  profilesDir: string;
  ffmpeg: string;
  ffprobe: string;
  port: number;
  /** Host to bind; localhost only by default. */
  host?: string;
  /** projects.json location (tests use a temp file). */
  projectsFile?: string;
  /** Where export batches go (default ./exports). */
  exportsDir?: string;
  /** Open a folder in the OS file manager (tests stub it). */
  openFolder?: (dir: string) => void;
  /** YouTube downloader (tests inject a fake; default runs yt-dlp). */
  downloader?: typeof downloadYoutube;
  /** YouTube / TikTok uploads (tests inject one with a fake fetch and temp secrets dir). */
  publisher?: Publisher;
  /** Per-clip stock search (tests inject a fake; default searches Pixabay/Pexels with the keys in .env). */
  stockSearch?: typeof searchStock;
  /** Per-clip stock photo search for the split layout (tests inject a fake). */
  imageSearch?: typeof searchImages;
  /** Stock library folder (tests use a temp one). */
  stockDir?: string;
  /** Where the analytics extension's uploads land (default office/data/analytics). */
  analyticsDir?: string;
  /** The extension's shared upload token (default .secrets/analytics-upload-token.txt; created on first start). */
  analyticsTokenFile?: string;
  /** In-video search (tests inject one with a fake embedder; default uses the local model if installed). */
  search?: SearchService;
  /** whisper.cpp, to time a reel's voice when the engine gives no word times (Gemini, a recorded voice). */
  whisper?: WhisperSetup | null;
  /** Tools detected at startup (`serve` passes them), for GET /api/health; default: built from ffmpeg/ffprobe/whisper above, no probing. */
  capabilities?: Capabilities;
  /** Environment for GET /api/health's feature checks (default process.env; tests inject one). */
  healthEnv?: NodeJS.ProcessEnv;
  /** Reel scripts (default <profilesDir>/reels). */
  reelsDir?: string;
  /** Brand folders with mascots and palettes (default brands/). */
  brandsDir?: string;
  /** TTS fetch/env (tests inject fakes; default the global fetch and .env). */
  tts?: SpeakOpts;
  /** Scores a rendered clip with the Virality Predictor (tests inject a fake; default watches it and asks Claude Code). */
  virality?: (mp4: string, platform: ViralityPlatform, title: string) => Promise<{ score: number | null; report: string; sheet?: string }>;
  /** The optimize loop's editor (tests inject a fake; default asks Claude Code). */
  optimizeEditor?: (input: EditorInput, cwd: string, signal: AbortSignal) => Promise<Edits>;
}

interface ViralityRecord {
  platform: ViralityPlatform;
  score: number | null;
  report: string;
  at: string;
  /** The render's mtime when it was scored. */
  renderMtime: number;
}

interface OptimizeRound {
  round: number;
  /** The round's score (the lower of the two when it was confirmed). */
  score: number | null;
  confirm?: number | null;
  /** What the editor changed before this round's render. */
  changed: string[];
  reasoning: string;
  settings: Record<Knob, unknown>;
  at: string;
}
interface OptimizeLog {
  platform: ViralityPlatform;
  target: number;
  rounds: OptimizeRound[];
  outcome?: string;
  best?: { round: number; score: number | null };
  /** The round whose settings were put back (a later round scored lower). */
  restored?: number;
  startedAt: string;
  finishedAt?: string;
}

const viralityFile = (dir: string, clipId: string) => path.join(dir, 'clips', `${clipId}.virality.json`);
function readVirality(dir: string, clipId: string): ViralityRecord | null {
  try {
    return JSON.parse(fs.readFileSync(viralityFile(dir, clipId), 'utf8')) as ViralityRecord;
  } catch {
    return null;
  }
}

/** Explorer / Finder / xdg-open, detached so the server doesn't wait for it. */
function openInFileManager(dir: string): void {
  const [cmd, args] =
    process.platform === 'win32' ? ['explorer.exe', [dir]] : process.platform === 'darwin' ? ['open', [dir]] : ['xdg-open', [dir]];
  spawn(cmd as string, args as string[], { detached: true, stdio: 'ignore', windowsHide: false }).unref();
}

export interface Job {
  id: string;
  /** The video this job works on (for downloads: set once the file is in the catalog). */
  videoId: string | null;
  kind: 'process' | 'render' | 'download' | 'publish' | 'stock' | 'reel' | 'virality' | 'optimize';
  /** Reel (Animations studio): the script id (profiles/reels/<id>.yaml); stage 'voice' or 'render'. */
  reelId?: string;
  /** Reel result: media URLs, render notes and the exported file. */
  reel?: { id: string; mp4?: string | null; voice?: string | null; notes?: string[]; exported?: { name: string; dir: string; url: string } };
  /** Publish: one outcome per platform. */
  published?: PublishRecord[];
  /** Download: the link and target project, for display. */
  url?: string;
  project?: string | null;
  /** Download result: the new video once it is in the catalog. */
  result?: { videoId: string; filename: string } | SearchResult[];
  clipId?: string;
  /** A step of another job (an optimize loop's renders): never reported as the video's job. */
  parent?: string;
  /** queued = waiting for the processing slot (one heavy job at a time). */
  state: 'queued' | 'running' | 'done' | 'error';
  stage?: string;
  label?: string;
  fraction?: number;
  stages: StageEvent[];
  error?: string;
  startedAt: string;
  finishedAt?: string;
}

/** All reframe strategies the UI may offer; unimplemented ones fall back to blur_pad at render time. */
const REFRAME_CHOICES = ['blur_pad', 'split', 'split_face', 'face_track', 'action_track', 'ball_track'];

/** Shortest clip the review UI may set; there is no maximum beyond the video itself. */
const MIN_CLIP_S = 5;
/** Downloads are network-bound; a few in parallel is fine. */
const MAX_DOWNLOADS = 3;
/** Finished jobs kept for the UI (newest first). */
const KEEP_JOBS = 50;
/** Animations being made at once (each one is a Claude Code session). */
const MAX_MOTION_JOBS = 3;

export async function startReviewServer(opts: ReviewServerOptions): Promise<{ server: http.Server; port: number; close: () => Promise<void> }> {
  const jobs = new Map<string, Job>();
  let jobSeq = 0;
  // Processing/rendering hammer the GPU/CPU: one at a time ("heavy slot"). Downloads don't take it.
  let heavy: Job | null = null;
  const heavyWaiters: Array<() => void> = [];

  const catalog = async (): Promise<VideoEntry[]> =>
    (await scanVideos({ videosDir: opts.videosDir, workDir: opts.workDir, ffprobe: opts.ffprobe })).entries;

  const findVideo = async (id: string): Promise<VideoEntry> => {
    const v = (await catalog()).find((e) => e.videoId === id);
    if (!v) throw new HttpError(404, `unknown video ${id}`);
    return v;
  };

  const dirOf = (id: string) => videoWorkDir(opts.workDir, id);
  /** Spoken language per video (whisper's), for overlay texts: read once, the transcript is big. */
  const languageCache = new Map<string, string | null>();

  const contextFor = (video: VideoEntry): PipelineContext => {
    const cfg = resolveConfig({ profilesDir: opts.profilesDir, sidecarPath: video.sidecarPath });
    const dir = dirOf(video.videoId);
    const ctx = buildContext(video, cfg, dir, opts.ffmpeg, new RunLogger(path.join(dir, 'run.log')), opts.projectsFile);
    // The narrated intro's voice: the server's TTS options (tests inject fetch/env; else .env).
    return opts.tts ? { ...ctx, tts: opts.tts } : ctx;
  };

  const active = (j: Job) => j.state === 'running' || j.state === 'queued';
  // A running optimize loop is the video's job while it runs (its own renders and scores are steps of it).
  const latestJobFor = (videoId: string) => {
    const mine = [...jobs.values()].filter((j) => j.videoId === videoId && !j.parent);
    return mine.find((j) => j.kind === 'optimize' && active(j)) ?? mine.pop() ?? null;
  };
  /** Clip ids an optimize loop is working on: the human's edits, renders and scores of them wait. */
  const optimizing = (videoId: string, clipId: string) => [...jobs.values()].some((j) => j.kind === 'optimize' && j.videoId === videoId && j.clipId === clipId && active(j));

  const busyReason = (videoId: string): string | null => {
    // A virality score only reads the render: it never blocks editing.
    const j = [...jobs.values()].find((x) => x.videoId === videoId && active(x) && x.kind !== 'virality' && x.kind !== 'optimize');
    if (j) return `${j.kind} job ${j.state}`;
    const lock = readLock(dirOf(videoId));
    return lock ? `${lock.kind} (pid ${lock.pid})` : null;
  };

  const appendJsonl = (file: string, row: Record<string, unknown>) =>
    fs.appendFileSync(file, `${JSON.stringify({ ts: new Date().toISOString(), ...row })}\n`);

  /** Wait for the heavy slot; while holding it, pipeline progress goes to this job. */
  async function acquireHeavy(job: Job): Promise<void> {
    while (heavy) {
      job.state = 'queued';
      await new Promise<void>((r) => heavyWaiters.push(r));
    }
    heavy = job;
    job.state = 'running';
    setProgressListener((label, fraction) => {
      job.label = label;
      job.fraction = fraction;
    });
  }

  function releaseHeavy(job: Job): void {
    if (heavy !== job) return;
    heavy = null;
    setProgressListener(null);
    heavyWaiters.shift()?.();
  }

  function newJob(fields: Omit<Job, 'id' | 'stages' | 'startedAt' | 'state'>): Job {
    const job: Job = { id: `j${Date.now().toString(36)}${(++jobSeq).toString(36)}`, state: 'running', stages: [], startedAt: new Date().toISOString(), ...fields };
    jobs.set(job.id, job);
    // Forget old finished jobs.
    const finished = [...jobs.values()].filter((j) => !active(j));
    for (const j of finished.slice(0, Math.max(0, jobs.size - KEEP_JOBS))) jobs.delete(j.id);
    return job;
  }

  /**
   * Run a job in the background. Heavy jobs need the processing slot: started from the UI they
   * fail fast with 409 when it's taken; downloads manage the slot themselves (they queue).
   */
  function startJob(job: Job, work: () => Promise<void>, heavyJob: boolean, queue = false): void {
    if (heavyJob && heavy && !queue) {
      jobs.delete(job.id);
      throw new HttpError(409, `busy: ${heavy.kind}${heavy.videoId ? ` on ${heavy.videoId}` : ''} is running; try again when it finishes`);
    }
    (async () => {
      if (heavyJob) await acquireHeavy(job);
      try {
        await work();
        job.state = 'done';
      } catch (err) {
        job.state = 'error';
        job.error = (err as Error).message;
      } finally {
        if (heavyJob) releaseHeavy(job);
        job.finishedAt = new Date().toISOString();
      }
    })();
  }

  // ------------------------------------------------------------ motion graphics (Claude-written loops)

  /** One animation being made: its phase timeline, what Claude is doing right now, and the result. */
  interface MotionJob {
    id: string;
    prompt: string;
    text?: string;
    /** Requested loop length (undefined = Claude picks). */
    seconds?: number;
    state: 'running' | 'done' | 'error' | 'cancelled';
    /** Phases so far with their start times; the last one is the current phase. */
    steps: Array<{ step: MotionStep; at: string }>;
    activity: Activity | null;
    /** Rendering progress 0..1 (during the "rendering" phase). */
    render: number;
    usage: PlanUsage | null;
    engine: string;
    result?: MotionMeta & { attempts: number; revised: boolean };
    error?: string;
    startedAt: string;
    finishedAt?: string;
    abort: AbortController;
  }
  const motionJobs = new Map<string, MotionJob>();
  let motionSeq = 0;

  const motionJobView = ({ abort: _a, ...j }: MotionJob) => ({
    ...j,
    result: j.result ? { ...j.result, poster: `/motion-media/${j.result.id}/poster.jpg`, loop: `/motion-media/${j.result.id}/loop.mp4` } : undefined,
  });

  function startMotionJob(brain: MotionBrain, prompt: string, params: { text?: string; seconds?: number }, title?: string): MotionJob {
    const job: MotionJob = {
      id: `m${Date.now().toString(36)}${(++motionSeq).toString(36)}`,
      prompt,
      text: params.text,
      seconds: params.seconds,
      state: 'running',
      steps: [],
      activity: null,
      render: 0,
      usage: null,
      engine: brain.name,
      startedAt: new Date().toISOString(),
      abort: new AbortController(),
    };
    motionJobs.set(job.id, job);
    // Keep the last few finished ones for the UI.
    const finished = [...motionJobs.values()].filter((j) => j.state !== 'running');
    for (const j of finished.slice(0, Math.max(0, finished.length - 12))) motionJobs.delete(j.id);
    (async () => {
      try {
        job.result = await generateMotion(opts.ffmpeg, prompt, {
          brain,
          title,
          params,
          signal: job.abort.signal,
          onStep: (step) => {
            job.steps.push({ step, at: new Date().toISOString() });
            job.activity = null;
          },
          onActivity: (a) => (job.activity = a),
          onUsage: (u) => (job.usage = u),
          onRender: (f) => (job.render = f),
        });
        job.render = 1;
        job.state = 'done';
      } catch (err) {
        job.state = job.abort.signal.aborted ? 'cancelled' : 'error';
        if (job.state === 'error') job.error = (err as Error).message;
      } finally {
        job.activity = null;
        job.finishedAt = new Date().toISOString();
      }
    })();
    return job;
  }

  // ------------------------------------------------------------ handlers

  async function listVideos() {
    return (await catalog()).map((v) => {
      const dir = dirOf(v.videoId);
      let clipCount = 0;
      let reviewed = 0;
      if (fs.existsSync(path.join(dir, 'clips.json'))) {
        const clips = readClipsDoc(dir).clips;
        clipCount = clips.length;
        reviewed = clips.filter((c) => c.status !== 'pending').length;
      }
      return {
        videoId: v.videoId,
        filename: v.filename,
        project: v.project,
        durationS: v.durationS,
        width: v.width,
        height: v.height,
        fps: v.fps,
        profile: v.sidecarProfile ?? 'generic',
        status: v.status.label,
        stagesDone: v.status.stagesDone,
        clipCount,
        reviewed,
        busy: busyReason(v.videoId),
        interrupted: !busyReason(v.videoId) && hasStaleLock(dir),
        job: latestJobFor(v.videoId),
      };
    });
  }

  function downsampleMax(x: Float32Array, buckets: number): number[] {
    const n = Math.min(buckets, x.length);
    const out: number[] = [];
    for (let b = 0; b < n; b++) {
      const lo = Math.floor((b * x.length) / n);
      const hi = Math.max(lo + 1, Math.floor(((b + 1) * x.length) / n));
      let m = 0;
      for (let i = lo; i < hi; i++) m = Math.max(m, x[i]!);
      out.push(Math.round(m * 1000) / 1000);
    }
    return out;
  }

  /** The video's interest presets (its project's, or just "Default" outside a project). */
  function presetsOf(video: VideoEntry) {
    const s = projectSettings(projectOf(video));
    return { presets: s.presets, active: s.activePreset };
  }

  /** Clip sets of a video for one preset id or "all" (computed and cached on first use). */
  async function setsFor(video: VideoEntry, which: string): Promise<ClipSet[]> {
    const { presets } = presetsOf(video);
    const chosen = which === 'all' ? presets : presets.filter((x) => x.id === which);
    if (!chosen.length) throw new HttpError(404, `unknown clip set "${which}"`);
    const ctx = contextFor(video);
    const out: ClipSet[] = [];
    for (const p of chosen) {
      try {
        out.push(await clipSet(ctx, p));
      } catch (err) {
        throw new HttpError(409, `clip set "${p.name}": ${(err as Error).message}`);
      }
    }
    return out;
  }

  /**
   * Clips of a video for review. Without `set`: the review list (clips.json). With a preset id:
   * that preset's clip set; with "all": every set plus the review list. A clip already in the review
   * list shows its review state and render; the others are unrendered candidates (`inReview: false`)
   * that join the review list the first time they're edited or approved. `sets` names the presets
   * that found each clip.
   */
  async function getClips(videoId: string, set?: string) {
    const video = await findVideo(videoId);
    const dir = dirOf(videoId);
    if (!fs.existsSync(path.join(dir, 'clips.json'))) {
      return { video: { videoId, filename: video.filename, durationS: video.durationS }, clips: [], timeline: [], busy: busyReason(videoId) };
    }
    const doc = readClipsDoc(dir);
    const inReview = new Set(doc.clips.map((c) => c.id));
    const foundBy = new Map<string, string[]>();
    let list = doc.clips;
    let setTimeline: number[] | null = null;
    if (set) {
      const sets = await setsFor(video, set);
      const byId = new Map<string, Clip>();
      for (const s of sets) {
        for (const c of s.clips) {
          foundBy.set(c.id, [...(foundBy.get(c.id) ?? []), s.name]);
          if (!byId.has(c.id)) byId.set(c.id, doc.clips.find((d) => d.id === c.id) ?? { ...c, status: 'pending' });
        }
      }
      if (set === 'all') for (const c of doc.clips) if (!byId.has(c.id)) byId.set(c.id, c);
      list = [...byId.values()].sort((a, b) => b.score - a.score);
      if (sets.length === 1) setTimeline = sets[0]!.fused;
    }
    const ctx = contextFor(video);
    const fusedFile = path.join(dir, 'fused.f32');
    const timeline = setTimeline ? downsampleMax(Float32Array.from(setTimeline), 1500) : fs.existsSync(fusedFile) ? downsampleMax(readFloat32(fusedFile), 1500) : [];
    const tracks = loadTracks();
    const published = publishedByClip(dir);
    // Downloads are named like the export will name them: "<n>- <title variation>.mp4".
    const project = projectOf(video);
    const projectName = project?.name ?? video.project ?? null;
    const rules = projectSettings(project);
    const numberOf = await exportNumbering(video, projectName);
    // Mascot overlays: the language (texts) is read once, only if some clip needs it.
    const language = () => {
      if (ctx.profile.language) return ctx.profile.language;
      if (!languageCache.get(videoId)) languageCache.set(videoId, clipLanguage(ctx)); // null (no transcript yet) is retried
      return languageCache.get(videoId) ?? null;
    };
    const ocfg = ctx.profile.overlays;
    const mascotAvailable = loadMascotCode(ocfg.brand) !== null;
    const icfg = ctx.profile.mascot_intro;
    const introBrand = pickIntroBrand(icfg.brands);
    const narratedBrand = pickIntroBrand(icfg.narrated.brands);
    const downloadName = (c: { id: string; title: string }) =>
      `${titleFileName(exportBaseName(rules, { n: numberOf(c.id), title: c.title, project: projectName, video: video.stem }), 120)}.mp4`;
    const clips = list.map((c) => {
      const mix = clipMusic(ctx, c, tracks);
      const music = mix ? path.basename(mix.file) : null;
      const metaFile = path.join(dir, 'clips', `${c.id}.meta.json`);
      const meta = fs.existsSync(metaFile)
        ? (JSON.parse(fs.readFileSync(metaFile, 'utf8')) as { music: string | null; musicGainDb?: number | null; captions?: boolean; card?: CardText | null; brollEnabled?: boolean; brollDensity?: number; brollHook?: boolean; broll?: Array<{ topic: string; word: string; concept?: string }>; overlays?: unknown[]; intro?: { text: string; lead?: number } | null; introLead?: number; introDuration?: number; introAnim?: ReturnType<typeof introAnimSummary> })
        : null;
      // A different track, or the same one at another level (renders from before levels were recorded count as stale).
      const musicStale = (meta?.music ?? null) !== music || (Boolean(meta) && mix !== null && (meta?.musicGainDb ?? null) !== mix.gainDb);
      const wantBroll = c.broll ?? ctx.profile.broll.enabled;
      const density = c.brollDensity ?? ctx.profile.broll.max_inserts;
      const hookOn = c.brollHook ?? ctx.profile.broll.hook.enabled;
      // Density / hook only matter while B-roll is on (renders from before they existed count as defaults).
      const brollStale =
        Boolean(meta) &&
        ((meta?.brollEnabled ?? false) !== wantBroll ||
          (wantBroll && ((meta?.brollDensity ?? ctx.profile.broll.max_inserts) !== density || (meta?.brollHook ?? false) !== hookOn)));
      const mp4 = path.join(dir, 'clips', `${c.id}.mp4`);
      const planFile = path.join(dir, 'reframe', `${c.id}.json`);
      const planned = fs.existsSync(planFile)
        ? (JSON.parse(fs.readFileSync(planFile, 'utf8')) as {
            clip: { start: number; end: number; framing?: unknown[] };
            plan: { strategy: string; kind: string; card?: unknown; split?: { reason: string; image: string | null; tracked?: boolean }; path?: { sourceWidth: number; keyframes: Array<[number, number]> } };
          })
        : null;
      // face_track's own framing as planned: [source time, crop centre 0..1] at each switch.
      const autoFraming =
        planned?.plan.kind === 'crop' && planned.plan.path
          ? planned.plan.path.keyframes.map(([t, x]) => [Math.round((planned.clip.start + t) * 100) / 100, Math.round((x / planned.plan.path!.sourceWidth) * 1000) / 1000])
          : [];
      const framingStale = JSON.stringify(planned?.clip.framing ?? []) !== JSON.stringify(c.framing ?? []);
      const hasMp4 = fs.existsSync(mp4);
      const mtime = hasMp4 ? Math.round(fs.statSync(mp4).mtimeMs) : 0;
      const viral = readVirality(dir, c.id);
      const wantCaptions = c.captions ?? ctx.profile.captions.enabled;
      // Whether the render had captions (the subtitle file may only hold the card's banner and brand).
      const hasAss = meta?.captions ?? fs.existsSync(path.join(dir, 'captions', `${c.id}.ass`));
      const strategy = c.reframe ?? ctx.profile.reframe.strategy;
      // Card layout (blur_pad's default): stale when the layout, banner or brand changed since the render.
      const card = (strategy === 'blur_pad' && (ctx.profile.reframe as { layout?: string }).layout !== 'blur') || strategy === 'split' || strategy === 'split_face' || strategy === 'action_track' || strategy === 'ball_track';
      const cardStale =
        card !== Boolean(planned?.plan.card) ||
        (card && JSON.stringify(meta?.card ?? null) !== JSON.stringify(cardText(ctx, c))) ||
        // Split layout: a new (or removed) campaign image needs a re-render.
        Boolean(planned?.plan.split && c.splitImage && !c.splitMotion && path.basename(planned.plan.split.image ?? "", ".jpg") !== c.splitImage) ||
        // Split bottom half: a motion loop picked, changed or removed.
        Boolean(planned?.plan.split && path.resolve((planned.plan.split.image && isLoopVideo(planned.plan.split.image) && planned.plan.split.image) || '.') !== path.resolve(splitMotionFor(ctx, c) ?? '.')) ||
        // Split top half: face tracking switched on or off (split_face, or the profile's split_face default).
        Boolean(planned?.plan.split && Boolean(planned.plan.split.tracked) !== (strategy === 'split_face' || (ctx.profile.reframe as { split_face?: boolean }).split_face === true));
      // Headline (full-frame layouts): the render's vs the clip's.
      const headlineStale = Boolean(meta) && ((meta as { headline?: string | null } | null)?.headline ?? null) !== clipHeadline(c, card);
      // Mascot overlays (no longer in the UI; the profile can still switch them on): what a render would draw now.
      const overlaysOn = mascotLayerOn(ocfg, c.overlays);
      const overlayWould = overlaysOn && planned ? overlaySummary(clipOverlays(ctx, c, planned.plan as unknown as ReframePlan, language())) : [];
      const overlayNow = mascotAvailable ? overlayWould : [];
      const overlayStale = Boolean(meta) && JSON.stringify(meta?.overlays ?? []) !== JSON.stringify(overlayNow);
      // Mascot intro (same): what a render would put in front now; a render that still has one is stale.
      const introOn = mascotLayerOn(icfg, c.mascotIntro);
      const introStyle = clipIntroStyle(ctx, c);
      // The narrated look's script as it would be spoken (hook + context: own, the picked hook's or the draft), even while off.
      const narratedSrc = introStyle === 'narrated' ? narratedIntroWithSource(ctx, c, { ...c.mascotIntro, enabled: true }) : null;
      const narrated = narratedSrc?.spec ?? null;
      const introWould = introOn ? introSummary(clipAnyIntro(ctx, c)) : null;
      const introNow = introWould;
      const introStale = Boolean(meta) && JSON.stringify(meta?.intro ?? null) !== JSON.stringify(introNow);
      // Animated intro (Animations studio preset): what a render would draw now vs what the render has.
      const animPreset = introAnimPreset(ctx, c);
      const animWould = animPreset !== 'none' && planned ? introAnimSummary(clipIntroAnim(ctx, c, planned.plan as unknown as ReframePlan)) : null;
      const animStale = Boolean(meta) && JSON.stringify(meta?.introAnim ?? null) !== JSON.stringify(animWould);
      // "Stale": what's on disk no longer matches the clip's current settings.
      const stale =
        headlineStale ||
        overlayStale ||
        introStale ||
        animStale ||
        !hasMp4 ||
        !planned ||
        planned.clip.start !== c.start ||
        planned.clip.end !== c.end ||
        (REFRAMERS[strategy] ? planned.plan.strategy !== strategy : planned.plan.strategy !== 'blur_pad') ||
        wantCaptions !== hasAss ||
        musicStale ||
        framingStale ||
        brollStale ||
        (hasMp4 && cardStale);
      return {
        ...c,
        framing: c.framing ?? [],
        autoFraming,
        effective: {
          reframe: strategy,
          captions: wantCaptions,
          music,
          musicChoice: c.music ?? (ctx.profile.music.enabled ? ctx.profile.music.track : 'none'),
          /** dB on top of the profile and project level (slider). */
          musicLevel: c.musicLevel ?? 0,
          projectMusicDb: ctx.projectMusicDb,
          broll: wantBroll,
          brollDensity: density,
          brollHook: hookOn,
          /** Card layout: banner above the video (the project template's text unless the clip has its own). */
          card,
          banner: card ? bannerFor(ctx.project.settings, { title: c.title }, ctx.project.name) : null,
          bannerColor: ctx.project.settings.bannerColor,
          /** Which layout the current plan uses, and why the split one was picked. */
          layout: planned?.plan.split ? { kind: 'split', reason: planned.plan.split.reason } : planned?.plan.card ? { kind: 'card', reason: '' } : null,
          /** Split layout: the bottom image (picked, or found for the clip's words), as a URL. */
          splitImage: (() => {
            // The picked one, else what the current render used, else what a render would find without searching.
            const img = strategy === 'split' || strategy === 'split_face' || planned?.plan.split ? (c.splitImage ? knownSplitImage(ctx, c) : (planned?.plan.split?.image && !isLoopVideo(planned.plan.split.image) ? planned.plan.split.image : null) ?? knownSplitImage(ctx, c)) : null;
            return img ? { id: path.basename(img, '.jpg'), url: `/stock-media/images/${encodeURIComponent(path.basename(img))}`, picked: Boolean(c.splitImage) } : null;
          })(),
          /** Split layout: the looping motion graphic under the video, when one is used instead of an image. */
          splitMotion: (() => {
            const loop = strategy === 'split' || strategy === 'split_face' || planned?.plan.split ? splitMotionFor(ctx, c) : null;
            const id = loop ? path.basename(path.dirname(loop)) : null;
            const meta = id ? listMotions().find((x) => x.id === id) : null;
            return id ? { id, title: meta?.title ?? id, poster: `/motion-media/${id}/poster.jpg`, loop: `/motion-media/${id}/loop.mp4`, picked: Boolean(c.splitMotion) } : null;
          })(),
        },
        /** Mascot overlays: on/off, the clip's own picks ('profile' = not set), what they resolve to. */
        overlays: {
          enabled: overlaysOn,
          available: mascotAvailable,
          brand: ocfg.brand,
          choice: Object.fromEntries((Object.keys(OVERLAY_VARIANTS) as OverlayMoment[]).map((m) => [m, c.overlays?.[m] ?? 'profile'])),
          texts: { hookText: c.overlays?.hookText ?? null, midText: c.overlays?.midText ?? null, ctaText: c.overlays?.ctaText ?? null },
          planned: overlayWould,
          rendered: meta?.overlays ?? [],
        },
        /** Mascot intro before the clip: on/off, the clip's own text (null = from the hook), what it resolves to. */
        mascotIntro: {
          enabled: introOn,
          /** The clip's own switch (null = the profile's); counts only with per_clip. */
          own: c.mascotIntro?.enabled ?? null,
          available: (introStyle === 'narrated' ? narratedBrand : introBrand) !== null,
          brand: introStyle === 'narrated' ? (narratedBrand ?? icfg.narrated.brands[0]) : (introBrand ?? icfg.brands[0]),
          text: c.mascotIntro?.text ?? null,
          /** The clip's own hand-over (null = the profile's). */
          transition: c.mascotIntro?.transition ?? null,
          /** The clip's own look (null = the profile's) and the one it uses. */
          style: c.mascotIntro?.style ?? null,
          effectiveStyle: introStyle,
          /** Narrated: the clip's own context lines (null = the picked hook's or the draft), the lines it would say and where they come from, its voice and rough length. */
          context: c.mascotIntro?.context ?? null,
          /** Narrated: true = the context lines are switched off (the hook alone); `context` is kept for switching back on. */
          contextOff: c.mascotIntro?.contextOff === true,
          /** Narrated: the clip's own illustration pick (null = the profile's), and the one it resolves to (kind + the words that picked it). */
          illustration: c.mascotIntro?.illustration ?? null,
          script: narrated
            ? {
                hook: narrated.hook,
                context: narrated.context,
                contextFrom: narratedSrc!.contextFrom,
                contextHook: narratedSrc!.contextHook,
                voice: narrated.voice,
                language: narrated.language,
                estimateS: estimateNarratedS(narrated),
                illustration: narrated.illustration ? { kind: narrated.illustration.kind, fruit: narrated.illustration.fruit, why: narrated.illustration.why } : null,
              }
            : null,
          planned: introWould,
          rendered: meta?.intro ?? null,
          renderedS: meta?.introDuration ?? null,
        },
        /** Animated intro over the first seconds: the clip's own pick (null = profile), what it resolves to, what the render has. */
        introAnim: {
          preset: c.introAnim?.preset ?? null,
          duration: c.introAnim?.duration ?? null,
          effective: animPreset,
          planned: animWould,
          rendered: meta?.introAnim ?? null,
        },
        /** Seconds the clip starts later in its render (the intro in front), for the playhead. */
        introLead: meta?.introLead ?? meta?.intro?.lead ?? 0,
        /** Cutaways used by the current render (topic + trigger word). */
        brollUsed: meta?.broll ?? [],
        media: hasMp4
          ? {
              mp4: `/media/${videoId}/clips/${c.id}.mp4?v=${mtime}`,
              jpg: `/media/${videoId}/clips/${c.id}.jpg?v=${mtime}`,
              download: `/media/${videoId}/clips/${c.id}.mp4?download=${encodeURIComponent(downloadName(c))}`,
            }
          : null,
        stale,
        /** The boxed headline on top for the whole clip; `shown` = this layout draws it (the card shows its banner instead). */
        headline: { text: c.headline ?? null, shown: !card },
        /** Last Virality Predictor score of this clip's render (stale once it is re-rendered). */
        virality: viral ? { score: viral.score, platform: viral.platform, at: viral.at, stale: viral.renderMtime !== mtime } : null,
        /** The optimize loop on this clip: running now, and its last run's rounds. */
        optimize: (() => {
          const log = readOptimize(dir, c.id);
          const running = optimizing(videoId, c.id);
          if (!log && !running) return null;
          return {
            running,
            target: log?.target ?? null,
            outcome: log?.outcome ?? null,
            best: log?.best ?? null,
            restored: log?.restored ?? null,
            rounds: (log?.rounds ?? []).map((r) => ({ round: r.round, score: r.score, confirm: r.confirm ?? null, changed: r.changed, reasoning: r.reasoning })),
          };
        })(),
        /** Successful YouTube / TikTok uploads of this clip. */
        published: published.get(c.id) ?? [],
        /** In the review list (clips.json); false = a candidate from a clip set, not rendered yet. */
        inReview: inReview.has(c.id),
        /** Presets whose clip set contains this clip (only when listing by set). */
        sets: foundBy.get(c.id) ?? [],
      };
    });
    return {
      video: { videoId, filename: video.filename, durationS: video.durationS, width: video.width, height: video.height },
      profile: doc.profile,
      defaults: {
        reframe: ctx.profile.reframe.strategy,
        captions: ctx.profile.captions.enabled,
        music: ctx.profile.music.enabled ? ctx.profile.music.track : 'none',
        overlays: { enabled: ocfg.enabled, intro: ocfg.intro.enabled ? ocfg.intro.variant : 'none', mid: ocfg.mid.enabled ? ocfg.mid.variant : 'none', outro: ocfg.outro.enabled ? ocfg.outro.variant : 'none' },
        mascotIntro: { enabled: icfg.enabled, perClip: icfg.per_clip, duration: icfg.duration_s, transition: icfg.transition, style: icfg.style, illustration: icfg.narrated.illustration },
        introAnim: { preset: ctx.profile.intro_anim.preset, min: ctx.profile.intro_anim.min_s, max: ctx.profile.intro_anim.max_s },
      },
      /** Animated intro presets (Animations studio / clip panel). */
      introAnimPresets: INTRO_ANIM_PRESETS.map((name) => ({ name, ...INTRO_ANIM_LABELS[name] })),
      /** Mascot intro hand-overs (src/mascot_intro.ts), punchy ones first. */
      introTransitions: INTRO_TRANSITIONS.map((name) => ({ name, label: INTRO_TRANSITION_LABELS[name] })),
      /** Mascot overlay variations per moment, with a one-line description. */
      overlayVariants: Object.fromEntries(Object.entries(OVERLAY_VARIANTS).map(([m, list]) => [m, list.map((name) => ({ name, label: VARIANT_LABELS[name] ?? name }))])),
      reframeChoices: REFRAME_CHOICES.map((name) => ({ name, implemented: Boolean(REFRAMERS[name]) })),
      stock: { clips: loadStock().length, topics: [...new Set(loadStock().map((s) => s.topic))] },
      musicChoices: [
        { value: 'auto', label: 'Auto (varied per clip)' },
        { value: 'none', label: 'No music' },
        ...tracks.map((t) => ({ value: t.file, label: `${t.title} (${t.author}, ${t.license})` })),
      ],
      timeline,
      clips,
      busy: busyReason(videoId),
    };
  }

  async function patchClip(videoId: string, clipId: string, body: Record<string, unknown>, fromOptimizer = false) {
    const video = await findVideo(videoId);
    const dir = dirOf(videoId);
    if (!fromOptimizer && optimizing(videoId, clipId)) throw new HttpError(409, 'this clip is being optimized: stop the loop or wait for it to finish');
    const busy = editBlocker(videoId);
    if (busy) throw new HttpError(409, `video is busy: ${busy}`);
    const doc = readClipsDoc(dir);
    let clip = doc.clips.find((c) => c.id === clipId);
    // A candidate from a clip set joins the review list the first time it's edited or approved.
    let adopted: string | null = null;
    if (!clip) {
      const found = findInSets(videoId, clipId);
      if (!found) throw new HttpError(404, `unknown clip ${clipId}`);
      clip = { ...found.clip, status: 'pending' };
      doc.clips.push(clip);
      adopted = found.set;
    }
    const before: Clip = { ...clip };

    const num = (k: string) => {
      const v = body[k];
      if (v === undefined) return undefined;
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new HttpError(400, `${k} must be a number`);
      return Math.round(v * 100) / 100;
    };
    const start = num('start');
    const end = num('end');
    const nextStart = start ?? clip.start;
    const nextEnd = end ?? clip.end;
    if (nextStart < 0 || nextEnd > video.durationS) throw new HttpError(400, `bounds must be within 0..${video.durationS.toFixed(2)}`);
    if (nextEnd - nextStart < MIN_CLIP_S) {
      throw new HttpError(400, `clip length must be at least ${MIN_CLIP_S} s`);
    }
    clip.start = nextStart;
    clip.end = nextEnd;

    if (body.title !== undefined) {
      if (typeof body.title !== 'string' || body.title.length > 200) throw new HttpError(400, 'title must be a string (max 200 chars)');
      clip.title = body.title.trim();
    }
    if (body.status !== undefined) {
      if (!['pending', 'approved', 'rejected'].includes(String(body.status))) throw new HttpError(400, 'status must be pending|approved|rejected');
      clip.status = body.status as ClipStatus;
    }
    if (body.reframe !== undefined) {
      if (body.reframe !== null && !REFRAME_CHOICES.includes(String(body.reframe))) throw new HttpError(400, `reframe must be one of ${REFRAME_CHOICES.join(', ')}`);
      if (body.reframe === null) delete clip.reframe;
      else clip.reframe = String(body.reframe);
    }
    if (body.captions !== undefined) {
      if (body.captions !== null && typeof body.captions !== 'boolean') throw new HttpError(400, 'captions must be true, false or null');
      if (body.captions === null) delete clip.captions;
      else clip.captions = body.captions;
    }
    if (body.broll !== undefined) {
      if (body.broll !== null && typeof body.broll !== 'boolean') throw new HttpError(400, 'broll must be true, false or null');
      if (body.broll === null) delete clip.broll;
      else clip.broll = body.broll;
    }
    if (body.musicLevel !== undefined) {
      const v = body.musicLevel;
      if (v !== null && (typeof v !== 'number' || !Number.isFinite(v) || Math.abs(v) > MUSIC_LEVEL_RANGE_DB)) {
        throw new HttpError(400, `musicLevel must be a number of dB between -${MUSIC_LEVEL_RANGE_DB} and ${MUSIC_LEVEL_RANGE_DB}, or null`);
      }
      if (v === null || v === 0) delete clip.musicLevel;
      else clip.musicLevel = Math.round(v * 10) / 10;
    }
    if (body.brollDensity !== undefined) {
      const d = body.brollDensity;
      if (d !== null && (typeof d !== 'number' || !Number.isInteger(d) || d < 0 || d > 6)) throw new HttpError(400, 'brollDensity must be an integer 0-6 or null');
      if (d === null) delete clip.brollDensity;
      else clip.brollDensity = d;
    }
    if (body.brollHook !== undefined) {
      if (body.brollHook !== null && typeof body.brollHook !== 'boolean') throw new HttpError(400, 'brollHook must be true, false or null');
      if (body.brollHook === null) delete clip.brollHook;
      else clip.brollHook = body.brollHook;
    }
    if (body.splitImage !== undefined) {
      // Split layout bottom image: a stock/images id, or null = found automatically from the clip's words.
      if (body.splitImage !== null && (typeof body.splitImage !== 'string' || !loadImages().some((i) => i.id === body.splitImage))) throw new HttpError(400, 'splitImage must be an image from the stock image library, or null');
      if (body.splitImage === null) delete clip.splitImage;
      else clip.splitImage = body.splitImage;
    }
    if (body.splitMotion !== undefined) {
      // Split layout bottom loop: a motion/ library id, 'none' (use the image even if the profile has a loop), or null = profile default.
      if (body.splitMotion !== null && body.splitMotion !== 'none' && (typeof body.splitMotion !== 'string' || !listMotions().some((x) => x.id === body.splitMotion))) throw new HttpError(400, 'splitMotion must be a motion graphic from the library, "none", or null');
      if (body.splitMotion === null) delete clip.splitMotion;
      else clip.splitMotion = body.splitMotion;
    }
    if (body.banner !== undefined) {
      // Card layout banner; null = back to the project template.
      if (body.banner !== null && (typeof body.banner !== 'string' || body.banner.length > 200)) throw new HttpError(400, 'banner must be text (max 200 chars) or null');
      if (body.banner === null) delete clip.banner;
      else clip.banner = body.banner.replace(/\s+/g, ' ').trim();
    }
    if (body.headline !== undefined) {
      // Full-frame layouts: the boxed headline on top for the whole clip; null/"" = none.
      if (body.headline !== null && (typeof body.headline !== 'string' || body.headline.length > HEADLINE.maxChars)) throw new HttpError(400, `headline must be text (max ${HEADLINE.maxChars} chars) or null`);
      if (body.headline === null || !body.headline.trim()) delete clip.headline;
      else clip.headline = body.headline.replace(/\s+/g, ' ').trim();
    }
    if (body.overlays !== undefined) {
      // Mascot overlays: a partial update; a null value clears that key (back to the profile), null clears all.
      if (body.overlays === null) delete clip.overlays;
      else {
        if (typeof body.overlays !== 'object' || Array.isArray(body.overlays)) throw new HttpError(400, 'overlays must be an object or null');
        const next: ClipOverlays = { ...(clip.overlays ?? {}) };
        for (const [k, v] of Object.entries(body.overlays as Record<string, unknown>)) {
          if (k === 'enabled') {
            if (v === null) delete next.enabled;
            else if (typeof v === 'boolean') next.enabled = v;
            else throw new HttpError(400, 'overlays.enabled must be true, false or null');
          } else if (k === 'intro' || k === 'mid' || k === 'outro') {
            const allowed = ['rotate', 'none', ...OVERLAY_VARIANTS[k]];
            if (v === null) delete next[k];
            else if (typeof v === 'string' && allowed.includes(v)) next[k] = v;
            else throw new HttpError(400, `overlays.${k} must be one of ${allowed.join(', ')} or null`);
          } else if (k === 'hookText' || k === 'midText' || k === 'ctaText') {
            if (v === null || v === '') delete next[k];
            else if (typeof v === 'string' && v.trim().length <= 120) next[k] = v.replace(/\s+/g, ' ').trim();
            else throw new HttpError(400, `overlays.${k} must be text (max 120 chars) or null`);
          } else throw new HttpError(400, `unknown overlays key ${k}`);
        }
        if (Object.keys(next).length) clip.overlays = next;
        else delete clip.overlays;
      }
    }
    if (body.mascotIntro !== undefined) {
      // Mascot intro: a partial update ({enabled, text}); a null value clears that key (back to the profile / the hook), null clears all.
      if (body.mascotIntro === null) delete clip.mascotIntro;
      else {
        if (typeof body.mascotIntro !== 'object' || Array.isArray(body.mascotIntro)) throw new HttpError(400, 'mascotIntro must be an object or null');
        const next: ClipIntro = { ...(clip.mascotIntro ?? {}) };
        for (const [k, v] of Object.entries(body.mascotIntro as Record<string, unknown>)) {
          if (k === 'enabled') {
            if (v === null) delete next.enabled;
            else if (typeof v === 'boolean') next.enabled = v;
            else throw new HttpError(400, 'mascotIntro.enabled must be true, false or null');
          } else if (k === 'text') {
            if (v === null || v === '') delete next.text;
            else if (typeof v === 'string' && v.trim().length <= 120) next.text = v.replace(/\s+/g, ' ').trim();
            else throw new HttpError(400, 'mascotIntro.text must be text (max 120 chars) or null');
          } else if (k === 'transition') {
            if (v === null || v === '') delete next.transition;
            else if (typeof v === 'string' && (INTRO_TRANSITIONS as readonly string[]).includes(v)) next.transition = v as IntroTransition;
            else throw new HttpError(400, `mascotIntro.transition must be one of ${INTRO_TRANSITIONS.join(', ')} or null`);
          } else if (k === 'style') {
            if (v === null || v === '') delete next.style;
            else if (typeof v === 'string' && (INTRO_STYLES as readonly string[]).includes(v)) next.style = v as IntroStyle;
            else throw new HttpError(400, `mascotIntro.style must be one of ${INTRO_STYLES.join(', ')} or null`);
          } else if (k === 'context') {
            // Narrated intro: up to 2 lines (one per line break) after the hook.
            if (v === null || (typeof v === 'string' && !v.trim())) delete next.context;
            else if (typeof v === 'string' && v.length <= 400 && v.split(/\r?\n/).filter((l) => l.trim()).length <= 2)
              next.context = v.split(/\r?\n/).map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
            else throw new HttpError(400, 'mascotIntro.context must be 1-2 lines of text (max 400 chars) or null');
          } else if (k === 'contextOff') {
            // Narrated intro without context lines (the hook alone); false/null = on again, with the kept text or the draft.
            if (v === true) next.contextOff = true;
            else if (v === false || v === null) delete next.contextOff;
            else throw new HttpError(400, 'mascotIntro.contextOff must be true, false or null');
          } else if (k === 'illustration') {
            // Narrated intro: the cartoon in the page's middle (auto, none or a kind); null = the profile's.
            if (v === null || v === '') delete next.illustration;
            else if (typeof v === 'string' && (ILLUSTRATION_CHOICES as readonly string[]).includes(v)) next.illustration = v as IllustrationChoice;
            else throw new HttpError(400, `mascotIntro.illustration must be one of ${ILLUSTRATION_CHOICES.join(', ')} or null`);
          } else throw new HttpError(400, `unknown mascotIntro key ${k}`);
        }
        if (Object.keys(next).length) clip.mascotIntro = next;
        else delete clip.mascotIntro;
      }
    }
    if (body.introAnim !== undefined) {
      // Animated intro: a partial update ({preset, duration}); a null value clears that key (back to the profile / auto length), null clears all.
      if (body.introAnim === null) delete clip.introAnim;
      else {
        if (typeof body.introAnim !== 'object' || Array.isArray(body.introAnim)) throw new HttpError(400, 'introAnim must be an object or null');
        const next: ClipIntroAnim = { ...(clip.introAnim ?? {}) };
        for (const [k, v] of Object.entries(body.introAnim as Record<string, unknown>)) {
          if (k === 'preset') {
            const allowed: string[] = ['none', ...INTRO_ANIM_PRESETS];
            if (v === null) delete next.preset;
            else if (typeof v === 'string' && allowed.includes(v)) next.preset = v as ClipIntroAnim['preset'];
            else throw new HttpError(400, `introAnim.preset must be one of ${allowed.join(', ')} or null`);
          } else if (k === 'duration') {
            if (v === null) delete next.duration;
            else if (typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 4) next.duration = Math.round(v * 20) / 20;
            else throw new HttpError(400, 'introAnim.duration must be 1-4 seconds, or null (first sentence)');
          } else throw new HttpError(400, `unknown introAnim key ${k}`);
        }
        if (Object.keys(next).length) clip.introAnim = next;
        else delete clip.introAnim;
      }
    }
    if (body.music !== undefined) {
      const allowed = ['auto', 'none', ...loadTracks().map((t) => t.file)];
      if (body.music !== null && !allowed.includes(String(body.music))) throw new HttpError(400, `music must be one of ${allowed.join(', ')} or null`);
      if (body.music === null) delete clip.music;
      else clip.music = String(body.music);
    }
    if (body.framing !== undefined) {
      if (body.framing === null || (Array.isArray(body.framing) && body.framing.length === 0)) {
        delete clip.framing;
      } else {
        if (!Array.isArray(body.framing) || body.framing.length > 30) throw new HttpError(400, 'framing must be a list of at most 30 overrides');
        clip.framing = body.framing.map((o, i) => {
          const r = o as Record<string, unknown>;
          const from = Number(r.from);
          const to = Number(r.to);
          const cx = Number(r.cx);
          if (![from, to, cx].every(Number.isFinite)) throw new HttpError(400, `framing[${i}]: from, to and cx must be numbers`);
          if (to - from < 0.2) throw new HttpError(400, `framing[${i}]: "to" must be at least 0.2 s after "from"`);
          if (from < clip.start - 0.01 || to > clip.end + 0.01) throw new HttpError(400, `framing[${i}] must lie inside the clip (${clip.start}-${clip.end})`);
          if (cx < 0 || cx > 1) throw new HttpError(400, `framing[${i}]: cx must be 0..1`);
          if (r.mode !== 'face' && r.mode !== 'fixed') throw new HttpError(400, `framing[${i}]: mode must be "face" or "fixed"`);
          return { from: Math.round(from * 100) / 100, to: Math.round(to * 100) / 100, cx: Math.round(cx * 1000) / 1000, mode: r.mode };
        });
      }
    }
    if (clip.start !== before.start || clip.end !== before.end || clip.title !== before.title) clip.edited = true;

    const changes: Record<string, [unknown, unknown]> = {};
    for (const k of ['start', 'end', 'title', 'status', 'reframe', 'captions', 'music', 'framing', 'broll', 'brollDensity', 'brollHook', 'musicLevel', 'banner', 'headline', 'splitImage', 'splitMotion', 'overlays', 'mascotIntro', 'introAnim'] as const) {
      if (JSON.stringify(before[k] ?? null) !== JSON.stringify(clip[k] ?? null)) changes[k] = [before[k] ?? null, clip[k] ?? null];
    }
    if (!Object.keys(changes).length && !adopted) return clip;

    writeClipsDoc(dir, doc);
    if (changes.banner && clip.banner) saveHookExample(video, clip);
    const action = changes.status
      ? clip.status === 'approved'
        ? 'approve'
        : clip.status === 'rejected'
          ? 'reject'
          : 'reset'
      : changes.framing
        ? 'framing'
        : 'edit';
    appendJsonl(path.join(dir, 'feedback.jsonl'), {
      videoId,
      clipId,
      action,
      changes,
      clip: { start: clip.start, end: clip.end, peak: clip.peak, score: clip.score, reasons: clip.reasons, contributions: clip.contributions, status: clip.status, title: clip.title },
      original: { start: before.start, end: before.end },
      profile: doc.profile,
      configHash: doc.configHash,
      ...(adopted ? { fromSet: adopted } : {}),
    });
    // Render on approve: a clip approved without a render (e.g. from a clip set) renders now, queued
    // behind any running job.
    let renderJob: Job | null = null;
    if (changes.status && clip.status === 'approved' && !fs.existsSync(path.join(dir, 'clips', `${clipId}.mp4`))) {
      renderJob = await renderOneClip(videoId, clipId, true);
    }
    return { ...clip, ...(renderJob ? { renderJob: renderJob.id } : {}) };
  }

  // ------------------------------------------------------------ mascot overlay preview

  /**
   * One overlay (moment, variation, text) rendered and laid over the clip's current render at the
   * time it would appear, as a small mp4 for the review UI. Nothing in clips.json changes. The
   * overlay files are kept apart from the renders' (p_<clip>) so a preview never touches them.
   */
  async function overlayPreview(videoId: string, clipId: string, body: Record<string, unknown>) {
    const video = await findVideo(videoId);
    const dir = dirOf(videoId);
    const clip = readClipsDoc(dir).clips.find((c) => c.id === clipId) ?? findInSets(videoId, clipId)?.clip;
    if (!clip) throw new HttpError(404, `unknown clip ${clipId}`);
    const moment = body.moment as OverlayMoment;
    if (!(moment in OVERLAY_VARIANTS)) throw new HttpError(400, 'moment must be intro, mid or outro');
    const variant = body.variant == null ? undefined : String(body.variant);
    if (variant !== undefined && !['rotate', ...OVERLAY_VARIANTS[moment]].includes(variant)) throw new HttpError(400, `variant must be rotate or one of ${OVERLAY_VARIANTS[moment].join(', ')}`);
    const textKey = moment === 'intro' ? 'hookText' : moment === 'mid' ? 'midText' : 'ctaText';
    const text = typeof body.text === 'string' && body.text.trim() ? body.text.trim().slice(0, 120) : undefined;
    const planFile = path.join(dir, 'reframe', `${clipId}.json`);
    if (!fs.existsSync(planFile)) throw new HttpError(409, 'render the clip once first (the overlay is placed around its layout)');
    const { plan } = JSON.parse(fs.readFileSync(planFile, 'utf8')) as { plan: ReframePlan };
    const ctx = contextFor(video);
    const chosen = variant ?? clip.overlays?.[moment];
    const own: ClipOverlays = { ...clip.overlays, enabled: true, [moment]: !chosen || chosen === 'none' ? 'rotate' : chosen, ...(text ? { [textKey]: text } : {}) };
    const spec = clipOverlays(ctx, clip, plan, undefined, own).find((s) => s.moment === moment);
    if (!spec) throw new HttpError(400, `this clip is too short for the ${moment} overlay`);
    const [ov] = await overlayFiles(ctx, `p_${clip.id}`, [spec]);
    if (!ov) throw new HttpError(409, `brand ${spec.brand} has no mascot (brands/${spec.brand}/mascot/mascot.js)`);
    // Over the clip's render, unless that render already has overlays (then a plain background).
    const mp4 = path.join(dir, 'clips', `${clip.id}.mp4`);
    const metaFile = path.join(dir, 'clips', `${clip.id}.meta.json`);
    const rendered = fs.existsSync(metaFile) ? ((JSON.parse(fs.readFileSync(metaFile, 'utf8')) as { overlays?: unknown[] }).overlays ?? []) : [];
    const overClip = fs.existsSync(mp4) && !rendered.length;
    const input = overClip ? ['-ss', spec.at.toFixed(3), '-t', spec.duration.toFixed(3), '-i', mp4] : ['-f', 'lavfi', '-t', spec.duration.toFixed(3), '-i', 'color=c=0x2a2a2a:s=1080x1920:r=30'];
    const out = path.join(overlaysDir(dir), `preview-${clip.id}-${moment}.mp4`);
    const graph = `${withOverlays('[0:v]setpts=PTS-STARTPTS[v]', [{ file: ov.file, at: 0 }])};[v]scale=540:960[vs]`;
    await runFfmpeg(opts.ffmpeg, ['-y', ...input, '-filter_complex', graph, '-map', '[vs]', ...(overClip ? ['-map', '0:a?', '-c:a', 'aac'] : []), '-t', spec.duration.toFixed(3), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out]);
    return { url: `/media/${videoId}/overlays/${path.basename(out)}?v=${Date.now()}`, overClip, spec: overlaySummary([spec])[0] };
  }

  /**
   * The mascot intro (switched on, with an optional text) in front of the first seconds of the
   * clip's render, as a small mp4 for the review UI. Nothing in clips.json changes; the layer is
   * kept apart from the renders' (p_<clip>).
   */
  async function introPreview(videoId: string, clipId: string, body: Record<string, unknown>) {
    const video = await findVideo(videoId);
    const dir = dirOf(videoId);
    const clip = readClipsDoc(dir).clips.find((c) => c.id === clipId) ?? findInSets(videoId, clipId)?.clip;
    if (!clip) throw new HttpError(404, `unknown clip ${clipId}`);
    const text = typeof body.text === 'string' && body.text.trim() ? body.text.trim().slice(0, 120) : undefined;
    const transition = typeof body.transition === 'string' && (INTRO_TRANSITIONS as readonly string[]).includes(body.transition) ? (body.transition as IntroTransition) : undefined;
    const ctx = contextFor(video);
    const style = typeof body.style === 'string' && (INTRO_STYLES as readonly string[]).includes(body.style) ? (body.style as IntroStyle) : undefined;
    const context = typeof body.context === 'string' && body.context.trim() ? body.context.slice(0, 400) : undefined;
    const illustration = typeof body.illustration === 'string' && (ILLUSTRATION_CHOICES as readonly string[]).includes(body.illustration) ? (body.illustration as IllustrationChoice) : undefined;
    const override: ClipIntro = {
      ...clip.mascotIntro,
      enabled: true,
      ...(text ? { text } : {}),
      ...(transition ? { transition } : {}),
      ...(style ? { style } : {}),
      ...(context ? { context } : {}),
      ...(illustration ? { illustration } : {}),
    };
    // The UI's Context switch wins over the saved one (off = the hook alone).
    if (body.contextOff === true) override.contextOff = true;
    else if (body.contextOff === false) delete override.contextOff;
    if (clipIntroStyle(ctx, clip, override) === 'narrated') return narratedPreview(videoId, dir, clip, ctx, override);
    const spec = clipIntro(ctx, clip, override);
    if (!spec) throw new HttpError(409, `no mascot for the intro (brands/${ctx.profile.mascot_intro.brands.join(' or ')}/mascot/mascot.js)`);
    const code = loadMascotCode(spec.brand)!;
    const layer = await ensureIntro(opts.ffmpeg, overlaysDir(dir), `p_${clip.id}`, spec, code);
    // In front of the clip's render, unless that render already starts with an intro (then a plain background).
    const mp4 = path.join(dir, 'clips', `${clip.id}.mp4`);
    const metaFile = path.join(dir, 'clips', `${clip.id}.meta.json`);
    const hasIntro = fs.existsSync(metaFile) && Boolean((JSON.parse(fs.readFileSync(metaFile, 'utf8')) as { intro?: unknown }).intro);
    const overClip = fs.existsSync(mp4) && !hasIntro;
    const tail = 2;
    const input = overClip ? ['-t', String(tail), '-i', mp4] : ['-f', 'lavfi', '-t', String(tail), '-i', 'color=c=0x2a2a2a:s=1080x1920:r=30'];
    // Silent (the preview's audio is the clip's own, pushed back by the lead).
    const intro: IntroRender = { file: layer, duration: spec.duration, transition: spec.transition, transitionS: spec.transitionS, background: spec.background, backgroundColor: spec.tokens.colors.background, dingAt: null, whooshAt: null };
    const graph = `${introVideoGraph('[0:v]setpts=PTS-STARTPTS,split=2[ifrz][v]', intro, 30)};[v]scale=540:960[vs]`;
    const lead = introLead(spec);
    const out = path.join(overlaysDir(dir), `preview-${clip.id}-preroll.mp4`);
    const audio = overClip ? ['-af', `adelay=delays=${Math.round(lead * 1000)}:all=1`, '-map', '0:a?', '-c:a', 'aac'] : [];
    await runFfmpeg(opts.ffmpeg, ['-y', ...input, '-filter_complex', graph, '-map', '[vs]', ...audio, '-t', (lead + tail).toFixed(3), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', out]);
    return { url: `/media/${videoId}/overlays/${path.basename(out)}?v=${Date.now()}`, overClip, intro: introSummary(spec) };
  }

  /**
   * The narrated intro (with the sent hook/context) and its hand-over into the first seconds of the
   * clip's render, with sound: the mascot's voice, then the clip's. Voice lines not spoken before
   * cost ElevenLabs credits; they are cached for the real render. Nothing in clips.json changes.
   */
  async function narratedPreview(videoId: string, dir: string, clip: Clip, ctx: PipelineContext, override: ClipIntro) {
    const spec = clipNarratedIntro(ctx, clip, override);
    if (!spec) throw new HttpError(409, `no mascot for the narrated intro (brands/${ctx.profile.mascot_intro.narrated.brands.join(' or ')}/mascot/mascot.js)`);
    let intro: IntroRender | null;
    try {
      intro = await introRender(ctx, `p_${clip.id}`, spec);
    } catch (err) {
      throw new HttpError(502, (err as Error).message);
    }
    if (!intro) throw new HttpError(409, `brand ${spec.brand} has no mascot`);
    const mp4 = path.join(dir, 'clips', `${clip.id}.mp4`);
    const metaFile = path.join(dir, 'clips', `${clip.id}.meta.json`);
    const hasIntro = fs.existsSync(metaFile) && Boolean((JSON.parse(fs.readFileSync(metaFile, 'utf8')) as { intro?: unknown }).intro);
    const overClip = fs.existsSync(mp4) && !hasIntro;
    const tail = 2.5;
    const lead = introLead(intro);
    const input = overClip ? ['-t', String(tail), '-i', mp4] : ['-f', 'lavfi', '-t', String(tail), '-i', 'color=c=0x2a2a2a:s=1080x1920:r=30'];
    const video = `${introVideoGraph('[0:v]setpts=PTS-STARTPTS,split=2[ifrz][v]', intro, 30)};[v]scale=540:960[vs]`;
    const voice = `${introAudioSource(intro.file, lead)}[iv]`;
    const audio = overClip
      ? `${voice};[0:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,adelay=delays=${Math.round(lead * 1000)}:all=1[ca];[ca][iv]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`
      : `${voice};[iv]apad=whole_dur=${(lead + tail).toFixed(3)}[aout]`;
    const out = path.join(overlaysDir(dir), `preview-${clip.id}-narrated.mp4`);
    await runFfmpeg(opts.ffmpeg, ['-y', ...input, '-filter_complex', `${video};${audio}`, '-map', '[vs]', '-map', '[aout]', '-t', (lead + tail).toFixed(3), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-movflags', '+faststart', out]);
    return { url: `/media/${videoId}/overlays/${path.basename(out)}?v=${Date.now()}`, overClip, intro: { ...introSummary(spec), duration: intro.duration, lead } };
  }

  /**
   * The clip's first seconds with an animated intro preset (the clip's own pick, or the one sent),
   * rendered from the source as a small mp4 for the review UI. Nothing in clips.json changes and
   * the clip's render is untouched (files go to overlays/, prefixed p_ / preview-).
   */
  async function introAnimPreview(videoId: string, clipId: string, body: Record<string, unknown>) {
    const video = await findVideo(videoId);
    const dir = dirOf(videoId);
    const busy = editBlocker(videoId);
    if (busy) throw new HttpError(409, `video is busy: ${busy}`);
    const clip = readClipsDoc(dir).clips.find((c) => c.id === clipId) ?? findInSets(videoId, clipId)?.clip;
    if (!clip) throw new HttpError(404, `unknown clip ${clipId}`);
    if (!fs.existsSync(path.join(dir, 'reframe', `${clipId}.json`))) throw new HttpError(409, 'render the clip once first (the intro is placed around its layout)');
    const preset = typeof body.preset === 'string' ? body.preset : clip.introAnim?.preset;
    const chosen = preset && preset !== 'none' ? preset : INTRO_ANIM_PRESETS[0];
    if (!(INTRO_ANIM_PRESETS as readonly string[]).includes(chosen)) throw new HttpError(400, `preset must be one of ${INTRO_ANIM_PRESETS.join(', ')}`);
    const d = body.duration === undefined ? clip.introAnim?.duration : body.duration === null ? undefined : Number(body.duration);
    if (d !== undefined && !(Number.isFinite(d) && d >= 1 && d <= 4)) throw new HttpError(400, 'duration must be 1-4 seconds, or null (first sentence)');
    const ctx = contextFor(video);
    const out = path.join(overlaysDir(dir), `preview-${clip.id}-introanim.mp4`);
    try {
      const spec = await renderIntroAnimPreview(ctx, clip, { preset: chosen as ClipIntroAnim['preset'], ...(d !== undefined ? { duration: d } : {}) }, out);
      return { url: `/media/${videoId}/overlays/${path.basename(out)}?v=${Date.now()}`, intro: introAnimSummary(spec) };
    } catch (err) {
      throw new HttpError(409, (err as Error).message);
    }
  }

  // ------------------------------------------------------------ hook examples (manual banners)

  const hookFile = path.join(opts.workDir, 'hook_examples.jsonl');

  /**
   * Every banner written by hand, with what was said in the clip: the reference examples a hook
   * generator learns the style from. One line per edit; the latest per clip counts.
   */
  function saveHookExample(video: VideoEntry, clip: Clip) {
    const t = loadTranscript(dirOf(video.videoId));
    const said = t ? wordsInRange(allWords(t), clip.start, clip.end).map((w) => w.w).join(' ').replace(/\s+/g, ' ').trim() : '';
    appendJsonl(hookFile, {
      project: video.project ?? null,
      videoId: video.videoId,
      video: video.stem,
      clipId: clip.id,
      start: clip.start,
      end: clip.end,
      clipTitle: clip.title,
      transcript: said.slice(0, 2000),
      banner: clip.banner,
    });
  }

  /** The latest hand-written banner per clip, newest first (optionally one project's). */
  function hookExamples(project: string | null) {
    if (!fs.existsSync(hookFile)) return [];
    const latest = new Map<string, Record<string, unknown>>();
    for (const line of fs.readFileSync(hookFile, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const r = JSON.parse(line) as Record<string, unknown>;
      if (project && r.project !== project) continue;
      latest.set(`${r.videoId}/${r.clipId}`, r);
    }
    return [...latest.values()].reverse();
  }

  /** A clip from one of the video's cached clip sets (the preset name that found it). */
  function findInSets(videoId: string, clipId: string): { clip: Clip; set: string } | null {
    const dir = path.join(dirOf(videoId), 'sets');
    if (!fs.existsSync(dir)) return null;
    for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
      const s = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as ClipSet;
      const clip = s.clips.find((c) => c.id === clipId);
      if (clip) return { clip, set: s.name };
    }
    return null;
  }

  /**
   * Jobs that rewrite clips.json (processing, downloads) block edits; renders and uploads don't,
   * so you can keep approving clips while earlier approvals render.
   */
  const editBlocker = (videoId: string): string | null => {
    const j = [...jobs.values()].find((x) => x.videoId === videoId && active(x) && x.kind !== 'render' && x.kind !== 'publish' && x.kind !== 'virality' && x.kind !== 'optimize');
    if (j) return `${j.kind} job ${j.state}`;
    const lock = readLock(dirOf(videoId));
    return lock && !lock.kind.startsWith('render') ? `${lock.kind} (pid ${lock.pid})` : null;
  };

  // ------------------------------------------------------------ search inside a video

  const search = opts.search ?? new SearchService();

  /** GET /api/videos/:id/search?q=&mode=meaning|words&filter=questions|numbers&sort=score|time */
  async function searchVideo(videoId: string, params: URLSearchParams) {
    await findVideo(videoId);
    const q = (params.get('q') ?? '').slice(0, 200);
    const mode = (params.get('mode') ?? 'meaning') as SearchMode;
    if (mode !== 'meaning' && mode !== 'words') throw new HttpError(400, 'mode must be meaning or words');
    const filter = (params.get('filter') || null) as SearchFilter | null;
    if (filter !== null && filter !== 'questions' && filter !== 'numbers') throw new HttpError(400, 'filter must be questions or numbers');
    const sort = (params.get('sort') || null) as SearchSort | null;
    if (sort !== null && sort !== 'score' && sort !== 'time') throw new HttpError(400, 'sort must be score or time');
    try {
      return await search.search(dirOf(videoId), { q, mode, filter, sort });
    } catch (err) {
      if (/no transcript/.test((err as Error).message)) throw new HttpError(409, (err as Error).message);
      throw err;
    }
  }

  /**
   * POST /api/videos/:id/clips {at, query?}: a new review-list clip that opens on the sentence at
   * `at` (a search result) and ends on a sentence like the cut stage's clips. Kept across re-cuts.
   */
  async function createClip(videoId: string, body: Record<string, unknown>) {
    const video = await findVideo(videoId);
    const dir = dirOf(videoId);
    const busy = editBlocker(videoId);
    if (busy) throw new HttpError(409, `video is busy: ${busy}`);
    if (!fs.existsSync(path.join(dir, 'clips.json'))) throw new HttpError(409, 'process the video first');
    const at = body.at;
    if (typeof at !== 'number' || !Number.isFinite(at) || at < 0 || at > video.durationS) throw new HttpError(400, 'at must be a time inside the video');
    const index = search.indexFor(dir);
    if (!index) throw new HttpError(409, 'this video has no transcript yet: process it first');
    const r = clipRangeAt(index, at, contextFor(video).profile.boundaries);
    const end = Math.min(r.end, Math.floor(video.durationS * 100) / 100);
    if (end - r.start < MIN_CLIP_S) throw new HttpError(400, `too close to the end of the video for a ${MIN_CLIP_S} s clip`);
    const doc = readClipsDoc(dir);
    const taken = new Set(doc.clips.map((c) => c.id));
    let sec = Math.round(r.start);
    while (taken.has(`c${String(sec).padStart(5, '0')}`)) sec++;
    const query = typeof body.query === 'string' ? body.query.replace(/\s+/g, ' ').trim().slice(0, 60) : '';
    const clip: Clip = {
      id: `c${String(sec).padStart(5, '0')}`,
      start: r.start,
      end,
      peak: r.start,
      score: 0,
      reasons: [query ? `search: ${query}` : 'search'],
      contributions: {},
      title: truncateTitle(r.text),
      status: 'pending',
      edited: true,
    };
    doc.clips.push(clip);
    writeClipsDoc(dir, doc);
    appendJsonl(path.join(dir, 'feedback.jsonl'), { videoId, clipId: clip.id, action: 'create', from: 'search', query, at, clip: { start: clip.start, end: clip.end, title: clip.title }, profile: doc.profile, configHash: doc.configHash });
    return clip;
  }

  async function processVideo(videoId: string) {
    const video = await findVideo(videoId);
    const busy = busyReason(videoId);
    if (busy) throw new HttpError(409, `video is busy: ${busy}`);
    const job = newJob({ videoId, kind: 'process' });
    startJob(
      job,
      async () => {
        const ctx = contextFor(video);
        await runPipeline(ctx, {
          stages: [...STAGES],
          force: [],
          onStage: (e) => {
            job.stage = e.stage;
            job.fraction = e.state === 'start' ? 0 : 1;
            job.stages.push(e);
          },
        });
      },
      true,
    );
    return job;
  }

  // ------------------------------------------------------------ per-clip stock search

  const stockDir = opts.stockDir ?? STOCK_DIR;
  const stockSearch = opts.stockSearch ?? searchStock;
  const imageSearch = opts.imageSearch ?? ((o: Parameters<typeof searchImages>[0]) => searchImages(o));

  /** A clip (review list or clip set) and the words spoken in it. */
  async function clipWords(videoId: string, clipId: string) {
    const dir = dirOf(videoId);
    const clip = readClipsDoc(dir).clips.find((c) => c.id === clipId) ?? findInSets(videoId, clipId)?.clip;
    if (!clip) throw new HttpError(404, `unknown clip ${clipId}`);
    const t = loadTranscript(dir);
    if (!t) throw new HttpError(409, 'this video has no transcript yet: process it first');
    return { clip, words: wordsInRange(allWords(t), clip.start, clip.end) };
  }

  /** What to search stock footage for in this clip: places/economy words, then B-roll concepts. */
  async function stockTerms(videoId: string, clipId: string) {
    const video = await findVideo(videoId);
    const { words } = await clipWords(videoId, clipId);
    const terms = suggestTerms(words, projectSettings(projectOf(video)).interests, contextFor(video).profile.broll, loadLibrary(stockDir));
    return { terms, keys: { pixabay: Boolean(process.env.PIXABAY_API_KEY), pexels: Boolean(process.env.PEXELS_API_KEY) } };
  }

  /** Search the stock sites for the chosen terms (a light background job); results wait for review. */
  async function startStockSearch(videoId: string, clipId: string, body: Record<string, unknown>) {
    await clipWords(videoId, clipId);
    if (!Array.isArray(body.terms) || !body.terms.length || body.terms.length > 8) throw new HttpError(400, 'terms must list 1-8 search terms');
    const terms = body.terms.map((raw, i) => {
      const r = (raw ?? {}) as Record<string, unknown>;
      const word = String(r.word ?? '').trim();
      const query = String(r.query ?? word).trim();
      if (!word || word.length > 40 || query.length > 100) throw new HttpError(400, `terms[${i}]: word (max 40) and query (max 100) are required`);
      return { word, query, lang: r.lang === 'en' ? ('en' as const) : ('es' as const) };
    });
    if ([...jobs.values()].some((j) => j.kind === 'stock' && active(j))) throw new HttpError(409, 'a stock search is already running');
    const job = newJob({ videoId, kind: 'stock', clipId, stage: 'stock', label: `searching ${terms.map((t) => t.word).join(', ')}`, fraction: 0 });
    startJob(
      job,
      async () => {
        const results = await stockSearch({
          terms,
          pixabayKey: process.env.PIXABAY_API_KEY,
          pexelsKey: process.env.PEXELS_API_KEY,
          ffmpeg: opts.ffmpeg,
          ffprobe: opts.ffprobe,
          dir: stockDir,
          onProgress: (f) => {
            job.fraction = f;
          },
        });
        job.result = results;
        const added = results.reduce((s, r) => s + r.added.length, 0);
        job.label = `${added} clip${added === 1 ? '' : 's'} to review`;
        appendJsonl(path.join(dirOf(videoId), 'feedback.jsonl'), { videoId, clipId, action: 'stock-search', terms, results });
      },
      false,
    );
    return job;
  }

  const scoreVirality =
    opts.virality ??
    (async (mp4: string, platform: ViralityPlatform, title: string) => {
      const bin = findClaudeCode();
      if (!bin) throw new Error('Claude Code was not found: install it or set CLAUDE_CODE_BIN in .env');
      const watched = await watchVideo(mp4, { ffmpeg: opts.ffmpeg, ffprobe: opts.ffprobe, whisper: opts.whisper ?? null });
      return { ...(await predictVirality(bin, watched, platform, { title })), sheet: watched.sheet };
    });

  /** Score a rendered clip with the Virality Predictor (Claude Code, ~1-2 min); it never blocks editing. */
  async function startVirality(videoId: string, clipId: string, body: Record<string, unknown>) {
    await findVideo(videoId);
    const dir = dirOf(videoId);
    const clip = readClipsDoc(dir).clips.find((c) => c.id === clipId);
    if (!clip) throw new HttpError(404, `unknown clip ${clipId}`);
    const mp4 = path.join(dir, 'clips', `${clipId}.mp4`);
    if (!fs.existsSync(mp4)) throw new HttpError(409, 'render the clip first');
    const platform = (body.platform ?? 'tiktok') as ViralityPlatform;
    if (!(VIRALITY_PLATFORMS as readonly string[]).includes(platform)) throw new HttpError(400, `platform must be one of ${VIRALITY_PLATFORMS.join(', ')}`);
    if ([...jobs.values()].some((j) => j.kind === 'virality' && j.clipId === clipId && j.videoId === videoId && active(j))) throw new HttpError(409, 'this clip is already being scored');
    if (optimizing(videoId, clipId)) throw new HttpError(409, 'this clip is being optimized: it is scored every round');
    const job = newJob({ videoId, kind: 'virality', clipId, stage: 'virality', label: `watching and scoring for ${platform}`, fraction: 0 });
    startJob(
      job,
      async () => {
        const renderMtime = Math.round(fs.statSync(mp4).mtimeMs);
        const r = await scoreVirality(mp4, platform, clip.title);
        const rec: ViralityRecord = { platform, score: r.score, report: r.report, at: new Date().toISOString(), renderMtime };
        fs.writeFileSync(viralityFile(dir, clipId), JSON.stringify(rec, null, 1));
        job.label = r.score == null ? 'scored (no number in the report)' : `${r.score}/100`;
        appendJsonl(path.join(dir, 'feedback.jsonl'), { videoId, clipId, action: 'virality', platform, score: r.score });
      },
      false,
    );
    return job;
  }

  // ------------------------------------------------------------ optimize: score → edit → re-render until 90+

  const editClip =
    opts.optimizeEditor ??
    (async (input: EditorInput, cwd: string, signal: AbortSignal) => {
      const bin = findClaudeCode();
      if (!bin) throw new Error('Claude Code was not found: install it or set CLAUDE_CODE_BIN in .env');
      return proposeEdits(bin, input, cwd, signal);
    });
  const optimizeStops = new Map<string, AbortController>();
  const optimizeFile = (dir: string, clipId: string) => path.join(dir, 'clips', `${clipId}.optimize.json`);
  const readOptimize = (dir: string, clipId: string): OptimizeLog | null => {
    try {
      return JSON.parse(fs.readFileSync(optimizeFile(dir, clipId), 'utf8')) as OptimizeLog;
    } catch {
      return null;
    }
  };
  const pickKnobs = (c: Clip) => Object.fromEntries(KNOBS.map((k) => [k, c[k] ?? null])) as Record<Knob, unknown>;

  /**
   * Push a clip to `target`+ (default 90) for a platform: score its render, let Claude edit the clip's
   * settings from the report's fixes, re-render, score again. Done when two scores of the same render
   * both reach the target ("consistently"), or after `rounds` edits; the best-scoring version is kept.
   */
  async function startOptimize(videoId: string, clipId: string, body: Record<string, unknown>) {
    const video = await findVideo(videoId);
    const dir = dirOf(videoId);
    const first = readClipsDoc(dir).clips.find((c) => c.id === clipId);
    if (!first) throw new HttpError(404, `unknown clip ${clipId}`);
    const t = loadTranscript(dir);
    if (!t) throw new HttpError(409, 'this video has no transcript yet: process it first');
    const platform = (body.platform ?? 'tiktok') as ViralityPlatform;
    if (!(VIRALITY_PLATFORMS as readonly string[]).includes(platform)) throw new HttpError(400, `platform must be one of ${VIRALITY_PLATFORMS.join(', ')}`);
    const target = body.target === undefined ? OPTIMIZE_DEFAULTS.target : Number(body.target);
    const rounds = body.rounds === undefined ? OPTIMIZE_DEFAULTS.rounds : Number(body.rounds);
    if (!Number.isInteger(target) || target < 50 || target > 100) throw new HttpError(400, 'target must be a whole number 50-100');
    if (!Number.isInteger(rounds) || rounds < 1 || rounds > 8) throw new HttpError(400, 'rounds must be 1-8');
    if (optimizing(videoId, clipId)) throw new HttpError(409, 'this clip is already being optimized');
    if ([...jobs.values()].some((j) => j.kind === 'virality' && j.clipId === clipId && j.videoId === videoId && active(j))) throw new HttpError(409, 'this clip is being scored: wait for it');
    const words = allWords(t);
    const stop = new AbortController();
    const key = `${videoId}/${clipId}`;
    optimizeStops.set(key, stop);
    const job = newJob({ videoId, kind: 'optimize', clipId, stage: 'optimize', label: 'starting', fraction: 0 });
    const log: OptimizeLog = { platform, target, rounds: [], startedAt: new Date().toISOString() };
    const save = () => fs.writeFileSync(optimizeFile(dir, clipId), JSON.stringify(log, null, 1));
    const mp4 = path.join(dir, 'clips', `${clipId}.mp4`);
    const steps = rounds * 3 + 3;
    let step = 0;
    const say = (label: string) => {
      if (stop.signal.aborted) throw new Error('stopped');
      job.label = label;
      job.fraction = Math.min(0.99, step++ / steps);
    };
    const renderAndWait = async (label: string) => {
      say(label);
      const r = await renderOneClip(videoId, clipId, true, true);
      r.parent = job.id;
      while (active(r)) {
        if (stop.signal.aborted) throw new Error('stopped');
        job.label = `${label} ${Math.round((r.fraction ?? 0) * 100)}%`;
        await new Promise((res) => setTimeout(res, 500));
      }
      if (r.state === 'error') throw new Error(`render failed: ${r.error}`);
    };
    const score = async (label: string) => {
      say(label);
      const clip = readClipsDoc(dir).clips.find((c) => c.id === clipId)!;
      const renderMtime = Math.round(fs.statSync(mp4).mtimeMs);
      const r = await scoreVirality(mp4, platform, clip.title);
      fs.writeFileSync(viralityFile(dir, clipId), JSON.stringify({ platform, score: r.score, report: r.report, at: new Date().toISOString(), renderMtime } satisfies ViralityRecord, null, 1));
      return r;
    };
    const current = () => readClipsDoc(dir).clips.find((c) => c.id === clipId)!;
    const best = () => log.rounds.reduce<OptimizeRound | null>((b, r) => (r.score != null && (!b || r.score > (b.score ?? -1)) ? r : b), null);

    startJob(
      job,
      async () => {
        try {
          if (!fs.existsSync(mp4) || (await getClips(videoId)).clips.find((c) => c.id === clipId)?.stale) await renderAndWait('rendering the clip first');
          let changed: string[] = [];
          let reasoning = '';
          for (let round = 1; ; round++) {
            const s = await score(`round ${round}: scoring for ${platform}${best() ? ` (best ${best()!.score})` : ''}`);
            const entry: OptimizeRound = { round, score: s.score, changed, reasoning, settings: pickKnobs(current()), at: new Date().toISOString() };
            log.rounds.push(entry);
            save();
            if (s.score != null && s.score >= target) {
              // Scores vary run to run: a second, independent score of the same render must agree.
              const again = await score(`round ${round}: ${s.score}, confirming`);
              entry.confirm = again.score;
              entry.score = Math.min(s.score, again.score ?? 0);
              save();
              if (again.score != null && again.score >= target) {
                log.outcome = 'reached';
                break;
              }
            }
            if (round > rounds) {
              log.outcome = 'out of rounds';
              break;
            }
            say(`round ${round}: ${s.score ?? '?'}/100, editing`);
            const clip = current();
            const shown = (await getClips(videoId)).clips.find((x) => x.id === clipId)!;
            // Only what this clip's profile actually draws: a change nobody can see wastes a round.
            const profile = contextFor(video).profile;
            const notRendered = [
              ...(shown.overlays.available && (profile.overlays.enabled || profile.overlays.per_clip) ? [] : (['overlays'] as const)),
              ...(shown.mascotIntro.available && (profile.mascot_intro.enabled || profile.mascot_intro.per_clip) ? [] : (['mascotIntro'] as const)),
              ...(shown.effective.card ? (['headline'] as const) : (['banner'] as const)),
            ];
            const edits = await editClip(
              {
                platform: VIRALITY_PLATFORM_NAME[platform],
                target,
                report: s.report,
                settings: { ...pickKnobs(clip), effectiveReframe: shown.effective.reframe, lengthS: Math.round((clip.end - clip.start) * 10) / 10, notRendered },
                context: sourceContext(words, clip.start, clip.end, video.durationS),
                history: log.rounds.map((r) => ({ round: r.round, score: r.score, changed: r.changed })),
                sheet: s.sheet,
              },
              dir,
              stop.signal,
            );
            const cut = edits.start !== null || edits.end !== null ? snapCut(words, edits.start ?? clip.start, edits.end ?? clip.end, video.durationS) : null;
            const patch = editsToPatch(edits, cut && (cut.start !== clip.start || cut.end !== clip.end) ? cut : null);
            for (const k of notRendered) delete patch[k];
            reasoning = edits.reasoning;
            if (!Object.keys(patch).length) {
              log.outcome = 'no more changes';
              break;
            }
            try {
              await patchClip(videoId, clipId, patch, true);
            } catch (e) {
              throw new Error(`the editor's change was refused: ${(e as Error).message}`);
            }
            changed = Object.keys(patch);
            await renderAndWait(`round ${round + 1}: rendering (${changed.join(', ')})`);
          }
        } catch (e) {
          log.outcome = stop.signal.aborted ? 'stopped' : `error: ${(e as Error).message}`;
          if (!stop.signal.aborted) throw e;
        } finally {
          // Keep the best version: put its settings back and render it when a later round did worse.
          const top = best();
          const now = current();
          if (top && JSON.stringify(pickKnobs(now)) !== JSON.stringify(top.settings)) {
            const doc = readClipsDoc(dir);
            const c = doc.clips.find((x) => x.id === clipId)!;
            for (const k of KNOBS) {
              const v = top.settings[k];
              if (v === null || v === undefined) delete (c as Partial<Clip>)[k];
              else (c as unknown as Record<string, unknown>)[k] = v;
            }
            writeClipsDoc(dir, doc);
            log.restored = top.round;
            const kept = readVirality(dir, clipId);
            try {
              const r = await renderOneClip(videoId, clipId, true, true);
              r.parent = job.id;
              while (active(r)) await new Promise((res) => setTimeout(res, 500));
              // The kept render's score is the best round's.
              if (r.state === 'done' && kept) fs.writeFileSync(viralityFile(dir, clipId), JSON.stringify({ ...kept, score: top.score, renderMtime: Math.round(fs.statSync(mp4).mtimeMs), report: `${kept.report}\n\n_(Kept round ${top.round}, which scored ${top.score}; this report is from round ${log.rounds.at(-1)!.round}.)_` }, null, 1));
            } catch {
              /* the settings are back; the human can re-render */
            }
          }
          log.best = top ? { round: top.round, score: top.score } : undefined;
          log.finishedAt = new Date().toISOString();
          save();
          optimizeStops.delete(key);
          job.label = `${log.outcome ?? 'done'} · best ${top?.score ?? '?'}/100${top ? ` (round ${top.round})` : ''}`;
          appendJsonl(path.join(dir, 'feedback.jsonl'), { videoId, clipId, action: 'optimize', platform, target, outcome: log.outcome, best: log.best, scores: log.rounds.map((r) => r.score) });
        }
      },
      false,
    );
    return job;
  }

  /** Search stock photos for the split layout's bottom image (same words as the footage search). */
  async function startImageSearch(videoId: string, clipId: string, body: Record<string, unknown>) {
    await clipWords(videoId, clipId);
    if (!Array.isArray(body.terms) || !body.terms.length || body.terms.length > 8) throw new HttpError(400, 'terms must list 1-8 search terms');
    const terms = body.terms.map((raw, i) => {
      const r = (raw ?? {}) as Record<string, unknown>;
      const word = String(r.word ?? '').trim();
      const query = String(r.query ?? word).trim();
      if (!word || word.length > 40 || query.length > 100) throw new HttpError(400, `terms[${i}]: word (max 40) and query (max 100) are required`);
      return { word, query, lang: r.lang === 'en' ? ('en' as const) : ('es' as const) };
    });
    if ([...jobs.values()].some((j) => j.kind === 'stock' && active(j))) throw new HttpError(409, 'a stock search is already running');
    const job = newJob({ videoId, kind: 'stock', clipId, stage: 'images', label: `searching images: ${terms.map((t) => t.word).join(', ')}`, fraction: 0 });
    startJob(
      job,
      async () => {
        const results = await imageSearch({
          terms,
          pixabayKey: process.env.PIXABAY_API_KEY,
          pexelsKey: process.env.PEXELS_API_KEY,
          dir: path.join(stockDir, 'images'),
          onProgress: (f) => {
            job.fraction = f;
          },
        });
        job.result = results.map((r) => ({ word: r.word, added: r.added, blank: [], ...(r.error ? { error: r.error } : {}) }));
        const n = new Set(results.flatMap((r) => r.added)).size;
        job.label = `${n} image${n === 1 ? '' : 's'} to choose from`;
      },
      false,
    );
    return job;
  }

  /** Library images found for some words (all when none are given), newest first. */
  function stockImages(words: string[]) {
    const dir = path.join(stockDir, 'images');
    return loadImages(dir)
      .filter((i) => !words.length || i.terms.some((t) => words.includes(t)))
      .sort((a, b) => b.downloadedAt.localeCompare(a.downloadedAt))
      .map((i) => ({ id: i.id, terms: i.terms, source: i.source, sourceUrl: i.sourceUrl, author: i.author, url: `/stock-media/images/${encodeURIComponent(i.file)}` }));
  }

  /** Searched clips waiting for review, newest first, with a URL to preview each. */
  function pendingStock() {
    return loadLibrary(stockDir)
      .filter((c) => c.pending)
      .sort((a, b) => b.downloadedAt.localeCompare(a.downloadedAt))
      .map((c) => ({
        id: c.id,
        terms: c.terms ?? [],
        query: c.query,
        source: c.source,
        sourceUrl: c.sourceUrl,
        author: c.author,
        durationS: c.durationS,
        url: `/stock-media/${c.file.split('/').map(encodeURIComponent).join('/')}`,
      }));
  }

  /** Re-render one clip. `queue`: wait for the heavy slot and for other renders instead of refusing (render on approve). */
  async function renderOneClip(videoId: string, clipId: string, queue = false, fromOptimizer = false) {
    const video = await findVideo(videoId);
    if (!fromOptimizer && optimizing(videoId, clipId)) throw new HttpError(409, 'this clip is being optimized: stop the loop or wait for it to finish');
    const busy = queue ? editBlocker(videoId) : busyReason(videoId);
    if (busy) throw new HttpError(409, `video is busy: ${busy}`);
    const dir = dirOf(videoId);
    const doc = readClipsDoc(dir);
    let before = doc.clips.find((c) => c.id === clipId);
    if (!before) {
      // Rendering a clip-set candidate adds it to the review list first.
      const found = findInSets(videoId, clipId);
      if (!found) throw new HttpError(404, `unknown clip ${clipId}`);
      before = { ...found.clip, status: 'pending' };
      writeClipsDoc(dir, { ...doc, clips: [...doc.clips, before] });
    }
    const job = newJob({ videoId, kind: 'render', clipId, stage: 'render' });
    startJob(
      job,
      async () => {
        const release = acquireLock(dir, `render ${clipId}`);
        try {
          await rerenderClip(contextFor(video), clipId, (f) => {
            job.fraction = f;
          });
        } finally {
          release();
        }
        appendJsonl(path.join(dir, 'feedback.jsonl'), { videoId, clipId, action: 'rerender', clip: { start: before.start, end: before.end, reframe: before.reframe ?? null, captions: before.captions ?? null } });
      },
      true,
      queue,
    );
    return job;
  }

  async function listProjectsWithCounts() {
    const videos = await catalog();
    const count = (id: string | null) => videos.filter((v) => v.project === id).length;
    return {
      projects: loadProjects(opts.projectsFile).map((p) => ({ ...p, videos: count(p.id) })),
      unassigned: count(null),
    };
  }

  async function setProject(videoId: string, body: Record<string, unknown>) {
    const video = await findVideo(videoId);
    const project = body.project === null || body.project === '' ? null : String(body.project ?? '');
    if (project !== null && !loadProjects(opts.projectsFile).some((p) => p.id === project)) throw new HttpError(400, `unknown project "${project}"`);
    updateSidecar(video.sidecarPath ?? path.join(opts.videosDir, `${video.stem}.yaml`), { project });
    return { videoId, project };
  }

  /** Move every video of a project to another one (or to "No project" with null). */
  async function moveAllVideos(from: string, body: Record<string, unknown>) {
    const projects = loadProjects(opts.projectsFile);
    if (!projects.some((p) => p.id === from)) throw new HttpError(404, `unknown project "${from}"`);
    const to = body.to === null || body.to === undefined || body.to === '' ? null : String(body.to);
    if (to === from) throw new HttpError(400, 'pick a different project');
    if (to !== null && !projects.some((p) => p.id === to)) throw new HttpError(400, `unknown project "${to}"`);
    const videos = (await catalog()).filter((v) => v.project === from);
    for (const v of videos) updateSidecar(v.sidecarPath ?? path.join(opts.videosDir, `${v.stem}.yaml`), { project: to });
    return { moved: videos.length, to };
  }

  /** Delete a project; its videos move to `moveTo` (default: No project). Video files, clips and exports stay. */
  async function removeProject(id: string, body: Record<string, unknown>) {
    const { moved, to } = await moveAllVideos(id, { to: body.moveTo });
    const p = deleteProject(id, opts.projectsFile);
    return { deleted: p.id, name: p.name, moved, to };
  }

  async function startDownload(body: Record<string, unknown>) {
    const url = normalizeYoutubeUrl(String(body.url ?? ''));
    if (!url) throw new HttpError(400, 'Paste a YouTube video link (youtube.com/watch?v=…, youtu.be/…, /shorts/…).');
    const profile = String(body.profile ?? 'generic');
    if (!listProfiles(opts.profilesDir).includes(profile)) throw new HttpError(400, `unknown profile "${profile}"`);
    const project = body.project ? String(body.project) : null;
    if (project && !loadProjects(opts.projectsFile).some((p) => p.id === project)) throw new HttpError(400, `unknown project "${project}"`);
    const language = typeof body.language === 'string' && /^[a-z]{2}$/.test(body.language) ? body.language : null;
    const process = body.process === true;

    const downloading = [...jobs.values()].filter((j) => j.kind === 'download' && active(j) && !j.result);
    if (downloading.some((j) => j.url === url)) throw new HttpError(409, 'this video is already being downloaded');
    if (downloading.length >= MAX_DOWNLOADS) throw new HttpError(409, `${MAX_DOWNLOADS} downloads are already running; wait for one to finish`);

    const job = newJob({ videoId: null, kind: 'download', url, project, stage: 'download', label: 'starting', fraction: 0 });
    startJob(
      job,
      async () => {
        const { file } = await (opts.downloader ?? downloadYoutube)({
          url,
          videosDir: opts.videosDir,
          ffmpeg: opts.ffmpeg,
          onProgress: (f, label) => {
            job.fraction = f;
            job.label = label;
          },
        });
        const stem = path.basename(file, path.extname(file));
        updateSidecar(path.join(opts.videosDir, `${stem}.yaml`), { profile, project, ...(language ? { language } : {}) });
        const video = (await catalog()).find((v) => path.resolve(v.path) === path.resolve(file));
        if (!video) throw new Error(`downloaded ${path.basename(file)} but it is not in the catalog (ffprobe failed?)`);
        job.result = { videoId: video.videoId, filename: video.filename };
        job.videoId = video.videoId;
        if (!process) return;
        // Processing needs the heavy slot: wait in line instead of failing.
        job.stage = 'process';
        job.label = 'waiting for the processing slot';
        job.fraction = 0;
        await acquireHeavy(job);
        try {
          await runPipeline(contextFor(video), {
            stages: [...STAGES],
            force: [],
            onStage: (e) => {
              job.stage = e.stage;
              job.stages.push(e);
            },
          });
        } finally {
          releaseHeavy(job);
        }
      },
      false,
    );
    return job;
  }

  const exportsDir = path.resolve(opts.exportsDir ?? path.join(ROOT, 'exports'));

  // Analytics extension uploads: the token lives in a git-ignored file the human pastes into the
  // extension once. Only its location is ever printed, never the token.
  const analyticsDir = path.resolve(opts.analyticsDir ?? path.join(ROOT, 'office', 'data', 'analytics'));
  const analyticsTokenFile = path.resolve(opts.analyticsTokenFile ?? ANALYTICS_TOKEN_FILE);
  const analyticsToken = loadOrCreateToken(analyticsTokenFile);
  console.log(`analytics extension password: in ${analyticsTokenFile} (print it with \`npm run clipper -- analytics-password\`)`);

  /**
   * POST /api/analytics/upload?run_date=&platform=&video_id=&filename=, body = the raw file.
   * Only the extension may call it: Origin chrome-extension://... plus the token. No CORS headers
   * and no OPTIONS handler, so ordinary web pages can't use it.
   */
  async function analyticsUpload(req: http.IncomingMessage, params: URLSearchParams): Promise<{ path: string }> {
    if (!(req.headers.origin ?? '').startsWith('chrome-extension://')) throw new HttpError(403, 'uploads are only accepted from the analytics extension');
    const sent = req.headers['x-clipper-token'];
    if (!tokenMatches(typeof sent === 'string' ? sent : undefined, analyticsToken)) throw new HttpError(401, 'missing or wrong X-Clipper-Token');
    let fields: UploadFields;
    try {
      fields = validateUpload(Object.fromEntries(params));
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    if (Number(req.headers['content-length'] ?? 0) > MAX_UPLOAD_BYTES) throw new HttpError(413, 'file larger than 15 MB');
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req as AsyncIterable<Buffer>) {
      size += chunk.length;
      if (size > MAX_UPLOAD_BYTES) throw new HttpError(413, 'file larger than 15 MB');
      chunks.push(chunk);
    }
    try {
      return { path: writeUpload(analyticsDir, fields, Buffer.concat(chunks)) };
    } catch (err) {
      if (err instanceof UploadError) throw new HttpError(400, err.message);
      throw err;
    }
  }

  /** URL for a file under exports/ (nested folders, each segment encoded). */
  const exportUrl = (abs: string) => `/exports/${path.relative(exportsDir, abs).split(path.sep).map(encodeURIComponent).join('/')}`;

  /** One export folder (exports/<Project>/approved, or an older timestamped batch) with download URLs. */
  function folderInfo(dir: string) {
    const name = path.relative(exportsDir, dir).split(path.sep).join('/');
    const manifestFile = ['manifest.json', 'batch.json'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
    const meta = manifestFile
      ? (JSON.parse(fs.readFileSync(manifestFile, 'utf8')) as { updatedAt?: string; exportedAt?: string; videoId?: string; clips?: Array<{ videoId?: string; file?: string; n?: number; title?: string }> })
      : {};
    const byFile = new Map((meta.clips ?? []).filter((c) => c.file).map((c) => [c.file!, c]));
    const files = fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.mp4'))
      .sort((a, b) => (byFile.get(a)?.n || 1e9) - (byFile.get(b)?.n || 1e9) || a.localeCompare(b, undefined, { numeric: true }))
      .map((f) => {
        const jpg = path.join(dir, f.replace(/\.mp4$/, '.jpg'));
        return {
          name: f,
          /** The clip's own title, as shown in the review list. */
          clipTitle: byFile.get(f)?.title ?? null,
          sizeBytes: fs.statSync(path.join(dir, f)).size,
          url: `${exportUrl(path.join(dir, f))}?download=1`,
          thumb: fs.existsSync(jpg) ? exportUrl(jpg) : null,
        };
      });
    const csv = ['manifest.csv', 'batch.csv'].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));
    return {
      name,
      path: dir,
      relativePath: path.relative(ROOT, dir),
      videoIds: [...new Set([meta.videoId, ...(meta.clips ?? []).map((c) => c.videoId)].filter((v): v is string => Boolean(v)))],
      updatedAt: meta.updatedAt ?? meta.exportedAt ?? null,
      files,
      manifestUrl: csv ? `${exportUrl(csv)}?download=1` : null,
    };
  }

  async function exportForVideo(videoId: string) {
    const video = await findVideo(videoId);
    const project = projectOf(video);
    const projectName = project?.name ?? video.project ?? null;
    const rules = projectSettings(project);
    const nameFor = (n: number, title: string) => exportBaseName(rules, { n, title, project: projectName, video: video.stem });
    const res = exportApproved({ video, workDir: dirOf(videoId), exportsRoot: exportsDir, projectName, nameFor });
    return { ...folderInfo(res.dir), exported: res.rows.length, copied: res.copied, renamed: res.renamed, removed: res.removed, skipped: res.skipped };
  }

  /** Export folders (up to two levels deep: <Project>/approved, or legacy batches), newest first. */
  function listExports(videoId: string | null) {
    if (!fs.existsSync(exportsDir)) return [];
    const dirs: string[] = [];
    const walk = (d: string, depth: number) => {
      for (const e of fs.readdirSync(d, { withFileTypes: true })) {
        if (!e.isDirectory()) continue;
        const sub = path.join(d, e.name);
        if (fs.readdirSync(sub).some((f) => f.endsWith('.mp4'))) dirs.push(sub);
        if (depth < 2) walk(sub, depth + 1);
      }
    };
    walk(exportsDir, 1);
    return dirs
      .map(folderInfo)
      .filter((b) => !videoId || b.videoIds.includes(videoId))
      .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }

  function openExport(body: Record<string, unknown>) {
    const name = String(body.name ?? '');
    const dir = name ? safeJoin(exportsDir, name) : exportsDir;
    if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new HttpError(404, 'export folder not found');
    (opts.openFolder ?? openInFileManager)(dir);
    return { opened: dir };
  }

  const publisher = opts.publisher ?? new Publisher();

  /** Successful uploads per clip (from publish_log.jsonl), oldest first. */
  function publishedByClip(dir: string): Map<string, Array<PublishRecord & { ts: string }>> {
    const out = new Map<string, Array<PublishRecord & { ts: string }>>();
    const f = path.join(dir, 'publish_log.jsonl');
    if (!fs.existsSync(f)) return out;
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!line.trim()) continue;
      const row = JSON.parse(line) as PublishRecord & { ts: string; clipId: string };
      if (!row.ok || !row.platform) continue; // failures and old dummy rows
      out.set(row.clipId, [...(out.get(row.clipId) ?? []), { platform: row.platform, ok: true, account: row.account, privacy: row.privacy, id: row.id, url: row.url, status: row.status, ts: row.ts }]);
    }
    return out;
  }

  /** The video's project (or null) as stored in projects.json. */
  const projectOf = (video: VideoEntry) => (video.project ? loadProjects(opts.projectsFile).find((p) => p.id === video.project) ?? null : null);

  /** Final per-platform texts for an upload: the dialog's title/description/tags through the project's rules. */
  async function uploadTexts(videoId: string, clipId: string, clipTitle: string, body: Record<string, unknown>) {
    const video = await findVideo(videoId);
    const project = projectOf(video);
    const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 200) : clipTitle;
    const description = typeof body.description === 'string' ? body.description.slice(0, 5000) : '';
    const tags = Array.isArray(body.tags) ? body.tags.map(String).slice(0, 30) : [];
    const n = await exportNumber(video, project?.name ?? video.project ?? null, clipId);
    return { n, ...applyUploadRules(projectSettings(project), { title, n, description, tags, project: project?.name ?? null, video: video.stem }) };
  }

  /**
   * The clip's number in its project's export folder, so uploads use the same variation. A clip not
   * exported yet gets the number an export would give it: after the exported ones, the project's
   * videos in list order, each video's approved clips best score first.
   */
  async function exportNumber(video: VideoEntry, projectName: string | null, clipId: string): Promise<number> {
    return (await exportNumbering(video, projectName))(clipId);
  }

  /** exportNumber for many clips of one video: reads the manifest and the project's clips once. */
  async function exportNumbering(video: VideoEntry, projectName: string | null): Promise<(clipId: string) => number> {
    const f = path.join(exportsDir, projectFolderName(projectName), 'approved', 'manifest.json');
    const rows = fs.existsSync(f) ? ((JSON.parse(fs.readFileSync(f, 'utf8')) as { clips?: Array<{ videoId?: string; clipId?: string; n?: number }> }).clips ?? []) : [];
    const exported = new Map(rows.map((r) => [`${r.videoId}/${r.clipId}`, r.n ?? 0]));
    const videos = video.project ? (await catalog()).filter((v) => v.project === video.project) : [video];
    const clipsOf = new Map(videos.filter((v) => fs.existsSync(path.join(dirOf(v.videoId), 'clips.json'))).map((v) => [v.videoId, readClipsDoc(dirOf(v.videoId)).clips]));
    const byScore = (a: { score: number }, b: { score: number }) => b.score - a.score;
    const pending = (v: VideoEntry) => (clipsOf.get(v.videoId) ?? []).filter((c) => !exported.has(`${v.videoId}/${c.id}`));
    const approvedQueue = videos.flatMap((v) => pending(v).filter((c) => c.status === 'approved').sort(byScore).map((c) => `${v.videoId}/${c.id}`));
    // Clips that aren't approved come after every approved one, so they never share a number with them.
    const others = videos.flatMap((v) => pending(v).filter((c) => c.status !== 'approved').sort(byScore).map((c) => `${v.videoId}/${c.id}`));
    return (clipId) => {
      const key = `${video.videoId}/${clipId}`;
      const done = exported.get(key);
      if (done) return done;
      const i = approvedQueue.indexOf(key);
      if (i >= 0) return rows.length + 1 + i;
      return rows.length + approvedQueue.length + 1 + Math.max(0, others.indexOf(key));
    };
  }

  /**
   * Upload an approved, up-to-date clip to the chosen platforms (in the background; the job shows
   * progress). Every attempt is logged to publish_log.jsonl. A platform the clip was already
   * uploaded to needs `again: true`.
   */
  async function publishClip(videoId: string, clipId: string, body: Record<string, unknown>) {
    const dir = dirOf(videoId);
    const view = (await getClips(videoId)).clips.find((c) => c.id === clipId);
    if (!view) throw new HttpError(404, `unknown clip ${clipId}`);
    if (view.status !== 'approved') throw new HttpError(409, 'approve the clip before uploading it');
    if (!view.media || view.stale) throw new HttpError(409, 'the render is missing or out of date: re-render the clip first');
    if ([...jobs.values()].some((j) => j.kind === 'publish' && j.clipId === clipId && j.videoId === videoId && active(j))) throw new HttpError(409, 'this clip is already uploading');

    if (!Array.isArray(body.targets) || !body.targets.length) throw new HttpError(400, 'targets must list at least one platform');
    const targets = body.targets.map((t) => {
      const r = t as Record<string, unknown>;
      if (!PLATFORMS.includes(r.platform as Platform)) throw new HttpError(400, `platform must be one of ${PLATFORMS.join(', ')}`);
      return { platform: r.platform as Platform, privacy: String(r.privacy ?? '') };
    });
    if (new Set(targets.map((t) => t.platform)).size !== targets.length) throw new HttpError(400, 'each platform at most once');
    const texts = await uploadTexts(videoId, clipId, view.title, body);

    const accounts = await publisher.accounts();
    const done = publishedByClip(dir).get(clipId) ?? [];
    for (const t of targets) {
      const a = accounts.find((x) => x.platform === t.platform)!;
      if (!a.connected) throw new HttpError(409, `${t.platform} is not connected`);
      if (!a.privacyOptions.includes(t.privacy)) throw new HttpError(400, `${t.platform} privacy must be one of ${a.privacyOptions.join(', ') || '(none available)'}`);
      const prev = done.find((d) => d.platform === t.platform);
      if (prev && body.again !== true) throw new HttpError(409, `already uploaded to ${t.platform}${prev.url ? ` (${prev.url})` : ''}; send again: true to upload another copy`);
    }

    const file = path.join(dir, 'clips', `${clipId}.mp4`);
    const job = newJob({ videoId, kind: 'publish', clipId, stage: 'publish', label: 'starting', fraction: 0, published: [] });
    startJob(
      job,
      async () => {
        for (const [i, t] of targets.entries()) {
          // The project's rules decide the final text; TikTok gets one caption (hashtags already in it).
          const text =
            t.platform === 'youtube'
              ? { title: texts.youtube.title, description: texts.youtube.description, tags: texts.youtube.tags }
              : { title: texts.tiktok.caption, description: '', tags: [] };
          const rec = await publisher.publish(t.platform, {
            file,
            ...text,
            privacy: t.privacy,
            onProgress: (f, label) => {
              job.fraction = (i + f) / targets.length;
              job.label = label;
            },
          });
          job.published!.push(rec);
          appendJsonl(path.join(dir, 'publish_log.jsonl'), { videoId, clipId, title: text.title, description: text.description || undefined, file, ...rec });
        }
        const failed = job.published!.filter((r) => !r.ok);
        if (failed.length) throw new Error(failed.map((r) => `${r.platform}: ${r.error}`).join(' · '));
      },
      false,
    );
    return job;
  }

  // ------------------------------------------------------------ animations studio (explainer reels)

  const reelsDir = opts.reelsDir ?? path.join(opts.profilesDir, 'reels');
  const brandsDir = opts.brandsDir ?? BRANDS_DIR;
  const reelWork = (id: string) => reelWorkDir(opts.workDir, id);
  /** TTS keys: re-read .env each time, so a key added there works without a restart (values never leave the server). */
  const ttsOpts = (): SpeakOpts => {
    if (!opts.tts?.env) loadEnv();
    return { ...opts.tts };
  };
  const ttsKeys = () => {
    const env = ttsOpts().env ?? process.env;
    return Object.fromEntries(TTS_ENGINES.map((e) => [e, { key: Boolean(env[TTS_KEY_ENV[e]]), keyName: TTS_KEY_ENV[e], defaultModel: TTS_DEFAULT_MODEL[e] }]));
  };
  const reelError = (err: unknown, status = 400) => new HttpError(/^no reel called/.test((err as Error).message) ? 404 : status, (err as Error).message);
  const readReel = (id: string) => {
    try {
      return readReelScript(reelsDir, id);
    } catch (err) {
      throw reelError(err);
    }
  };
  const reelJob = (id: string) => [...jobs.values()].find((j) => j.kind === 'reel' && j.reelId === id && active(j)) ?? null;
  const reelMediaUrl = (id: string, file: string) => {
    const f = path.join(reelWork(id), file);
    return fs.existsSync(f) ? `/reel-media/${id}/${file}?v=${Math.round(fs.statSync(f).mtimeMs)}` : null;
  };

  /** One reel for the editor: the script, its list row, the voice cache per line and the media. */
  function reelDetail(id: string) {
    const script = readReel(id);
    const summary = listReels(reelsDir, opts.workDir, exportsDir, opts.projectsFile).find((r) => r.id === id) ?? null;
    return {
      script,
      summary,
      voice: voiceStatus(script, reelWork(id)),
      media: { mp4: reelMediaUrl(id, 'reel.mp4'), poster: reelMediaUrl(id, 'poster.jpg'), voice: reelMediaUrl(id, 'tts.wav') },
      job: reelJob(id),
    };
  }

  /** Everything the panel's pickers need: brands (mascot poses + palette), music, TTS engines and keys, card types. */
  function reelSetup() {
    return {
      brands: listReelBrands(brandsDir),
      music: loadTracks().map((t) => ({ file: t.file, label: `${t.title} (${t.author}, ${t.license})` })),
      engines: ttsKeys(),
      cardTypes: CARD_TYPES,
      cardIcons: CARD_ICONS,
      /** Per card type: natural width and the slider's range (px in the 1080 frame). */
      cardWidths: Object.fromEntries(CARD_TYPES.map((t) => [t, { natural: CARD_WIDTH[t].natural, min: CARD_WIDTH[t].min, max: CARD_MAX_W }])),
      defaultStyle: ReelScriptSchema.shape.style.parse(undefined),
      projects: loadProjects(opts.projectsFile).map((p) => ({ id: p.id, name: p.name, titleVariants: projectSettings(p).titleVariants, exportName: projectSettings(p).exportName })),
    };
  }

  /**
   * A new reel, saved right away: from a clip (its hook as the opening line and/or its transcript
   * split into lines) or from scratch (a topic). The human edits it in the panel.
   */
  async function draftReel(body: Record<string, unknown>) {
    const brand = typeof body.brand === 'string' && /^[a-z0-9-]+$/.test(body.brand) ? body.brand : 'ingenio-empresario-anime';
    const poses = listReelBrands(brandsDir).find((b) => b.id === brand)?.poses ?? [];
    const music = typeof body.music === 'string' ? body.music : 'none';
    let input: Omit<DraftInput, 'id'>;
    if (body.from === 'clip') {
      const videoId = String(body.videoId ?? '');
      const clipId = String(body.clipId ?? '');
      if (!/^[0-9a-f]{12}$/.test(videoId) || !/^c\d+$/.test(clipId)) throw new HttpError(400, 'pick a clip first');
      const video = await findVideo(videoId);
      const ctx = contextFor(video);
      const clip = readClipsDoc(dirOf(videoId)).clips.find((c) => c.id === clipId) ?? findInSets(videoId, clipId)?.clip;
      if (!clip) throw new HttpError(404, `unknown clip ${clipId}`);
      const useHook = body.hook !== false;
      const useTranscript = body.transcript !== false;
      const t = useTranscript ? loadTranscript(dirOf(videoId)) : null;
      const said = t ? wordsInRange(allWords(t), clip.start, clip.end).map((w) => w.w).join(' ') : '';
      if (useTranscript && !t) throw new HttpError(409, 'this video has no transcript yet: process it first, or start from the hook only');
      input = { project: video.project ?? null, language: clipLanguage(ctx), title: clip.title, hook: useHook ? cardText(ctx, clip).banner : null, transcript: said, brand, music };
    } else {
      const topic = typeof body.topic === 'string' ? body.topic.trim().slice(0, 240) : '';
      const project = typeof body.project === 'string' && body.project ? body.project : null;
      if (project && !loadProjects(opts.projectsFile).some((p) => p.id === project)) throw new HttpError(400, `unknown project "${project}"`);
      const language = typeof body.language === 'string' && /^[a-z]{2}$/.test(body.language) ? body.language : 'es';
      input = { project, language, title: topic || null, topic: topic || null, brand, music };
    }
    const id = newReelId(reelsDir, input.title || input.topic || 'reel');
    try {
      saveReelScript(reelsDir, draftReelScript({ ...input, id }, poses), { create: true });
    } catch (err) {
      throw reelError(err);
    }
    return reelDetail(id);
  }

  function saveReel(id: string, body: Record<string, unknown>) {
    const raw = body.script as Record<string, unknown> | undefined;
    if (!raw || typeof raw !== 'object') throw new HttpError(400, 'send { script }');
    if (raw.id !== id) throw new HttpError(400, 'the script id must match the reel (rename is not supported)');
    if (reelJob(id)) throw new HttpError(409, `reel ${id} is busy: wait for its ${reelJob(id)!.stage} job`);
    try {
      saveReelScript(reelsDir, raw);
    } catch (err) {
      throw reelError(err);
    }
    return reelDetail(id);
  }

  /** Archive: the script moves to profiles/reels/archive/ (renders and exports stay); nothing is deleted. */
  function archiveReel(id: string) {
    readReel(id);
    if (reelJob(id)) throw new HttpError(409, `reel ${id} is busy`);
    const dir = path.join(reelsDir, 'archive');
    fs.mkdirSync(dir, { recursive: true });
    let dest = path.join(dir, `${id}.yaml`);
    for (let n = 2; fs.existsSync(dest); n++) dest = path.join(dir, `${id}-${n}.yaml`);
    fs.renameSync(path.join(reelsDir, `${id}.yaml`), dest);
    return { archived: id, file: path.relative(ROOT, dest) };
  }

  /** A still of any moment of the (possibly unsaved) script: free, no voice generated. */
  async function reelPreview(body: Record<string, unknown>) {
    let script: ReelScript;
    try {
      script = validateReelScript(body.script);
    } catch (err) {
      throw new HttpError(400, (err as Error).message);
    }
    const f = await previewFrame(script, reelWork(script.id), Number(body.t ?? 0), brandsDir);
    return { image: `data:image/jpeg;base64,${f.jpeg.toString('base64')}`, t: f.t, timeline: f.timeline, notes: f.notes, voice: voiceStatus(script, reelWork(script.id)) };
  }

  /** Generate the voice: only the lines not in the cache are sent to the engine (credits). */
  function startReelVoice(id: string) {
    const script = readReel(id);
    if (!script.tts) throw new HttpError(400, 'pick a voice first (engine and voice), then save');
    if (script.voice) throw new HttpError(400, 'this reel uses a recorded voice-over: nothing to generate');
    if (reelJob(id)) throw new HttpError(409, `reel ${id} already has a ${reelJob(id)!.stage} job running`);
    const tts = ttsOpts();
    const missing = voiceStatus(script, reelWork(id)).missing;
    if (missing && !(tts.env ?? process.env)[TTS_KEY_ENV[script.tts.engine]]) throw new HttpError(400, `${TTS_KEY_ENV[script.tts.engine]} is not set: add it to .env (the panel picks it up without a restart)`);
    const job = newJob({ videoId: null, kind: 'reel', reelId: id, stage: 'voice', label: missing ? `voice: ${missing} line${missing === 1 ? '' : 's'} to speak` : 'voice: all lines cached', fraction: 0 });
    startJob(
      job,
      async () => {
        const n = script.lines.length;
        const r = await speakScript(script, reelWork(id), { ...tts, onLine: (i) => (job.fraction = (i + 1) / n) });
        job.label = `voice ready: ${r.durationS.toFixed(1)} s, ${r.spoken} line${r.spoken === 1 ? '' : 's'} spoken, ${n - r.spoken} from the cache`;
        job.reel = { id, voice: reelMediaUrl(id, 'tts.wav') };
      },
      false,
    );
    return job;
  }

  /** Render (voice first if lines are missing) and export with the project's naming rule. Waits for the processing slot. */
  function startReelRender(id: string, body: Record<string, unknown>) {
    const script = readReel(id);
    if (reelJob(id)) throw new HttpError(409, `reel ${id} already has a ${reelJob(id)!.stage} job running`);
    const tts = ttsOpts();
    if (script.tts && !script.voice && voiceStatus(script, reelWork(id)).missing && !(tts.env ?? process.env)[TTS_KEY_ENV[script.tts.engine]]) {
      throw new HttpError(400, `${TTS_KEY_ENV[script.tts.engine]} is not set: add it to .env, or remove the voice to render with estimated timing`);
    }
    const doExport = body.export !== false;
    const job = newJob({ videoId: null, kind: 'reel', reelId: id, stage: 'render', label: `rendering ${id}`, fraction: 0 });
    startJob(
      job,
      async () => {
        const dir = reelWork(id);
        const r = await renderReel(script, { ffmpeg: opts.ffmpeg, ffprobe: opts.ffprobe, whisper: opts.whisper ?? null, tts }, dir, { onProgress: (f) => (job.fraction = f) });
        const info: ReelRenderInfo = { renderedAt: new Date().toISOString(), durationS: r.timeline.duration, timing: r.timeline.source, notes: r.notes };
        fs.writeFileSync(path.join(dir, 'render.json'), JSON.stringify(info, null, 1));
        const e = doExport ? exportReel({ render: r, script, exportsRoot: exportsDir, projectsFile: opts.projectsFile }) : null;
        job.label = e ? `exported "${e.row.name}.mp4"` : `rendered ${r.timeline.duration.toFixed(1)} s`;
        job.reel = {
          id,
          mp4: reelMediaUrl(id, 'reel.mp4'),
          notes: r.notes,
          ...(e ? { exported: { name: e.row.name, dir: path.relative(exportsDir, e.dir).split(path.sep).join('/'), url: `/exports/${[...path.relative(exportsDir, e.dir).split(path.sep), `${e.row.name}.mp4`].map(encodeURIComponent).join('/')}` } } : {}),
        };
      },
      true,
      true,
    );
    return job;
  }

  // ------------------------------------------------------------ health

  /** Startup capabilities (or a no-probe stand-in from the options); the check itself is file stats only, cached for 5 s. */
  const healthCaps: Capabilities = opts.capabilities ?? {
    node: process.version, platform: `${process.platform}-${process.arch}`,
    ffmpeg: { path: opts.ffmpeg, version: 'unknown' }, ffprobe: { path: opts.ffprobe, version: 'unknown' },
    gpu: null, nvenc: false, cudaHwaccel: false,
    whisper: opts.whisper ? { cli: opts.whisper.cli, model: opts.whisper.modelPath } : null, notes: [],
  };
  let healthCache: { at: number; value: Health } | null = null;
  const health = (): Health => {
    if (!healthCache || Date.now() - healthCache.at > 5000) healthCache = { at: Date.now(), value: checkHealth(healthCaps, opts.healthEnv ?? process.env, { stockDir }) };
    return healthCache.value;
  };

  // ------------------------------------------------------------ routing

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const p = url.pathname;
      const m = (re: RegExp) => re.exec(p);
      let r: RegExpExecArray | null;
      // Other websites open in the browser must not drive the write routes (downloads, motion
      // jobs, publishing...). The analytics upload route (Chrome extension) checks its own token + Origin.
      if (p !== '/api/analytics/upload' && !isSameOriginWrite(req, (server.address() as AddressInfo).port)) {
        throw new HttpError(403, 'cross-site request refused');
      }

      if (req.method === 'POST' && p === '/api/analytics/upload') return sendJson(res, 201, await analyticsUpload(req, url.searchParams));
      if (req.method === 'GET' && (p === '/' || p === '/index.html')) return sendFile(req, res, path.join(STATIC_DIR, 'index.html'));
      if (req.method === 'GET' && (r = m(/^\/static\/([\w.-]+)$/))) return sendFile(req, res, path.join(STATIC_DIR, r[1]!));
      if ((req.method === 'GET' || req.method === 'HEAD') && (r = m(/^\/media\/([0-9a-f]{12})\/(.+)$/))) {
        const file = safeJoin(dirOf(r[1]!), decodeURIComponent(r[2]!));
        if (!file) throw new HttpError(404, 'not found');
        const dl = url.searchParams.get('download');
        return sendFile(req, res, file, dl ? path.basename(dl) : undefined);
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && (r = m(/^\/exports\/(.+)$/))) {
        const rel = r[1]!.split('/').map(decodeURIComponent).join(path.sep);
        const file = safeJoin(exportsDir, rel);
        if (!file) throw new HttpError(404, 'not found');
        return sendFile(req, res, file, url.searchParams.get('download') ? path.basename(file) : undefined);
      }
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/export$/))) return sendJson(res, 200, await exportForVideo(r[1]!));
      if (req.method === 'GET' && p === '/api/health') return sendJson(res, 200, health());
      if (req.method === 'GET' && p === '/api/exports') return sendJson(res, 200, listExports(url.searchParams.get('videoId')));
      if (req.method === 'POST' && p === '/api/exports/open') return sendJson(res, 200, openExport(await readJsonBody(req)));
      if ((req.method === 'GET' || req.method === 'HEAD') && (r = m(/^\/source\/([0-9a-f]{12})$/))) {
        return sendFile(req, res, (await findVideo(r[1]!)).path);
      }

      if (req.method === 'GET' && p === '/api/videos') return sendJson(res, 200, await listVideos());
      if (req.method === 'GET' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips$/))) return sendJson(res, 200, await getClips(r[1]!, url.searchParams.get('set') || undefined));
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips$/))) return sendJson(res, 201, await createClip(r[1]!, await readJsonBody(req)));
      if (req.method === 'GET' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/search$/))) return sendJson(res, 200, await searchVideo(r[1]!, url.searchParams));
      if (req.method === 'GET' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/sets$/))) {
        const { presets, active } = presetsOf(await findVideo(r[1]!));
        return sendJson(res, 200, { active, sets: presets.map((p) => ({ id: p.id, name: p.name })) });
      }
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/process$/))) return sendJson(res, 202, await processVideo(r[1]!));
      if (req.method === 'GET' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/stock-terms$/))) return sendJson(res, 200, await stockTerms(r[1]!, r[2]!));
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/stock-search$/))) {
        return sendJson(res, 202, await startStockSearch(r[1]!, r[2]!, await readJsonBody(req)));
      }
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/image-search$/))) {
        return sendJson(res, 202, await startImageSearch(r[1]!, r[2]!, await readJsonBody(req)));
      }
      if (req.method === 'GET' && p === '/api/stock/pending') return sendJson(res, 200, pendingStock());
      if (req.method === 'GET' && p === '/api/stock/images') return sendJson(res, 200, stockImages((url.searchParams.get('words') ?? '').split(',').map((w) => w.trim()).filter(Boolean)));
      if (req.method === 'GET' && p === '/api/motions') return sendJson(res, 200, listMotions().map((x) => ({ ...x, poster: `/motion-media/${x.id}/poster.jpg`, loop: `/motion-media/${x.id}/loop.mp4` })));
      if (req.method === 'GET' && p === '/api/motions/jobs') return sendJson(res, 200, [...motionJobs.values()].map(motionJobView).reverse());
      if (req.method === 'POST' && p === '/api/motions') {
        // Text description -> Claude writes the animation -> rendered loop in motion/. Runs in the
        // background with no time limit; the UI polls /api/motions/jobs and can cancel it.
        const body = await readJsonBody(req);
        const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
        if (prompt.length < 5 || prompt.length > 2000) throw new HttpError(400, 'describe the animation (5-2000 characters)');
        const brain = defaultBrain();
        if (!brain) throw new HttpError(400, 'Motion graphics are written by Claude: install Claude Code and sign it in with your plan (or add ANTHROPIC_API_KEY to .env), then restart the server');
        if ([...motionJobs.values()].filter((j) => j.state === 'running').length >= MAX_MOTION_JOBS) throw new HttpError(409, `${MAX_MOTION_JOBS} animations are already being made; wait for one to finish`);
        const text = typeof body.text === 'string' && body.text.trim() ? body.text.trim().slice(0, 60) : undefined;
        const title = typeof body.title === 'string' && body.title.trim() ? body.title.trim().slice(0, 40) : undefined;
        if (body.seconds != null && (typeof body.seconds !== 'number' || body.seconds < MOTION_SECONDS.min || body.seconds > MOTION_SECONDS.max)) throw new HttpError(400, `seconds must be ${MOTION_SECONDS.min}-${MOTION_SECONDS.max}`);
        const seconds = typeof body.seconds === 'number' ? Math.round(body.seconds) : undefined;
        return sendJson(res, 202, motionJobView(startMotionJob(brain, prompt, { text, seconds }, title)));
      }
      if (req.method === 'POST' && (r = m(/^\/api\/motions\/jobs\/([\w]+)\/cancel$/))) {
        const job = motionJobs.get(r[1]!);
        if (!job) throw new HttpError(404, 'no such job');
        if (job.state === 'running') job.abort.abort();
        return sendJson(res, 200, motionJobView(job));
      }
      if (req.method === 'DELETE' && (r = m(/^\/api\/motions\/jobs\/([\w]+)$/))) {
        const job = motionJobs.get(r[1]!);
        if (job && job.state !== 'running') motionJobs.delete(job.id);
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'DELETE' && (r = m(/^\/api\/motions\/([a-z0-9-]+)$/))) {
        // Clips that used it fall back to their bottom image at the next render.
        if (!deleteMotion(r[1]!)) throw new HttpError(404, 'no such motion graphic');
        return sendJson(res, 200, { ok: true });
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && (r = m(/^\/motion-media\/([a-z0-9-]+)\/(loop\.mp4|poster\.jpg)$/))) {
        const p2 = motionPaths(r[1]!);
        const file = r[2] === 'loop.mp4' ? p2.loop : p2.poster;
        if (!fs.existsSync(file)) throw new HttpError(404, 'not found');
        return sendFile(req, res, file);
      }
      // Animations studio (explainer reels): scripts, quick stills, voice and render jobs (in /api/jobs, kind "reel").
      if (req.method === 'GET' && p === '/api/reels/setup') return sendJson(res, 200, reelSetup());
      if (req.method === 'GET' && p === '/api/reels/voices') {
        const engine = (url.searchParams.get('engine') ?? 'elevenlabs') as TtsEngine;
        if (!TTS_ENGINES.includes(engine)) throw new HttpError(400, `engine must be ${TTS_ENGINES.join(' or ')}`);
        // lang=es: only Spain-Spanish voices (account + voice library); no lang: every account voice.
        const lang = url.searchParams.get('lang');
        if (lang !== null && !/^[a-z]{2}$/.test(lang)) throw new HttpError(400, 'lang must be a 2-letter language code');
        try {
          return sendJson(res, 200, await listVoices(engine, { ...ttsOpts(), language: lang }));
        } catch (err) {
          throw new HttpError(400, (err as Error).message);
        }
      }
      // The narrated intro's voice per brand (brands/<brand>/mascot/voice.json); null removes it (back to the profile's).
      if ((req.method === 'GET' || req.method === 'PUT') && (r = m(/^\/api\/brands\/([a-z0-9-]+)\/voice$/))) {
        const brand = r[1]!;
        if (!fs.existsSync(path.join(brandsDir, brand, 'mascot'))) throw new HttpError(404, `brand "${brand}" has no mascot`);
        if (req.method === 'PUT') {
          const body = await readJsonBody(req);
          try {
            saveBrandVoice(brand, body.voice === undefined ? null : body.voice, brandsDir);
          } catch (err) {
            throw new HttpError(400, (err as Error).message);
          }
        }
        return sendJson(res, 200, { brand, voice: loadBrandVoice(brand, brandsDir), keys: ttsKeys() });
      }
      if (req.method === 'GET' && p === '/api/reels') {
        const project = url.searchParams.get('project');
        const all = listReels(reelsDir, opts.workDir, exportsDir, opts.projectsFile);
        return sendJson(res, 200, project ? all.filter((x) => (project === 'none' ? !x.project : x.project === project)) : all);
      }
      if (req.method === 'POST' && p === '/api/reels/draft') return sendJson(res, 201, await draftReel(await readJsonBody(req)));
      if (req.method === 'POST' && p === '/api/reels/preview') return sendJson(res, 200, await reelPreview(await readJsonBody(req, 512 * 1024)));
      if (req.method === 'GET' && (r = m(/^\/api\/reels\/([a-z0-9-]{1,60})$/))) return sendJson(res, 200, reelDetail(r[1]!));
      if (req.method === 'PUT' && (r = m(/^\/api\/reels\/([a-z0-9-]{1,60})$/))) return sendJson(res, 200, saveReel(r[1]!, await readJsonBody(req, 512 * 1024)));
      if (req.method === 'POST' && (r = m(/^\/api\/reels\/([a-z0-9-]{1,60})\/archive$/))) return sendJson(res, 200, archiveReel(r[1]!));
      if (req.method === 'POST' && (r = m(/^\/api\/reels\/([a-z0-9-]{1,60})\/voice$/))) return sendJson(res, 202, startReelVoice(r[1]!));
      if (req.method === 'POST' && (r = m(/^\/api\/reels\/([a-z0-9-]{1,60})\/render$/))) return sendJson(res, 202, startReelRender(r[1]!, await readJsonBody(req)));
      if ((req.method === 'GET' || req.method === 'HEAD') && (r = m(/^\/reel-media\/([a-z0-9-]{1,60})\/(reel\.mp4|poster\.jpg|tts\.wav)$/))) {
        const file = path.join(reelWork(r[1]!), r[2]!);
        if (!fs.existsSync(file)) throw new HttpError(404, 'not found');
        return sendFile(req, res, file);
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && (r = m(/^\/reel-media\/([a-z0-9-]{1,60})\/line\/(\d{1,2})\.wav$/))) {
        // One spoken line from the voice cache, to listen to it before rendering.
        const file = cachedLineWav(readReel(r[1]!), reelWork(r[1]!), Number(r[2]));
        if (!file) throw new HttpError(404, 'this line has no voice yet');
        return sendFile(req, res, file);
      }
      if (req.method === 'GET' && p === '/api/hook-examples') return sendJson(res, 200, hookExamples(url.searchParams.get('project')));
      if (req.method === 'GET' && p === '/api/banner-preview') return sendJson(res, 200, bannerParts((url.searchParams.get('text') ?? '').slice(0, 200)));
      if (req.method === 'POST' && p === '/api/stock/review') {
        const body = await readJsonBody(req);
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
        if (!ids.length || (body.verdict !== 'approve' && body.verdict !== 'reject')) throw new HttpError(400, 'send ids and verdict "approve" or "reject"');
        const done = reviewStock(ids, body.verdict, stockDir);
        return sendJson(res, 200, { [body.verdict === 'approve' ? 'approved' : 'rejected']: done.map((c) => c.id) });
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && (r = m(/^\/stock-media\/(.+)$/))) {
        const file = safeJoin(stockDir, decodeURIComponent(r[1]!));
        if (!file || !/\.(mp4|jpg)$/.test(file) || !fs.existsSync(file)) throw new HttpError(404, 'not found');
        return sendFile(req, res, file);
      }
      if (req.method === 'GET' && p === '/api/jobs') {
        // Newest first; the UI uses this to resume progress after a page refresh.
        return sendJson(res, 200, [...jobs.values()].reverse());
      }
      if (req.method === 'GET' && p === '/api/jobs/download') {
        return sendJson(res, 200, [...jobs.values()].filter((j) => j.kind === 'download').pop() ?? null);
      }
      if (req.method === 'GET' && (r = m(/^\/api\/jobs\/([0-9a-f]{12})$/))) return sendJson(res, 200, latestJobFor(r[1]!));
      if (req.method === 'GET' && p === '/api/projects') return sendJson(res, 200, await listProjectsWithCounts());
      if (req.method === 'POST' && p === '/api/projects') {
        const body = await readJsonBody(req);
        try {
          return sendJson(res, 201, createProject(String(body.name ?? ''), opts.projectsFile));
        } catch (err) {
          throw new HttpError(400, (err as Error).message);
        }
      }
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/project$/))) return sendJson(res, 200, await setProject(r[1]!, await readJsonBody(req)));
      if (req.method === 'GET' && p === '/api/profiles') return sendJson(res, 200, listProfiles(opts.profilesDir));
      if (req.method === 'POST' && p === '/api/download') return sendJson(res, 202, await startDownload(await readJsonBody(req)));
      if (req.method === 'GET' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/faces$/))) {
        // Faces visible at a source time, for the person picker (normalised boxes).
        const video = await findVideo(r[1]!);
        const t = Number(url.searchParams.get('t'));
        if (!Number.isFinite(t) || t < 0 || t > video.durationS) throw new HttpError(400, 't must be a time inside the video');
        const ctx = contextFor(video);
        if (!fs.existsSync(ctx.proxyPath)) throw new HttpError(409, 'video has not been ingested yet');
        const frames = await extractDetFrames(opts.ffmpeg, ctx.proxyPath, t, 0.2, 5);
        if (!frames.length) return sendJson(res, 200, { t, faces: [] });
        const faces = await detectFaces(frames[0]!, 0.6);
        return sendJson(res, 200, {
          t,
          faces: faces.map((f) => ({ x1: f.x1, y1: f.y1, x2: f.x2, y2: f.y2, cx: (f.x1 + f.x2) / 2, score: Math.round(f.score * 100) / 100 })),
        });
      }
      if (req.method === 'GET' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/timeline$/))) {
        // Per-second fused score for a window (the range editor's detail strip).
        const fusedFile = path.join(dirOf(r[1]!), 'fused.f32');
        if (!fs.existsSync(fusedFile)) return sendJson(res, 200, { from: 0, values: [] });
        const all = readFloat32(fusedFile);
        const from = Math.max(0, Math.floor(Number(url.searchParams.get('from') ?? 0)));
        const to = Math.min(all.length, Math.ceil(Number(url.searchParams.get('to') ?? all.length)));
        if (!Number.isFinite(from) || !Number.isFinite(to) || to - from > 3600) throw new HttpError(400, 'from/to must span at most 3600 s');
        return sendJson(res, 200, { from, values: Array.from(all.subarray(from, Math.max(from, to)), (v) => Math.round(v * 1000) / 1000) });
      }
      if (req.method === 'PATCH' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)$/))) {
        return sendJson(res, 200, await patchClip(r[1]!, r[2]!, await readJsonBody(req)));
      }
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/virality$/))) return sendJson(res, 202, await startVirality(r[1]!, r[2]!, await readJsonBody(req)));
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/optimize$/))) return sendJson(res, 202, await startOptimize(r[1]!, r[2]!, await readJsonBody(req)));
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/optimize\/stop$/))) {
        const stopper = optimizeStops.get(`${r[1]}/${r[2]}`);
        if (!stopper) throw new HttpError(404, 'this clip is not being optimized');
        stopper.abort();
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === 'GET' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/optimize$/))) {
        const rec = readOptimize(dirOf(r[1]!), r[2]!);
        if (!rec) throw new HttpError(404, 'not optimized yet');
        return sendJson(res, 200, rec);
      }
      if (req.method === 'GET' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/virality$/))) {
        const rec = readVirality(dirOf(r[1]!), r[2]!);
        if (!rec) throw new HttpError(404, 'not scored yet');
        return sendJson(res, 200, rec);
      }
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/render$/))) return sendJson(res, 202, await renderOneClip(r[1]!, r[2]!));
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/overlay-preview$/))) return sendJson(res, 200, await overlayPreview(r[1]!, r[2]!, await readJsonBody(req)));
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/intro-preview$/))) return sendJson(res, 200, await introPreview(r[1]!, r[2]!, await readJsonBody(req)));
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/intro-anim-preview$/))) return sendJson(res, 200, await introAnimPreview(r[1]!, r[2]!, await readJsonBody(req)));
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/publish$/))) {
        return sendJson(res, 202, await publishClip(r[1]!, r[2]!, await readJsonBody(req)));
      }
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/publish\/preview$/))) {
        const clip = readClipsDoc(dirOf(r[1]!)).clips.find((c) => c.id === r![2]);
        if (!clip) throw new HttpError(404, `unknown clip ${r[2]}`);
        return sendJson(res, 200, await uploadTexts(r[1]!, clip.id, clip.title, await readJsonBody(req)));
      }
      if (req.method === 'GET' && (r = m(/^\/api\/projects\/([a-z0-9-]+)\/settings$/))) {
        const project = loadProjects(opts.projectsFile).find((x) => x.id === r![1]);
        if (!project) throw new HttpError(404, `unknown project ${r[1]}`);
        return sendJson(res, 200, { project: { id: project.id, name: project.name }, settings: projectSettings(project), defaults: DEFAULT_PROJECT_SETTINGS, musicLevelRangeDb: MUSIC_LEVEL_RANGE_DB, topics: Object.fromEntries(Object.entries(BUILTIN_TOPICS).map(([k, t]) => [k, { label: t.label, hint: t.hint, keywords: t.keywords.length }])) });
      }
      if (req.method === 'PUT' && (r = m(/^\/api\/projects\/([a-z0-9-]+)\/settings$/))) {
        try {
          return sendJson(res, 200, { settings: updateProjectSettings(r[1]!, await readJsonBody(req), opts.projectsFile) });
        } catch (err) {
          throw new HttpError(/unknown project/.test((err as Error).message) ? 404 : 400, (err as Error).message);
        }
      }
      if (req.method === 'POST' && (r = m(/^\/api\/projects\/([a-z0-9-]+)\/move-videos$/))) return sendJson(res, 200, await moveAllVideos(r[1]!, await readJsonBody(req)));
      if (req.method === 'DELETE' && (r = m(/^\/api\/projects\/([a-z0-9-]+)$/))) return sendJson(res, 200, await removeProject(r[1]!, await readJsonBody(req)));
      if (req.method === 'GET' && p === '/api/publish/accounts') return sendJson(res, 200, await publisher.accounts());
      if (req.method === 'POST' && (r = m(/^\/api\/publish\/(youtube|tiktok)\/connect$/))) {
        try {
          // The UI opens this URL; the user signs in on the platform's own page.
          return sendJson(res, 200, { authUrl: (await publisher.connect(r[1] as Platform)).authUrl });
        } catch (err) {
          throw new HttpError(400, (err as Error).message);
        }
      }
      if (req.method === 'POST' && (r = m(/^\/api\/publish\/(youtube|tiktok)\/disconnect$/))) {
        publisher.disconnect(r[1] as Platform);
        return sendJson(res, 200, { disconnected: r[1] });
      }

      throw new HttpError(404, `no route for ${req.method} ${p}`);
    } catch (err) {
      const status = err instanceof HttpError ? err.status : 500;
      if (status === 500) console.error(err);
      if (!res.headersSent) sendJson(res, status, { error: (err as Error).message });
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host ?? '127.0.0.1', () => resolve());
  });
  const port = (server.address() as { port: number }).port;
  return {
    server,
    port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections(); // don't wait on keep-alive / half-read media responses
      }),
  };
}
