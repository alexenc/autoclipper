import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { findClaudeCode, runClaudeCode, type Activity, type PlanUsage } from '../src/claude_code.js';
import { ROOT } from '../src/paths.js';
import { AGENT_IDS, AGENTS, WATCH_CMD, type AgentDef, type AgentId, type Effects, type InboxKind, type InboxOption } from './agents.js';
import { Brain, newId, type Attachment } from './brain.js';

/**
 * The office: one task queue per agent, an inbox for the human, an event log, and the controls
 * (pause, stop all, resume). Agents run one task at a time each; a task is one Claude Code call
 * that reads the brain and returns a structured answer, which is then applied (brain updates,
 * hand-offs to other agents, inbox items).
 */

export const OFFICE_MODEL = 'claude-opus-5-5';
/** Above this share of the plan's five-hour window, the office pauses itself. */
export const USAGE_PAUSE_AT = 0.9;

export type AgentState = 'idle' | 'thinking' | 'writing' | 'error';

export interface Task {
  id: string;
  agent: AgentId;
  title: string;
  instructions: string;
  from: 'you' | AgentId;
  /** Clip ids the task is about (their full data goes in the prompt). */
  clips: string[];
  /** Files you attached in the chat; passed on when the task is handed to someone else. */
  attachments?: Attachment[];
  /** The Claude Code conversation it ran in; a reply to its inbox item continues it. */
  sessionId?: string;
  /** The conversation this task continues (your reply to an earlier task). */
  resume?: string;
  state: 'queued' | 'running' | 'done' | 'error' | 'stopped';
  createdAt: string;
  startedAt?: string;
  finishedAt?: string;
  summary?: string;
  error?: string;
}

export interface InboxItem {
  id: string;
  from: AgentId;
  taskId: string;
  kind: InboxKind;
  title: string;
  body: string;
  options?: InboxOption[];
  /** Images / videos to look at (repo-relative paths under brands/, served at /brands/...). */
  media?: string[];
  state: 'open' | 'answered' | 'dismissed';
  answer?: { picked?: string[]; text?: string };
  at: string;
  answeredAt?: string;
}

export interface OfficeEvent {
  id: number;
  at: string;
  kind: 'log' | 'handoff' | 'notice' | 'control' | 'brain';
  agent?: AgentId;
  to?: AgentId;
  text: string;
  level: 'info' | 'warn' | 'error';
}

export interface AgentStatus {
  id: AgentId;
  name: string;
  role: string;
  state: AgentState;
  taskId: string | null;
  taskTitle: string | null;
  /** Characters written so far in the current answer. */
  chars: number;
  /** Last thing it said (for the speech bubble). */
  said: string | null;
  queued: number;
  /** Open inbox items it is waiting on. */
  waiting: number;
  since: string;
}

/** Runs one agent turn and returns its structured answer. */
export type Runner = (o: {
  agent: AgentDef;
  prompt: string;
  cwd: string;
  signal: AbortSignal;
  onActivity: (a: Activity) => void;
  onUsage: (u: PlanUsage) => void;
  /** Continue this earlier conversation (a reply to the agent's report or question). */
  resume?: string;
  /** The conversation this run belongs to, so a reply can continue it. */
  onSession?: (id: string) => void;
}) => Promise<unknown>;

/** The real runner: Claude Code headless on the Claude plan, answer checked against the agent's schema. */
export function claudeCodeRunner(bin = findClaudeCode()): Runner {
  return async ({ agent, prompt, cwd, signal, onActivity, onUsage, resume, onSession }) => {
    if (!bin) throw new Error('Claude Code was not found: install it or set CLAUDE_CODE_BIN in .env');
    const { tools, allowed } = agentTools(agent);
    const args = ['--model', OFFICE_MODEL, '--effort', agent.effort, '--tools', tools.join(','), '--allowedTools', allowed.join(','), '--strict-mcp-config', '--system-prompt', agent.system, '--json-schema', JSON.stringify(agent.schema)];
    let r = await runClaudeCode(bin, resume ? ['--resume', resume, ...args] : args, prompt, cwd, { signal, onActivity, onUsage }).catch((e: Error) => {
      // Continuing failed (the earlier conversation was cleaned up...): start fresh, the prompt says what it is about.
      if (resume && !signal.aborted) return null;
      throw e;
    });
    if (!r || (resume && r.is_error)) r = await runClaudeCode(bin, args, prompt, cwd, { signal, onActivity, onUsage });
    if (r.session_id) onSession?.(r.session_id);
    if (r.is_error) throw new Error(/not logged in|\/login|invalid bearer/i.test(r.result) ? 'Claude Code is not signed in: put CLAUDE_CODE_OAUTH_TOKEN in .env (claude setup-token) and restart the office' : r.result);
    if (r.structured_output !== undefined) return r.structured_output;
    return JSON.parse(r.result);
  };
}

