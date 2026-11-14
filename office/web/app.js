import { OfficeScene } from './office.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const NAMES = { manager: 'Pedro', analyst: 'Milkovich', hookmaster: 'Anna', developer: 'Alexey', artdirector: 'Ksenia', you: 'You' };
const METRICS = {
  views: 'Views',
  avgViewPct: 'Avg % viewed',
  viewedVsSwipedPct: 'Viewed vs swiped %',
  avgWatchS: 'Avg watch (s)',
  completionPct: 'Watched full %',
  likes: 'Likes',
  comments: 'Comments',
  shares: 'Shares',
  saves: 'Saves',
  subsGained: 'Subs/followers +',
};

const app = { state: null, brain: null, brainStale: true, tab: 'inbox', agent: null, lastInbox: null };

async function api(method, url, body) {
  const res = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data;
}

let toastTimer;
function toast(msg, error = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = error ? 'toast error' : 'toast';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4000);
}

const ago = (iso) => {
  if (!iso) return '';
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 60 ? `${s}s ago` : s < 3600 ? `${Math.floor(s / 60)}m ago` : s < 86400 ? `${Math.floor(s / 3600)}h ago` : new Date(iso).toLocaleDateString();
};
const clock = (iso) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

// ------------------------------------------------------------ the office scene

const scene = new OfficeScene($('office'), $('overlay'), {
  onAgentClick: (id) => {
    app.agent = id;
    scene.selected = id;
    $('agentTab').hidden = false;
    showTab('agent');
  },
  onTrayClick: () => showTab('inbox'),
  onScreenClick: () => showTab('brain'),
});

// ------------------------------------------------------------ live connection

function connect() {
  const es = new EventSource('/api/stream');
  es.addEventListener('state', (e) => render(JSON.parse(e.data)));
  es.addEventListener('event', (e) => onEvent(JSON.parse(e.data)));
  es.addEventListener('brain', () => {
    app.brainStale = true;
    if (app.tab === 'brain') loadBrain();
  });
  es.onerror = () => {
    $('officeState').textContent = 'reconnecting…';
    $('officeState').className = 'state-chip';
  };
}

function onEvent(e) {
  $('ticker').textContent = `${clock(e.at)} · ${e.text}`;
  if (e.kind === 'handoff' && e.agent && e.to) scene.handoff(e.agent, e.to);
  if (e.kind === 'notice') {
    toast(e.text);
    if (e.agent) scene.deliver(e.agent);
    setTimeout(() => ping(e), 400); // after the state with the new inbox item arrives
  }
  if (e.kind === 'control') toast(e.text, e.level !== 'info');
  if (e.level === 'error') toast(e.text, true);
}

// Desktop pings: an agent left you something (a question, a finished job) while you look elsewhere.
const pingsOn = () => 'Notification' in window && Notification.permission === 'granted' && localGet('pings') !== 'off';
function localGet(k) {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
}
function localSet(k, v) {
  try {
    localStorage.setItem(k, v);
  } catch {
    /* private mode */
  }
}
function renderPingBtn() {
  const b = $('pingBtn');
  if (!('Notification' in window)) return (b.hidden = true);
  b.textContent = pingsOn() ? '🔔 Pings on' : Notification.permission === 'denied' ? '🔕 Pings blocked' : '🔕 Pings off';
  b.title = Notification.permission === 'denied' ? 'Notifications are blocked for this page in the browser settings' : 'Desktop notifications when an agent needs you or finishes';
}
$('pingBtn').addEventListener('click', async () => {
  if (pingsOn()) localSet('pings', 'off');
  else {
    if (Notification.permission === 'default') await Notification.requestPermission();
    localSet('pings', 'on');
  }
  renderPingBtn();
});
renderPingBtn();
function ping(e) {
  if (!pingsOn() || document.hasFocus()) return;
  const item = app.state?.inbox?.find((i) => i.from === e.agent);
  const n = new Notification(`${NAMES[e.agent] ?? 'The office'}${item ? `: ${item.title}` : ''}`, { body: item?.body?.slice(0, 160) || e.text, tag: `office-${e.id}` });
  n.onclick = () => {
    window.focus();
    n.close();
  };
}

