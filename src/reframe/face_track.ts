import { detectFaces, extractDetFrames, extractGrayFrames, faceCenterX, frameDiff, handActivity, lipActivity, type Face } from '../faces.js';
import { loadSignal } from '../signals.js';
import { findBinary } from '../tools.js';
import { allWords, loadTranscript, splitUnits } from '../transcript.js';
import type { VideoContext } from '../detectors/base.js';
import { OUT_H, OUT_W, type ClipRange, type CropPath, type Reframer } from './base.js';

const FPS_OUT = 30;
const even = (v: number) => Math.max(2, Math.round(v / 2) * 2);

export interface FaceTrackConfig {
  /** Analysis frame rate on the clip (lips move at ~4-8 Hz, so >= 8 is useful). */
  fps: number;
  /** UltraFace score threshold. */
  threshold: number;
  /** A different speaker must hold the floor this long before the framing follows them. */
  min_turn_s: number;
  /** "cut" = instant switch (default); "pan" = linear move over transition_s with a blur ramp. */
  switch: 'cut' | 'pan';
  transition_s: number;
  /** Peak gaussian blur sigma during a pan. */
  blur_max: number;
  /** Lip activity = mouth motion - head_ratio x head motion. */
  head_ratio: number;
  /** Weight of hand/gesture motion next to lip motion when picking the speaker (0 = lips only). Framing always centres on the face. */
  hand_weight: number;
  /** Height of the gray frames used for lip motion (capped at the source height). */
  motion_height: number;
}

export const DEFAULT_FACE_TRACK: FaceTrackConfig = {
  fps: 10,
  threshold: 0.7,
  min_turn_s: 2.5,
  switch: 'cut',
  transition_s: 0.7,
  blur_max: 6,
  head_ratio: 0.8,
  hand_weight: 0.35,
  motion_height: 360,
};

export function faceTrackConfig(raw: unknown): FaceTrackConfig {
  const m = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<Record<keyof FaceTrackConfig, unknown>>;
  const n = (k: Exclude<keyof FaceTrackConfig, 'switch'>, lo: number, hi: number) => {
    const v = m[k];
    return typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : DEFAULT_FACE_TRACK[k];
  };
  return {
    fps: n('fps', 2, 15),
    threshold: n('threshold', 0.3, 0.99),
    min_turn_s: n('min_turn_s', 0, 15),
    switch: m.switch === 'pan' ? 'pan' : 'cut',
    transition_s: n('transition_s', 0, 3),
    blur_max: n('blur_max', 0, 20),
    head_ratio: n('head_ratio', 0, 2),
    hand_weight: n('hand_weight', 0, 2),
    motion_height: n('motion_height', 120, 1080),
  };
}

/**
 * Camera cuts from whole-frame differences: a frame is a cut when its change is a local peak and
 * stands far above the clip's typical change (ratio x median), with an absolute floor. Adapts to
 * each clip, so a cut between two similar-looking shots isn't missed by a fixed threshold.
 */
export function detectCuts(diffs: number[], minDiff = 12, ratio = 8): number[] {
  const sorted = [...diffs].sort((a, b) => a - b);
  const median = sorted.length ? sorted[sorted.length >> 1]! : 0;
  const limit = Math.max(minDiff, ratio * median);
  const out: number[] = [];
  diffs.forEach((d, i) => {
    if (d < limit) return;
    for (let k = Math.max(0, i - 2); k <= Math.min(diffs.length - 1, i + 2); k++) if (diffs[k]! > d) return;
    out.push(i + 1); // diffs[i] compares frame i and i+1: the new shot starts at i+1
  });
  return out;
}

/**
 * Drop detections that sit entirely below the chin of a clearly bigger face: in a seated
 * conversation those are hands or objects, not people.
 */
export function dropBelowFaces(faces: Face[]): Face[] {
  return faces.filter((f) => !faces.some((big) => big !== f && big.x2 - big.x1 >= 1.3 * (f.x2 - f.x1) && f.y1 > big.y2));
}