/** Every agent may read anything in the project without asking. */
export const READ_TOOLS = ['Read', 'Grep', 'Glob'];
/** Every agent may also search the web, read pages and watch videos (`clipper watch`) without asking. */
export const WEB_TOOLS = ['WebSearch', 'WebFetch'];

/** The tools an agent's run gets (`--tools`) and may use without asking (`--allowedTools`). */
export function agentTools(agent: Pick<AgentDef, 'tools' | 'allowedTools'>): { tools: string[]; allowed: string[] } {
  const tools = agent.tools ?? READ_TOOLS;
  const watch = `Bash(${WATCH_CMD} *)`;
  return { tools: [...new Set([...tools, ...WEB_TOOLS, 'Bash'])], allowed: [...(agent.allowedTools ?? tools), ...WEB_TOOLS, watch] };
}

const now = () => new Date().toISOString();
const KEEP = { tasks: 300, inbox: 300, events: 400 };

export class Office extends EventEmitter {
  readonly brain: Brain;
  tasks: Task[] = [];
  inbox: InboxItem[] = [];
  events: OfficeEvent[] = [];
  paused = false;
  usage: PlanUsage | null = null;
  private eventSeq = 0;
  private readonly status = new Map<AgentId, AgentStatus>();
  private readonly running = new Map<string, AbortController>();

  constructor(
    readonly dir: string,
    private readonly runner: Runner = claudeCodeRunner(),
    /** The clipper project: every agent runs there and may read all of it. */
    readonly repo: string = ROOT,
  ) {
    super();
    this.brain = new Brain(dir);
    for (const id of AGENT_IDS) {
      const a = AGENTS[id];
      this.status.set(id, { id, name: a.name, role: a.role, state: 'idle', taskId: null, taskTitle: null, chars: 0, said: null, queued: 0, waiting: 0, since: now() });
    }
    this.load();
  }

  // ------------------------------------------------------------ persistence

  private get file(): string {
    return path.join(this.dir, 'office.json');
  }

  private load(): void {
    if (!fs.existsSync(this.file)) return;
    const d = JSON.parse(fs.readFileSync(this.file, 'utf8')) as Partial<Office>;
    this.tasks = d.tasks ?? [];
    this.inbox = d.inbox ?? [];
    this.events = d.events ?? [];
    this.paused = d.paused ?? false;
    this.eventSeq = this.events.at(-1)?.id ?? 0;
    // The office was closed while these ran: they stopped.
    for (const t of this.tasks) if (t.state === 'running') Object.assign(t, { state: 'stopped', finishedAt: now(), error: 'the office was restarted' });
  }

