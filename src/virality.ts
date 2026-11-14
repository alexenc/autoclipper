import fs from 'node:fs';
import path from 'node:path';
import { runClaudeCode } from './claude_code.js';
import { ROOT } from './paths.js';
import type { WatchResult } from './watch.js';

/**
 * Score a clip's viral potential with the Virality Predictor skill (office/knowledge/virality-predictor.md):
 * Claude Code (Max plan) looks at the clip's stills, contact sheet and transcript from `clipper watch`
 * and returns a 0-100 score, sub-scores and fixes. The report is saved next to the watch output.
 */

export const VIRALITY_SKILL = path.join(ROOT, 'office', 'knowledge', 'virality-predictor.md');
export const VIRALITY_MODEL = 'claude-opus-5-5';
export const PLATFORMS = ['tiktok', 'shorts', 'instagram', 'linkedin', 'x'] as const;
export type Platform = (typeof PLATFORMS)[number];
export const PLATFORM_NAME: Record<Platform, string> = { tiktok: 'TikTok', shorts: 'YouTube Shorts (judge it like TikTok/Reels: vertical, 15-60 s, the first 2 s decide)', instagram: 'Instagram Reels', linkedin: 'LinkedIn', x: 'X' };

export interface ViralityReport {
  platform: Platform;
  score: number | null;
  report: string;
  file: string;
}

/** The skill's instructions without its frontmatter. */
export function skillPrompt(text: string): string {
  return text.replace(/^---\n[\s\S]*?\n---\n/, '').trim();
}

/** "## Virality Score: 72/100" → 72. */
export function parseScore(report: string): number | null {
  const m = /Virality Score:\s*\**\s*(\d{1,3})\s*\**\s*\/\s*100/i.exec(report);
  return m ? Math.min(100, Number(m[1])) : null;
}

export async function predictVirality(bin: string, watched: WatchResult, platform: Platform, opts: { title?: string; signal?: AbortSignal } = {}): Promise<ViralityReport> {
  const system = `${skillPrompt(fs.readFileSync(VIRALITY_SKILL, 'utf8'))}

## Here
The video was already watched for you: Read the files listed in the prompt (contact sheet, stills, transcript). Do not ask questions: the platform is given. Answer with the report only, in the output format above, in English; keep rewritten hooks and lines in the clip's language.`;
  const transcript = watched.transcript && fs.existsSync(watched.transcript) ? fs.readFileSync(watched.transcript, 'utf8').trim() : '(no transcript)';
  const prompt = [
    `Score this clip for ${PLATFORM_NAME[platform]}.`,
    opts.title ? `Planned title: ${opts.title}` : '',
    `Video: ${watched.width}x${watched.height}, ${watched.durationS.toFixed(1)} s.`,
    `Contact sheet (stills left to right, top to bottom): ${watched.sheet}`,
    `Stills: ${watched.frames.map((f) => `${f.t}s ${f.file}`).join(' | ')}`,
    `Transcript:\n${transcript}`,
  ].filter(Boolean).join('\n');
  const args = ['--model', VIRALITY_MODEL, '--effort', 'medium', '--tools', 'Read', '--allowedTools', 'Read', '--strict-mcp-config', '--system-prompt', system];
  const r = await runClaudeCode(bin, args, prompt, watched.dir, { signal: opts.signal });
  if (r.is_error) throw new Error(/not logged in|\/login|invalid bearer/i.test(r.result) ? 'Claude Code is not signed in: put CLAUDE_CODE_OAUTH_TOKEN in .env (claude setup-token)' : `Claude Code: ${r.result}`);
  const report = r.result.trim();
  const file = path.join(watched.dir, `virality-${platform}.md`);
  fs.writeFileSync(file, `${report}\n`);
  return { platform, score: parseScore(report), report, file };
}