// ------------------------------------------------------------ rendering

function render(s) {
  app.state = s;
  scene.setState(s);
  const running = s.agents.filter((a) => a.state === 'thinking' || a.state === 'writing').length;
  $('officeState').textContent = s.paused ? '⏸ Paused' : running ? `● Working (${running})` : '● Ready';
  $('officeState').className = `state-chip ${s.paused ? 'paused' : 'working'}`;
  $('pauseBtn').hidden = s.paused;
  $('resumeBtn').hidden = !s.paused;
  const u = s.usage?.fiveHour;
  $('usageBar').style.width = u != null ? `${Math.round(u * 100)}%` : '0';
  $('usageBar').className = u >= 0.9 ? 'full' : u >= 0.7 ? 'high' : '';
  $('usageText').textContent = u != null ? `${Math.round(u * 100)}% of 5h${s.usage.sevenDay != null ? ` · ${Math.round(s.usage.sevenDay * 100)}% wk` : ''}` : 'no data yet';
  $('inboxCount').hidden = !s.inbox.length;
  $('inboxCount').textContent = s.inbox.length;
  document.title = s.inbox.length ? `(${s.inbox.length}) The Office` : 'The Office';
  $('counts').textContent = `${s.counts.clips} clips · ${s.counts.insights} insights · ${s.counts.hooks} hooks`;
  // Re-render the inbox only when it changed (keeps what you typed / ticked).
  const inboxKey = JSON.stringify(s.inbox.map((i) => i.id)) + s.answered.length;
  if (inboxKey !== app.lastInbox) {
    app.lastInbox = inboxKey;
    renderInbox();
  }
  if (app.tab === 'tasks') renderTasks();
  if (app.tab === 'log') renderLog();
  if (app.tab === 'agent') renderAgent();
}

function renderInbox() {
  const s = app.state;
  $('inboxList').innerHTML = s.inbox.length ? s.inbox.map(inboxCard).join('') : '<p class="empty">Nothing waiting for you. Agents leave hooks to pick, reports and questions here.</p>';
  $('answeredList').innerHTML = s.answered
    .map((i) => `<div class="card"><div class="card-head"><span class="card-title">${esc(i.title)}</span><span class="meta">${esc(NAMES[i.from])} · ${i.state} ${ago(i.answeredAt)}</span></div>${i.answer?.text ? `<div class="body">You: ${esc(i.answer.text)}</div>` : ''}${i.answer?.picked ? `<div class="meta">Picked ${i.answer.picked.length}</div>` : ''}</div>`)
    .join('');
}

/** Pictures and clips an agent wants you to look at (the art director's sheets and poses). */
function mediaHtml(i) {
  if (!i.media?.length) return '';
  const v = encodeURIComponent(i.at);
  return `<div class="media">${i.media
    .map((m) => {
      const url = `/${m.split('/').map(encodeURIComponent).join('/')}?v=${v}`;
      return m.endsWith('.webm') ? `<video src="${url}" autoplay loop muted playsinline title="${esc(m)}"></video>` : `<a href="${url}" target="_blank" title="${esc(m)}"><img src="${url}" alt="${esc(m)}"></a>`;
    })
    .join('')}</div>`;
}