  private save(): void {
    this.tasks = this.tasks.slice(-KEEP.tasks);
    this.inbox = this.inbox.slice(-KEEP.inbox);
    this.events = this.events.slice(-KEEP.events);
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ tasks: this.tasks, inbox: this.inbox, events: this.events, paused: this.paused }, null, 1));
    fs.renameSync(tmp, this.file);
  }

  private changed(): void {
    this.save();
    this.emit('change');
  }

  private log(e: Omit<OfficeEvent, 'id' | 'at' | 'level'> & { level?: OfficeEvent['level'] }): void {
    const ev: OfficeEvent = { id: ++this.eventSeq, at: now(), level: 'info', ...e };
    this.events.push(ev);
    this.emit('event', ev);
  }

  // ------------------------------------------------------------ what the UI sees

  agents(): AgentStatus[] {
    return AGENT_IDS.map((id) => ({
      ...this.status.get(id)!,
      queued: this.tasks.filter((t) => t.agent === id && t.state === 'queued').length,
      waiting: this.inbox.filter((i) => i.from === id && i.state === 'open').length,
    }));
  }

  snapshot() {
    return {
      paused: this.paused,
      usage: this.usage,
      agents: this.agents(),
      tasks: this.tasks.slice(-60).reverse(),
      inbox: this.inbox.filter((i) => i.state === 'open').reverse(),
      answered: this.inbox.filter((i) => i.state !== 'open').slice(-20).reverse(),
      events: this.events.slice(-80),
      counts: { clips: this.brain.data.clips.length, insights: this.brain.data.insights.filter((i) => i.status === 'active').length, hooks: this.brain.data.hooks.length },
    };
  }

  // ------------------------------------------------------------ work in

  /** A line from the command bar: "@analyst ...", "@hooks ..." or "@dev ..." or "@art ..." goes straight to that agent, anything else to the manager. */
  command(text: string, attachmentIds: string[] = []): Task {
    const attachments = attachmentIds.map((id) => {
      const a = this.brain.attachment(id);
      if (!a) throw new Error(`no attachment ${id}`);
      return a;
    });
    const t = text.trim() || (attachments.length ? 'Here are some files: see what is useful (clip analytics go into the brain).' : '');
    if (!t) throw new Error('say something');
    const m = /^@(\w+)[\s:,]+([\s\S]+)$/.exec(t);
    const alias: Record<string, AgentId> = { manager: 'manager', pedro: 'manager', analyst: 'analyst', analytics: 'analyst', milkovich: 'analyst', hooks: 'hookmaster', hook: 'hookmaster', hookmaster: 'hookmaster', titles: 'hookmaster', anna: 'hookmaster', dev: 'developer', developer: 'developer', coder: 'developer', alexey: 'developer', art: 'artdirector', artdirector: 'artdirector', design: 'artdirector', ksenia: 'artdirector' };
    const agent = m ? alias[m[1]!.toLowerCase()] : undefined;
    const body = agent ? m![2]!.trim() : t;
    const clips = [...body.matchAll(/clip_[0-9a-f]{8}/g)].map((x) => x[0]);
    const title = body.length > 70 ? `${body.slice(0, 67)}…` : body;
    return this.addTask(agent ?? 'manager', attachments.length ? `${title} (📎 ${attachments.length})` : title, body, 'you', clips, attachments);
  }

  addTask(agent: AgentId, title: string, instructions: string, from: Task['from'], clips: string[] = [], attachments: Attachment[] = [], resume?: string): Task {
    const task: Task = { id: newId('task'), agent, title, instructions, from, clips, ...(attachments.length ? { attachments } : {}), ...(resume ? { resume } : {}), state: 'queued', createdAt: now() };
    this.tasks.push(task);
    this.log({ kind: 'log', agent, text: `${from === 'you' ? 'You' : AGENTS[from].name} → ${AGENTS[agent].name}: ${title}` });
    this.changed();
    this.pump();
    return task;
  }

  /** New clip data: the analyst studies it (merged into a waiting "new data" task if there is one). */
  newClips(ids: string[]): Task {
    const waiting = this.tasks.find((t) => t.agent === 'analyst' && t.state === 'queued' && t.title.startsWith('New clip data'));
    if (waiting) {
      waiting.clips = [...new Set([...waiting.clips, ...ids])];
      waiting.title = `New clip data (${waiting.clips.length} clips)`;
      waiting.instructions = newDataInstructions(waiting.clips);
      this.changed();
      return waiting;
    }
    return this.addTask('analyst', `New clip data (${ids.length} clip${ids.length === 1 ? '' : 's'})`, newDataInstructions(ids), 'you', ids);
  }

  // ------------------------------------------------------------ controls

  /** No new task starts; running ones finish. */
  pause(reason = 'Paused by you'): void {
    if (this.paused) return;
    this.paused = true;
    this.log({ kind: 'control', text: reason, level: 'warn' });
    this.changed();
  }

  /** Stop everything now: running agents are killed (their tasks marked stopped) and the office pauses. */
  stopAll(): void {
    this.paused = true;
    const n = this.running.size;
    for (const c of this.running.values()) c.abort();
    this.log({ kind: 'control', text: n ? `Stopped all agents (${n} running task${n === 1 ? '' : 's'} cut off)` : 'Stopped all agents', level: 'warn' });
    this.changed();
  }

  resume(): void {
    this.paused = false;
    this.log({ kind: 'control', text: 'Back to work' });
    this.changed();
    this.pump();
  }

  /** Put a stopped / failed task back in the queue. */
  retry(taskId: string): void {
    const t = this.tasks.find((x) => x.id === taskId);
    if (!t || (t.state !== 'stopped' && t.state !== 'error')) throw new Error('only stopped or failed tasks can be retried');
    Object.assign(t, { state: 'queued', error: undefined, startedAt: undefined, finishedAt: undefined });
    this.changed();
    this.pump();
  }

  cancel(taskId: string): void {
    const t = this.tasks.find((x) => x.id === taskId);
    if (!t) throw new Error('no such task');
    if (t.state === 'running') this.running.get(t.id)?.abort();
    else if (t.state === 'queued') Object.assign(t, { state: 'stopped', finishedAt: now(), error: 'cancelled' });
    this.changed();
  }

  // ------------------------------------------------------------ the inbox

  answer(id: string, a: { picked?: string[]; text?: string; dismiss?: boolean }): InboxItem {
    const item = this.inbox.find((i) => i.id === id);
    if (!item || item.state !== 'open') throw new Error('no open inbox item with that id');
    item.state = a.dismiss ? 'dismissed' : 'answered';
    item.answeredAt = now();
    if (!a.dismiss) item.answer = { picked: a.picked, text: a.text?.trim() || undefined };
    if (item.kind === 'pick_hooks' && !a.dismiss) {
      const all = (item.options ?? []).map((o) => o.id);
      const picked = (a.picked ?? []).filter((p) => all.includes(p));
      this.brain.setHookStatus(picked, 'picked');
      this.brain.setHookStatus(all.filter((x) => !picked.includes(x)), 'rejected');
      this.brain.save();
      this.log({ kind: 'brain', agent: item.from, text: `You picked ${picked.length} of ${all.length} hooks` });
      this.emit('brain');
    }
    // Approved ideas: the developer builds each one (your note goes along).
    let built = false;
    if (item.kind === 'approve_change' && !a.dismiss) {
      for (const o of (item.options ?? []).filter((x) => (a.picked ?? []).includes(x.id))) {
        const note = item.answer?.text ? `\n\nTheir note: ${item.answer.text}` : '';
        this.addTask(item.from, `Build: ${o.label}`, `The human approved this change you proposed. Build it:\n${o.plan ?? o.label}${note}`, 'you');
        built = true;
      }
    }
    // A reply in words goes back to the agent in the same conversation, so it iterates on its own work.
    if (!a.dismiss && item.answer?.text && !built) {
      const from = this.tasks.find((t) => t.id === item.taskId);
      this.addTask(item.from, `Your reply: ${item.answer.text.slice(0, 50)}`, `About "${item.title}" (${item.body.slice(0, 600)}), the human replied:\n${item.answer.text}`, 'you', from?.clips ?? [], from?.attachments ?? [], from?.sessionId);
    }
    this.changed();
    return item;
  }

  // ------------------------------------------------------------ running agents

  /** Start the next queued task of every idle agent (unless paused). */
  pump(): void {
    if (this.paused) return;
    for (const id of AGENT_IDS) {
      if (this.status.get(id)!.taskId) continue;
      const next = this.tasks.find((t) => t.agent === id && t.state === 'queued');
      if (next) void this.run(next);
    }
  }

  private setStatus(id: AgentId, s: Partial<AgentStatus>): void {
    Object.assign(this.status.get(id)!, s, s.state ? { since: now() } : {});
    this.emit('change');
  }

  private async run(task: Task): Promise<void> {
    const agent = AGENTS[task.agent];
    const ctl = new AbortController();
    this.running.set(task.id, ctl);
    Object.assign(task, { state: 'running', startedAt: now() });
    this.setStatus(agent.id, { state: 'thinking', taskId: task.id, taskTitle: task.title, chars: 0 });
    this.changed();
    try {
      const out = await this.runner({
        agent,
        prompt: promptFor(task, this.brain),
        cwd: this.repo,
        signal: ctl.signal,
        onActivity: (a) => this.setStatus(agent.id, { state: a.phase, chars: a.chars }),
        onUsage: (u) => this.onUsage(u),
        resume: task.resume,
        onSession: (id) => (task.sessionId = id),
      });
      if (ctl.signal.aborted) throw Object.assign(new Error('stopped'), { name: 'AbortError' });
      const fx: Effects = agent.apply(out, this.brain, task);
      Object.assign(task, { state: 'done', finishedAt: now(), summary: fx.summary });
      this.log({ kind: 'log', agent: agent.id, text: fx.summary });
      for (const item of fx.inbox) this.inbox.push({ id: newId('inbox'), from: agent.id, taskId: task.id, state: 'open', at: now(), ...item });
      if (fx.inbox.length) this.log({ kind: 'notice', agent: agent.id, text: `${agent.name} left ${fx.inbox.length === 1 ? `"${fx.inbox[0]!.title}"` : `${fx.inbox.length} items`} in your inbox` });
      if (fx.brainChanged) this.emit('brain');
      for (const d of fx.delegate) {
        this.log({ kind: 'handoff', agent: agent.id, to: d.to, text: `${agent.name} hands "${d.title}" to ${AGENTS[d.to].name}` });
        this.addTask(d.to, d.title, d.instructions, agent.id, [...d.instructions.matchAll(/clip_[0-9a-f]{8}/g)].map((x) => x[0]), task.attachments);
      }
      this.setStatus(agent.id, { state: 'idle', said: fx.summary, chars: 0 });
    } catch (err) {
      const stopped = ctl.signal.aborted;
      Object.assign(task, { state: stopped ? 'stopped' : 'error', finishedAt: now(), error: stopped ? 'stopped' : (err as Error).message });
      this.log({ kind: 'log', agent: agent.id, text: stopped ? `${agent.name} stopped: ${task.title}` : `${agent.name} failed: ${(err as Error).message}`, level: stopped ? 'warn' : 'error' });
      this.setStatus(agent.id, { state: stopped ? 'idle' : 'error', chars: 0, said: stopped ? null : 'Something went wrong' });
    } finally {
      this.running.delete(task.id);
      this.setStatus(agent.id, { taskId: null, taskTitle: null });
      this.changed();
      this.pump();
    }
  }

  private onUsage(u: PlanUsage): void {
    this.usage = u;
    if (!this.paused && (u.fiveHour ?? 0) >= USAGE_PAUSE_AT) this.pause(`Paused: ${Math.round((u.fiveHour ?? 0) * 100)}% of your plan's 5-hour window is used`);
    this.emit('change');
  }
}

