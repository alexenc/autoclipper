import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Brain, clipFromInput, parseClipCsv } from '../office/brain.js';
import { AGENTS } from '../office/agents.js';
import { agentTools, Office, promptFor, type Runner } from '../office/office.js';
import { startOfficeServer } from '../office/server.js';

const dirs: string[] = [];
const tmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'office-'));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

/** Waits until no agent is working and nothing runnable is queued. */
async function settle(office: Office) {
  for (let i = 0; i < 200; i++) {
    const busy = office.agents().some((a) => a.taskId) || (!office.paused && office.tasks.some((t) => t.state === 'queued'));
    if (!busy) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('the office did not settle');
}

/** A runner that answers per agent with canned output and records the prompts. */
function fakeRunner(answers: Partial<Record<string, (prompt: string) => unknown>>) {
  const calls: Array<{ agent: string; prompt: string }> = [];
  const runner: Runner = async ({ agent, prompt, onActivity, onUsage }) => {
    calls.push({ agent: agent.id, prompt });
    onActivity({ phase: 'writing', chars: 120 });
    onUsage({ fiveHour: 0.2, sevenDay: 0.05 });
    const a = answers[agent.id];
    if (!a) throw new Error(`no answer for ${agent.id}`);
    return a(prompt);
  };
  return { runner, calls };
}

describe('the brain', () => {
  it('reads loose numbers and common spreadsheet headers', () => {
    const c = clipFromInput({ title: 'Si se alarga…', platform: 'TikTok', views: '12.3k', avgViewPct: '45%', shares: '1,204', nonsense: 'x' });
    expect(c.platform).toBe('tiktok');
    expect(c.metrics).toEqual({ views: 12300, avgViewPct: 45, shares: 1204 });
    expect(() => clipFromInput({ views: 3 })).toThrow(/title/);
    const rows = parseClipCsv('Video title\tViews\tAverage percentage viewed (%)\tViewed vs swiped away\n"Hola, mundo"\t412\t38.5\t61%');
    expect(rows).toEqual([{ title: 'Hola, mundo', views: '412', avgViewPct: '38.5', viewedVsSwipedPct: '61%' }]);
    expect(parseClipCsv('titulo;vistas\nUno;10')[0]).toEqual({ title: 'Uno', views: '10' });
  });

  it('keeps insights deduplicated by id and only cites clips it knows', () => {
    const b = new Brain(tmp());
    const clip = b.addClip({ title: 'A' });
    const ins = b.upsertInsight({ statement: 'Questions as hooks keep viewers', evidence: [clip.id, 'clip_deadbeef'], confidence: 'low' }, 'analyst');
    expect(ins.evidence).toEqual([clip.id]);
    b.upsertInsight({ id: ins.id, statement: 'Questions as hooks keep viewers (3 clips)', evidence: [clip.id], confidence: 'medium' }, 'analyst');
    expect(b.data.insights).toHaveLength(1);
    expect(b.data.insights[0]!.confidence).toBe('medium');
    b.save();
    expect(new Brain(b.dir).data.insights[0]!.statement).toMatch(/3 clips/);
  });

  it('keeps a hook intro context trimmed, drops a blank one, and shows it in the snapshot', () => {
    const brain = new Brain(tmp());
    const [a, b] = brain.addHooks([{ text: 'x', rationale: 'r', basedOn: [], introContext: '  Uno crece rápido.\nY te dice cuál. ' }, { text: 'y', rationale: 'r', basedOn: [], introContext: ' ' }], 'clip', 'hookmaster');
    expect(a!.introContext).toBe('Uno crece rápido.\nY te dice cuál.');
    expect(b!.introContext).toBeUndefined();
    expect(JSON.parse(brain.snapshot()).hooks[0].introContext).toBe('Uno crece rápido.\nY te dice cuál.');
  });
});

describe('the office', () => {
  it('every agent may search the web and read pages without asking, on top of its own tools', () => {
    for (const agent of Object.values(AGENTS)) {
      const { tools, allowed } = agentTools(agent);
      expect(tools).toEqual(expect.arrayContaining(['Read', 'WebSearch', 'WebFetch']));
      expect(allowed).toEqual(expect.arrayContaining(['WebSearch', 'WebFetch']));
      expect(agent.system).toMatch(/WebSearch/);
    }
    expect(agentTools(AGENTS.developer).allowed).toContain('Bash(tools/node/node.exe node_modules/vitest/vitest.mjs run *)');
    // Watching a video is the only Bash an agent without its own Bash rules gets.
    const pedro = agentTools(AGENTS.manager);
    expect(pedro.tools).toContain('Bash');
    expect(pedro.allowed.filter((a) => a.startsWith('Bash'))).toEqual(['Bash(tools/node/node.exe node_modules/tsx/dist/cli.mjs src/cli.ts watch *)']);
    expect(AGENTS.manager.system).toContain('src/cli.ts watch');
  });

  it('routes commands: the manager by default, @analyst / @hooks directly, clip ids picked up', () => {
    const office = new Office(tmp(), fakeRunner({}).runner);
    office.pause();
    expect(office.command('what works best?').agent).toBe('manager');
    const t = office.command('@analyst look at clip_0123abcd again');
    expect([t.agent, t.instructions, t.clips]).toEqual(['analyst', 'look at clip_0123abcd again', ['clip_0123abcd']]);
    expect(office.command('@hooks 5 titles').agent).toBe('hookmaster');
  });

  it('runs the chain: manager delegates, analyst learns, hook master leaves hooks to pick', async () => {
    const dir = tmp();
    const { runner, calls } = fakeRunner({
      manager: () => ({ reply: 'On it', delegate: [{ to: 'analyst', title: 'Study the clips', instructions: 'Compare all clips' }, { to: 'hookmaster', title: 'Hooks for the next clip', instructions: '3 hooks' }] }),
      analyst: (p) => {
        const id = /"id": "(clip_[0-9a-f]+)"/.exec(p)![1];
        return { summary: 'Hooks with a number hold better', clipAnalyses: [{ clipId: id, summary: 'Lost viewers at 2s', weakestMetric: 'viewed vs swiped', whatWorked: 'topic' }], insights: [{ id: '', statement: 'Numbers in the hook help', evidence: [id], metric: 'viewedVsSwipedPct', confidence: 'low' }], retire: [], research: [{ title: 'First 2 seconds', body: 'Test audience...' }], question: '' };
      },
      hookmaster: () => ({ summary: 'Three options', forWhat: 'next clip', hooks: [{ text: '3 errores que te cuestan dinero', title: 'Errores', rationale: 'number', basedOn: [] }, { text: '¿Por qué nadie te dice esto?', title: 'Secreto', rationale: 'curiosity', basedOn: [] }], question: '' }),
    });
    const office = new Office(dir, runner);
    office.brain.addClip({ title: 'Clip one', views: 300, viewedVsSwipedPct: 52 });
    const handoffs: string[] = [];
    office.on('event', (e) => e.kind === 'handoff' && handoffs.push(`${e.agent}>${e.to}`));
    office.command('find out why my clips die and give me hooks');
    await settle(office);
    expect(calls.map((c) => c.agent)).toEqual(['manager', 'analyst', 'hookmaster']);
    expect(handoffs).toEqual(['manager>analyst', 'manager>hookmaster']);
    expect(office.brain.data.insights[0]!.statement).toMatch(/Numbers/);
    expect(office.brain.data.clips[0]!.analysis?.weakestMetric).toBe('viewed vs swiped');
    expect(office.usage?.fiveHour).toBe(0.2);
    const pick = office.inbox.find((i) => i.kind === 'pick_hooks')!;
    expect(pick.options).toHaveLength(2);
    expect(office.agents().find((a) => a.id === 'hookmaster')!.waiting).toBe(1);
    office.answer(pick.id, { picked: [pick.options![0]!.id] });
    expect(office.brain.data.hooks.map((h) => h.status)).toEqual(['picked', 'rejected']);
    // Everything survives a restart.
    const again = new Office(dir, runner);
    expect(again.tasks.filter((t) => t.state === 'done')).toHaveLength(3);
    expect(again.brain.data.hooks).toHaveLength(2);
  });

  it('new clip data goes to the analyst, merged while it waits', () => {
    const office = new Office(tmp(), fakeRunner({}).runner);
    office.pause();
    const a = office.brain.addClip({ title: 'A' });
    const b = office.brain.addClip({ title: 'B' });
    office.newClips([a.id]);
    office.newClips([b.id]);
    const t = office.tasks.filter((x) => x.agent === 'analyst');
    expect(t).toHaveLength(1);
    expect(t[0]!.clips).toEqual([a.id, b.id]);
    expect(promptFor(t[0]!, office.brain)).toContain('"title": "B"');
  });

  it('pause holds the queue; stop all kills running agents at once; resume carries on', async () => {
    let release: () => void = () => {};
    const runner: Runner = ({ signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')));
        release = () => resolve({ reply: 'done', delegate: [] });
      });
    const office = new Office(tmp(), runner);
    office.pause();
    office.command('one');
    office.command('@analyst two');
    expect(office.tasks.every((t) => t.state === 'queued')).toBe(true);
    office.resume();
    expect(office.agents().filter((a) => a.taskId)).toHaveLength(2);
    office.stopAll();
    await settle(office);
    expect(office.paused).toBe(true);
    expect(office.tasks.map((t) => t.state)).toEqual(['stopped', 'stopped']);
    office.retry(office.tasks[0]!.id);
    expect(office.tasks[0]!.state).toBe('queued'); // still paused
    office.resume();
    release();
    await settle(office);
    expect(office.tasks[0]!.state).toBe('done');
  });

  it('chat attachments: passed along on hand-off, text inlined, clips read from a screenshot go into the brain', async () => {
    const { runner, calls } = fakeRunner({
      manager: () => ({ reply: 'Iker will log these', delegate: [{ to: 'analyst', title: 'Log the attached stats', instructions: 'Add the clips from the files' }] }),
      analyst: () => ({
        summary: 'Two new clips; the question hook held better',
        addClips: [
          { fromFile: 'tiktok stats.png', title: '¿Sabías esto?', platform: 'tiktok', hook: '¿Sabías esto?', project: '', postedAt: '', lengthS: 31, views: 2300, avgViewPct: null, viewedVsSwipedPct: null, avgWatchS: 12.4, completionPct: 18, likes: 90, comments: null, shares: 7, saves: null, subsGained: null, notes: '', summary: 'Held to 12 s', weakestMetric: 'completion', whatWorked: 'question hook' },
          { fromFile: 'export.csv', title: 'Sin título', platform: 'youtube', hook: '', project: '', postedAt: '', lengthS: null, views: 400, avgViewPct: 41, viewedVsSwipedPct: 55, avgWatchS: null, completionPct: null, likes: null, comments: null, shares: null, saves: null, subsGained: null, notes: '', summary: 'Swiped early', weakestMetric: 'viewed vs swiped', whatWorked: '' },
        ],
        clipAnalyses: [],
        insights: [{ id: '', statement: 'Question hooks hold longer', evidence: ['new:1', 'new:2'], metric: 'avgWatchS', confidence: 'low' }],
        retire: [],
        research: [],
        question: '',
      }),
    });
    const office = new Office(tmp(), runner);
    const png = office.brain.saveAttachment('tiktok stats.png', Buffer.from('png bytes'));
    const csv = office.brain.saveAttachment('export.csv', Buffer.from('title,views\nSin título,400'));
    expect(() => office.brain.saveAttachment('virus.exe', Buffer.from('x'))).toThrow(/can't attach/);
    expect(() => office.command('look', ['att_00000000'])).toThrow(/no attachment/);
    office.command('', [png.id, csv.id]);
    await settle(office);
    const [mgr, analyst] = office.tasks;
    expect(mgr!.title).toMatch(/📎 2/);
    expect(analyst!.attachments?.map((a) => a.name)).toEqual(['tiktok stats.png', 'export.csv']);
    const prompt = calls.find((c) => c.agent === 'analyst')!.prompt;
    expect(prompt).toContain('Sin título,400'); // CSV inlined
    expect(prompt).toMatch(/tiktok stats\.png" \(image\): open .*uploads.* with the Read tool/);
    const clips = office.brain.data.clips;
    expect(clips.map((c) => c.title)).toEqual(['¿Sabías esto?', 'Sin título']);
    expect(clips[0]!.metrics).toEqual({ views: 2300, avgWatchS: 12.4, completionPct: 18, likes: 90, shares: 7 });
    expect(clips[0]!.screenshots).toHaveLength(1); // the screenshot it came from
    expect(clips[1]!.screenshots).toHaveLength(0); // a CSV is not a screenshot
    expect(clips[0]!.analysis?.whatWorked).toBe('question hook');
    expect(office.brain.data.insights[0]!.evidence).toEqual([clips[0]!.id, clips[1]!.id]);
    expect(office.inbox.find((i) => i.title === 'Analytics report')!.body).toMatch(/Added 2 clips/);
  });

  it('pauses itself near the plan limit', async () => {
    const runner: Runner = async ({ onUsage }) => {
      onUsage({ fiveHour: 0.93 });
      return { reply: 'ok', delegate: [] };
    };
    const office = new Office(tmp(), runner);
    office.command('a');
    await settle(office);
    expect(office.paused).toBe(true);
    expect(office.events.some((e) => e.kind === 'control' && /93%/.test(e.text))).toBe(true);
  });

  it('the developer works on its own: asks only what it must, reports done, iterates in the same conversation', async () => {
    const seen: Array<{ prompt: string; cwd: string; resume?: string; tools?: string[]; allowed?: string[]; system: string }> = [];
    const done = (summary: string, extra: Record<string, unknown> = {}) => ({ status: 'done', summary, question: '', assumptions: ['Kept 0.8 s ease-out'], filesChanged: ['src/reframe/motion.ts', 'tests/motion.test.ts'], tests: 'motion.test.ts passed, tsc clean', passed: true, restart: 'review', howToTry: 'Re-render a podcast clip', proposals: [], ...extra });
    const answers = [
      () => ({ status: 'question', summary: 'One choice needed, lord.', question: '1. New default: 1.25 (today) or 1.35?', assumptions: [], filesChanged: [], tests: '', passed: true, restart: 'none', howToTry: '', proposals: [] }),
      () => done('Hook zoom option added, default 1.35.', { proposals: [{ title: 'Captions from frame 0', why: 'ins_1: silent openings lose viewers', files: ['src/captions.ts'], plan: '1. start captions at 0', risk: 'low' }] }),
      () => done('Default is now 1.3.'),
      () => done('Captions start at frame 0.'),
    ];
    let n = 0;
    const runner: Runner = async ({ agent, prompt, cwd, resume, onSession }) => {
      seen.push({ prompt, cwd, resume, tools: agent.tools, allowed: agent.allowedTools, system: agent.system });
      onSession?.(`sess-${n + 1}`);
      return answers[n++]!();
    };
    const repo = tmp();
    const office = new Office(tmp(), runner, repo);
    expect(office.command('@dev add a stronger opening zoom').agent).toBe('developer');
    await settle(office);
    // It works in the repo with edit rights limited to the engine, the tests and the typecheck.
    expect(seen[0]).toMatchObject({ cwd: repo, resume: undefined });
    expect(seen[0]!.system).toMatch(/The clipper engine: a map/);
    expect(seen[0]!.tools).toContain('Edit');
    expect(seen[0]!.allowed).toEqual(expect.arrayContaining(['Edit(src/**)', 'Write(tests/**)', 'Edit(profiles/**)']));
    expect(seen[0]!.allowed!.filter((t) => t.startsWith('Bash(')).every((t) => /vitest|tsc/.test(t))).toBe(true);
    expect(seen[0]!.allowed).not.toContain('Bash');

    // A critical doubt: a question in the inbox; the answer continues the same conversation.
    const q = office.inbox.find((i) => i.kind === 'question')!;
    expect(q.title).toBe('Alexey needs you: add a stronger opening zoom');
    expect(q.body).toMatch(/1.25 \(today\) or 1.35/);
    office.answer(q.id, { text: '1.35' });
    await settle(office);
    expect(seen[1]).toMatchObject({ resume: 'sess-1' });
    expect(seen[1]!.prompt).toMatch(/the human replied:\n1.35/);

    // Done: a report with what changed; an unasked idea waits for approval.
    const report = office.inbox.find((i) => i.kind === 'report' && i.state === 'open')!;
    expect(report.title).toMatch(/^Done: /);
    expect(report.body).toMatch(/default 1.35[\s\S]*• Kept 0.8 s ease-out[\s\S]*src\/reframe\/motion.ts[\s\S]*✅[\s\S]*Restart the review server[\s\S]*Reply to iterate or fix/);
    const idea = office.inbox.find((i) => i.kind === 'approve_change')!;
    expect(idea.options!.map((o) => o.label)).toEqual(['Captions from frame 0']);

    // Testing it and asking for a fix: same conversation again.
    office.answer(report.id, { text: 'make it 1.3' });
    await settle(office);
    expect(seen[2]).toMatchObject({ resume: 'sess-2' });

    // Approving the idea starts a new piece of work with its plan.
    office.answer(idea.id, { picked: ['chg1'] });
    await settle(office);
    expect(seen[3]!.resume).toBeUndefined();
    expect(seen[3]!.prompt).toMatch(/Build: Captions from frame 0[\s\S]*1. start captions at 0/);
    expect(office.tasks.filter((t) => t.agent === 'developer').every((t) => t.state === 'done')).toBe(true);
    expect(office.snapshot().agents.find((a) => a.id === 'developer')?.name).toBe('Alexey');
  });

  it('the art director works in brands/, renders the mascot, and shows its work in the inbox', async () => {
    let seen: { allowed?: string[]; system: string } | null = null;
    const runner: Runner = async ({ agent }) => {
      seen = { allowed: agent.allowedTools, system: agent.system };
      return {
        status: 'done',
        summary: 'Meet Bombi, lord.',
        question: '',
        decisions: ['Bulb body, bill as a cape'],
        media: ['brands/ingenio-empresario/mascot/sheet.png', 'brands/ingenio-empresario/mascot/poses/wave.webm', '../.env', 'brands/x/../../.env.png', 'src/cli.ts'],
        filesChanged: ['brands/ingenio-empresario/mascot/mascot.js'],
      };
    };
    const office = new Office(tmp(), runner, tmp());
    expect(office.command('@art make a mascot from the logo').agent).toBe('artdirector');
    await settle(office);
    expect(seen!.allowed).toEqual(expect.arrayContaining(['Edit(brands/**)', 'Write(brands/**)']));
    expect(seen!.allowed!.filter((t) => t.startsWith('Bash(')).every((t) => /src\/cli\.ts mascot \*\)$/.test(t))).toBe(true);
    expect(seen!.system).toMatch(/const POSES/);
    const done = office.inbox.find((i) => i.from === 'artdirector')!;
    expect(done.title).toBe('Done: make a mascot from the logo');
    expect(done.media).toEqual(['brands/ingenio-empresario/mascot/sheet.png', 'brands/ingenio-empresario/mascot/poses/wave.webm']);
    expect(office.snapshot().agents.map((a) => a.name)).toContain('Ksenia');
  });
});

describe('the office server', () => {
  it('serves brand files (the art director’s work) and nothing outside brands/', async () => {
    const brands = tmp();
    fs.mkdirSync(path.join(brands, 'b', 'mascot'), { recursive: true });
    fs.writeFileSync(path.join(brands, 'b', 'mascot', 'sheet.png'), 'png');
    const srv = await startOfficeServer({ port: 0, dataDir: tmp(), brandsDir: brands, runner: async () => ({}) });
    try {
      const base = `http://127.0.0.1:${srv.port}`;
      expect((await fetch(`${base}/brands/b/mascot/sheet.png`)).status).toBe(200);
      expect((await fetch(`${base}/brands/b/mascot`)).status).toBe(404);
      expect((await fetch(`${base}/brands/..%2F..%2Fpackage.json`)).status).toBe(404);
    } finally {
      await srv.close();
    }
  });

  it('serves the page, the state, imports a sheet and takes the stop button', async () => {
    const { runner } = fakeRunner({ analyst: () => ({ summary: 's', clipAnalyses: [], insights: [], retire: [], research: [], question: '' }) });
    const srv = await startOfficeServer({ port: 0, dataDir: tmp(), runner });
    const base = `http://127.0.0.1:${srv.port}`;
    const call = async (method: string, url: string, body?: unknown) => {
      const res = await fetch(base + url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
      return { status: res.status, body: (await res.json().catch(() => null)) as any };
    };
    try {
      expect(await (await fetch(`${base}/`)).text()).toContain('Stop all');
      expect((await fetch(`${base}/web/office.js`)).headers.get('content-type')).toMatch(/javascript/);
      await call('POST', '/api/control', { action: 'pause' });
      const imp = await call('POST', '/api/brain/import', { csv: 'title,views\nUno,10\n,5', platform: 'youtube' });
      expect(imp.body.added).toHaveLength(1);
      expect(imp.body.skipped[0]).toMatch(/row 3/);
      const state = (await call('GET', '/api/state')).body;
      expect(state.paused).toBe(true);
      expect(state.tasks[0].agent).toBe('analyst');
      const clipId = imp.body.added[0];
      const png = 'data:image/png;base64,' + Buffer.from('fake').toString('base64');
      const shot = await call('POST', `/api/brain/clips/${clipId}/screenshots`, { data: png, analyze: false });
      expect((await fetch(base + shot.body.url)).status).toBe(200);
      expect((await call('POST', '/api/brain/clips', { views: 3 })).status).toBe(400);
      const att = await call('POST', '/api/attachments', { name: 'stats.csv', data: `data:text/csv;base64,${Buffer.from('title,views\nA,1').toString('base64')}` });
      expect(att.status).toBe(201);
      expect(await (await fetch(base + att.body.url)).text()).toContain('A,1');
      expect((await call('POST', '/api/attachments', { name: 'x.exe', data: 'data:application/octet-stream;base64,AA==' })).status).toBe(400);
      const sent = await call('POST', '/api/command', { text: '@analyst log this', attachments: [att.body.id] });
      expect(sent.body.attachments[0].name).toBe('stats.csv');
      expect((await call('POST', '/api/control', { action: 'stop' })).body.paused).toBe(true);
      expect((await call('POST', '/api/control', { action: 'nope' })).status).toBe(400);
      expect((await fetch(`${base}/uploads/..%2F..%2Fpackage.json`)).status).toBe(404);
    } finally {
      await srv.close();
    }
  });
});