function inboxCard(i) {
  const head = `<div class="card-head"><span class="card-title">${esc(i.title)}</span><span class="from">${esc(NAMES[i.from])} · ${ago(i.at)}</span></div>`;
  const opts = () => (i.options || []).map((o) => `<label class="opt"><input type="checkbox" value="${esc(o.id)}"><span><div class="label">${esc(o.label)}</div>${o.detail ? `<div class="detail">${esc(o.detail)}</div>` : ''}</span></label>`).join('');
  if (i.kind === 'pick_hooks')
    return `<div class="card" data-inbox="${i.id}">${head}<div class="body">${esc(i.body)}</div>${mediaHtml(i)}
      ${opts()}
      <input type="text" placeholder="Optional: tell Anna what to change (sends her a new task)">
      <div class="row"><button class="btn sm" data-dismiss>Dismiss</button><button class="btn sm primary" data-pick>Use the ticked ones</button></div></div>`;
  if (i.kind === 'approve_change')
    return `<div class="card" data-inbox="${i.id}" data-kind="change">${head}<div class="body">${esc(i.body)}</div>${mediaHtml(i)}
      ${opts()}
      <input type="text" placeholder="Optional: a note for Alexey (or, with nothing ticked, ask for something else)">
      <div class="row"><button class="btn sm" data-dismiss>Not now</button><button class="btn sm primary" data-pick>Build the ticked ones</button></div></div>`;
  if (i.kind === 'question')
    return `<div class="card" data-inbox="${i.id}">${head}<div class="body">${esc(i.body)}</div>${mediaHtml(i)}<textarea rows="2" placeholder="Your answer"></textarea><div class="row"><button class="btn sm" data-dismiss>Dismiss</button><button class="btn sm primary" data-reply>Answer</button></div></div>`;
  return `<div class="card" data-inbox="${i.id}">${head}<div class="body">${esc(i.body)}</div>${mediaHtml(i)}<input type="text" placeholder="Optional: reply or ask a follow-up"><div class="row"><button class="btn sm" data-reply>Reply</button><button class="btn sm primary" data-dismiss>Got it</button></div></div>`;
}

$('inboxList').addEventListener('click', async (e) => {
  const btn = e.target.closest('button');
  const card = e.target.closest('[data-inbox]');
  if (!btn || !card) return;
  const id = card.dataset.inbox;
  const text = card.querySelector('textarea, input[type=text]')?.value.trim() || undefined;
  try {
    if (btn.hasAttribute('data-pick')) {
      const picked = [...card.querySelectorAll('input[type=checkbox]:checked')].map((x) => x.value);
      const change = card.dataset.kind === 'change';
      const who = change ? 'Alexey' : 'Anna';
      if (!picked.length && !text) return toast(`Tick at least one, or tell ${who} what to change`, true);
      await api('POST', `/api/inbox/${id}`, { picked, text });
      toast(!picked.length ? `Sent to ${who}` : change ? `Alexey is building ${picked.length} change${picked.length === 1 ? '' : 's'}` : `Saved ${picked.length} hook${picked.length === 1 ? '' : 's'} to the brain`);
    } else if (btn.hasAttribute('data-reply')) {
      if (!text) return toast('Write something first', true);
      await api('POST', `/api/inbox/${id}`, { text });
      toast('Sent');
    } else if (btn.hasAttribute('data-dismiss')) {
      await api('POST', `/api/inbox/${id}`, { dismiss: true });
    }
  } catch (err) {
    toast(err.message, true);
  }
});

function renderTasks() {
  const s = app.state;
  $('taskList').innerHTML = s.tasks.length
    ? s.tasks
        .map(
          (t) => `<div class="card"><div class="card-head"><span class="card-title">${esc(t.title)}</span><span class="task-state ${t.state}">${t.state}</span></div>
      <div class="meta">${esc(NAMES[t.from])} → ${esc(NAMES[t.agent])} · ${ago(t.createdAt)}${t.finishedAt && t.startedAt ? ` · took ${Math.round((Date.parse(t.finishedAt) - Date.parse(t.startedAt)) / 1000)}s` : ''}</div>
      ${t.attachments?.length ? `<div class="att-links">${t.attachments.map((a) => `<a href="/uploads/${encodeURIComponent(a.file)}" target="_blank" title="${esc(a.name)}">📎 ${esc(a.name)}</a>`).join('')}</div>` : ''}
      ${t.summary ? `<div class="body">${esc(t.summary)}</div>` : ''}${t.error ? `<div class="body" style="color:var(--danger)">${esc(t.error)}</div>` : ''}
      ${t.state === 'stopped' || t.state === 'error' ? `<div class="row"><button class="btn sm" data-retry="${t.id}">Retry</button></div>` : ''}
      ${t.state === 'queued' || t.state === 'running' ? `<div class="row"><button class="btn sm" data-cancel="${t.id}">Cancel</button></div>` : ''}</div>`,
        )
        .join('')
    : '<p class="empty">No tasks yet. Add clip stats in the Brain tab, or tell Pedro what you need below.</p>';
}
$('taskList').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  try {
    if (b.dataset.retry) await api('POST', `/api/tasks/${b.dataset.retry}/retry`);
    if (b.dataset.cancel) await api('POST', `/api/tasks/${b.dataset.cancel}/cancel`);
  } catch (err) {
    toast(err.message, true);
  }
});