/** One analysed frame: faces with track ids, lip activity and hand (gesture) activity. */
export interface FrameFaces {
  t: number;
  faces: Array<{ face: Face; track: number; lip: number; hand?: number }>;
  shotStart: boolean;
}

/** Link detections into tracks: nearest centre within 0.15 of the width, reset at shot changes. */
export function linkTracks(
  detections: Face[][],
  fps: number,
  shotStarts: Set<number>,
  lipOf: (i: number, f: Face, linked: boolean) => number,
  handOf?: (i: number, f: Face, others: Face[], linked: boolean) => number,
): FrameFaces[] {
  let nextTrack = 0;
  let prev: Array<{ face: Face; track: number }> = [];
  return detections.map((faces, i) => {
    const shotStart = i === 0 || shotStarts.has(i);
    if (shotStart) prev = [];
    const used = new Set<number>();
    const out = faces.map((face) => {
      let best: { face: Face; track: number } | null = null;
      let bestD = 0.15;
      for (const p of prev) {
        const d = Math.abs(faceCenterX(p.face) - faceCenterX(face));
        if (d < bestD && !used.has(p.track)) {
          best = p;
          bestD = d;
        }
      }
      const track = best ? best.track : nextTrack++;
      used.add(track);
      const linked = Boolean(best) && !shotStart;
      return { face, track, lip: lipOf(i, face, linked), hand: handOf ? handOf(i, face, faces.filter((o) => o !== face), linked) : 0 };
    });
    prev = out.map(({ face, track }) => ({ face, track }));
    return { t: i / fps, faces: out, shotStart };
  });
}

/** A stretch of the clip framed on one person. */
export interface Turn {
  start: number;
  end: number;
  track: number | null;
  /** Median crop centre (normalised 0..1) of that person during the turn. */
  cx: number | null;
  /** Starts at a camera cut (the framing must change there anyway). */
  shotStart: boolean;
}

/**
 * Who to frame, decided per segment (sentence/pause units from the transcript, split at camera
 * cuts) instead of per frame: the face with the highest mean lip activity in the segment speaks.
 * Consecutive segments with the same speaker merge into turns; a turn by someone else shorter than
 * min_turn_s is absorbed into the current speaker (short replies don't move the camera), unless a
 * camera cut forces a new framing.
 */
export function speakerTurns(frames: FrameFaces[], boundaries: number[], clipLen: number, cfg: FaceTrackConfig): Turn[] {
  const cuts = frames.filter((f) => f.shotStart).map((f) => f.t);
  const edges = [...new Set([0, ...boundaries.filter((b) => b > 0 && b < clipLen), ...cuts, clipLen].map((t) => Math.round(t * 100) / 100))].sort((a, b) => a - b);

  // 1. Speaker per segment.
  const segs: Turn[] = [];
  for (let k = 0; k < edges.length - 1; k++) {
    const [a, b] = [edges[k]!, edges[k + 1]!];
    if (b - a < 1e-6) continue;
    const inSeg = frames.filter((f) => f.t >= a && f.t < b);
    // Activity = lips + hand_weight x gestures (who is talking). The position is the face centre
    // only: hands help pick the person but never pull the crop toward them.
    const stats = new Map<number, { lip: number; n: number; xs: number[] }>();
    for (const fr of inSeg) {
      for (const f of fr.faces) {
        const s = stats.get(f.track) ?? { lip: 0, n: 0, xs: [] };
        s.lip += f.lip + cfg.hand_weight * (f.hand ?? 0);
        s.n++;
        s.xs.push(faceCenterX(f.face));
        stats.set(f.track, s);
      }
    }
    let best: { track: number; score: number; xs: number[] } | null = null;
    for (const [track, s] of stats) {
      if (s.n < Math.max(1, inSeg.length * 0.4)) continue; // must be on screen most of the segment
      const score = s.lip / s.n;
      if (!best || score > best.score) best = { track, score, xs: s.xs };
    }
    segs.push({ start: a, end: b, track: best?.track ?? null, cx: best ? median(best.xs) : null, shotStart: cuts.some((c) => Math.abs(c - a) < 1e-6) || a === 0 });
  }

  // 2. Merge same-speaker neighbours; segments with nobody detected join the previous turn.
  const turns: Turn[] = [];
  for (const s of segs) {
    const last = turns[turns.length - 1];
    if (last && !s.shotStart && (s.track === null || s.track === last.track)) {
      last.end = s.end;
      continue;
    }
    turns.push({ ...s });
  }

  // 3. Absorb short turns by someone else (same shot) into the current speaker.
  const out: Turn[] = [];
  for (const t of turns) {
    const last = out[out.length - 1];
    const short = t.end - t.start < cfg.min_turn_s;
    if (last && !t.shotStart && short && last.track !== null) {
      last.end = t.end;
      continue;
    }
    if (last && !t.shotStart && t.track === last.track) {
      last.end = t.end;
      continue;
    }
    out.push({ ...t });
  }
  // Turns with nobody detected keep the previous framing.
  for (let i = 0; i < out.length; i++) if (out[i]!.cx === null) out[i]!.cx = i > 0 ? out[i - 1]!.cx : 0.5;
  return out;
}

