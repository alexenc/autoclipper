import fs from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseScore, skillPrompt, VIRALITY_SKILL } from '../src/virality.js';

describe('virality', () => {
  it('uses the skill without its frontmatter, with our video steps', () => {
    const p = skillPrompt(fs.readFileSync(VIRALITY_SKILL, 'utf8'));
    expect(p.startsWith('---')).toBe(false);
    expect(p).toMatch(/Scoring Framework/);
    expect(p).toMatch(/src\/cli\.ts watch/);
    expect(p).not.toMatch(/Higgsfield's `virality_predictor`/);
  });

  it('reads the score from the report', () => {
    expect(parseScore('## Virality Score: 72/100\n**Platform:** TikTok')).toBe(72);
    expect(parseScore('## Virality Score: **64** / 100')).toBe(64);
    expect(parseScore('no score here')).toBeNull();
  });
});
