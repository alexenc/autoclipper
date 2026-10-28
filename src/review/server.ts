import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Clip, ClipStatus } from '../boundaries.js';
import { scanVideos, type VideoEntry } from '../catalog.js';
import { listProfiles, resolveConfig } from '../config.js';
import { downloadYoutube, normalizeYoutubeUrl } from '../download.js';
import { exportApproved, projectFolderName, titleFileName } from '../export.js';
import { ROOT } from '../paths.js';
import { createProject, DEFAULT_PROJECT_SETTINGS, deleteProject, loadProjects, MUSIC_LEVEL_RANGE_DB, projectSettings, updateProjectSettings, updateSidecar } from '../projects.js';
import { HttpError, readJsonBody, safeJoin, sendFile, sendJson } from '../http-util.js';
import { RunLogger } from '../log.js';
import { videoWorkDir } from '../paths.js';
import {
  acquireLock,
  buildContext,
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
import { allWords, loadTranscript, wordsInRange } from '../transcript.js';
import { PLATFORMS, Publisher, type Platform, type PublishRecord } from '../publish/index.js';
import { applyUploadRules, exportBaseName } from '../publish/rules.js';
import { BUILTIN_TOPICS } from '../interests.js';
import { readFloat32 } from '../signals.js';
import { STAGES } from '../status.js';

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
  /** Stock library folder (tests use a temp one). */
  stockDir?: string;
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
  kind: 'process' | 'render' | 'download' | 'publish' | 'stock';
  /** Publish: one outcome per platform. */
  published?: PublishRecord[];
  /** Download: the link and target project, for display. */
  url?: string;
  project?: string | null;
  /** Download result: the new video once it is in the catalog. */
  result?: { videoId: string; filename: string } | SearchResult[];
  clipId?: string;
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
const REFRAME_CHOICES = ['blur_pad', 'face_track', 'ball_track'];

/** Shortest clip the review UI may set; there is no maximum beyond the video itself. */
const MIN_CLIP_S = 5;
/** Downloads are network-bound; a few in parallel is fine. */
const MAX_DOWNLOADS = 3;
/** Finished jobs kept for the UI (newest first). */
const KEEP_JOBS = 50;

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

  const contextFor = (video: VideoEntry): PipelineContext => {
    const cfg = resolveConfig({ profilesDir: opts.profilesDir, sidecarPath: video.sidecarPath });
    const dir = dirOf(video.videoId);
    return buildContext(video, cfg, dir, opts.ffmpeg, new RunLogger(path.join(dir, 'run.log')), opts.projectsFile);
  };

  const active = (j: Job) => j.state === 'running' || j.state === 'queued';
  const latestJobFor = (videoId: string) => [...jobs.values()].filter((j) => j.videoId === videoId).pop() ?? null;

  const busyReason = (videoId: string): string | null => {
    const j = [...jobs.values()].find((x) => x.videoId === videoId && active(x));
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
    const downloadName = (c: { id: string; title: string }) =>
      `${titleFileName(exportBaseName(rules, { n: numberOf(c.id), title: c.title, project: projectName, video: video.stem }), 120)}.mp4`;
    const clips = list.map((c) => {
      const mix = clipMusic(ctx, c, tracks);
      const music = mix ? path.basename(mix.file) : null;
      const metaFile = path.join(dir, 'clips', `${c.id}.meta.json`);
      const meta = fs.existsSync(metaFile)
        ? (JSON.parse(fs.readFileSync(metaFile, 'utf8')) as { music: string | null; musicGainDb?: number | null; brollEnabled?: boolean; brollDensity?: number; brollHook?: boolean; broll?: Array<{ topic: string; word: string; concept?: string }> })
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
            plan: { strategy: string; kind: string; path?: { sourceWidth: number; keyframes: Array<[number, number]> } };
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
      const wantCaptions = c.captions ?? ctx.profile.captions.enabled;
      const hasAss = fs.existsSync(path.join(dir, 'captions', `${c.id}.ass`));
      const strategy = c.reframe ?? ctx.profile.reframe.strategy;
      // "Stale": what's on disk no longer matches the clip's current settings.
      const stale =
        !hasMp4 ||
        !planned ||
        planned.clip.start !== c.start ||
        planned.clip.end !== c.end ||
        (REFRAMERS[strategy] ? planned.plan.strategy !== strategy : planned.plan.strategy !== 'blur_pad') ||
        wantCaptions !== hasAss ||
        musicStale ||
        framingStale ||
        brollStale;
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
        },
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
      defaults: { reframe: ctx.profile.reframe.strategy, captions: ctx.profile.captions.enabled, music: ctx.profile.music.enabled ? ctx.profile.music.track : 'none' },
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

  async function patchClip(videoId: string, clipId: string, body: Record<string, unknown>) {
    const video = await findVideo(videoId);
    const dir = dirOf(videoId);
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
    for (const k of ['start', 'end', 'title', 'status', 'reframe', 'captions', 'music', 'framing', 'broll', 'brollDensity', 'brollHook', 'musicLevel'] as const) {
      if (JSON.stringify(before[k] ?? null) !== JSON.stringify(clip[k] ?? null)) changes[k] = [before[k] ?? null, clip[k] ?? null];
    }
    if (!Object.keys(changes).length && !adopted) return clip;

    writeClipsDoc(dir, doc);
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
    const j = [...jobs.values()].find((x) => x.videoId === videoId && active(x) && x.kind !== 'render' && x.kind !== 'publish');
    if (j) return `${j.kind} job ${j.state}`;
    const lock = readLock(dirOf(videoId));
    return lock && !lock.kind.startsWith('render') ? `${lock.kind} (pid ${lock.pid})` : null;
  };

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
  async function renderOneClip(videoId: string, clipId: string, queue = false) {
    const video = await findVideo(videoId);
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

  // ------------------------------------------------------------ routing

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', 'http://localhost');
      const p = url.pathname;
      const m = (re: RegExp) => re.exec(p);
      let r: RegExpExecArray | null;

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
      if (req.method === 'GET' && p === '/api/exports') return sendJson(res, 200, listExports(url.searchParams.get('videoId')));
      if (req.method === 'POST' && p === '/api/exports/open') return sendJson(res, 200, openExport(await readJsonBody(req)));
      if ((req.method === 'GET' || req.method === 'HEAD') && (r = m(/^\/source\/([0-9a-f]{12})$/))) {
        return sendFile(req, res, (await findVideo(r[1]!)).path);
      }

      if (req.method === 'GET' && p === '/api/videos') return sendJson(res, 200, await listVideos());
      if (req.method === 'GET' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips$/))) return sendJson(res, 200, await getClips(r[1]!, url.searchParams.get('set') || undefined));
      if (req.method === 'GET' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/sets$/))) {
        const { presets, active } = presetsOf(await findVideo(r[1]!));
        return sendJson(res, 200, { active, sets: presets.map((p) => ({ id: p.id, name: p.name })) });
      }
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/process$/))) return sendJson(res, 202, await processVideo(r[1]!));
      if (req.method === 'GET' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/stock-terms$/))) return sendJson(res, 200, await stockTerms(r[1]!, r[2]!));
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/stock-search$/))) {
        return sendJson(res, 202, await startStockSearch(r[1]!, r[2]!, await readJsonBody(req)));
      }
      if (req.method === 'GET' && p === '/api/stock/pending') return sendJson(res, 200, pendingStock());
      if (req.method === 'POST' && p === '/api/stock/review') {
        const body = await readJsonBody(req);
        const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
        if (!ids.length || (body.verdict !== 'approve' && body.verdict !== 'reject')) throw new HttpError(400, 'send ids and verdict "approve" or "reject"');
        const done = reviewStock(ids, body.verdict, stockDir);
        return sendJson(res, 200, { [body.verdict === 'approve' ? 'approved' : 'rejected']: done.map((c) => c.id) });
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && (r = m(/^\/stock-media\/(.+)$/))) {
        const file = safeJoin(stockDir, decodeURIComponent(r[1]!));
        if (!file || !file.endsWith('.mp4') || !fs.existsSync(file)) throw new HttpError(404, 'not found');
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
      if (req.method === 'POST' && (r = m(/^\/api\/videos\/([0-9a-f]{12})\/clips\/(c\d+)\/render$/))) return sendJson(res, 202, await renderOneClip(r[1]!, r[2]!));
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