/**
 * Replace the automatic turns inside each human override (clip-relative seconds). Within an
 * override the framing is split at camera cuts; in `face` mode each piece frames the face nearest
 * to the picked position (people move a bit between shots), in `fixed` mode the exact position.
 * Later overrides win where they overlap.
 */
export function applyOverrides(
  turns: Turn[],
  overrides: Array<{ from: number; to: number; cx: number; mode: 'face' | 'fixed' }>,
  frames: FrameFaces[],
  clipLen: number,
): Turn[] {
  let out = turns.map((t) => ({ ...t }));
  const cuts = frames.filter((f) => f.shotStart && f.t > 0).map((f) => f.t);
  for (const o of overrides) {
    const a = Math.max(0, Math.min(clipLen, o.from));
    const b = Math.max(0, Math.min(clipLen, o.to));
    if (b - a < 0.05) continue;
    const edges = [a, ...cuts.filter((c) => c > a && c < b), b];
    const pieces: Turn[] = [];
    for (let k = 0; k < edges.length - 1; k++) {
      const [ps, pe] = [edges[k]!, edges[k + 1]!];
      let cx = o.cx;
      if (o.mode === 'face') {
        const xs: number[] = [];
        for (const fr of frames) {
          if (fr.t < ps || fr.t >= pe || !fr.faces.length) continue;
          const nearest = fr.faces.reduce((p, q) => (Math.abs(faceCenterX(q.face) - o.cx) < Math.abs(faceCenterX(p.face) - o.cx) ? q : p));
          if (Math.abs(faceCenterX(nearest.face) - o.cx) <= 0.3) xs.push(faceCenterX(nearest.face));
        }
        if (xs.length) cx = median(xs);
      }
      pieces.push({ start: ps, end: pe, track: null, cx, shotStart: k > 0 || frames.some((f) => f.shotStart && Math.abs(f.t - ps) < 1e-6) });
    }
    // Cut the existing turns around [a, b] and insert the override pieces.
    const before = out.filter((t) => t.start < a).map((t) => ({ ...t, end: Math.min(t.end, a) }));
    const after = out.filter((t) => t.end > b).map((t) => (t.start < b ? { ...t, start: b, shotStart: false } : t));
    out = [...before, ...pieces, ...after];
  }
  return out;
}

export interface Transition {
  start: number;
  end: number;
}