function renderLog() {
  $('logList').innerHTML = app.state.events.map((e) => `<div class="${e.level}"><time>${clock(e.at)}</time>${esc(e.text)}</div>`).join('') || '<p class="empty">Quiet so far.</p>';
}

function renderAgent() {
  const a = app.state.agents.find((x) => x.id === app.agent);
  if (!a) return;
  const doing = { thinking: 'Thinking', writing: `Writing (${a.chars.toLocaleString()} characters)`, idle: 'Free', error: 'Last task failed' }[a.state];
  const tasks = app.state.tasks.filter((t) => t.agent === a.id).slice(0, 8);
  const html = `<div class="card"><div class="card-head"><span class="card-title">${esc(a.name)} · ${esc(a.role)}</span><span class="task-state ${a.state === 'error' ? 'error' : a.taskId ? 'running' : 'done'}">${esc(doing)}</span></div>
    ${a.taskTitle ? `<div class="body">Now: ${esc(a.taskTitle)}</div>` : ''}
    ${a.said ? `<div class="body">Last said: “${esc(a.said)}”</div>` : ''}
    <div class="meta">${a.queued} queued · ${a.waiting} waiting for you</div>
    <form class="row" data-direct style="justify-content:stretch"><input type="text" placeholder="Give ${esc(a.name)} a task directly"><button class="btn sm primary">Send</button></form></div>
    <h3>Recent tasks</h3>${tasks.map((t) => `<div class="card"><div class="card-head"><span class="card-title">${esc(t.title)}</span><span class="task-state ${t.state}">${t.state}</span></div>${t.summary ? `<div class="body">${esc(t.summary)}</div>` : ''}${t.error ? `<div class="body" style="color:var(--danger)">${esc(t.error)}</div>` : ''}</div>`).join('') || '<p class="empty">None yet.</p>'}`;
  const card = $('agentCard');
  // Keep a half-typed direct message.
  const typing = card.querySelector('[data-direct] input')?.value;
  if (card.dataset.html !== html) {
    card.innerHTML = html;
    card.dataset.html = html;
    if (typing) card.querySelector('[data-direct] input').value = typing;
  }
}
$('agentCard').addEventListener('submit', async (e) => {
  e.preventDefault();
  const input = e.target.querySelector('input');
  const text = input.value.trim();
  if (!text) return;
  const alias = { manager: 'manager', analyst: 'analyst', hookmaster: 'hooks', developer: 'dev', artdirector: 'art' }[app.agent];
  try {
    await api('POST', '/api/command', { text: `@${alias} ${text}` });
    input.value = '';
    toast(`Sent to ${NAMES[app.agent]}`);
  } catch (err) {
    toast(err.message, true);
  }
});

// ------------------------------------------------------------ the brain

async function loadBrain() {
  try {
    app.brain = await api('GET', '/api/brain');
    app.brainStale = false;
    renderBrain();
  } catch (err) {
    toast(err.message, true);
  }
}

