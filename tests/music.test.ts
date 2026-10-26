import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ProfileSchema } from '../src/config.js';
import { musicAudioGraph, musicFor, type MusicConfig, type Track } from '../src/music.js';
import { blurPadGraph } from '../src/reframe/blur_pad.js';
import { renderClip } from '../src/render.js';
import { exec, findBinary } from '../src/tools.js';
import { readPcmRange } from '../src/wav.js';

const tracks: Track[] = [
  { file: 'a.ogg', title: 'A', author: 'x', license: 'CC0-1.0', source: '', durationS: 120, meanDb: -18 },
  { file: 'b.ogg', title: 'B', author: 'y', license: 'CC0-1.0', source: '', durationS: 20, meanDb: -30 },
];
const cfg: MusicConfig = { enabled: true, track: 'auto', volume_db: -38, fade_s: 1 };

describe('musicFor', () => {
  it('is off when disabled or "none", unless the clip asks for music', () => {
    expect(musicFor('c00100', 30, { ...cfg, enabled: false }, tracks)).toBeNull();
    expect(musicFor('c00100', 30, cfg, tracks, 'none')).toBeNull();
    expect(musicFor('c00100', 30, { ...cfg, enabled: false }, tracks, 'b.ogg')?.title).toBe('B');
  });

  it('picks a stable track and offset per clip and gain-matches to volume_db', () => {
    const a = musicFor('c00100', 30, cfg, tracks)!;
    expect(musicFor('c00100', 30, cfg, tracks)).toEqual(a);
    const picks = new Set(['c00100', 'c00200', 'c00300', 'c00400', 'c00500', 'c00600'].map((id) => musicFor(id, 30, cfg, tracks)!.title));
    expect(picks.size).toBe(2); // both tracks get used
    const b = musicFor('c00100', 30, cfg, tracks, 'b.ogg')!;
    expect(b.gainDb).toBe(-8); // -38 target - (-30) measured
    expect(b.offsetS).toBe(0); // track shorter than the clip: start at 0 and loop
    const long = musicFor('c00100', 30, cfg, tracks, 'a.ogg')!;
    expect(long.offsetS).toBeGreaterThanOrEqual(0);
    expect(long.offsetS).toBeLessThanOrEqual(90);
  });

  it('applies the project/clip level on top of volume_db, capped at -6 dBFS', () => {
    expect(musicFor('c00100', 30, cfg, tracks, 'b.ogg', 2.3)!.gainDb).toBe(-5.7); // 30% louder
    expect(musicFor('c00100', 30, cfg, tracks, 'b.ogg', -6)!.gainDb).toBe(-14);
    expect(musicFor('c00100', 30, cfg, tracks, 'b.ogg', 40)!.gainDb).toBe(24); // -6 target - (-30)
  });

  it('defaults to a bed ~30% louder than the original -38 dBFS', () => {
    const def = ProfileSchema.parse({ name: 't', detectors: { audio_energy: { weight: 1 } } }).music.volume_db;
    expect(10 ** ((def - -38) / 20)).toBeCloseTo(1.3, 2);
  });

  it('rejects unknown tracks', () => {
    expect(() => musicFor('c1', 30, cfg, tracks, 'nope.ogg')).toThrow(/not found/);
  });
});

describe('musicAudioGraph', () => {
  it('ducks the bed with a sidechain keyed on the voice and keeps the voice level', () => {
    const g = musicAudioGraph({ file: 'x', title: 'x', offsetS: 0, gainDb: -8, fadeS: 1, channels: 2 }, 30, 1);
    expect(g).toContain('sidechaincompress');
    expect(g).toContain('amix=inputs=2:duration=first:dropout_transition=0:normalize=0');
    expect(g).toContain('afade=t=out:st=29.00:d=1');
    expect(g).toContain('[0:a:0]aresample=48000,aformat=sample_fmts=fltp,pan=stereo|c0=c0|c1=c0'); // mono voice at full level
    expect(musicAudioGraph({ file: 'x', title: 'x', offsetS: 0, gainDb: -8, fadeS: 1 }, 30, 0)).not.toContain('sidechain');
  });
});

/** Amplitude of one frequency in a window (Goertzel). */
function tone(samples: Int16Array, sr: number, freq: number, fromS: number, toS: number): number {
  const a = Math.floor(fromS * sr);
  const b = Math.floor(toS * sr);
  const k = (2 * Math.PI * freq) / sr;
  const coeff = 2 * Math.cos(k);
  let s1 = 0;
  let s2 = 0;
  for (let i = a; i < b; i++) {
    const s0 = samples[i]! / 32768 + coeff * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  const power = s1 * s1 + s2 * s2 - coeff * s1 * s2;
  return (2 * Math.sqrt(Math.max(0, power))) / (b - a);
}
const db = (x: number) => 20 * Math.log10(Math.max(1e-9, x));

const ffmpeg = findBinary('ffmpeg');

describe.skipIf(!ffmpeg)('music render', () => {
  it('drops the music by >= 8 dB while someone speaks and leaves the voice level alone', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-music-'));
    const src = path.join(dir, 'src.mp4');
    const bed = path.join(dir, 'bed.wav');
    // Video with a "voice": 1 kHz tone only from 3 s to 6 s.
    const mk = await exec(ffmpeg!, [
      '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=gray:s=640x360:r=25:d=9',
      '-f', 'lavfi', '-i', "aevalsrc='if(between(t,3,6),0.3*sin(2*PI*1000*t),0)':s=48000:d=9",
      '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-shortest', src,
    ]);
    expect(mk.code).toBe(0);
    // "Music": steady 300 Hz.
    expect((await exec(ffmpeg!, ['-v', 'error', '-y', '-f', 'lavfi', '-i', "aevalsrc='0.3*sin(2*PI*300*t)':s=48000:d=20", bed])).code).toBe(0);

    const out = path.join(dir, 'clip.mp4');
    await renderClip(
      ffmpeg!, src, { id: 'c1', start: 0, end: 9 },
      { kind: 'filter', strategy: 'blur_pad', filtergraph: blurPadGraph({ srcW: 640, srcH: 360 }) },
      out, undefined, undefined,
      { music: { file: bed, title: 'tone', offsetS: 0, gainDb: 0, fadeS: 0.5, channels: 1 }, voiceChannels: 1 },
    );
    const wav = path.join(dir, 'out.wav');
    expect((await exec(ffmpeg!, ['-v', 'error', '-y', '-i', out, '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le', wav])).code).toBe(0);
    const { samples, sampleRate } = readPcmRange(wav, 0, 9);

    const musicQuiet = db(tone(samples, sampleRate, 300, 1, 2.5)); // nobody speaking
    const musicUnderVoice = db(tone(samples, sampleRate, 300, 3.8, 5.5)); // voice active
    const voice = db(tone(samples, sampleRate, 1000, 3.8, 5.5));
    expect(musicQuiet - musicUnderVoice).toBeGreaterThanOrEqual(8);
    expect(Math.abs(voice - db(0.3))).toBeLessThan(2.5); // voice untouched (aac + downmix tolerance)
    fs.rmSync(dir, { recursive: true, force: true });
  }, 60_000);
});