/** Crop keyframes (source px) from turns: hold each turn; switch instantly (or pan in "pan" mode). */
export function buildCropPath(turns: Turn[], srcW: number, srcH: number, clipLen: number, cfg: FaceTrackConfig, aspect = OUT_W / OUT_H): { path: CropPath; transitions: Transition[] } {
  // aspect = output width / height: 9:16 full frame by default, 1080:960 for the split layout's top half.
  const cw = Math.min(even(srcH * aspect), even(srcW));
  const ch = cw >= srcW ? even(srcW / aspect) : even(srcH);
  const clampX = (cx: number) => Math.round(Math.min(srcW - cw / 2, Math.max(cw / 2, cx)));

  const keyframes: Array<[number, number]> = [];
  const transitions: Transition[] = [];
  for (const turn of turns) {
    const x = clampX((turn.cx ?? 0.5) * srcW);
    if (!keyframes.length) {
      keyframes.push([0, x]);
      continue;
    }
    const prevX = keyframes[keyframes.length - 1]![1];
    if (Math.abs(x - prevX) < srcW * 0.03) continue; // same framing
    const t = Math.round(turn.start * 100) / 100;
    if (cfg.switch === 'pan' && !turn.shotStart && cfg.transition_s > 0) {
      const end = Math.round(Math.min(clipLen, t + cfg.transition_s) * 100) / 100;
      keyframes.push([t, prevX], [end, x]);
      transitions.push({ start: t, end });
    } else {
      keyframes.push([Math.max(0, Math.round((t - 0.01) * 100) / 100), prevX], [t, x]); // instant cut
    }
  }
  return { path: { sourceWidth: srcW, sourceHeight: srcH, cropWidth: cw, cropHeight: ch, keyframes }, transitions };
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? s[s.length >> 1]! : 0.5;
}

/** Piecewise-linear ffmpeg expression in `t` through [t, value] keyframes (held after the last). */
export function linearExpr(keyframes: Array<[number, number]>): string {
  if (!keyframes.length) return '0';
  let expr = `${keyframes[keyframes.length - 1]![1]}`;
  for (let i = keyframes.length - 2; i >= 0; i--) {
    const [t0, v0] = keyframes[i]!;
    const [t1, v1] = keyframes[i + 1]!;
    const seg = t1 > t0 && v1 !== v0 ? `${v0}+(${v1 - v0})*(t-${t0})/${(t1 - t0).toFixed(3)}` : `${v0}`;
    expr = `if(lt(t,${t1}),${seg},${expr})`;
  }
  return expr;
}

/**
 * Crop plan -> filtergraph: full-height 9:16 crop following the keyframes, scaled to 1080x1920,
 * with a blur ramp during pans (two gblur stages switched on by time windows).
 */
export function cropGraph(path: CropPath, transitions: Transition[], blurMax: number): string {
  const left = linearExpr(path.keyframes.map(([t, cx]) => [t, Math.round(cx - path.cropWidth / 2)]));
  const top = Math.round((path.sourceHeight - path.cropHeight) / 2);
  let blurs = '';
  if (blurMax > 0 && transitions.length) {
    const edge = transitions.map(({ start: a, end: b }) => {
      const q = (b - a) / 4;
      return `between(t,${a.toFixed(2)},${(a + q).toFixed(2)})+between(t,${(b - q).toFixed(2)},${b.toFixed(2)})`;
    });
    const mid = transitions.map(({ start: a, end: b }) => {
      const q = (b - a) / 4;
      return `between(t,${(a + q).toFixed(2)},${(b - q).toFixed(2)})`;
    });
    blurs = `,gblur=sigma=${(blurMax * 0.4).toFixed(1)}:enable='${edge.join('+')}',gblur=sigma=${blurMax}:enable='${mid.join('+')}'`;
  }
  return `[0:v]fps=${FPS_OUT},crop=${path.cropWidth}:${path.cropHeight}:x='${left}':y=${top},scale=${OUT_W}:${OUT_H}:flags=lanczos,setsar=1${blurs},format=yuv420p[v]`;
}