function renderBrain() {
  const b = app.brain;
  const active = b.insights.filter((i) => i.status === 'active');
  $('insCount').textContent = `(${active.length})`;
  $('insightList').innerHTML = active.length
    ? active
        .slice()
        .reverse()
        .map((i) => `<div class="card"><div class="card-head"><span class="conf ${i.confidence}">${i.confidence}</span><span class="meta">${esc(i.metric || '')} · ${i.evidence.length} clip${i.evidence.length === 1 ? '' : 's'} · ${ago(i.updatedAt)}</span></div><div class="body">${esc(i.statement)}</div><div class="row"><button class="btn sm" data-retire="${i.id}">Retire</button></div></div>`)
        .join('')
    : '<p class="empty">No insights yet: add a few clips and the analyst will start.</p>';
  $('clipCount').textContent = `(${b.clips.length})`;
  $('clipList').innerHTML = b.clips.length
    ? b.clips
        .slice()
        .reverse()
        .map(
          (c) => `<div class="card"><div class="card-head"><span class="card-title">${esc(c.title)}</span><span class="meta">${esc(c.platform)}${c.project ? ` · ${esc(c.project)}` : ''}</span></div>
      ${c.hook ? `<div class="meta">Hook: “${esc(c.hook)}”</div>` : ''}
      <div class="metrics">${Object.entries(c.metrics).map(([k, v]) => `<span>${esc(METRICS[k] || k)} <b>${v.toLocaleString()}</b></span>`).join('')}${c.lengthS ? `<span>Length <b>${c.lengthS}s</b></span>` : ''}</div>
      ${c.analysis ? `<div class="body">🔎 ${esc(c.analysis.summary)}${c.analysis.weakestMetric ? `\nWeakest: ${esc(c.analysis.weakestMetric)}` : ''}${c.analysis.whatWorked ? `\nWorked: ${esc(c.analysis.whatWorked)}` : ''}</div>` : '<div class="meta">Not analyzed yet</div>'}
      ${c.screenshots.length ? `<div class="shots">${c.screenshots.map((s) => `<a href="${s.url}" target="_blank"><img src="${s.url}" alt="screenshot"></a>`).join('')}</div>` : ''}
      <div class="row"><span class="meta" style="margin-right:auto">${esc(c.id)}</span><label class="btn sm">📷 Add screenshot<input type="file" accept="image/png,image/jpeg,image/webp" data-shot="${c.id}" hidden></label><button class="btn sm" data-hooks="${c.id}">Hooks for this</button><button class="btn sm" data-del="${c.id}" title="Delete">🗑</button></div></div>`,
        )
        .join('')
    : '<p class="empty">No clips yet.</p>';
  $('hookCount').textContent = `(${b.hooks.length})`;
  $('hookList').innerHTML = b.hooks.length
    ? b.hooks
        .slice()
        .reverse()
        .slice(0, 40)
        .map((h) => `<div class="card hook ${h.status}"><div class="card-head"><span class="card-title">${esc(h.text)}</span><span class="meta">${h.status}</span></div>${h.title ? `<div class="meta">Title: ${esc(h.title)}</div>` : ''}<div class="meta">${esc(h.forWhat)} · ${esc(h.rationale)}</div></div>`)
        .join('')
    : '<p class="empty">No hooks yet.</p>';
  $('researchList').innerHTML = b.research.length
    ? b.research
        .slice()
        .reverse()
        .map((n) => `<details class="card"><summary class="card-title">${esc(n.title)}</summary><div class="body">${esc(n.body)}</div></details>`)
        .join('')
    : '<p class="empty">No research notes yet.</p>';
}

$('tab-brain').addEventListener('click', async (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  try {
    if (b.dataset.retire) {
      await api('POST', `/api/brain/insights/${b.dataset.retire}/retire`);
    } else if (b.dataset.del) {
      if (!confirm('Delete this clip and its screenshots from the brain?')) return;
      await api('DELETE', `/api/brain/clips/${b.dataset.del}`);
    } else if (b.dataset.hooks) {
      const c = app.brain.clips.find((x) => x.id === b.dataset.hooks);
      await api('POST', '/api/command', { text: `@hooks Write 5 hooks and titles for ${c.id} ("${c.title}")` });
      toast('Anna is on it');
    }
  } catch (err) {
    toast(err.message, true);
  }
});
$('tab-brain').addEventListener('change', async (e) => {
  const input = e.target.closest('[data-shot]');
  if (!input || !input.files.length) return;
  try {
    for (const f of input.files) await uploadShot(input.dataset.shot, f, true);
    toast('Screenshot added: the analyst will look at it');
  } catch (err) {
    toast(err.message, true);
  }
});

