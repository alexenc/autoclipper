import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Claude Code run headless (claude -p) as a building block: it uses the signed-in Claude
 * subscription (CLAUDE_CODE_OAUTH_TOKEN) instead of API credits. Used by the motion generator and
 * by the office agents.
 */

/** Live signs of work while Claude answers: thinking, or writing (with how much it has written so far). */
export interface Activity {
  phase: 'thinking' | 'writing';
  chars: number;
}

/** How much of the Claude plan's usage windows is spent (0..1), as Claude Code reports it. */
export interface PlanUsage {
  fiveHour?: number;
  sevenDay?: number;
  /** Unix seconds when the current five-hour window resets. */
  resetsAt?: number;
}

export interface SendControl {
  signal?: AbortSignal;
  onActivity?: (a: Activity) => void;
  onUsage?: (u: PlanUsage) => void;
}

export const cancelled = () => Object.assign(new Error('cancelled'), { name: 'AbortError' });

/**
 * The Claude Code executable: CLAUDE_CODE_BIN, else `claude` from the standalone installer or the
 * PATH, else the newest copy bundled with the Claude desktop app. Null when there is none.
 */
export function findClaudeCode(env: NodeJS.ProcessEnv = process.env): string | null {
  if (env.CLAUDE_CODE_BIN && fs.existsSync(env.CLAUDE_CODE_BIN)) return env.CLAUDE_CODE_BIN;
  const exe = process.platform === 'win32' ? 'claude.exe' : 'claude';
  const home = os.homedir();
  const direct = [path.join(home, '.local', 'bin', exe), ...(env.PATH ?? '').split(path.delimiter).filter(Boolean).map((d) => path.join(d, exe))];
  const found = direct.find((f) => fs.existsSync(f));
  if (found) return found;
  // Desktop app: %LOCALAPPDATA%\Claude-Data\<pkg>\claude-code\<version>\<hash>\claude.exe
  const data = path.join(env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local'), 'Claude-Data');
  const ls = (d: string) => (fs.existsSync(d) ? fs.readdirSync(d).map((x) => path.join(d, x)) : []);
  const bundled: string[] = [];
  for (const pkg of ls(data)) for (const ver of ls(path.join(pkg, 'claude-code'))) for (const h of ls(ver)) if (fs.existsSync(path.join(h, exe))) bundled.push(path.join(h, exe));
  return bundled.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0] ?? null;
}

export interface ClaudeCodeResult {
  result: string;
  session_id: string;
  is_error: boolean;
  /** With --json-schema: the answer, already checked against the schema. */
  structured_output?: unknown;
}

/**
 * Run claude -p once (prompt on stdin) with its event stream, reporting thinking/writing and the
 * plan usage as they arrive. No time limit by default: a long animation takes as long as it takes;
 * the signal (Cancel in the UI) kills it.
 */
export function runClaudeCode(bin: string, args: string[], prompt: string, cwd: string, ctl: SendControl = {}, timeoutMs?: number): Promise<ClaudeCodeResult> {
  // Without an API key in its environment, Claude Code uses the subscription sign-in
  // (CLAUDE_CODE_OAUTH_TOKEN from `claude setup-token`, or a `claude` /login).
  const env = { ...process.env };
  for (const k of ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SSE_PORT']) delete env[k];
  return new Promise((resolve, reject) => {
    if (ctl.signal?.aborted) return reject(cancelled());
    const child = spawn(bin, ['-p', '--output-format', 'stream-json', '--verbose', '--include-partial-messages', ...args], { cwd, env, windowsHide: true });
    let result: ClaudeCodeResult | null = null;
    let pending = '';
    let err = '';
    let chars = 0;
    const onAbort = () => child.kill();
    ctl.signal?.addEventListener('abort', onAbort, { once: true });
    const timer = timeoutMs ? setTimeout(() => child.kill(), timeoutMs) : null;
    // stream-json: one JSON event per line; the last one (type "result") is the answer.
    const onEvent = (e: Record<string, any>) => {
      if (e.type === 'result') result = e as ClaudeCodeResult;
      else if (e.type === 'rate_limit_event') {
        const w = e.rate_limit_info?.unifiedWindows ?? {};
        ctl.onUsage?.({ fiveHour: w.five_hour?.utilization, sevenDay: w.seven_day?.utilization, resetsAt: w.five_hour?.resetsAt ?? e.rate_limit_info?.resetsAt });
      } else if (e.type === 'stream_event') {
        const ev = e.event ?? {};
        if (ev.type === 'message_start') ctl.onActivity?.({ phase: 'thinking', chars });
        else if (ev.type === 'content_block_delta' && ev.delta?.type === 'text_delta') {
          chars += String(ev.delta.text ?? '').length;
          ctl.onActivity?.({ phase: 'writing', chars });
        } else if (ev.type === 'content_block_delta' && ev.delta?.type === 'thinking_delta') ctl.onActivity?.({ phase: 'thinking', chars });
      }
    };
    const parse = (line: string) => {
      if (!line.trim()) return;
      try {
        onEvent(JSON.parse(line));
      } catch {
        /* not an event line */
      }
    };
    child.stdout.setEncoding('utf8').on('data', (d: string) => {
      const lines = (pending + d).split(/\r?\n/);
      pending = lines.pop()!;
      lines.forEach(parse);
    });
    child.stderr.setEncoding('utf8').on('data', (d: string) => (err = (err + d).slice(-2000)));
    const finish = () => {
      if (timer) clearTimeout(timer);
      ctl.signal?.removeEventListener('abort', onAbort);
    };
    child.on('error', (e) => {
      finish();
      reject(e);
    });
    child.on('close', (code) => {
      finish();
      parse(pending);
      if (ctl.signal?.aborted) return reject(cancelled());
      if (result) return resolve(result);
      reject(new Error(`Claude Code exited with ${code}: ${err.trim().slice(-400) || 'no result'}`));
    });
    child.stdin.end(prompt);
  });
}