/**
 * Who to frame over the clip: faces, lip and gesture activity, camera cuts and sentence starts
 * turned into speaker turns, with the review UI's overrides applied. Shared by face_track (9:16
 * crop) and split_face (the split layout's top half).
 */
export async function faceTurns(ctx: VideoContext, clip: ClipRange, ft: FaceTrackConfig) {
  const ffmpeg = findBinary('ffmpeg');
  if (!ffmpeg) throw new Error('face tracking: ffmpeg not found');
  const len = clip.end - clip.start;

  // Detection frames (320x240) + gray frames at up to motion_height for lip motion.
  const det = await extractDetFrames(ffmpeg, ctx.proxyPath, clip.start, len, ft.fps);
  const mh = even(Math.min(ft.motion_height, ctx.video.height));
  const mw = even((mh * ctx.video.width) / ctx.video.height);
  const gray = await extractGrayFrames(ffmpeg, ctx.proxyPath, clip.start, len, ft.fps, mw, mh);
  const detections: Face[][] = [];
  for (const f of det) detections.push(dropBelowFaces(await detectFaces(f, ft.threshold)));

  // Camera cuts: scene_cuts events plus this clip's own whole-frame change peaks (either one can
  // miss a cut; a missed cut leaves the crop where the last shot's speaker was).
  const cuts = loadSignal(ctx.workDir, 'scene_cuts')?.timeline.events.map((e) => e.t - clip.start).filter((t) => t > 0 && t < len) ?? [];
  const shotStarts = new Set<number>(cuts.map((c) => Math.round(c * ft.fps)));
  const diffs = det.slice(1).map((f, i) => frameDiff(det[i]!, f));
  for (const i of detectCuts(diffs)) if (![-1, 0, 1].some((k) => shotStarts.has(i + k))) shotStarts.add(i);

  const hasPair = (i: number, linked: boolean) => linked && i > 0 && Boolean(gray[i] && gray[i - 1]);
  const frames = linkTracks(
    detections,
    ft.fps,
    shotStarts,
    (i, f, linked) => (hasPair(i, linked) ? lipActivity(gray[i - 1]!, gray[i]!, mw, mh, f, ft.head_ratio) : 0),
    (i, f, others, linked) => (ft.hand_weight > 0 && hasPair(i, linked) ? handActivity(gray[i - 1]!, gray[i]!, mw, mh, f, others, ft.head_ratio) : 0),
  );

  // Decision points: where someone starts a sentence/after a pause; else every second.
  const transcript = loadTranscript(ctx.workDir);
  const boundaries = transcript
    ? splitUnits(allWords(transcript)).map((u) => u.start - clip.start).filter((t) => t > 0 && t < len)
    : Array.from({ length: Math.floor(len) }, (_, i) => i + 1);

  const autoTurns = speakerTurns(frames, boundaries, len, ft);
  // Human overrides from the review UI (source time -> clip-relative) win over the automatic choice.
  const overrides = (clip.framing ?? []).map((o) => ({ ...o, from: o.from - clip.start, to: o.to - clip.start }));
  const turns = applyOverrides(autoTurns, overrides, frames, len);
  return { turns, len, stats: { frames: det.length, framesWithFaces: detections.filter((d) => d.length).length, shots: shotStarts.size + 1, segments: boundaries.length + 1, turns: turns.length, overrides: overrides.length } };
}

export const faceTrack: Reframer = {
  name: 'face_track',
  async plan(ctx, clip, cfg) {
    const ft = faceTrackConfig(cfg.face_track);
    const { turns, len, stats } = await faceTurns(ctx, clip, ft);
    const { path, transitions } = buildCropPath(turns, ctx.video.width, ctx.video.height, len, ft);
    return {
      kind: 'crop',
      strategy: 'face_track',
      path,
      transitions,
      blurMax: ft.blur_max,
      stats: {
        ...stats,
        switches: path.keyframes.length > 1 ? (path.keyframes.length - 1) / 2 : 0,
      },
    };
  },
};