const readAsDataUrl = (file) =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
async function uploadShot(clipId, file, analyze) {
  if (file.size > 8 * 1024 * 1024) throw new Error(`${file.name} is over 8 MB`);
  await api('POST', `/api/brain/clips/${clipId}/screenshots`, { data: await readAsDataUrl(file), analyze });
}

// Add clip dialog
$('metricFields').innerHTML = Object.entries(METRICS)
  .map(([k, label]) => `<label>${esc(label)}<input name="${k}" type="text" inputmode="decimal"></label>`)
  .join('') + '<label>Length (s)<input name="lengthS" type="text" inputmode="decimal"></label>';
$('addClipBtn').addEventListener('click', () => {
  $('clipForm').reset();
  $('clipDialog').showModal();
});
$('importBtn').addEventListener('click', () => {
  $('importForm').reset();
  $('importDialog').showModal();
});
document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => b.closest('dialog').close()));
$('clipForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const shots = fd.getAll('shots').filter((f) => f && f.size);
  const body = Object.fromEntries([...fd.entries()].filter(([k, v]) => k !== 'shots' && v !== ''));
  try {
    const clip = await api('POST', '/api/brain/clips', { ...body, analyze: !shots.length });
    for (const [i, f] of shots.entries()) await uploadShot(clip.id, f, i === shots.length - 1);
    $('clipDialog').close();
    toast('Added: Milkovich (analytics) will study it');
  } catch (err) {
    toast(err.message, true);
  }
});
$('importForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    const r = await api('POST', '/api/brain/import', { csv: fd.get('csv'), platform: fd.get('platform') || undefined, project: fd.get('project') || undefined });
    $('importDialog').close();
    toast(`Imported ${r.added.length} clip${r.added.length === 1 ? '' : 's'}${r.skipped.length ? ` (${r.skipped.length} skipped)` : ''}`, Boolean(r.skipped.length && !r.added.length));
  } catch (err) {
    toast(err.message, true);
  }
});

// ------------------------------------------------------------ tabs, controls, command bar

function showTab(name) {
  app.tab = name;
  document.querySelectorAll('.tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === name));
  document.querySelectorAll('.tab').forEach((t) => (t.hidden = t.id !== `tab-${name}`));
  if (name !== 'agent') scene.selected = null;
  if (!app.state) return;
  if (name === 'brain' && (app.brainStale || !app.brain)) loadBrain();
  if (name === 'tasks') renderTasks();
  if (name === 'log') renderLog();
  if (name === 'agent') {
    scene.selected = app.agent;
    renderAgent();
  }
}
document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));

const control = (action) => api('POST', '/api/control', { action }).catch((err) => toast(err.message, true));
$('pauseBtn').addEventListener('click', () => control('pause'));
$('resumeBtn').addEventListener('click', () => control('resume'));
$('stopBtn').addEventListener('click', () => control('stop'));

// ------------------------------------------------------------ attachments in the chat bar

const ATTACHABLE = { png: 'image', jpg: 'image', jpeg: 'image', webp: 'image', gif: 'image', pdf: 'pdf', csv: 'text', tsv: 'text', txt: 'text', md: 'text', json: 'text' };
const MAX_FILE = 15 * 1024 * 1024;
/** Files waiting to go with the next message: uploaded as soon as they are added. */
app.pending = [];
let attachSeq = 0;

