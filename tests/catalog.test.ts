import { describe, expect, it } from 'vitest';
import { computeVideoId, parseFps, parseProbeJson } from '../src/catalog.js';

describe('computeVideoId', () => {
  it('is 12 hex chars and deterministic', () => {
    const a = computeVideoId('match.mp4', 123, 1700000000123.7);
    expect(a).toMatch(/^[0-9a-f]{12}$/);
    expect(computeVideoId('match.mp4', 123, 1700000000123.2)).toBe(a);
  });

  it('changes with name, size or mtime', () => {
    const a = computeVideoId('match.mp4', 123, 1000);
    expect(computeVideoId('match2.mp4', 123, 1000)).not.toBe(a);
    expect(computeVideoId('match.mp4', 124, 1000)).not.toBe(a);
    expect(computeVideoId('match.mp4', 123, 2000)).not.toBe(a);
  });
});

describe('parseFps', () => {
  it('handles fractions, integers and junk', () => {
    expect(parseFps('30000/1001')).toBe(29.97);
    expect(parseFps('25/1')).toBe(25);
    expect(parseFps('50')).toBe(50);
    expect(parseFps('0/0')).toBe(0);
    expect(parseFps(undefined)).toBe(0);
  });
});

describe('parseProbeJson', () => {
  it('extracts video and audio info, skipping cover art', () => {
    const info = parseProbeJson({
      streams: [
        { codec_type: 'video', codec_name: 'mjpeg', width: 300, height: 300, disposition: { attached_pic: 1 } },
        { codec_type: 'video', codec_name: 'h264', width: 1920, height: 1080, avg_frame_rate: '25/1', r_frame_rate: '50/1' },
        { codec_type: 'audio', codec_name: 'aac', channels: 2, sample_rate: '48000' },
      ],
      format: { duration: '3600.04', format_name: 'mov,mp4,m4a,3gp,3g2,mj2', bit_rate: '5000000' },
    });
    expect(info).toMatchObject({
      durationS: 3600.04,
      width: 1920,
      height: 1080,
      fps: 25,
      videoCodec: 'h264',
      audioCodec: 'aac',
      audioChannels: 2,
      audioSampleRate: 48000,
    });
  });

  it('falls back to r_frame_rate and handles missing audio', () => {
    const info = parseProbeJson({
      streams: [{ codec_type: 'video', codec_name: 'vp9', width: 1280, height: 720, avg_frame_rate: '0/0', r_frame_rate: '30/1' }],
      format: { duration: '12.5' },
    });
    expect(info.fps).toBe(30);
    expect(info.audioCodec).toBeNull();
    expect(info.audioChannels).toBe(0);
  });

  it('rejects files without a video stream', () => {
    expect(() => parseProbeJson({ streams: [{ codec_type: 'audio' }], format: { duration: '1' } })).toThrow('no video stream');
  });
});
