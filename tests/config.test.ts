import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, resolveConfig } from '../src/config.js';
import { PROFILES_DIR } from '../src/paths.js';

function tmpSidecar(content: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clipper-cfg-'));
  const file = path.join(dir, 'match.yaml');
  fs.writeFileSync(file, content);
  return file;
}

describe('resolveConfig', () => {
  it('defaults to the generic profile', () => {
    const cfg = resolveConfig({ profilesDir: PROFILES_DIR });
    expect(cfg.profileName).toBe('generic');
    expect(cfg.profileSource).toBe('default');
    expect(cfg.profile.reframe.strategy).toBe('blur_pad');
  });

  it('loads the football profile with all four detectors', () => {
    const cfg = resolveConfig({ profilesDir: PROFILES_DIR, profileFlag: 'football' });
    expect(Object.keys(cfg.profile.detectors).sort()).toEqual(['audio_energy', 'scene_cuts', 'scoreboard_ocr', 'transcript']);
    expect(cfg.profile.detectors.transcript?.keywords).toContain('golazo');
    expect(cfg.hash).toMatch(/^[0-9a-f]{12}$/);
  });

  it('applies sidecar profile and overrides; CLI flag wins over sidecar', () => {
    const sidecar = tmpSidecar('profile: football\nlanguage: en\nboundaries: {top_n: 5}\n');
    const cfg = resolveConfig({ profilesDir: PROFILES_DIR, sidecarPath: sidecar });
    expect(cfg.profileName).toBe('football');
    expect(cfg.profileSource).toBe('sidecar');
    expect(cfg.profile.language).toBe('en');
    expect(cfg.profile.boundaries.top_n).toBe(5);
    expect(cfg.profile.boundaries.pre_s).toBe(10);

    const overridden = resolveConfig({ profilesDir: PROFILES_DIR, sidecarPath: sidecar, profileFlag: 'generic' });
    expect(overridden.profileName).toBe('generic');
    expect(overridden.hash).not.toBe(cfg.hash);
  });

  it('reports invalid values and unknown profiles', () => {
    const bad = tmpSidecar('profile: football\nboundaries: {top_n: -1}\n');
    expect(() => resolveConfig({ profilesDir: PROFILES_DIR, sidecarPath: bad })).toThrow(/boundaries.top_n/);
    expect(() => resolveConfig({ profilesDir: PROFILES_DIR, profileFlag: 'nope' })).toThrow(ConfigError);
  });
});
