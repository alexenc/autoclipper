import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './paths.js';
import { exec } from './tools.js';
import { sha1 } from './util.js';

export const MUSIC_DIR = path.join(ROOT, 'music');

/** One entry of music/tracks.json (written when the track was downloaded, with its licence record). */
export interface Track {
  file: string;
  title: string;
  author: string;
  license: string;
  source: string;
  durationS: number;
  channels?: number;
  /** Mean loudness (dBFS), measured once and cached back into tracks.json. */
  meanDb?: number;
}

export interface MusicConfig {
  enabled: boolean;
  /** "auto" = a deterministic pick per clip; or a file name from music/tracks.json. */
  track: string;
  /** Target mean level of the bed (dBFS) when nobody speaks; ducked further under speech. */
  volume_db: number;
  /** Fade in/out at the clip edges. */
  fade_s: number;
}

/** What render needs to mix one clip. */
export interface MusicMix {
  file: string;
  title: string;
  offsetS: number;
  gainDb: number;
  fadeS: number;
  /** Channel count of the bed (1 = mono, upmixed at full level). */
  channels?: number;
}

export function loadTracks(dir = MUSIC_DIR): Track[] {
  const f = path.join(dir, 'tracks.json');
  if (!fs.existsSync(f)) return [];
  const raw = fs.readFileSync(f, 'utf8').replace(/^﻿/, '');
  const tracks = JSON.parse(raw) as Track[];
  return (Array.isArray(tracks) ? tracks : [tracks]).filter((t) => fs.existsSync(path.join(dir, t.file)));
}

/** Measure mean loudness of tracks that don't have it yet and cache it in tracks.json. */
export async function ensureLoudness(ffmpeg: string, dir = MUSIC_DIR): Promise<Track[]> {
  const tracks = loadTracks(dir);
  let changed = false;
  for (const t of tracks) {
    if (t.meanDb !== undefined) continue;
    const res = await exec(ffmpeg, ['-hide_banner', '-nostats', '-i', path.join(dir, t.file), '-af', 'volumedetect', '-f', 'null', '-']);
    const m = /mean_volume:\s*(-?[\d.]+) dB/.exec(res.stderr);
    if (!m) throw new Error(`could not measure loudness of ${t.file}: ${res.stderr.slice(-300)}`);
    t.meanDb = Number(m[1]);
    changed = true;
  }
  if (changed) {
    const f = path.join(dir, 'tracks.json');
    const all = JSON.parse(fs.readFileSync(f, 'utf8').replace(/^﻿/, '')) as Track[];
    for (const a of all) {
      const t = tracks.find((x) => x.file === a.file);
      if (t?.meanDb !== undefined) a.meanDb = t.meanDb;
    }
    fs.writeFileSync(f, JSON.stringify(all, null, 2));
  }
  return tracks;
}

/**
 * Pick the bed for a clip. `choice` is the clip override (a file name, or "none"), else the
 * profile's `track`; "auto" hashes the clip id so each clip gets a stable but varied track and
 * start offset. `levelDb` raises or lowers the bed relative to the profile's volume_db.
 */
export function musicFor(clipId: string, clipLen: number, cfg: MusicConfig, tracks: Track[], choice?: string | null, levelDb = 0): MusicMix | null {
  const wanted = choice ?? (cfg.enabled ? cfg.track : 'none');
  if (wanted === 'none' || !tracks.length) return null;
  const h = parseInt(sha1(clipId).slice(0, 8), 16);
  const track = wanted === 'auto' ? tracks[h % tracks.length]! : tracks.find((t) => t.file === wanted);
  if (!track) throw new Error(`music track "${wanted}" not found in music/tracks.json`);
  // Start somewhere inside the track (it loops if the clip is longer than what's left).
  const room = Math.max(0, track.durationS - Math.min(clipLen, track.durationS));
  const offsetS = room > 1 ? Math.round(((h >>> 8) % 1000) / 1000 * room * 10) / 10 : 0;
  // levelDb: project + clip adjustments from the review UI; the bed never goes above -6 dBFS.
  const target = Math.min(-6, cfg.volume_db + levelDb);
  const gainDb = Math.round((target - (track.meanDb ?? -20)) * 10) / 10;
  return { file: path.join(MUSIC_DIR, track.file), title: track.title, offsetS, gainDb, fadeS: cfg.fade_s, channels: track.channels };
}

/**
 * To 48 kHz stereo float. Mono is copied to both channels at full level: ffmpeg's default
 * mono->stereo rematrix treats mono as centre and drops it 3 dB, which would make voices quieter.
 */
export function toStereo(channels: number | undefined): string {
  const base = 'aresample=48000,aformat=sample_fmts=fltp';
  return channels === 1 ? `${base},pan=stereo|c0=c0|c1=c0` : `${base}:channel_layouts=stereo`;
}

/**
 * Audio graph: voice (input 0) + bed (input 1). The bed is gain-matched, faded, and sidechain-
 * compressed by the voice so it drops under speech; amix without normalisation keeps the
 * voice at its original level. `leadS` > 0 (a mascot intro before the clip): the voice starts that
 * much later while the bed already plays under the intro.
 */
export function musicAudioGraph(m: MusicMix, clipLen: number, voiceChannels: number, leadS = 0): string {
  const total = clipLen + leadS;
  const fadeOut = Math.max(0, total - m.fadeS).toFixed(2);
  const bed = `[1:a:0]${toStereo(m.channels)},volume=${m.gainDb}dB,afade=t=in:st=0:d=${m.fadeS},afade=t=out:st=${fadeOut}:d=${m.fadeS}`;
  if (voiceChannels <= 0) return `${bed},atrim=0:${total.toFixed(3)}[aout]`;
  const delay = leadS > 0 ? `,adelay=delays=${Math.round(leadS * 1000)}:all=1` : '';
  return [
    `[0:a:0]${toStereo(voiceChannels)}${delay},asplit=2[voice][key]`,
    `${bed}[bed]`,
    `[bed][key]sidechaincompress=threshold=0.015:ratio=10:attack=15:release=350[duck]`,
    `[voice][duck]amix=inputs=2:duration=first:dropout_transition=0:normalize=0[aout]`,
  ].join(';');
}