function newDataInstructions(ids: string[]): string {
  return `The human added analytics for ${ids.length === 1 ? 'this clip' : 'these clips'}: ${ids.join(', ')}. Analyze each one (weakest metric, why, what worked), compare with the other clips in the brain, and update the insights.`;
}

/** The user message for one task: who asks, what, today's date, and the brain. */
export function promptFor(task: Task, brain: Brain): string {
  const who = task.from === 'you' ? 'the human' : `${AGENTS[task.from].name} (${AGENTS[task.from].role})`;
  return `Task from ${who}: ${task.title}\n\n${task.instructions}${attachmentsText(task.attachments ?? [], brain)}\n\nToday is ${new Date().toISOString().slice(0, 10)}.\n\nThe shared brain:\n${brain.snapshot({ clips: task.clips })}`;
}

/** Text files go in whole (up to a limit); images and PDFs as paths to open with the Read tool. */
const INLINE_MAX = 24_000;
function attachmentsText(atts: Attachment[], brain: Brain): string {
  if (!atts.length) return '';
  const parts = atts.map((a) => {
    const file = path.join(brain.uploads, a.file);
    if (a.kind !== 'text') return `- "${a.name}" (${a.kind}): open ${file} with the Read tool`;
    let text: string;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      return `- "${a.name}": the file is gone`;
    }
    const cut = text.length > INLINE_MAX ? `${text.slice(0, INLINE_MAX)}\n[... cut: the whole file is ${file}, use the Read tool]` : text;
    return `- "${a.name}" (text):\n<<<\n${cut}\n>>>`;
  });
  return `\n\nAttached by the human:\n${parts.join('\n')}`;
}