function renderAttachments() {
  const strip = $('attachStrip');
  strip.hidden = !app.pending.length;
  strip.innerHTML = app.pending
    .map((a) => {
      const thumb = a.preview ? `<img src="${a.preview}" alt="">` : `<span class="icon">${a.kind === 'pdf' ? '📄' : '📊'}</span>`;
      const st = a.status === 'uploading' ? 'uploading…' : a.status === 'error' ? esc(a.error) : `${Math.max(1, Math.round(a.size / 1024))} KB`;
      return `<div class="att ${a.status}">${thumb}<div style="min-width:0"><div class="nm" title="${esc(a.name)}">${esc(a.name)}</div><div class="st">${st}</div></div><button type="button" data-unattach="${a.key}" aria-label="Remove ${esc(a.name)}">×</button></div>`;
    })
    .join('');
}

async function addFiles(files) {
  for (const file of files) {
    const name = file.name || `pasted-${Date.now()}.${(file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')}`;
    const ext = name.split('.').pop().toLowerCase();
    const kind = ATTACHABLE[ext];
    if (!kind) {
      toast(`${name}: attach images, PDF, CSV, TSV, TXT, MD or JSON`, true);
      continue;
    }
    if (file.size > MAX_FILE) {
      toast(`${name} is over 15 MB`, true);
      continue;
    }
    const item = { key: ++attachSeq, name, kind, size: file.size, status: 'uploading', preview: kind === 'image' ? URL.createObjectURL(file) : null };
    app.pending.push(item);
    renderAttachments();
    try {
      const att = await api('POST', '/api/attachments', { name, data: await readAsDataUrl(file) });
      Object.assign(item, { id: att.id, status: 'ready' });
    } catch (err) {
      Object.assign(item, { status: 'error', error: err.message });
    }
    renderAttachments();
  }
  $('cmd').focus();
}

$('attachInput').addEventListener('change', (e) => {
  addFiles([...e.target.files]);
  e.target.value = '';
});
$('attachStrip').addEventListener('click', (e) => {
  const b = e.target.closest('[data-unattach]');
  if (!b) return;
  const i = app.pending.findIndex((a) => a.key === Number(b.dataset.unattach));
  if (i >= 0) {
    if (app.pending[i].preview) URL.revokeObjectURL(app.pending[i].preview);
    app.pending.splice(i, 1);
  }
  renderAttachments();
});
// Paste screenshots straight from the clipboard (anywhere but the dialogs).
document.addEventListener('paste', (e) => {
  if (e.target.closest('dialog')) return;
  const files = [...(e.clipboardData?.files ?? [])];
  if (!files.length) return;
  e.preventDefault();
  addFiles(files);
});
// Drag files anywhere on the page.
let dragDepth = 0;
const hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes('Files');
window.addEventListener('dragenter', (e) => {
  if (!hasFiles(e) || document.querySelector('dialog[open]')) return;
  e.preventDefault();
  dragDepth++;
  $('dropZone').hidden = false;
});
window.addEventListener('dragover', (e) => {
  if (hasFiles(e) && !document.querySelector('dialog[open]')) e.preventDefault();
});
window.addEventListener('dragleave', (e) => {
  if (!hasFiles(e)) return;
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('dropZone').hidden = true;
});
window.addEventListener('drop', (e) => {
  if (!hasFiles(e) || document.querySelector('dialog[open]')) return;
  e.preventDefault();
  dragDepth = 0;
  $('dropZone').hidden = true;
  addFiles([...e.dataTransfer.files]);
});

$('cmdForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = $('cmd').value.trim();
  if (app.pending.some((a) => a.status === 'uploading')) return toast('Still uploading the files: one moment', true);
  const ready = app.pending.filter((a) => a.status === 'ready');
  if (!text && !ready.length) return;
  try {
    const t = await api('POST', '/api/command', { text, attachments: ready.map((a) => a.id) });
    $('cmd').value = '';
    for (const a of app.pending) if (a.preview) URL.revokeObjectURL(a.preview);
    app.pending = [];
    renderAttachments();
    toast(`${NAMES[t.agent]} got it${ready.length ? ` with ${ready.length} file${ready.length === 1 ? '' : 's'}` : ''}${app.state?.paused ? ' (the office is paused: press Resume)' : ''}`);
  } catch (err) {
    toast(err.message, true);
  }
});

connect();
