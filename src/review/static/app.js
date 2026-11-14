// Clipper review UI. Plain JS, no build step. Talks to /api/* on the same origin.
'use strict';

const $ = (id) => document.getElementById(id);
const state = {
  videos: [],
  videoId: null,
  data: null, // GET /api/videos/:id/clips
  selected: null, // clip id
  filter: 'all',
  mode: 'clip', // 'clip' | 'source'
  sourceStop: null, // stop source preview at this time
  pollTimer: null,
  // Search inside the video (left panel): query, mode, quick filter and the last answer.
  // sort: null = the mode's natural order (meaning query: best first; words/filters: time).
  search: { q: '', mode: 'meaning', filter: null, sort: null, seq: 0, timer: null, retry: null, last: null, forVideo: null, picked: -1 },
};
const searchActive = () => Boolean(state.search.q.trim() || state.search.filter);

// ------------------------------------------------------------ helpers

function fmt(s) {
  if (s == null || !isFinite(s)) return '–';
  const neg = s < 0;
  s = Math.abs(s);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const ss = sec.toFixed(1).padStart(4, '0');
  const out = h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
  return neg ? `-${out}` : out;
}
function fmtShort(s) {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h ? `${h}:${String(m).padStart(2, '0')}` : `${m}:00`;
}
function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}
let toastTimer = null;
function toast(msg, error = false) {
  const t = $('toast');
  t.textContent = msg;
  t.className = error ? 'toast error' : 'toast';
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), error ? 5000 : 2200);
}
async function api(method, url, body) {
  const res = await fetch(url, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `${res.status} ${res.statusText}`);
  return data;
}
/**
 * In-page replacement for window.prompt / window.confirm. Chrome returns null / false at once,
 * without showing anything, once "prevent this page from creating additional dialogs" was ticked
 * (and for background tabs), which made "＋ New project" and "Delete project" silently do nothing.
 * With `input` (a placeholder) resolves to the typed text or null; without it, to true / false.
 */
function ask({ title, text = '', input = null, ok = 'OK', danger = false }) {
  const d = $('askDialog');
  if (d.open) d.close();
  $('askTitle').textContent = title;
  $('askText').textContent = text;
  $('askText').hidden = !text;
  $('askField').hidden = input === null;
  $('askInput').value = '';
  $('askInput').placeholder = input ?? '';
  $('askInput').required = input !== null;
  $('askOk').textContent = ok;
  $('askOk').className = danger ? 'btn danger' : 'btn primary';
  d.returnValue = '';
  return new Promise((resolve) => {
    d.addEventListener(
      'close',
      () => {
        const yes = d.returnValue === 'ok';
        resolve(input === null ? yes : yes ? $('askInput').value : null);
      },
      { once: true },
    );
    d.showModal();
    (input === null ? $('askOk') : $('askInput')).focus();
  });
}
const askText = (title, placeholder) => ask({ title, input: placeholder });
const askConfirm = (title, text = '', opts = {}) => ask({ title, text, ...opts });
$('askCancel').addEventListener('click', () => $('askDialog').close());

/** dB -> loudness as % of the default (amplitude): +2.3 dB = 130%. */
const levelPct = (db) => Math.round(10 ** (db / 20) * 100);
function showLevel(input, out) {
  const db = Number(input.value);
  out.textContent = `${levelPct(db)}%${db ? ` (${db > 0 ? '+' : ''}${db} dB)` : ''}`;
}
const clips = () => (state.data ? state.data.clips : []);
const selectedClip = () => clips().find((c) => c.id === state.selected) || null;
const rankOf = (id) => clips().findIndex((c) => c.id === id) + 1;

// ------------------------------------------------------------ videos + jobs

// ------------------------------------------------------------ projects

function storedFilter() {
  try {
    return localStorage.getItem('clipper.project') || 'all';
  } catch {
    return 'all';
  }
}
state.projectFilter = storedFilter();
state.projects = [];

async function loadProjects() {
  const res = await api('GET', '/api/projects');
  state.projects = res.projects;
  const total = res.projects.reduce((s, p) => s + p.videos, 0) + res.unassigned;
  if (state.projectFilter !== 'all' && state.projectFilter !== 'unassigned' && !res.projects.some((p) => p.id === state.projectFilter)) {
    state.projectFilter = 'all';
  }
  $('projectSelect').innerHTML = [
    `<option value="all">All projects (${total})</option>`,
    ...res.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)} (${p.videos})</option>`),
    res.unassigned ? `<option value="unassigned">No project (${res.unassigned})</option>` : '',
    '<option value="__new">＋ New project…</option>',
  ].join('');
  $('projectSelect').value = state.projectFilter;
}

const inFilter = (v) =>
  state.projectFilter === 'all' || (state.projectFilter === 'unassigned' ? !v.project : v.project === state.projectFilter);

async function newProjectFlow() {
  const name = await askText('New project', 'Project name (e.g. Reental)');
  if (!name || !name.trim()) return null;
  try {
    const p = await api('POST', '/api/projects', { name: name.trim() });
    toast(`Project "${p.name}" created`);
    return p;
  } catch (e) {
    toast(e.message, true);
    return null;
  }
}

$('projectSelect').addEventListener('change', async (e) => {
  let value = e.target.value;
  if (value === '__new') {
    const p = await newProjectFlow();
    value = p ? p.id : state.projectFilter;
  }
  state.projectFilter = value;
  try {
    localStorage.setItem('clipper.project', value);
  } catch {
    /* private mode: just don't remember */
  }
  await loadProjects();
  await loadVideos();
  await loadClips();
});

$('moveProject').addEventListener('change', async (e) => {
  const v = currentVideo();
  if (!v) return;
  let project = e.target.value;
  if (project === '__new') {
    const p = await newProjectFlow();
    if (!p) {
      renderVideoStatus();
      return;
    }
    project = p.id;
  }
  try {
    await api('POST', `/api/videos/${v.videoId}/project`, { project: project || null });
    const name = state.projects.find((p) => p.id === project)?.name;
    toast(project ? `Moved to ${name || project}` : 'Removed from project');
    await loadProjects();
    await loadVideos();
  } catch (err) {
    toast(err.message, true);
  }
});

async function loadVideos() {
  state.videos = await api('GET', '/api/videos');
  const sel = $('videoSelect');
  const prev = state.videoId;
  const shown = state.videos.filter(inFilter);
  sel.innerHTML = shown
    .map((v) => {
      const extra = v.clipCount ? ` · ${v.reviewed}/${v.clipCount} reviewed` : '';
      return `<option value="${v.videoId}">${esc(v.filename)} · ${fmtShort(v.durationS)} · ${esc(v.status)}${extra}</option>`;
    })
    .join('');
  if (!shown.length) {
    sel.innerHTML = `<option>${state.videos.length ? 'No videos in this project yet' : 'No videos yet'} · use ＋ Add video</option>`;
    state.videoId = null;
    $('processBtn').disabled = true;
    renderVideoStatus();
    return;
  }
  const keep = shown.find((v) => v.videoId === prev);
  state.videoId = keep ? prev : shown[0].videoId;
  sel.value = state.videoId;
  renderVideoStatus();
}

// ------------------------------------------------------------ add video (YouTube)

async function openAddDialog() {
  try {
    const profiles = await api('GET', '/api/profiles');
    $('addProfile').innerHTML = profiles.map((p) => `<option value="${esc(p)}" ${p === 'podcast' ? 'selected' : ''}>${esc(p)}</option>`).join('');
  } catch (e) {
    toast(e.message, true);
    return;
  }
  const current = state.projects.some((p) => p.id === state.projectFilter) ? state.projectFilter : '';
  $('addProject').innerHTML = ['<option value="">No project</option>', ...state.projects.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`)].join('');
  $('addProject').value = current;
  $('addUrl').value = '';
  $('addDialog').showModal();
  $('addUrl').focus();
}

async function submitAdd(e) {
  e.preventDefault();
  const body = {
    url: $('addUrl').value.trim(),
    project: $('addProject').value || null,
    profile: $('addProfile').value,
    language: $('addLang').value.trim().toLowerCase() || null,
    process: $('addProcess').checked,
  };
  try {
    await api('POST', '/api/download', body);
    $('addDialog').close();
    toast('Download started: progress is shown under the header');
    watchJobs();
  } catch (err) {
    toast(err.message, true);
  }
}

// ------------------------------------------------------------ downloads strip (survives refresh)

const dl = { timer: null, seen: new Set(), dismissed: new Set(), notified: new Set() };

function dlText(j) {
  const proj = j.project ? state.projects.find((p) => p.id === j.project)?.name || j.project : null;
  const name = j.result ? j.result.filename : j.url;
  const pct = j.fraction != null ? ` ${Math.round(j.fraction * 100)}%` : '';
  let status;
  if (j.state === 'error') status = `failed: ${j.error}`;
  else if (j.state === 'done') status = j.stages.length ? 'added and processed' : 'added';
  else if (j.state === 'queued' || (j.stage === 'process' && j.label === 'waiting for the processing slot')) status = 'queued for processing (another job is running)';
  else if (j.stage === 'download') status = `${j.label || 'starting'}${pct}`;
  else status = `processing: ${j.label || j.stage}${pct}`;
  return { name, proj, status };
}

function renderDownloads(jobs) {
  const list = jobs.filter((j) => j.kind === 'download' && !dl.dismissed.has(j.id) && (j.state === 'running' || j.state === 'queued' || dl.seen.has(j.id)));
  const box = $('downloads');
  box.hidden = !list.length;
  box.innerHTML = list
    .map((j) => {
      const t = dlText(j);
      const fill = j.state === 'done' ? 100 : Math.round((j.fraction || 0) * 100);
      return `<div class="dl ${j.state}"><div class="what">${esc(t.name)}${t.proj ? `<small>→ ${esc(t.proj)}</small>` : ''} · <span>${esc(t.status)}</span></div>
        <div class="bar"><div class="bar-fill" style="width:${fill}%"></div></div>
        ${j.state === 'running' || j.state === 'queued' ? '<span></span>' : `<button class="x" data-dismiss="${j.id}" aria-label="Dismiss">×</button>`}</div>`;
    })
    .join('');
}

async function watchJobs() {
  if (dl.timer) return;
  const tick = async () => {
    let jobs;
    try {
      jobs = await api('GET', '/api/jobs');
    } catch {
      return; // server restarting: try again next tick
    }
    for (const j of jobs) if (j.kind === 'download' && (j.state === 'running' || j.state === 'queued')) dl.seen.add(j.id);
    renderDownloads(jobs);
    // A download just finished: refresh lists (keep the user's current selection) and say so once.
    for (const j of jobs) {
      if (j.kind !== 'download' || !dl.seen.has(j.id) || dl.notified.has(j.id) || (j.state !== 'done' && j.state !== 'error')) continue;
      dl.notified.add(j.id);
      if (j.state === 'error') toast(`Download failed: ${j.error}`, true);
      else toast(`Added ${j.result ? j.result.filename : 'video'}`);
      await loadProjects();
      await loadVideos();
      if (!state.data) await loadClips();
    }
    if (!jobs.some((j) => j.kind === 'download' && (j.state === 'running' || j.state === 'queued'))) {
      clearInterval(dl.timer);
      dl.timer = null;
    }
  };
  await tick();
  dl.timer = dl.timer ?? setInterval(tick, 1500);
}

$('downloads').addEventListener('click', (e) => {
  const x = e.target.closest('[data-dismiss]');
  if (!x) return;
  dl.dismissed.add(x.dataset.dismiss);
  x.closest('.dl').remove();
  if (!$('downloads').children.length) $('downloads').hidden = true;
});

// ------------------------------------------------------------ export approved clips

function fmtSize(bytes) {
  return bytes > 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.round(bytes / 1024)} KB`;
}

let shownExport = null;

function renderExport(batch, title) {
  shownExport = batch;
  $('exportTitle').textContent = title;
  $('exportPath').textContent = batch && batch.path ? batch.path : '';
  $('copyPath').hidden = $('openFolder').hidden = !(batch && batch.path);
  $('exportFiles').innerHTML = batch && batch.files.length
    ? batch.files
        .map(
          (f) => `<li>${f.thumb ? `<img src="${f.thumb}" alt="">` : ''}<span class="name">${esc(f.name)}${
            f.clipTitle && f.clipTitle !== f.name.replace(/\.mp4$/, '') ? `<small class="clip-title">Clip: ${esc(f.clipTitle)}</small>` : ''
          }</span>
            <span class="size">${fmtSize(f.sizeBytes)}</span><a class="btn sm" href="${f.url}" download>⬇ Download</a></li>`,
        )
        .join('')
    : '<li class="empty-ov">No files.</li>';
  const m = $('exportManifest');
  m.hidden = !(batch && batch.manifestUrl);
  if (batch && batch.manifestUrl) m.href = batch.manifestUrl;
}

async function renderPastExports() {
  try {
    const list = await api('GET', `/api/exports?videoId=${encodeURIComponent(state.videoId || '')}`);
    $('pastExports').hidden = !list.length;
    $('pastList').innerHTML = list
      .map((b, i) => `<li><button data-past="${i}">exports/${esc(b.name)}</button> · ${b.files.length} clip${b.files.length === 1 ? '' : 's'}</li>`)
      .join('');
    $('pastList').onclick = (e) => {
      const btn = e.target.closest('[data-past]');
      if (btn) {
        const b = list[Number(btn.dataset.past)];
        renderExport(b, `exports/${b.name}`);
      }
    };
  } catch (e) {
    toast(e.message, true);
  }
}

async function exportApproved() {
  if (!state.videoId) return;
  try {
    const res = await api('POST', `/api/videos/${state.videoId}/export`);
    const skipped = res.skipped.map((s) => `${s.clipId}: ${s.reason}`).join(' · ');
    if (!res.exported && !res.removed.length) {
      toast(skipped ? `Nothing exported. Skipped ${skipped}` : 'No approved clips yet: approve clips (A) first', true);
      return;
    }
    const n = res.exported;
    renderExport(
      res,
      `${n} approved clip${n === 1 ? '' : 's'} from this video in ${res.name} · ${res.copied.length} copied, ${res.renamed.length} renumbered, ${res.removed.length} removed`,
    );
    $('exportSkipped').textContent = skipped ? `Skipped (fix and export again): ${skipped}` : '';
    await renderPastExports();
    $('exportDialog').showModal();
  } catch (e) {
    toast(e.message, true);
  }
}

$('exportBtn').addEventListener('click', exportApproved);
$('exportClose').addEventListener('click', () => $('exportDialog').close());
$('copyPath').addEventListener('click', async () => {
  if (!shownExport) return;
  try {
    await navigator.clipboard.writeText(shownExport.path);
    toast('Folder path copied');
  } catch {
    // Clipboard blocked: select the text so Ctrl+C works.
    const r = document.createRange();
    r.selectNodeContents($('exportPath'));
    const s = window.getSelection();
    s.removeAllRanges();
    s.addRange(r);
    toast('Path selected: press Ctrl+C');
  }
});
$('openFolder').addEventListener('click', async () => {
  if (!shownExport) return;
  try {
    await api('POST', '/api/exports/open', { name: shownExport.name });
    toast('Opened in your file manager');
  } catch (e) {
    toast(e.message, true);
  }
});

$('addVideoBtn').addEventListener('click', openAddDialog);
$('addCancel').addEventListener('click', () => $('addDialog').close());
$('addForm').addEventListener('submit', submitAdd);

function currentVideo() {
  return state.videos.find((v) => v.videoId === state.videoId) || null;
}

function renderVideoStatus() {
  renderRulesButton();
  const v = currentVideo();
  $('videoStatus').textContent = v
    ? `${v.profile} · ${v.status}${v.busy ? ` · busy: ${v.busy}` : v.interrupted ? ' · interrupted, press Re-process to resume' : ''}`
    : '';
  $('processBtn').disabled = !v || Boolean(v.busy);
  $('processBtn').textContent = v && v.clipCount ? 'Re-process' : 'Process';
  $('exportBtn').disabled = !v || !v.clipCount;
  const mp = $('moveProject');
  mp.hidden = !v;
  if (v) {
    mp.innerHTML = [
      '<option value="">No project</option>',
      ...state.projects.map((p) => `<option value="${esc(p.id)}">Project: ${esc(p.name)}</option>`),
      '<option value="__new">＋ New project…</option>',
    ].join('');
    mp.value = v.project || '';
  }
  renderJob(v ? v.job : null);
}

function renderJob(job) {
  const box = $('job');
  state.job = job;
  renderGuide();
  if (!job) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.classList.toggle('error', job.state === 'error');
  const what =
    job.kind === 'render' ? `Re-rendering ${job.clipId}` : job.kind === 'download' ? 'Adding video' : job.kind === 'publish' ? `Uploading ${job.clipId}` : job.kind === 'stock' ? 'Stock search' : job.kind === 'virality' ? `Virality score ${job.clipId}` : job.kind === 'optimize' ? `Optimizing ${job.clipId}` : 'Processing';
  let text;
  if (job.state === 'running') {
    const pct = job.fraction != null ? ` ${Math.round(job.fraction * 100)}%` : '';
    text = `${what}: ${job.label || job.stage || 'starting'}${pct}`;
  } else if (job.state === 'done') {
    text = `${what}: done`;
  } else {
    text = `${what} failed: ${job.error}`;
  }
  $('jobText').textContent = text;
  $('jobBar').style.width = `${job.state === 'done' ? 100 : Math.round((job.fraction || 0) * 100)}%`;
}

function pollJob() {
  clearInterval(state.pollTimer);
  state.pollTimer = setInterval(async () => {
    try {
      const job = await api('GET', `/api/jobs/${state.videoId}`);
      renderJob(job);
      // An optimize loop: show each new round (and the re-rendered clip) as it lands.
      if (job && job.kind === 'optimize' && (job.state === 'running' || job.state === 'queued')) {
        const step = (job.label || '').replace(/ \d+%$/, '');
        if (state.optStep !== step) {
          state.optStep = step;
          await loadClips({ keepSelection: true, reloadPlayer: /scoring/.test(step) });
        }
      }
      if (!job || (job.state !== 'running' && job.state !== 'queued')) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        if (job && job.state === 'error') toast(job.error, true);
        if (job && job.kind === 'virality') state.viralJob = null;
        await loadVideos();
        await loadClips({ keepSelection: true, reloadPlayer: true });
        if (job && job.kind === 'stock' && job.stage === 'images') await refreshImages(job);
        else if (job && job.kind === 'stock') await refreshPendingStock(job);
        else if (job && job.state === 'done' && job.kind === 'optimize') toast(`Optimize ${job.clipId}: ${job.label}`);
        else if (job && job.state === 'done' && job.kind === 'virality') {
          toast(`Virality ${job.clipId}: ${job.label}`);
          if (selectedClip()?.id === job.clipId) $('viralReport').open = $('grpVirality').open = true;
        } else if (job && job.state === 'done') toast(job.kind === 'render' ? 'Clip re-rendered' : job.kind === 'publish' ? 'Upload finished' : 'Processing finished');
      }
    } catch (e) {
      clearInterval(state.pollTimer);
      toast(e.message, true);
    }
  }, 1000);
}

// ------------------------------------------------------------ clips

// ------------------------------------------------------------ clip sets (one per interest preset)

state.clipSet = '';
state.setsVideo = null;
/** Fill the clip-set menu for the current video: review list, each preset's set, all sets. */
async function loadSetOptions() {
  if (state.setsVideo === state.videoId) return;
  state.setsVideo = state.videoId;
  let sets = [];
  let active = null;
  try {
    ({ sets, active } = await api('GET', `/api/videos/${state.videoId}/sets`));
  } catch {
    /* no presets: review list only */
  }
  $('clipSet').innerHTML = [
    '<option value="">Review list (approved + processed)</option>',
    ...sets.map((s) => `<option value="${esc(s.id)}">Set: ${esc(s.name)}${s.id === active ? ' · used by Process' : ''}</option>`),
    sets.length > 1 ? '<option value="all">All sets</option>' : '',
  ].join('');
  if (![...$('clipSet').options].some((o) => o.value === state.clipSet)) state.clipSet = '';
  $('clipSet').value = state.clipSet;
}
$('clipSet').addEventListener('change', async (e) => {
  state.clipSet = e.target.value;
  $('clipSet').disabled = true;
  try {
    await loadClips();
  } finally {
    $('clipSet').disabled = false;
  }
});

async function loadClips({ keepSelection = false, reloadPlayer = false } = {}) {
  if (!state.videoId) {
    state.data = null;
    state.selected = null;
    renderList();
    renderControls();
    drawTimeline();
    renderRange();
    showClip();
    return;
  }
  await loadSetOptions();
  try {
    state.data = await api('GET', `/api/videos/${state.videoId}/clips${state.clipSet ? `?set=${encodeURIComponent(state.clipSet)}` : ''}`);
  } catch (e) {
    // A set needs a processed video; fall back to the review list.
    if (!state.clipSet) throw e;
    toast(e.message, true);
    state.clipSet = '';
    $('clipSet').value = '';
    state.data = await api('GET', `/api/videos/${state.videoId}/clips`);
  }
  if (!keepSelection || !selectedClip()) state.selected = clips()[0] ? clips()[0].id : null;
  renderList();
  renderControls();
  drawTimeline();
  renderRange();
  if (reloadPlayer || !keepSelection) showClip();
  // Search results follow the video (renderList refreshes their "in clip #n" chips).
  if (searchActive() && state.search.forVideo !== state.videoId) runSearch();
}

function renderList() {
  const counts = { all: 0, pending: 0, approved: 0, rejected: 0 };
  for (const c of clips()) {
    counts.all++;
    counts[c.status]++;
  }
  $('cntAll').textContent = counts.all;
  $('cntPending').textContent = counts.pending;
  $('cntApproved').textContent = counts.approved;
  $('cntRejected').textContent = counts.rejected;

  const visible = clips().filter((c) => state.filter === 'all' || c.status === state.filter);
  $('emptyList').hidden = clips().length > 0 || searchActive();
  renderGuide();
  $('clipList').innerHTML = visible
    .map((c) => {
      const len = (c.end - c.start).toFixed(0);
      const img = c.media ? `<img src="${c.media.jpg}" alt="" loading="lazy">` : '<div class="noimg"></div>';
      const stale = !c.inReview ? '<span class="status cand" title="From a clip set: preview plays the source; approve to add and render it">not rendered</span>' : c.stale ? '<span class="status stale">needs render</span>' : '';
      const sets = state.clipSet === 'all' ? (c.sets || []).map((s) => `<span class="chip set" title="Found by this preset">${esc(s)}</span>`).join('') : '';
      const chips = sets + c.reasons.slice(0, 3).map((r) => `<span class="chip">${esc(r)}</span>`).join('');
      return `<li class="clip ${c.status} ${c.id === state.selected ? 'sel' : ''}" data-id="${c.id}">
        ${img}
        <div>
          <div class="t">#${rankOf(c.id)} · ${esc(c.title)}</div>
          <div class="m">${fmt(c.start)} · ${len} s · ${c.score.toFixed(2)} <span class="status ${c.status}">${c.status}</span> ${stale}</div>
          <div class="chips">${chips}</div>
        </div>
      </li>`;
    })
    .join('');
  // Search results name the selected clip and the clips they fall in: keep them in step.
  if (searchActive() && state.search.last) renderSearchResults();
}

function select(id) {
  if (!id) return;
  if (id === state.selected) {
    // Clicking the current clip again returns from a source preview to the clip.
    if (state.mode === 'source') showClip();
    return;
  }
  state.selected = id;
  framing.segFrom = null;
  framing.segTo = null;
  renderList();
  renderControls();
  drawTimeline();
  renderRange(true);
  showClip();
  const el = document.querySelector(`.clip[data-id="${id}"]`);
  if (el) el.scrollIntoView({ block: 'nearest' });
}

function showClip() {
  const c = selectedClip();
  const p = $('player');
  if (typeof hideFaces === 'function') hideFaces();
  state.mode = 'clip';
  state.sourceStop = null;
  p.classList.remove('source');
  $('modeLabel').className = 'mode';
  $('backToClip').hidden = true;
  if (!c) {
    p.removeAttribute('src');
    p.load();
    $('modeLabel').textContent = '';
    $('staleBanner').hidden = true;
    return;
  }
  $('modeLabel').textContent = c.media ? `Rendered clip · ${(c.end - c.start).toFixed(1)} s` : 'Not rendered yet';
  if (c.media) {
    if (p.getAttribute('src') !== c.media.mp4) {
      p.src = c.media.mp4;
      p.poster = c.media.jpg;
    }
  } else {
    p.removeAttribute('src');
    p.removeAttribute('poster');
    p.load();
    // Nothing rendered yet (e.g. a clip-set candidate): preview its range on the source instead.
    playSource(c.start, c.end, false);
    $('modeLabel').textContent = `Source preview · not rendered · ${(c.end - c.start).toFixed(1)} s`;
    $('backToClip').hidden = true;
  }
  $('staleBanner').hidden = !c.stale || !c.media;
}

function playSource(from, to, autoplay = true) {
  const p = $('player');
  state.mode = 'source';
  state.sourceStop = to ?? null;
  p.classList.add('source');
  const src = `/source/${state.videoId}`;
  if (!p.src.endsWith(src)) {
    p.removeAttribute('poster');
    p.src = src;
  }
  const label = to != null ? `Source preview ${fmt(from)} → ${fmt(to)}` : `Source @ ${fmt(from)}`;
  $('modeLabel').textContent = label;
  $('modeLabel').className = 'mode source';
  $('backToClip').hidden = false;
  $('staleBanner').hidden = true;
  const seek = () => {
    p.currentTime = from;
    if (autoplay) p.play().catch(() => {});
    else p.pause();
  };
  if (p.readyState >= 1) seek();
  else p.addEventListener('loadedmetadata', seek, { once: true });
}

$('player').addEventListener('timeupdate', () => {
  const p = $('player');
  if (state.mode === 'source' && state.sourceStop != null && p.currentTime >= state.sourceStop) {
    p.pause();
    state.sourceStop = null;
  }
});

// ------------------------------------------------------------ controls

/** Plain-language names for the reframe strategies (the value sent to the server stays the same). */
const REFRAME_LABEL = {
  blur_pad: ['Blurred background (whole shot)', 'The whole wide shot, with a blurred copy filling the rest of the vertical frame'],
  face_track: ['Follow the speaker (full screen)', 'A full-height crop that follows whoever is speaking'],
  split: ['Split screen (video + image below)', 'The video on top, an image or animation in the bottom half'],
  split_face: ['Split screen, following the speaker', 'Split screen whose top half follows whoever is speaking'],
  action_track: ['Follow the action', 'A crop that follows the movement on screen (games, sports)'],
  ball_track: ['Follow the ball', 'A crop that follows the ball'],
};

function renderControls() {
  const c = selectedClip();
  $('noClip').hidden = Boolean(c);
  $('clipForm').hidden = !c;
  if (!c) return;
  const busy = state.data && state.data.busy;
  $('clipRank').textContent = `#${rankOf(c.id)} · ${c.id}`;
  $('clipStatus').textContent = c.status;
  $('clipStatus').className = `status ${c.status}`;
  $('clipScore').textContent = `score ${c.score.toFixed(3)}`;
  if (document.activeElement !== $('title')) $('title').value = c.title;
  if (document.activeElement !== $('headline')) $('headline').value = c.headline?.text || '';
  $('headline').disabled = Boolean(busy) || !c.headline?.shown;
  $('headlineNote').textContent = c.headline?.shown ? 'on screen for the whole clip · [brackets] = highlighted' : 'not drawn in the card layout: its banner is the headline';
  $('startOut').textContent = fmt(c.start);
  $('endOut').textContent = fmt(c.end);
  $('lenOut').textContent = `${(c.end - c.start).toFixed(1)} s long${c.end - c.start > SHORTS_MAX_S ? ' (over 3 min: not a YouTube Short)' : ''}`;

  $('reframe').innerHTML = state.data.reframeChoices
    .map((r) => {
      const [label, tip] = REFRAME_LABEL[r.name] || [r.name, ''];
      return `<option value="${r.name}" title="${esc(tip)} (${r.name})" ${r.name === c.effective.reframe ? 'selected' : ''}>${esc(label)}${r.implemented ? '' : ' (not available yet: uses blurred background)'}</option>`;
    })
    .join('');
  $('reframe').title = (REFRAME_LABEL[c.effective.reframe] || [, c.effective.reframe])[1];
  $('captions').checked = c.effective.captions;
  $('broll').checked = c.effective.broll;
  $('brollDensity').value = String(c.effective.brollDensity);
  $('brollHook').checked = c.effective.brollHook;
  $('brollOpts').classList.toggle('off', !c.effective.broll);
  const stock = state.data.stock || { clips: 0, topics: [] };
  const used = (c.brollUsed || []).map((b) => `${b.hook ? `hook ${b.start}-${b.end} s: ` : `${b.start} s: `}"${b.word}"${b.kind ? ` (${b.kind})` : ''} → ${b.topic}`).join(', ');
  $('brollInfo').textContent = !stock.clips
    ? 'Stock library is empty: drop .mp4 files into stock/<topic>/ (money, houses, frustration, happiness), then run `npm run clipper -- stock import`.'
    : c.effective.broll
      ? used
        ? `In this render: ${used}.`
        : c.stale
          ? `Re-render to add cutaways (${stock.clips} stock clips: ${stock.topics.join(', ')}).`
          : 'No verbs or nouns in this clip matched the stock library.'
      : `${stock.clips} stock clips available (${stock.topics.join(', ')}).`;
  resetStockSearch(c);
  renderBanner(c);
  renderSplitImage(c);
  renderAnimBox(c);
  const choices = state.data.musicChoices || [];
  $('music').innerHTML = choices
    .map((m) => {
      const label = m.value === 'auto' && c.effective.music ? `${m.label}: ${c.effective.music}` : m.label;
      return `<option value="${esc(m.value)}" ${m.value === c.effective.musicChoice ? 'selected' : ''}>${esc(label)}</option>`;
    })
    .join('');
  $('music').disabled = !choices.length;
  if (document.activeElement !== $('musicLevel')) $('musicLevel').value = String(c.effective.musicLevel || 0);
  showLevel($('musicLevel'), $('musicLevelOut'));
  const projDb = c.effective.projectMusicDb || 0;
  $('musicLevelNote').textContent = projDb ? `project level ${projDb > 0 ? '+' : ''}${projDb} dB (${levelPct(projDb)}%) applies too` : 'relative to the default bed';
  $('reasons').innerHTML = c.reasons.map((r) => `<span class="chip">${esc(r)}</span>`).join('') || '<span class="chip">–</span>';

  $('approve').classList.toggle('on', c.status === 'approved');
  $('reject').classList.toggle('on', c.status === 'rejected');
  $('rerender').classList.toggle('needed', c.stale);
  for (const id of ['approve', 'reject', 'rerender', 'publish', 'title', 'reframe', 'captions', 'music', 'broll']) $(id).disabled = Boolean(busy);
  for (const id of ['brollDensity', 'brollHook']) $(id).disabled = Boolean(busy) || !c.effective.broll;
  $('musicLevel').disabled = Boolean(busy) || !c.effective.music;
  document.querySelectorAll('[data-nudge]').forEach((b) => (b.disabled = Boolean(busy)));
  $('publish').disabled = Boolean(busy) || !c.media || c.stale || c.status !== 'approved';
  $('publish').title = c.status !== 'approved' ? 'Approve the clip first' : !c.media || c.stale ? 'Re-render the clip first' : 'Upload this clip to YouTube Shorts and/or TikTok';
  const pubs = c.published || [];
  $('publishedInfo').hidden = !pubs.length;
  $('publishedInfo').innerHTML = pubs
    .map((p) => {
      const what = `${PLATFORM_LABEL[p.platform] || p.platform} · ${esc(p.privacy)}${p.account ? ` · ${esc(p.account)}` : ''}`;
      return `<li>✓ ${p.url ? `<a href="${esc(p.url)}" target="_blank" rel="noopener">${what}</a>` : what} <small>${esc(new Date(p.ts).toLocaleString())}</small></li>`;
    })
    .join('');
  const dl = $('downloadClip');
  dl.hidden = !c.media || c.stale;
  if (c.media) {
    dl.href = c.media.download;
    dl.textContent = '⬇ Download';
    dl.title = c.status === 'approved' ? 'Download this clip (.mp4)' : 'Download this clip (.mp4); it is not approved yet';
  }
  renderVirality(c);
}

// ------------------------------------------------------------ virality score (Virality Predictor skill)

const VIRAL_PLATFORM = { tiktok: 'TikTok', shorts: 'Shorts', instagram: 'Reels', linkedin: 'LinkedIn', x: 'X' };
function renderVirality(c) {
  const v = c.virality;
  const scoring = state.viralJob && state.viralJob.clipId === c.id && state.viralJob.videoId === state.videoId;
  $('viralBtn').disabled = !c.media || scoring;
  $('viralBtn').textContent = scoring ? '🔥 Scoring…' : v ? '🔥 Score again' : '🔥 Virality score';
  $('viralBtn').title = !c.media ? 'Render the clip first' : 'Claude watches this render and scores its viral potential (0-100) with fixes. Takes 1-2 minutes; you can keep editing.';
  const badge = $('viralScore');
  badge.hidden = !v;
  if (v) {
    badge.textContent = `${v.score ?? '?'}/100 · ${VIRAL_PLATFORM[v.platform] || v.platform}${v.stale ? ' · older render' : ''}`;
    badge.className = `viral-score ${v.score == null ? '' : v.score >= 75 ? 'high' : v.score < 50 ? 'low' : ''} ${v.stale ? 'old' : ''}`;
    badge.title = `Scored ${new Date(v.at).toLocaleString()}${v.stale ? ': the clip was re-rendered since, score it again' : ''}`;
  }
  const key = v ? `${state.videoId}/${c.id}/${v.at}` : '';
  if (state.viralKey !== key) {
    state.viralKey = key;
    $('viralBody').replaceChildren();
    $('viralReport').open = false;
  }
  $('viralReport').hidden = !v;
  renderOptimize(c);
}

const KNOB_LABEL = { start: 'start', end: 'end', title: 'title', banner: 'banner', mascotIntro: 'intro', overlays: 'mascot texts', captions: 'captions', broll: 'B-roll', brollHook: 'B-roll hook', brollDensity: 'B-roll amount', music: 'music' };
function renderOptimize(c) {
  const o = c.optimize;
  const running = Boolean(o && o.running);
  $('optBtn').hidden = running;
  $('optBtn').disabled = Boolean(state.viralJob) || !c.inReview;
  $('optBtn').title = !c.inReview ? 'Add the clip to the review list first (approve or edit it)' : $('optBtn').dataset.title || ($('optBtn').dataset.title = $('optBtn').title);
  $('optStop').hidden = !running;
  const list = $('optRounds');
  list.hidden = !o || !o.rounds.length;
  if (!o) return;
  const best = o.best && o.best.round;
  list.innerHTML =
    o.rounds
      .map((r) => {
        const changed = r.changed.length ? `after changing ${r.changed.map((k) => KNOB_LABEL[k] || k).join(', ')}` : 'as it was';
        const conf = r.confirm != null ? ` (confirmed ${r.confirm})` : '';
        return `<li class="${r.round === best && !running ? 'best' : ''}">${r.score ?? '?'}/100${conf}, ${esc(changed)}${r.reasoning ? `<small>${esc(r.reasoning)}</small>` : ''}</li>`;
      })
      .join('') +
    (running ? '' : `<li class="outcome">${esc(o.outcome || 'done')}${o.best ? ` · kept round ${o.best.round} (${o.best.score}/100)` : ''}${o.restored ? ' · its settings were put back and re-rendered' : ''}</li>`);
}
$('optBtn').addEventListener('click', async () => {
  const c = selectedClip();
  if (!c) return;
  try {
    const job = await api('POST', `/api/videos/${state.videoId}/clips/${c.id}/optimize`, { platform: $('viralPlatform').value, target: 90 });
    renderJob(job);
    await loadClips({ keepSelection: true });
    pollJob();
  } catch (e) {
    toast(e.message, true);
  }
});
$('optStop').addEventListener('click', async () => {
  const c = selectedClip();
  if (!c) return;
  try {
    await api('POST', `/api/videos/${state.videoId}/clips/${c.id}/optimize/stop`);
    toast('Stopping after the current step; the best version so far is kept');
  } catch (e) {
    toast(e.message, true);
  }
});
$('viralReport').addEventListener('toggle', async () => {
  const c = selectedClip();
  if (!$('viralReport').open || !c || $('viralBody').childElementCount) return;
  try {
    const rec = await api('GET', `/api/videos/${state.videoId}/clips/${c.id}/virality`);
    $('viralBody').innerHTML = mdLite(rec.report);
  } catch (e) {
    toast(e.message, true);
  }
});
$('viralBtn').addEventListener('click', async () => {
  const c = selectedClip();
  if (!c) return;
  try {
    const job = await api('POST', `/api/videos/${state.videoId}/clips/${c.id}/virality`, { platform: $('viralPlatform').value });
    state.viralJob = job;
    renderVirality(c);
    renderJob(job);
    pollJob();
  } catch (e) {
    toast(e.message, true);
  }
});

/** Enough Markdown for a report: headings, bold/italic, tables, lists, quotes, paragraphs (escaped first). */
function mdLite(md) {
  const inline = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
  const out = [];
  const lines = md.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/^\s*\|/.test(l)) {
      const rows = [];
      while (i < lines.length && /^\s*\|/.test(lines[i])) rows.push(lines[i++]);
      i--;
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((x) => x.trim());
      // The side panel is narrow: one line per row ("Hook Strength 8/25: why"), header row dropped.
      const body = rows.filter((r) => !/^\s*\|[\s:|-]+\|\s*$/.test(r)).slice(1);
      out.push(`<ul class="score-rows">${body.map((r) => {
        const [name = '', score = '', ...why] = cells(r);
        return `<li><strong>${inline(name)} ${inline(score)}</strong>${why.length ? `: ${inline(why.join(' · '))}` : ''}</li>`;
      }).join('')}</ul>`);
    } else if (/^#{1,6}\s/.test(l)) out.push(`<h3>${inline(l.replace(/^#+\s*/, ''))}</h3>`);
    else if (/^\s*>/.test(l)) out.push(`<blockquote>${inline(l.replace(/^\s*>\s?/, ''))}</blockquote>`);
    else if (/^\s*([-*]|\d+\.)\s/.test(l)) out.push(`<ul><li>${inline(l.replace(/^\s*([-*]|\d+\.)\s/, ''))}</li></ul>`);
    else if (/^\s*---+\s*$/.test(l) || !l.trim()) continue;
    else out.push(`<p>${inline(l)}</p>`);
  }
  return out.join('').replace(/<\/ul><ul>/g, '');
}

async function patch(changes, okMsg) {
  const c = selectedClip();
  if (!c) return;
  try {
    const res = await api('PATCH', `/api/videos/${state.videoId}/clips/${c.id}`, changes);
    await loadClips({ keepSelection: true });
    if (res.renderJob) {
      okMsg = `${okMsg ? `${okMsg} · ` : ''}Rendering it now (queued behind other jobs)`;
      pollJob();
    }
    const now = selectedClip();
    if (now) $('staleBanner').hidden = !now.stale;
    if (okMsg) toast(okMsg);
  } catch (e) {
    toast(e.message, true);
  }
}

async function nudge(edge, delta) {
  const c = selectedClip();
  if (!c) return;
  const dur = state.data.video.durationS;
  const start = edge === 'start' ? Math.max(0, +(c.start + delta).toFixed(2)) : c.start;
  const end = edge === 'end' ? Math.min(dur, +(c.end + delta).toFixed(2)) : c.end;
  await patch({ start, end });
}

async function setStatus(status) {
  const c = selectedClip();
  if (!c) return;
  const next = c.status === status ? 'pending' : status;
  await patch({ status: next }, next === 'pending' ? 'Back to pending' : next === 'approved' ? 'Approved' : 'Rejected');
  // Move on to the next pending clip after a decision.
  if (next !== 'pending') {
    const list = clips();
    const i = list.findIndex((x) => x.id === c.id);
    const nextPending = list.slice(i + 1).concat(list.slice(0, i)).find((x) => x.status === 'pending');
    if (nextPending) select(nextPending.id);
  }
}

async function rerender() {
  const c = selectedClip();
  if (!c) return;
  // Let go of the old file first: on Windows a file the browser is still streaming can't be replaced.
  const p = $('player');
  if (c.media && p.currentSrc.includes(`/clips/${c.id}.mp4`)) {
    p.pause();
    p.removeAttribute('src');
    p.load();
  }
  try {
    const job = await api('POST', `/api/videos/${state.videoId}/clips/${c.id}/render`);
    renderJob(job);
    state.data.busy = 'render job running';
    renderControls();
    pollJob();
  } catch (e) {
    toast(e.message, true);
  }
}

// ------------------------------------------------------------ upload (YouTube Shorts / TikTok)

const PLATFORM_LABEL = { youtube: 'YouTube Shorts', tiktok: 'TikTok' };
const PRIVACY_LABEL = {
  private: 'Private',
  unlisted: 'Unlisted',
  public: 'Public',
  SELF_ONLY: 'Only me (private)',
  MUTUAL_FOLLOW_FRIENDS: 'Friends',
  FOLLOWER_OF_CREATOR: 'Followers',
  PUBLIC_TO_EVERYONE: 'Everyone',
  draft: 'Draft in TikTok inbox',
};
const pub = { accounts: [], job: null, timer: null, connectTimer: null };

async function loadAccounts() {
  pub.accounts = await api('GET', '/api/publish/accounts');
  renderTargets();
}

function renderTargets() {
  const c = selectedClip();
  const done = (c && c.published) || [];
  $('pubTargets').innerHTML = pub.accounts
    .map((a) => {
      const prev = done.filter((p) => p.platform === a.platform).pop();
      let status;
      if (!a.configured) status = `<span class="muted">Not set up: add ${a.needs.map((n) => `<code>${n}</code>`).join(' and ')} to <code>.env</code> and restart the server.</span>`;
      else if (a.pending) status = '<span class="muted">Waiting for you to sign in in the browser tab…</span> <button type="button" class="btn sm" data-connect="' + a.platform + '">Restart sign-in</button>';
      else if (!a.connected) status = `<button type="button" class="btn sm primary" data-connect="${a.platform}">Connect ${PLATFORM_LABEL[a.platform]}</button>`;
      else status = `Connected as <b>${esc(a.account || '?')}</b> <button type="button" class="link" data-disconnect="${a.platform}">disconnect</button>`;
      const usable = a.connected && a.privacyOptions.length;
      // Default to the most private option.
      const pref = ['private', 'SELF_ONLY', 'draft'];
      const def = a.privacyOptions.find((o) => pref.includes(o)) || a.privacyOptions[0];
      const options = a.privacyOptions.map((o) => `<option value="${esc(o)}" ${o === def ? 'selected' : ''}>${esc(PRIVACY_LABEL[o] || o)}</option>`).join('');
      return `<div class="pub-target ${usable ? '' : 'off'}">
        <label class="pub-check"><input type="checkbox" data-target="${a.platform}" ${usable && !prev ? 'checked' : ''} ${usable ? '' : 'disabled'}> ${PLATFORM_LABEL[a.platform]}${a.mode === 'inbox' ? ' <small class="muted">(as draft)</small>' : ''}</label>
        <select data-privacy="${a.platform}" ${usable ? '' : 'disabled'} aria-label="${PLATFORM_LABEL[a.platform]} privacy">${options}</select>
        <div class="pub-status">${status}${a.error ? `<div class="err">${esc(a.error)}</div>` : ''}${prev ? `<div class="muted">Already uploaded ${prev.url ? `(<a href="${esc(prev.url)}" target="_blank" rel="noopener">open</a>)` : ''}: tick it to upload another copy.</div>` : ''}</div>
      </div>`;
    })
    .join('');
}

async function openPublish() {
  const c = selectedClip();
  if (!c) return;
  $('pubClipName').textContent = `${c.id}`;
  $('pubTitle').value = c.title;
  $('pubDesc').value = '';
  const proj = rulesProject();
  $('pubRulesNote').textContent = proj ? `(${proj.name} rules applied)` : '(no project: default format)';
  refreshPreview();
  $('pubProgress').hidden = true;
  $('pubSubmit').disabled = false;
  $('publishDialog').showModal();
  $('pubTargets').innerHTML = '<p class="muted">Checking connected accounts…</p>';
  try {
    await loadAccounts();
  } catch (e) {
    $('pubTargets').innerHTML = `<p class="err">${esc(e.message)}</p>`;
  }
}

async function connectPlatform(platform) {
  // Open the tab synchronously (inside the click) so the browser doesn't block it, then point it at the consent page.
  const win = window.open('about:blank', '_blank');
  try {
    const { authUrl } = await api('POST', `/api/publish/${platform}/connect`);
    if (win) win.location.href = authUrl;
    else window.open(authUrl, '_blank');
    await loadAccounts();
    clearInterval(pub.connectTimer);
    pub.connectTimer = setInterval(async () => {
      await loadAccounts().catch(() => {});
      const a = pub.accounts.find((x) => x.platform === platform);
      if (!a || !a.pending) {
        clearInterval(pub.connectTimer);
        if (a && a.connected) toast(`${PLATFORM_LABEL[platform]} connected as ${a.account}`);
      }
      if (!$('publishDialog').open) clearInterval(pub.connectTimer);
    }, 2000);
  } catch (e) {
    if (win) win.close();
    toast(e.message, true);
  }
}

async function submitPublish(e) {
  e.preventDefault();
  const c = selectedClip();
  if (!c) return;
  const targets = [...document.querySelectorAll('[data-target]')]
    .filter((x) => x.checked)
    .map((x) => ({ platform: x.dataset.target, privacy: document.querySelector(`[data-privacy="${x.dataset.target}"]`).value }));
  if (!targets.length) return toast('Tick at least one connected platform', true);
  const again = targets.some((t) => (c.published || []).some((p) => p.platform === t.platform));
  const summary = targets.map((t) => `${PLATFORM_LABEL[t.platform]} (${PRIVACY_LABEL[t.privacy] || t.privacy})`).join(' and ');
  if (!(await askConfirm(`Upload "${$('pubTitle').value}" to ${summary}?`, '', { ok: 'Upload' }))) return;
  try {
    const job = await api('POST', `/api/videos/${state.videoId}/clips/${c.id}/publish`, {
      targets,
      title: $('pubTitle').value,
      description: $('pubDesc').value,
      tags: $('pubTags').value.split(/[\s,]+/).filter(Boolean),
      again,
    });
    $('pubSubmit').disabled = true;
    watchPublish(job.id);
  } catch (err) {
    toast(err.message, true);
  }
}

function watchPublish(jobId) {
  clearInterval(pub.timer);
  const show = (j) => {
    const p = $('pubProgress');
    p.hidden = false;
    p.className = `pub-progress ${j.state}`;
    const lines = (j.published || []).map((r) =>
      r.ok
        ? `✓ ${PLATFORM_LABEL[r.platform]}: ${esc(PRIVACY_LABEL[r.privacy] || r.privacy)}${r.url ? ` · <a href="${esc(r.url)}" target="_blank" rel="noopener">open</a>` : r.status ? ` · ${esc(r.status)}` : ''}`
        : `✗ ${PLATFORM_LABEL[r.platform]}: ${esc(r.error)}`,
    );
    if (j.state === 'running') lines.push(`${esc(j.label || 'uploading')} · ${Math.round((j.fraction || 0) * 100)}%`);
    p.innerHTML = lines.join('<br>');
  };
  pub.timer = setInterval(async () => {
    const j = (await api('GET', '/api/jobs').catch(() => [])).find((x) => x.id === jobId);
    if (!j) return clearInterval(pub.timer);
    show(j);
    if (j.state === 'done' || j.state === 'error') {
      clearInterval(pub.timer);
      $('pubSubmit').disabled = false;
      toast(j.state === 'done' ? 'Upload finished' : 'Upload failed (see the dialog)', j.state === 'error');
      await loadClips({ keepSelection: true });
      renderTargets();
    }
  }, 1500);
}

// Live preview of the final texts (project rules applied server-side, same code as the upload).
let previewTimer = null;
function refreshPreview() {
  clearTimeout(previewTimer);
  previewTimer = setTimeout(async () => {
    const c = selectedClip();
    if (!c || !$('publishDialog').open) return;
    try {
      const p = await api('POST', `/api/videos/${state.videoId}/clips/${c.id}/publish/preview`, {
        title: $('pubTitle').value,
        description: $('pubDesc').value,
        tags: $('pubTags').value.split(/[\s,]+/).filter(Boolean),
      });
      $('pvYtTitle').textContent = p.youtube.title + (p.youtube.titleCut ? '  (cut to 100 chars)' : '');
      $('pvYtDesc').textContent = p.youtube.description;
      $('pvTtCaption').textContent = p.tiktok.caption;
    } catch (e) {
      $('pvYtTitle').textContent = e.message;
    }
  }, 250);
}
for (const id of ['pubTitle', 'pubDesc', 'pubTags']) $(id).addEventListener('input', refreshPreview);

// ------------------------------------------------------------ project rules (upload texts, music level)

/** The project the rules button edits: the current video's, else the one picked in the menu. */
function rulesProject() {
  const v = currentVideo();
  const id = (v && v.project) || (state.projectFilter !== 'all' && state.projectFilter !== 'unassigned' ? state.projectFilter : null);
  return id ? state.projects.find((p) => p.id === id) || { id, name: id } : null;
}
function renderRulesButton() {
  const p = rulesProject();
  $('projectRulesBtn').disabled = !p;
  $('projectRulesBtn').title = p ? `Upload rules, music level, move videos or delete ${p.name}` : 'Pick a project (or a video in one) to manage it';
}
let rulesDefaults = null;
// Clip interests: one row per topic (built-ins first), weight 0-10 and extra words.
let rulesTopics = {};
function interestRow(i) {
  const t = rulesTopics[i.topic];
  const row = document.createElement('div');
  row.className = 'interest-row';
  row.dataset.topic = i.topic;
  row.innerHTML = `<span class="name">${esc(t ? t.label : i.topic)}<small>${esc(t ? t.hint : 'your words only')}</small></span>
    <input type="range" min="0" max="10" step="0.5" value="${i.weight}" aria-label="${esc(i.topic)} weight">
    <output>${i.weight}</output>
    ${i.topic === 'expressiveness' ? '<span class="muted">audio energy + speech rate</span>' : `<input type="text" placeholder="${t ? 'extra words, e.g. paraguay, valencia' : 'words, comma-separated'}" value="${esc((i.keywords || []).join(', '))}">`}
    ${t ? '<span></span>' : '<button type="button" class="del" title="Remove topic">✕</button>'}`;
  const range = row.querySelector('input[type=range]');
  const sync = () => {
    row.querySelector('output').textContent = range.value;
    row.classList.toggle('off', Number(range.value) === 0);
  };
  range.addEventListener('input', sync);
  row.querySelector('.del')?.addEventListener('click', () => row.remove());
  sync();
  return row;
}
function fillInterests(list) {
  $('rulesInterests').replaceChildren(...list.map(interestRow));
}
function readInterests() {
  return [...$('rulesInterests').querySelectorAll('.interest-row')].map((row) => {
    const words = row.querySelector('input[type=text]');
    return { topic: row.dataset.topic, weight: Number(row.querySelector('input[type=range]').value), keywords: words ? words.value : [] };
  });
}
$('rulesAddTopic').addEventListener('click', async () => {
  const name = ((await askText('New topic', 'Topic name (e.g. "real estate", "crypto")')) || '').trim().toLowerCase();
  if (!name) return;
  if ([...$('rulesInterests').children].some((r) => r.dataset.topic === name)) return toast(`"${name}" is already there`, true);
  const row = interestRow({ topic: name, weight: 5, keywords: [] });
  $('rulesInterests').append(row);
  row.querySelector('input[type=text]').focus();
});

// Interest presets: edited in memory, sent as a whole on Save.
const presetEdit = { list: [], current: 0, active: null };
function storePreset() {
  const p = presetEdit.list[presetEdit.current];
  if (!p) return;
  p.interests = readInterests();
  p.name = $('rulesPresetName').value.trim() || p.name;
}
function showPreset(i) {
  presetEdit.current = i;
  const p = presetEdit.list[i];
  $('rulesPreset').innerHTML = presetEdit.list.map((x, k) => `<option value="${k}">${esc(x.name)}${x.id === presetEdit.active ? ' ★' : ''}</option>`).join('');
  $('rulesPreset').value = String(i);
  $('rulesPresetName').value = p.name;
  $('rulesPresetActive').checked = p.id === presetEdit.active;
  $('rulesPresetDel').disabled = presetEdit.list.length < 2;
  fillInterests(p.interests);
}
function fillPresets(s) {
  presetEdit.list = s.presets.map((p) => ({ ...p, interests: p.interests.map((i) => ({ ...i })) }));
  presetEdit.active = s.activePreset;
  showPreset(Math.max(0, presetEdit.list.findIndex((p) => p.id === s.activePreset)));
}
function presetPayload() {
  storePreset();
  return { presets: presetEdit.list.map(({ id, name, interests }) => ({ id, name, interests })), activePreset: presetEdit.active };
}
$('rulesPreset').addEventListener('change', (e) => {
  storePreset();
  showPreset(Number(e.target.value));
});
$('rulesPresetActive').addEventListener('change', () => {
  storePreset();
  presetEdit.active = presetEdit.list[presetEdit.current].id;
  showPreset(presetEdit.current);
});
$('rulesPresetNew').addEventListener('click', async () => {
  storePreset();
  const name = ((await askText('New preset', 'Preset name (e.g. "Places + economy", "Stories")')) || '').trim();
  if (!name) return;
  if (presetEdit.list.some((p) => p.name.toLowerCase() === name.toLowerCase())) return toast(`"${name}" already exists`, true);
  // A new id the server will slug; starts from the weights on screen.
  presetEdit.list.push({ id: `new-${Date.now().toString(36)}`, name, interests: readInterests() });
  showPreset(presetEdit.list.length - 1);
});
$('rulesPresetDel').addEventListener('click', async () => {
  const p = presetEdit.list[presetEdit.current];
  if (!p || presetEdit.list.length < 2) return;
  if (!(await askConfirm(`Delete preset "${p.name}"?`, 'Its clip sets are recomputed if you add it again; reviewed clips stay.', { ok: 'Delete', danger: true }))) return;
  presetEdit.list.splice(presetEdit.current, 1);
  if (presetEdit.active === p.id) presetEdit.active = presetEdit.list[0].id;
  showPreset(0);
});

function fillRules(s) {
  fillPresets(s);
  $('rulesHashtags').value = s.hashtags.join(' ');
  $('rulesBrandName').value = s.brandName;
  $('rulesBrandIcon').value = s.brandIcon;
  $('rulesBannerText').value = s.bannerText;
  $('rulesBannerColor').value = s.bannerColor;
  $('rulesMentions').value = s.mentions.map((m) => `@${m}`).join(' ');
  $('rulesYoutubeChannel').value = s.youtubeChannel ? `@${s.youtubeChannel}` : '';
  $('rulesConcept').value = s.titleConcept;
  $('rulesVariants').value = s.titleVariants.join('\n');
  $('rulesExportName').value = s.exportName;
  showVariantInfo();
  $('rulesYtTitle').value = s.youtubeTitle;
  $('rulesYtDesc').value = s.youtubeDescription;
  $('rulesTtCaption').value = s.tiktokCaption;
  $('rulesMusic').value = String(s.musicLevelDb);
  showLevel($('rulesMusic'), $('rulesMusicOut'));
}
async function openRules() {
  const p = rulesProject();
  if (!p) return;
  try {
    const res = await api('GET', `/api/projects/${p.id}/settings`);
    rulesDefaults = res.defaults;
    rulesTopics = res.topics || {};
    $('rulesProjectName').textContent = res.project.name;
    $('rulesDialog').dataset.project = res.project.id;
    fillRules(res.settings);
    fillManage(res.project.id);
    $('rulesDialog').showModal();
  } catch (e) {
    toast(e.message, true);
  }
}
async function saveRules(e) {
  e.preventDefault();
  try {
    await api('PUT', `/api/projects/${$('rulesDialog').dataset.project}/settings`, {
      hashtags: $('rulesHashtags').value,
      mentions: $('rulesMentions').value,
      youtubeChannel: $('rulesYoutubeChannel').value,
      brandName: $('rulesBrandName').value,
      brandIcon: $('rulesBrandIcon').value,
      bannerText: $('rulesBannerText').value,
      bannerColor: $('rulesBannerColor').value,
      titleConcept: $('rulesConcept').value,
      titleVariants: $('rulesVariants').value,
      exportName: $('rulesExportName').value,
      youtubeTitle: $('rulesYtTitle').value,
      youtubeDescription: $('rulesYtDesc').value,
      tiktokCaption: $('rulesTtCaption').value,
      musicLevelDb: Number($('rulesMusic').value),
      ...presetPayload(),
    });
    $('rulesDialog').close();
    toast('Project settings saved. Clip sets update the next time you open them; Process uses the ★ preset.');
    state.setsVideo = null;
    await loadClips({ keepSelection: true });
  } catch (err) {
    toast(err.message, true);
  }
}
function fillManage(id) {
  const n = state.projects.find((p) => p.id === id)?.videos ?? 0;
  $('rulesVideoCount').textContent = n === 1 ? '1 video' : `${n} videos`;
  $('rulesMoveTo').innerHTML = [
    '<option value="">No project</option>',
    ...state.projects.filter((p) => p.id !== id).map((p) => `<option value="${esc(p.id)}">${esc(p.name)}</option>`),
  ].join('');
  $('rulesMoveBtn').disabled = !n;
}
const moveTarget = () => ({ id: $('rulesMoveTo').value || null, name: $('rulesMoveTo').selectedOptions[0]?.textContent || 'No project' });
/** After moving/deleting: refresh menus and keep showing where the videos went. */
async function afterManage(filter) {
  if (filter !== undefined) {
    state.projectFilter = filter || 'unassigned';
    try {
      localStorage.setItem('clipper.project', state.projectFilter);
    } catch {
      /* ignore */
    }
  }
  await loadProjects();
  await loadVideos();
  await loadClips();
}
$('rulesMoveBtn').addEventListener('click', async () => {
  const id = $('rulesDialog').dataset.project;
  const to = moveTarget();
  if (!(await askConfirm(`Move all ${$('rulesVideoCount').textContent} of ${$('rulesProjectName').textContent} to ${to.name}?`, '', { ok: 'Move' }))) return;
  try {
    const res = await api('POST', `/api/projects/${id}/move-videos`, { to: to.id });
    toast(`Moved ${res.moved} video${res.moved === 1 ? '' : 's'} to ${to.name}`);
    await afterManage(state.projectFilter === id ? to.id : undefined);
    fillManage(id);
  } catch (err) {
    toast(err.message, true);
  }
});
$('rulesDeleteBtn').addEventListener('click', async () => {
  const id = $('rulesDialog').dataset.project;
  const name = $('rulesProjectName').textContent;
  const to = moveTarget();
  const count = $('rulesVideoCount').textContent;
  if (!(await askConfirm(`Delete project "${name}"?`, `Its ${count} move to ${to.name}. Video files, clips and exports are kept.`, { ok: 'Delete', danger: true }))) return;
  try {
    const res = await api('DELETE', `/api/projects/${id}`, { moveTo: to.id });
    $('rulesDialog').close();
    toast(`Deleted "${res.name}"${res.moved ? `; ${res.moved} video${res.moved === 1 ? '' : 's'} moved to ${to.name}` : ''}`);
    await afterManage(state.projectFilter === id ? to.id : undefined);
  } catch (err) {
    toast(err.message, true);
  }
});
/** Variation count and a live example of the export name (clip 1), as the server will build it. */
function showVariantInfo() {
  const variants = $('rulesVariants').value.split('\n').map((v) => v.trim()).filter(Boolean);
  $('rulesVariantCount').textContent = `${variants.length} variation${variants.length === 1 ? '' : 's'}`;
  const tags = (s, mark) => s.split(/[\s,]+/).map((t) => t.replace(/^[#@]+/, '')).filter(Boolean).map((t) => mark + t).join(' ');
  const vals = {
    n: '1',
    title: 'Clip title',
    mentions: tags($('rulesMentions').value, '@'),
    hashtags: tags($('rulesHashtags').value, '#'),
    project: $('rulesProjectName').textContent,
  };
  const fill = (t) => t.replace(/\{(\w+)\}/g, (m, k) => vals[k] ?? m).replace(/\s+/g, ' ').trim();
  vals.variant = fill(variants[0] || vals.title);
  $('rulesExportExample').textContent = `e.g. "${fill($('rulesExportName').value || '{n}- {variant}')}.mp4"`;
}
for (const id of ['rulesVariants', 'rulesExportName', 'rulesMentions', 'rulesHashtags']) $(id).addEventListener('input', showVariantInfo);
$('projectRulesBtn').addEventListener('click', openRules);
$('rulesForm').addEventListener('submit', saveRules);
$('rulesCancel').addEventListener('click', () => $('rulesDialog').close());
$('rulesReset').addEventListener('click', () => {
  if (!rulesDefaults) return;
  // Texts and music back to defaults; presets stay, the one shown gets the default weights.
  storePreset();
  const keep = { list: presetEdit.list, current: presetEdit.current, active: presetEdit.active };
  fillRules(rulesDefaults);
  Object.assign(presetEdit, keep);
  presetEdit.list[keep.current].interests = rulesDefaults.interests.map((i) => ({ ...i }));
  showPreset(keep.current);
});
$('rulesMusic').addEventListener('input', () => showLevel($('rulesMusic'), $('rulesMusicOut')));

$('publishForm').addEventListener('submit', submitPublish);
$('pubCancel').addEventListener('click', () => $('publishDialog').close());
$('pubTargets').addEventListener('click', async (e) => {
  const con = e.target.closest('[data-connect]');
  if (con) return connectPlatform(con.dataset.connect);
  const dis = e.target.closest('[data-disconnect]');
  if (dis && (await askConfirm(`Disconnect ${PLATFORM_LABEL[dis.dataset.disconnect]}?`, 'Saved tokens are deleted from .secrets/.', { ok: 'Disconnect', danger: true }))) {
    await api('POST', `/api/publish/${dis.dataset.disconnect}/disconnect`).catch((err) => toast(err.message, true));
    await loadAccounts();
  }
});

async function processVideo() {
  try {
    const job = await api('POST', `/api/videos/${state.videoId}/process`);
    renderJob(job);
    $('processBtn').disabled = true;
    pollJob();
  } catch (e) {
    toast(e.message, true);
  }
}

// ------------------------------------------------------------ timeline

/** Height (CSS px) of the search-result ticks at the top of the score timeline. */
const TICK_H = 7;

function drawTimeline() {
  const canvas = $('timeline');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  if (!state.data || !state.data.video) return;
  const dur = state.data.video.durationS;
  const css = getComputedStyle(document.documentElement);
  const color = (v) => css.getPropertyValue(v).trim();
  const x = (t) => (t / dur) * w;

  for (const c of clips()) {
    const sel = c.id === state.selected;
    g.fillStyle = sel ? color('--band-sel') : c.status === 'approved' ? color('--band-ok') : c.status === 'rejected' ? color('--band-bad') : color('--band');
    g.fillRect(x(c.start), 0, Math.max(sel ? 3 : 2, x(c.end) - x(c.start)), h);
  }

  const pts = state.data.timeline || [];
  if (pts.length > 1) {
    g.strokeStyle = color('--line');
    g.lineWidth = 1;
    g.beginPath();
    pts.forEach((v, i) => {
      const px = (i / (pts.length - 1)) * w;
      const py = h - 4 - v * (h - 12);
      if (i) g.lineTo(px, py);
      else g.moveTo(px, py);
    });
    g.stroke();
  }

  // Search results: a tick per hit in the strip above the curve (the curve tops out at y=8),
  // so clusters of questions or a topic show at a glance. The picked one runs full height.
  const marks = searchMarks();
  if (marks.length) {
    g.fillStyle = color('--accent');
    marks.forEach((m, i) => {
      if (i === state.search.picked) return;
      g.fillRect(Math.round(x(m.at)) - 1, 0, 2, TICK_H);
    });
    const p = marks[state.search.picked];
    if (p) {
      g.fillRect(Math.round(x(p.at)) - 1, 0, 2, TICK_H + 2);
      g.globalAlpha = 0.5;
      g.fillRect(Math.round(x(p.at)), 0, 1, h);
      g.globalAlpha = 1;
    }
  }

  const axis = $('axis');
  const step = dur > 4 * 3600 ? 3600 : dur > 3600 ? 900 : dur > 600 ? 300 : 60;
  let html = '';
  for (let t = 0; t <= dur; t += step) html += `<span style="left:${(t / dur) * 100}%">${fmtShort(t)}</span>`;
  axis.innerHTML = html;
}

/** The current search results for this video, or none when search is off or stale. */
function searchMarks() {
  const s = state.search;
  return searchActive() && s.last && s.forVideo === state.videoId ? s.last.results : [];
}

/** Index of the search tick under a timeline pointer event (within 4 px, top strip only), else -1. */
function tickAt(e) {
  const marks = searchMarks();
  if (!marks.length || !state.data || !state.data.video) return -1;
  const rect = e.currentTarget.getBoundingClientRect();
  if (e.clientY - rect.top > TICK_H + 6) return -1;
  const px = e.clientX - rect.left;
  let best = -1;
  let bestD = 5;
  marks.forEach((m, i) => {
    const d = Math.abs((m.at / state.data.video.durationS) * rect.width - px);
    if (d < bestD) [best, bestD] = [i, d];
  });
  return best;
}

$('timeline').addEventListener('mousemove', (e) => {
  const i = tickAt(e);
  const m = i >= 0 ? searchMarks()[i] : null;
  e.currentTarget.style.cursor = m ? 'pointer' : '';
  e.currentTarget.title = m ? `${fmt(m.at)} · ${m.words.join(' ')}` : '';
});

$('timeline').addEventListener('click', (e) => {
  if (!state.data || !state.data.video) return;
  const tick = tickAt(e);
  if (tick >= 0) return pickSearchResult(tick);
  const rect = e.currentTarget.getBoundingClientRect();
  const t = ((e.clientX - rect.left) / rect.width) * state.data.video.durationS;
  const hit = clips().find((c) => t >= c.start - 5 && t <= c.end + 5);
  if (hit && hit.id !== state.selected) {
    select(hit.id);
    return;
  }
  playSource(Math.max(0, t - 2));
});
window.addEventListener('resize', drawTimeline);

// ------------------------------------------------------------ range editor (drag start/end on the source)

const range = { from: 0, to: 0, start: 0, end: 0, values: [], drag: null, clipId: null, loadedFor: null, pad: null };

/** Context shown before/after the clip (seconds), from zoomed-in to zoomed-out; null = default. */
const ZOOM_PADS = [3, 6, 12, 20, 40, 90, 180, 360, 900];
const defaultPad = (c) => Math.max(20, (c.end - c.start) * 0.6);

function rangeWindow(c) {
  const dur = state.data.video.durationS;
  const pad = range.pad ?? defaultPad(c);
  return [Math.max(0, c.start - pad), Math.min(dur, c.end + pad)];
}

/** Zoom the strip around the clip (dir -1 = in, +1 = out, 0 = default). The level is kept across clips. */
function zoomRange(dir) {
  const c = selectedClip();
  if (!c) return;
  if (dir === 0) range.pad = null;
  else {
    // Next level that actually shows more (out) or less (in) than now.
    const cur = range.pad ?? defaultPad(c);
    range.pad = dir < 0 ? ZOOM_PADS.filter((p) => p < cur - 0.01).at(-1) ?? ZOOM_PADS[0] : ZOOM_PADS.find((p) => p > cur + 0.01) ?? ZOOM_PADS.at(-1);
  }
  renderRange(true);
}
$('zoomIn').addEventListener('click', () => zoomRange(-1));
$('zoomOut').addEventListener('click', () => zoomRange(1));
$('zoomFit').addEventListener('click', () => zoomRange(0));
$('range').addEventListener(
  'wheel',
  (e) => {
    if (range.drag || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
    e.preventDefault();
    zoomRange(e.deltaY > 0 ? 1 : -1);
  },
  { passive: false },
);

async function renderRange(force = false) {
  const c = selectedClip();
  $('rangeCard').hidden = !c;
  if (!c) return;
  if (range.drag) return; // don't fight the user mid-drag
  // Recentre on clip change, zoom or a saved edit (a drag that pushed the window open keeps it).
  if (force || range.clipId !== c.id || range.start !== c.start || range.end !== c.end) {
    const [from, to] = rangeWindow(c);
    const keepWider = !force && range.clipId === c.id && range.from <= Math.min(from, c.start) && range.to >= Math.max(to, c.end);
    if (!keepWider) [range.from, range.to] = [from, to];
    range.start = c.start;
    range.end = c.end;
    range.clipId = c.id;
  }
  const key = `${state.videoId}:${Math.floor(range.from)}:${Math.ceil(range.to)}`;
  if (range.loadedFor !== key) {
    range.loadedFor = key;
    try {
      const tl = await api('GET', `/api/videos/${state.videoId}/timeline?from=${Math.floor(range.from)}&to=${Math.ceil(range.to)}`);
      range.values = tl.values;
      range.valuesFrom = tl.from;
    } catch {
      range.values = [];
    }
  }
  drawRange();
}

function drawRange() {
  const el = $('range');
  const w = el.clientWidth;
  const h = el.clientHeight;
  const span = range.to - range.from || 1;
  const x = (t) => ((t - range.from) / span) * w;

  const canvas = $('rangeCanvas');
  const dpr = window.devicePixelRatio || 1;
  canvas.width = Math.round(w * dpr);
  canvas.height = Math.round(h * dpr);
  const g = canvas.getContext('2d');
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.clearRect(0, 0, w, h);
  const css = getComputedStyle(document.documentElement);
  g.fillStyle = css.getPropertyValue('--bg').trim();
  g.fillRect(0, 0, w, h);
  if (range.values.length > 1) {
    g.strokeStyle = css.getPropertyValue('--line').trim();
    g.lineWidth = 1.2;
    g.beginPath();
    range.values.forEach((v, i) => {
      const px = x(range.valuesFrom + i + 0.5);
      const py = h - 4 - v * (h - 10);
      if (i) g.lineTo(px, py);
      else g.moveTo(px, py);
    });
    g.stroke();
  }
  // Other clips inside the window, faintly, so you can see neighbours you might overlap.
  g.fillStyle = css.getPropertyValue('--band').trim();
  for (const o of clips()) {
    if (o.id === range.clipId || o.end < range.from || o.start > range.to) continue;
    g.fillRect(x(o.start), 0, Math.max(2, x(o.end) - x(o.start)), h);
  }
  // face_track's own switch points (from the current plan) as ticks along the top.
  const cur = selectedClip();
  const auto = (cur && cur.autoFraming) || [];
  g.fillStyle = css.getPropertyValue('--fg').trim();
  for (let i = 1; i < auto.length; i++) {
    if (Math.abs(auto[i][1] - auto[i - 1][1]) < 0.02) continue;
    const tx = x(auto[i][0]);
    g.fillRect(tx - 1, 0, 2, 9);
  }

  $('rangeBand').style.left = `${x(range.start)}px`;
  $('rangeBand').style.width = `${Math.max(2, x(range.end) - x(range.start))}px`;
  $('handleStart').style.left = `${x(range.start)}px`;
  $('handleEnd').style.left = `${x(range.end)}px`;
  $('handleStart').setAttribute('aria-valuenow', range.start.toFixed(1));
  $('handleEnd').setAttribute('aria-valuenow', range.end.toFixed(1));

  const c = selectedClip();
  const changed = c && (Math.abs(c.start - range.start) > 0.01 || Math.abs(c.end - range.end) > 0.01);
  const len = range.end - range.start;
  $('rangeTimes').textContent = `${fmt(range.start)} → ${fmt(range.end)} · ${len.toFixed(1)} s${len > SHORTS_MAX_S ? ' · over 3 min: YouTube posts it as a regular video, not a Short' : ''}${changed ? ' · release to save' : ''}`;

  const step = span > 600 ? 120 : span > 240 ? 60 : span > 90 ? 15 : span > 40 ? 5 : span > 16 ? 2 : 1;
  let html = '';
  for (let t = Math.ceil(range.from / step) * step; t <= range.to; t += step) html += `<span style="left:${((t - range.from) / span) * 100}%">${fmt(t).replace(/\.\d$/, '')}</span>`;
  $('rangeAxis').innerHTML = html;
  updatePlayhead();
  renderFraming();
}

/** Source time currently on screen: the source position, or clip start + clip time for a rendered clip. */
function playheadTime() {
  const p = $('player');
  if (!isFinite(p.currentTime)) return null;
  if (state.mode === 'source') return p.currentTime;
  const c = selectedClip();
  // A render with the mascot intro in front starts the clip introLead seconds in.
  return c && c.media ? c.start + p.currentTime - (c.introLead || 0) : null;
}

function updatePlayhead() {
  const ph = $('rangePlayhead');
  const t = range.scrubT ?? playheadTime();
  if (t == null || t < range.from || t > range.to) {
    ph.hidden = true;
    return;
  }
  ph.hidden = false;
  ph.style.left = `${((t - range.from) / (range.to - range.from)) * $('range').clientWidth}px`;
  ph.setAttribute('aria-valuenow', t.toFixed(1));
}

/** Clips can be any length from 5 s up to the whole video (server enforces the same minimum). */
const MIN_LEN = 5;
const MAX_LEN = Infinity;
/** Longer than this, YouTube treats the upload as a regular video instead of a Short. */
const SHORTS_MAX_S = 180;
let scrubTimer = null;

function scrubTo(t) {
  // Throttle seeks while dragging: show the source frame at the handle.
  clearTimeout(scrubTimer);
  scrubTimer = setTimeout(() => {
    const p = $('player');
    if (state.mode !== 'source') playSource(t, null, false);
    else {
      p.pause();
      p.currentTime = t;
    }
  }, 60);
}

function rangeTimeAt(clientX) {
  const rect = $('range').getBoundingClientRect();
  const t = range.from + ((clientX - rect.left) / rect.width) * (range.to - range.from);
  return Math.round(Math.min(range.to, Math.max(range.from, t)) * 10) / 10;
}

function startDrag(kind, e) {
  if (state.data && state.data.busy) {
    toast('Video is busy; editing is disabled until it finishes', true);
    return;
  }
  e.preventDefault();
  e.stopPropagation();
  const t = rangeTimeAt(e.clientX);
  range.drag = { kind, grabOffset: t - range.start, len: range.end - range.start };
  try {
    e.target.setPointerCapture(e.pointerId); // keep receiving moves when the pointer leaves the handle
  } catch {
    /* synthetic/inactive pointer: dragging still works while over the element */
  }
}

/**
 * Edge push: while a handle (or the band) is held at the strip's edge, open the window further on
 * that side so the clip can start earlier / end later than what was on screen.
 */
function pushEdge(clientX) {
  const rect = $('range').getBoundingClientRect();
  const dur = state.data.video.durationS;
  const grow = Math.max(2, (range.to - range.from) * 0.08);
  if (clientX <= rect.left + 6 && range.from > 0) range.from = Math.max(0, range.from - grow);
  else if (clientX >= rect.right - 6 && range.to < dur) range.to = Math.min(dur, range.to + grow);
}

function moveDrag(e) {
  if (!range.drag) return;
  const dur = state.data.video.durationS;
  pushEdge(e.clientX);
  const t = rangeTimeAt(e.clientX);
  const d = range.drag;
  if (d.kind === 'start') {
    range.start = Math.min(Math.max(0, t, range.end - MAX_LEN), range.end - MIN_LEN);
    scrubTo(range.start);
  } else if (d.kind === 'end') {
    range.end = Math.max(Math.min(dur, t, range.start + MAX_LEN), range.start + MIN_LEN);
    scrubTo(range.end);
  } else {
    const s = Math.min(Math.max(0, t - d.grabOffset), dur - d.len);
    range.start = Math.round(s * 10) / 10;
    range.end = Math.round((s + d.len) * 10) / 10;
    scrubTo(range.start);
  }
  drawRange();
}

async function endDrag() {
  if (!range.drag) return;
  range.drag = null;
  const c = selectedClip();
  // Take the dragged bounds before anything redraws: renderRange() resets them to the saved clip.
  const start = range.start;
  const end = range.end;
  if (c && (Math.abs(c.start - start) >= 0.01 || Math.abs(c.end - end) >= 0.01)) {
    await patch({ start, end }, `Saved ${fmt(start)} → ${fmt(end)}; re-render to update the clip`);
  }
  renderRange(); // a pushed-open window needs its score curve loaded
  // Leave the source paused at the new start so the cut point can be checked; Back to clip returns.
}

$('handleStart').addEventListener('pointerdown', (e) => startDrag('start', e));
$('handleEnd').addEventListener('pointerdown', (e) => startDrag('end', e));
$('rangeGrip').addEventListener('pointerdown', (e) => startDrag('move', e));
for (const id of ['handleStart', 'handleEnd', 'rangeGrip']) {
  $(id).addEventListener('pointermove', moveDrag);
  $(id).addEventListener('pointerup', endDrag);
  $(id).addEventListener('pointercancel', endDrag);
}

// Scrubbing: press anywhere on the strip (empty area, inside the clip band, or the yellow
// playhead) and drag to look at the source there. A plain click plays from that point;
// after a drag the player stays paused on the last frame.
const scrub = { active: false, moved: false, x0: 0 };
function scrubAt(clientX) {
  const t = rangeTimeAt(clientX);
  range.scrubT = t;
  updatePlayhead();
  scrubTo(t);
}
$('range').addEventListener('pointerdown', (e) => {
  if (e.target.closest('.range-handle, .range-grip')) return; // handles/grip edit the clip instead
  e.preventDefault();
  scrub.active = true;
  scrub.moved = false;
  scrub.x0 = e.clientX;
  try {
    $('range').setPointerCapture(e.pointerId);
  } catch {
    /* synthetic pointer */
  }
  scrubAt(e.clientX);
});
$('range').addEventListener('pointermove', (e) => {
  if (!scrub.active) return;
  if (Math.abs(e.clientX - scrub.x0) > 3) scrub.moved = true;
  scrubAt(e.clientX);
});
const endScrub = (e) => {
  if (!scrub.active) return;
  scrub.active = false;
  const t = range.scrubT;
  range.scrubT = null;
  if (t == null) return;
  clearTimeout(scrubTimer);
  if (scrub.moved) {
    scrubTo(t);
  } else {
    playSource(t, null);
  }
};
$('range').addEventListener('pointerup', endScrub);
$('range').addEventListener('pointercancel', endScrub);
// Keyboard on the focused playhead: ±1 s (Shift ±5 s) in the source.
$('rangePlayhead').addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
  e.preventDefault();
  e.stopPropagation();
  const t = (playheadTime() ?? range.start) + (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 5 : 1);
  scrubTo(Math.min(range.to, Math.max(range.from, t)));
});
// Arrow keys on a focused handle: ±0.1 s (Shift: ±1 s), saved immediately.
for (const [id, edge] of [['handleStart', 'start'], ['handleEnd', 'end']]) {
  $(id).addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
    e.preventDefault();
    e.stopPropagation();
    nudge(edge, (e.key === 'ArrowLeft' ? -1 : 1) * (e.shiftKey ? 1 : 0.1));
  });
}
$('player').addEventListener('timeupdate', updatePlayhead);
window.addEventListener('resize', () => renderRange());

// ------------------------------------------------------------ framing: person + range selector

const framing = { segFrom: null, segTo: null, picking: false };

/** The selected framing segment (source time), defaulting to the whole clip. */
function segBounds() {
  const c = selectedClip();
  if (!c) return [0, 0];
  const from = Math.max(c.start, framing.segFrom ?? c.start);
  const to = Math.min(c.end, framing.segTo ?? c.end);
  return [from, to];
}

function renderFraming() {
  const c = selectedClip();
  if (!c) return;
  const [a, b] = segBounds();
  const custom = framing.segFrom != null || framing.segTo != null;
  $('segOut').textContent = custom ? `${fmt(a)} → ${fmt(b)} · ${(b - a).toFixed(1)} s` : `whole clip · ${(b - a).toFixed(1)} s`;
  const span = range.to - range.from || 1;
  const w = $('range').clientWidth;
  const x = (t) => ((t - range.from) / span) * w;
  const seg = $('rangeSeg');
  seg.hidden = !custom;
  if (custom) {
    seg.style.left = `${x(a)}px`;
    seg.style.width = `${Math.max(2, x(b) - x(a))}px`;
  }
  const list = c.framing || [];
  $('rangeOverrides').innerHTML = list
    .map((o) => `<span style="left:${x(o.from)}px;width:${Math.max(3, x(o.to) - x(o.from))}px"></span>`)
    .join('');
  $('overrides').innerHTML = list.length
    ? list
        .map(
          (o, i) =>
            `<li data-i="${i}" title="Click to preview this segment on the source"><span class="sw"></span>${fmt(o.from)} → ${fmt(o.to)} · ${
              o.mode === 'face' ? `person at ${Math.round(o.cx * 100)}% of the width` : `fixed at ${Math.round(o.cx * 100)}%`
            }<button class="x" data-del="${i}" aria-label="Remove override">×</button></li>`,
        )
        .join('')
    : '<li class="empty-ov">No overrides: the speaker is picked automatically.</li>';
  const busy = Boolean(state.data && state.data.busy);
  for (const id of ['setIn', 'setOut', 'pickPerson', 'fixCenter']) $(id).disabled = busy;
}

function setSegEdge(edge) {
  const c = selectedClip();
  const t = playheadTime();
  if (!c || t == null) {
    toast('Move the yellow playhead to the point first', true);
    return;
  }
  const v = Math.round(Math.min(c.end, Math.max(c.start, t)) * 10) / 10;
  if (edge === 'in') {
    framing.segFrom = v;
    if (framing.segTo != null && framing.segTo <= v + 0.2) framing.segTo = null;
  } else {
    framing.segTo = v;
    if (framing.segFrom != null && framing.segFrom >= v - 0.2) framing.segFrom = null;
  }
  renderFraming();
}

async function addOverride(cx, mode) {
  const c = selectedClip();
  if (!c) return;
  const [a, b] = segBounds();
  if (b - a < 0.2) {
    toast('Segment too short; set in/out further apart', true);
    return;
  }
  // A new override replaces any override it fully covers (re-picking for the same range swaps the
  // choice instead of stacking invisible duplicates); partial overlaps stay and the newest wins.
  const kept = (c.framing || []).filter((o) => !(o.from >= a - 0.05 && o.to <= b + 0.05));
  const changes = { framing: [...kept, { from: a, to: b, cx: Math.round(cx * 1000) / 1000, mode }] };
  if (c.effective.reframe !== 'face_track' && c.effective.reframe !== 'split_face') changes.reframe = 'face_track'; // overrides apply to the face-tracked crops only
  await patch(changes, `Framing set for ${fmt(a)} → ${fmt(b)}; Re-render to apply`);
  framing.segFrom = null;
  framing.segTo = null;
  renderFraming();
}

async function removeOverride(i) {
  const c = selectedClip();
  if (!c) return;
  const list = (c.framing || []).filter((_, k) => k !== i);
  await patch({ framing: list }, 'Override removed; Re-render to apply');
}

function layoutFaceLayer() {
  const p = $('player');
  const wrap = p.parentElement;
  const pr = p.getBoundingClientRect();
  const wr = wrap.getBoundingClientRect();
  const vw = p.videoWidth || 16;
  const vh = p.videoHeight || 9;
  const s = Math.min(pr.width / vw, pr.height / vh);
  const cw = vw * s;
  const ch = vh * s;
  Object.assign($('faceLayer').style, {
    left: `${pr.left - wr.left + (pr.width - cw) / 2}px`,
    top: `${pr.top - wr.top + (pr.height - ch) / 2}px`,
    width: `${cw}px`,
    height: `${ch}px`,
  });
}

function hideFaces() {
  framing.picking = false;
  $('faceLayer').hidden = true;
  $('faceLayer').querySelectorAll('.face-box').forEach((n) => n.remove());
}

function showFaces(faces) {
  hideFaces();
  if (!faces.length) {
    toast('No faces found on this frame; move the playhead, or use Centre / wide', true);
    return;
  }
  const layer = $('faceLayer');
  [...faces]
    .sort((a, b) => a.cx - b.cx)
    .forEach((f, i) => {
      const box = document.createElement('button');
      box.className = 'face-box';
      Object.assign(box.style, { left: `${f.x1 * 100}%`, top: `${f.y1 * 100}%`, width: `${(f.x2 - f.x1) * 100}%`, height: `${(f.y2 - f.y1) * 100}%` });
      box.innerHTML = `<span>Person ${i + 1}</span>`;
      box.setAttribute('aria-label', `Frame person ${i + 1}`);
      box.addEventListener('click', () => {
        hideFaces();
        addOverride(f.cx, 'face');
      });
      layer.appendChild(box);
    });
  framing.picking = true;
  layer.hidden = false;
  layoutFaceLayer();
}

async function pickPerson() {
  const c = selectedClip();
  if (!c) return;
  const [a, b] = segBounds();
  let t = playheadTime();
  if (t == null || t < a || t > b) t = (a + b) / 2; // use a frame inside the segment
  playSource(t, null, false);
  try {
    const res = await api('GET', `/api/videos/${state.videoId}/faces?t=${t.toFixed(2)}`);
    showFaces(res.faces);
  } catch (e) {
    toast(e.message, true);
  }
}

$('setIn').addEventListener('click', () => setSegEdge('in'));
$('setOut').addEventListener('click', () => setSegEdge('out'));
$('pickPerson').addEventListener('click', pickPerson);
$('fixCenter').addEventListener('click', () => addOverride(0.5, 'fixed'));
$('overrides').addEventListener('click', (e) => {
  const del = e.target.closest('[data-del]');
  if (del) {
    removeOverride(Number(del.dataset.del));
    return;
  }
  const li = e.target.closest('li[data-i]');
  const c = selectedClip();
  if (li && c && c.framing) {
    const o = c.framing[Number(li.dataset.i)];
    if (o) playSource(o.from, o.to);
  }
});
$('player').addEventListener('loadedmetadata', () => {
  if (framing.picking) layoutFaceLayer();
});
window.addEventListener('resize', () => {
  if (framing.picking) layoutFaceLayer();
});

// ------------------------------------------------------------ wiring

$('videoSelect').addEventListener('change', async (e) => {
  state.videoId = e.target.value;
  renderVideoStatus();
  await loadClips();
});
$('processBtn').addEventListener('click', processVideo);
$('tabs').addEventListener('click', (e) => {
  const b = e.target.closest('[data-filter]');
  if (!b) return;
  state.filter = b.dataset.filter;
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t === b));
  renderList();
});
$('clipList').addEventListener('click', (e) => {
  const li = e.target.closest('.clip');
  if (li) select(li.dataset.id);
});
document.querySelectorAll('[data-nudge]').forEach((b) =>
  b.addEventListener('click', () => {
    const [edge, d] = b.dataset.nudge.split(':');
    nudge(edge, Number(d));
  }),
);
$('title').addEventListener('change', (e) => patch({ title: e.target.value }, 'Title saved'));
$('title').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') e.target.blur();
});
$('headline').addEventListener('change', (e) => patch({ headline: e.target.value.trim() || null }, e.target.value.trim() ? 'Headline saved: Re-render to apply' : 'Headline removed: Re-render to apply'));
$('headline').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') e.target.blur();
});
$('reframe').addEventListener('change', (e) => patch({ reframe: e.target.value }));
$('captions').addEventListener('change', (e) => patch({ captions: e.target.checked }));
$('music').addEventListener('change', (e) => patch({ music: e.target.value }));
$('broll').addEventListener('change', (e) => patch({ broll: e.target.checked }, e.target.checked ? 'Stock B-roll on: Re-render to apply' : 'Stock B-roll off: Re-render to apply'));
$('musicLevel').addEventListener('input', () => showLevel($('musicLevel'), $('musicLevelOut')));
$('musicLevel').addEventListener('change', (e) => patch({ musicLevel: Number(e.target.value) }, `Music level ${levelPct(Number(e.target.value))}%: Re-render to apply`));
$('brollDensity').addEventListener('change', (e) => patch({ brollDensity: Number(e.target.value) }, 'B-roll density changed: Re-render to apply'));
$('brollHook').addEventListener('change', (e) => patch({ brollHook: e.target.checked }, e.target.checked ? '2–3 s cutaway on: Re-render to apply' : '2–3 s cutaway off: Re-render to apply'));

// ------------------------------------------------------------ animations (clip panel; the studio is further down)

/** The clip panel's Animations box: how many reels the project has, and a reel from this clip. */
function renderAnimBox(c) {
  const v = currentVideo();
  const project = v && v.project ? state.projects.find((p) => p.id === v.project) : null;
  const n = (state.reelCounts || {})[v && v.project ? v.project : 'none'];
  $('animNote').textContent = `${n == null ? '' : `${n} reel${n === 1 ? '' : 's'} in ${project ? project.name : 'no project'}. `}Starts from ${c.title ? `"${c.title.slice(0, 60)}"` : 'this clip'}: you edit the lines, pick the voice, preview, then render.`;
  fillIntroMenus(c, $('introAnimPreset'), $('introAnimDur'));
  $('introAnimNote').textContent = introNote(c);
  if ($('introAnimVideo').dataset.clip !== c.id) $('introAnimVideo').hidden = true;
  renderMascotIntro(c);
  renderStudioIntro();
}

// Mascot intro (src/mascot_intro.ts): on/off, its hook text and the hand-over, stored per clip.
/** Fill the mascot intro box for clip c. */
function renderMascotIntro(c) {
  const def = (state.data && state.data.defaults && state.data.defaults.mascotIntro) || { enabled: false, perClip: false, transition: 'punchslide' };
  const list = (state.data && state.data.introTransitions) || [];
  const mi = (c && c.mascotIntro) || { enabled: false, available: false, text: null, transition: null, planned: null, rendered: null };
  const defT = list.find((t) => t.name === def.transition);
  $('mascotIntroOn').innerHTML = [`<option value="">Profile default (${def.enabled ? 'on' : 'off'})</option>`, '<option value="on">On</option>', '<option value="off">Off</option>'].join('');
  $('mascotIntroOn').value = mi.own === true ? 'on' : mi.own === false ? 'off' : '';
  $('mascotIntroOn').disabled = !c || !def.perClip;
  $('mascotIntroOn').title = def.perClip ? '' : 'The profile decides for every clip (mascot_intro.per_clip: false)';
  $('mascotIntroTransition').innerHTML = [`<option value="">Profile default (${esc(defT ? defT.label : def.transition)})</option>`, ...list.map((t) => `<option value="${esc(t.name)}">${esc(t.label)}</option>`)].join('');
  $('mascotIntroTransition').value = mi.transition || '';
  const narrated = (mi.effectiveStyle || def.style) === 'narrated';
  const styleLabel = { narrated: 'Narrated (the mascot says hook + context)', sticker: 'Sticker (silent, 2 s)' };
  $('mascotIntroStyle').innerHTML = [`<option value="">Profile default (${esc(def.style || 'sticker')})</option>`, ...['narrated', 'sticker'].map((s) => `<option value="${s}">${styleLabel[s]}</option>`)].join('');
  $('mascotIntroStyle').value = mi.style || '';
  $('mascotIntroText').value = mi.text || '';
  $('mascotIntroText').placeholder = (mi.script && mi.script.hook) || (c && (c.banner || c.title)) || '';
  $('mascotIntroContextField').hidden = !narrated;
  // Context off: the box keeps the saved text (greyed) so ticking it back restores it, or the draft when empty.
  $('mascotIntroContextOn').checked = !mi.contextOff;
  $('mascotIntroContext').value = mi.context || '';
  $('mascotIntroContext').placeholder = mi.contextOff ? 'No context: the mascot says the hook alone' : mi.script ? mi.script.context.join('\n') : '';
  renderIntroVoices(mi);
  $('mascotIntroVoice').closest('label').hidden = !narrated;
  // Illustration: the clip's pick, else the profile's (auto shows what the title picks).
  const art = mi.script && mi.script.illustration;
  const artLabel = { auto: 'Auto (from the title)', none: 'None (empty page)', tree: 'Tree: chopped, falls, money bursts out', house: 'House: builds up, money from the chimney', chart: 'Chart: bars + arrow, money burst', money: "Money: the title's number counting up, money burst" };
  const defArt = def.illustration || 'auto';
  $('mascotIntroArt').innerHTML = [`<option value="">Profile default (${esc(defArt)})</option>`, ...Object.keys(artLabel).map((k) => `<option value="${k}">${esc(artLabel[k])}</option>`)].join('');
  $('mascotIntroArt').value = mi.illustration || '';
  $('mascotIntroArt').title = art ? `Now: ${art.kind}${art.kind === 'tree' ? ` (${art.fruit})` : ''}${art.why.length ? `, from "${art.why.join('", "')}"` : ''}` : 'Now: none';
  $('mascotIntroArtField').hidden = !narrated;
  for (const id of ['mascotIntroTransition', 'mascotIntroStyle', 'mascotIntroText', 'mascotIntroContextOn', 'mascotIntroContext', 'mascotIntroVoice', 'mascotIntroArt', 'mascotIntroPreview']) $(id).disabled = !c || !mi.available;
  if (mi.contextOff) $('mascotIntroContext').disabled = true;
  $('mascotIntroNote').textContent = mascotIntroNote(c, mi, def);
  if (!c || $('mascotIntroVideo').dataset.clip !== c.id) $('mascotIntroVideo').hidden = true;
}
/** One line on the clip's mascot intro: off, what it would show, or out of date. */
function mascotIntroNote(c, mi, def) {
  if (!c) return 'Select a clip first.';
  if (!mi.available) return 'No mascot found for the intro brands in the profile.';
  const s = mi.script;
  const what = !s
    ? ''
    : s.contextFrom === 'off'
      ? `~${s.estimateS} s with the hand-over: "${s.hook}" alone (context off).`
      : `~${s.estimateS} s with the hand-over: "${s.hook}" + ${s.context.length} context line${s.context.length === 1 ? '' : 's'}${mi.context ? '' : s.contextFrom === 'hook' ? ` (from the picked hook ${s.contextHook})` : ' (draft)'}.`;
  if (!mi.enabled) return `${def.perClip ? 'Off for this clip.' : 'Off (the profile decides for every clip).'} Preview works anyway.${what ? ` ${what}` : ''}`;
  const p = mi.planned;
  const stale = JSON.stringify(mi.rendered) !== JSON.stringify(p) ? ' Re-render to apply (new voice lines use ElevenLabs credits).' : '';
  if (p && p.style === 'narrated') return `${mi.renderedS && !stale ? `${mi.renderedS} s` : what} then ${p.transition}.${stale}`;
  return p ? `${p.duration} s: "${p.text}", then ${p.transition}.${stale}` : '';
}
/**
 * The narrated intro's voice picker: the mascot's voice, and the ElevenLabs voices once loaded. Spanish
 * clips list only Spain-Spanish (es-ES) voices, the account's and the voice library's; "All accents…"
 * lists every account voice.
 */
const introVoices = { lists: {}, loading: false, all: false };
const introVoiceKey = (mi) => (!introVoices.all && mi.script && mi.script.language === 'es' ? 'es' : 'all');
function renderIntroVoices(mi) {
  const cur = mi.script && mi.script.voice;
  const key = introVoiceKey(mi);
  const loaded = introVoices.lists[key];
  const list = loaded || [];
  const opts = list.map((v) => `<option value="${esc(v.id)}">${esc(v.name)}${v.labels ? ` · ${esc(v.labels)}` : ''}</option>`);
  if (cur && !list.some((v) => v.id === cur.voice)) opts.unshift(`<option value="${esc(cur.voice)}">${esc(cur.voice)} (${esc(cur.engine)})</option>`);
  if (!loaded) opts.push(`<option value="__load">${introVoices.loading ? 'Loading voices…' : key === 'es' ? 'Show Spain-Spanish voices…' : 'Show all voices…'}</option>`);
  else if (key === 'es') opts.push('<option value="__all">All accents (account voices)…</option>');
  $('mascotIntroVoice').innerHTML = opts.join('');
  $('mascotIntroVoice').value = cur ? cur.voice : '';
}
async function loadIntroVoices() {
  const sel = selectedClip();
  const key = sel && sel.mascotIntro ? introVoiceKey(sel.mascotIntro) : 'all';
  if (introVoices.lists[key] || introVoices.loading) return;
  introVoices.loading = true;
  try {
    introVoices.lists[key] = await api('GET', `/api/reels/voices?engine=elevenlabs${key === 'es' ? '&lang=es' : ''}`);
  } catch (e) {
    toast(e.message, true);
  } finally {
    introVoices.loading = false;
  }
  const c = selectedClip();
  if (c) renderMascotIntro(c);
}
$('mascotIntroVoice').addEventListener('focus', loadIntroVoices);
$('mascotIntroVoice').addEventListener('change', async (e) => {
  const c = selectedClip();
  const mi = c && c.mascotIntro;
  if (!mi || !mi.script) return;
  if (e.target.value === '__load' || e.target.value === '__all') {
    if (e.target.value === '__all') introVoices.all = true;
    await loadIntroVoices();
    renderMascotIntro(selectedClip() || c);
    return;
  }
  const voice = { ...mi.script.voice, engine: 'elevenlabs', voice: e.target.value };
  try {
    await api('PUT', `/api/brands/${encodeURIComponent(mi.brand)}/voice`, { voice });
    await loadClips({ keepSelection: true });
    const v = Object.values(introVoices.lists).flat().find((x) => x.id === voice.voice);
    toast(`${mi.brand} now speaks with ${v ? v.name : voice.voice}: Re-render to apply`);
  } catch (err) {
    toast(err.message, true);
  }
});
$('mascotIntroStyle').addEventListener('change', (e) => patch({ mascotIntro: { style: e.target.value || null } }, 'Intro look changed: Re-render to apply'));
$('mascotIntroContext').addEventListener('change', (e) => patch({ mascotIntro: { context: e.target.value.trim() || null } }, 'Intro context saved: Re-render to apply'));
$('mascotIntroArt').addEventListener('change', (e) => patch({ mascotIntro: { illustration: e.target.value || null } }, 'Intro illustration changed: Re-render to apply'));
$('mascotIntroContextOn').addEventListener('change', (e) =>
  patch({ mascotIntro: { contextOff: e.target.checked ? null : true } }, e.target.checked ? 'Intro context back on: Re-render to apply' : 'Intro context removed (hook alone): Re-render to apply'),
);
$('mascotIntroOn').addEventListener('change', (e) => patch({ mascotIntro: { enabled: e.target.value === '' ? null : e.target.value === 'on' } }, 'Mascot intro changed: Re-render to apply'));
$('mascotIntroTransition').addEventListener('change', (e) => patch({ mascotIntro: { transition: e.target.value || null } }, 'Hand-over changed: Re-render to apply'));
$('mascotIntroText').addEventListener('change', (e) => patch({ mascotIntro: { text: e.target.value.trim() || null } }, 'Intro hook saved: Re-render to apply'));
$('mascotIntroText').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') e.target.blur();
});
$('mascotIntroPreview').addEventListener('click', async () => {
  const c = selectedClip();
  if (!c || !state.videoId) return toast('Select a clip first', true);
  const btn = $('mascotIntroPreview');
  btn.disabled = true;
  const style = $('mascotIntroStyle').value || undefined;
  const narrated = (style || (c.mascotIntro && c.mascotIntro.effectiveStyle)) === 'narrated';
  $('mascotIntroNote').textContent = narrated ? 'Generating the voice (new lines use ElevenLabs credits) and rendering the intro…' : 'Rendering the intro…';
  try {
    const res = await api('POST', `/api/videos/${state.videoId}/clips/${c.id}/intro-preview`, {
      text: $('mascotIntroText').value.trim() || undefined,
      transition: $('mascotIntroTransition').value || undefined,
      style,
      context: narrated && $('mascotIntroContextOn').checked ? $('mascotIntroContext').value.trim() || undefined : undefined,
      contextOff: narrated ? !$('mascotIntroContextOn').checked : undefined,
      illustration: narrated ? $('mascotIntroArt').value || undefined : undefined,
    });
    const v = $('mascotIntroVideo');
    v.src = res.url;
    v.dataset.clip = c.id;
    v.hidden = false;
    v.play().catch(() => {});
    const stand = res.overClip ? '' : ' (grey stand-in: the clip has no plain render yet)';
    $('mascotIntroNote').textContent =
      res.intro.style === 'narrated'
        ? `Preview (not saved): ${res.intro.duration} s narrated intro, the clip starts at ${res.intro.lead} s after ${res.intro.transition}${stand}`
        : `Preview (not saved, silent): "${res.intro.text}", then ${res.intro.transition}${stand}`;
  } catch (e) {
    $('mascotIntroNote').textContent = '';
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
});

// Intro preset (src/intro_anim.ts): picked here or in the Animations studio, stored per clip.
const INTRO_LENGTHS = [1, 1.5, 2, 2.5, 3, 3.5, 4];
/** Fill a preset + length pair of menus with clip c's pick ('' = profile default / auto length). */
function fillIntroMenus(c, presetSel, durSel) {
  const presets = (state.data && state.data.introAnimPresets) || [];
  const def = (state.data && state.data.defaults && state.data.defaults.introAnim) || { preset: 'none' };
  const defLabel = def.preset === 'none' ? 'none' : (presets.find((p) => p.name === def.preset) || { label: def.preset }).label;
  const ia = (c && c.introAnim) || { preset: null, duration: null };
  presetSel.innerHTML = [`<option value="">Profile default (${esc(defLabel)})</option>`, '<option value="none">None</option>', ...presets.map((p) => `<option value="${esc(p.name)}" title="${esc(p.hint)}">${esc(p.label)}</option>`)].join('');
  presetSel.value = ia.preset || '';
  durSel.innerHTML = ['<option value="">Auto: first sentence (max 4 s)</option>', ...INTRO_LENGTHS.map((s) => `<option value="${s}">${s} s</option>`)].join('');
  durSel.value = ia.duration ? String(ia.duration) : '';
  syncIntroDur(presetSel, durSel);
}
/** The length only matters when the menu's pick (or the profile default) is a preset. */
function syncIntroDur(presetSel, durSel) {
  const def = (state.data && state.data.defaults && state.data.defaults.introAnim) || { preset: 'none' };
  const pick = presetSel.value || def.preset;
  durSel.disabled = !selectedClip() || pick === 'none';
}
/** One line on what the clip's intro shows (and whether its render is out of date). */
function introNote(c) {
  if (!c) return 'Select a clip first.';
  const ia = c.introAnim;
  if (!ia || ia.effective === 'none') return 'No intro: the clip opens with its normal captions.';
  const p = ia.planned;
  if (!p) return 'Nothing to show yet: render the clip once (the intro is placed around its layout), or its first seconds have no words.';
  const items = p.items.length ? ` Shows ${p.items.join(', ')}.` : ' No mentions or YouTube channel in the project settings: none shown.';
  const stale = JSON.stringify(ia.rendered) !== JSON.stringify(p) ? ' Re-render to apply.' : '';
  return `0–${p.duration} s: "${p.line}".${items}${stale}`;
}
const introPayload = (presetSel, durSel) => ({ preset: presetSel.value || null, duration: durSel.value ? Number(durSel.value) : null });
/** Render the first seconds with this pick (nothing is saved) and play it in `video`. */
async function previewIntro(payload, video, noteEl, btn) {
  const c = selectedClip();
  if (!c || !state.videoId) return toast('Select a clip first', true);
  btn.disabled = true;
  noteEl.textContent = 'Rendering the first seconds…';
  try {
    const res = await api('POST', `/api/videos/${state.videoId}/clips/${c.id}/intro-anim-preview`, { preset: payload.preset && payload.preset !== 'none' ? payload.preset : undefined, duration: payload.duration });
    video.src = res.url;
    video.dataset.clip = c.id;
    video.hidden = false;
    video.play().catch(() => {});
    noteEl.textContent = `Preview (not saved): 0–${res.intro.duration} s "${res.intro.line}"${res.intro.items.length ? ` · ${res.intro.items.join(', ')}` : ''}`;
  } catch (e) {
    noteEl.textContent = '';
    toast(e.message, true);
  } finally {
    btn.disabled = false;
  }
}
$('introAnimPreset').addEventListener('change', (e) => {
  syncIntroDur($('introAnimPreset'), $('introAnimDur'));
  patch({ introAnim: { preset: e.target.value || null } }, 'Intro preset changed: Re-render to apply');
});
$('introAnimDur').addEventListener('change', (e) => patch({ introAnim: { duration: e.target.value ? Number(e.target.value) : null } }, 'Intro length changed: Re-render to apply'));
$('introAnimPreview').addEventListener('click', () => previewIntro(introPayload($('introAnimPreset'), $('introAnimDur')), $('introAnimVideo'), $('introAnimNote'), $('introAnimPreview')));

/** The studio's intro section: same pick, for the clip selected in the review list. */
function renderStudioIntro() {
  const c = selectedClip();
  $('rsIntroClip').textContent = c ? `Clip ${c.id}: ${c.title.slice(0, 70)}` : 'Select a clip in the review list first.';
  fillIntroMenus(c, $('rsIntroPreset'), $('rsIntroDur'));
  $('rsIntroNote').textContent = c ? introNote(c) : '';
  for (const id of ['rsIntroPreset', 'rsIntroApply', 'rsIntroPreview']) $(id).disabled = !c;
  if (!c || $('rsIntroVideo').dataset.clip !== c.id) $('rsIntroVideo').hidden = true;
}
$('rsIntroPreset').addEventListener('change', () => syncIntroDur($('rsIntroPreset'), $('rsIntroDur')));
$('rsIntroApply').addEventListener('click', () => patch({ introAnim: introPayload($('rsIntroPreset'), $('rsIntroDur')) }, 'Intro preset saved for this clip: Re-render to apply'));
$('rsIntroPreview').addEventListener('click', () => previewIntro(introPayload($('rsIntroPreset'), $('rsIntroDur')), $('rsIntroVideo'), $('rsIntroNote'), $('rsIntroPreview')));
$('animFromClip').addEventListener('click', () => reelFromClip($('animUseHook').checked, $('animUseTranscript').checked));
$('animOpen').addEventListener('click', () => openReelStudio());
$('approve').addEventListener('click', () => setStatus('approved'));
$('reject').addEventListener('click', () => setStatus('rejected'));
$('rerender').addEventListener('click', rerender);
$('publish').addEventListener('click', openPublish);
$('backToClip').addEventListener('click', () => showClip());
$('previewBounds').addEventListener('click', () => {
  const c = selectedClip();
  if (c) playSource(c.start, c.end);
});

// ------------------------------------------------------------ per-clip stock search (grows the library)

state.stockFor = null;
/** Words of the last search on this clip: the review strip shows only their results. */
state.stockWords = null;
/**
 * Stock search lives under the Stock B-roll switch: hidden while it's off. A new clip closes the
 * term picker and clears the results from view (unreviewed clips stay pending in the library and
 * come back the next time their word is searched).
 */
function resetStockSearch(c) {
  $('stockSearch').hidden = !c.effective.broll;
  if (state.stockFor === c.id) return;
  state.stockFor = c.id;
  state.stockWords = null;
  $('stockTerms').hidden = true;
  $('stockPending').hidden = true;
  $('stockPending').replaceChildren();
}
function termChip(t, checked) {
  const label = document.createElement('label');
  label.title = t.from === 'custom' ? 'your word' : `${t.from}${t.count > 1 ? ` · said ${t.count}×` : ''} · searched as "${t.query}" (${t.lang})`;
  label.innerHTML = `<input type="checkbox" ${checked ? 'checked' : ''}> ${esc(t.word)}${t.have ? ` <small>${t.have} in library</small>` : ''}`;
  label.querySelector('input').dataset.term = JSON.stringify({ word: t.word, query: t.query, lang: t.lang });
  return label;
}
$('stockFind').addEventListener('click', async () => {
  const c = selectedClip();
  if (!c) return;
  if (!$('stockTerms').hidden) {
    $('stockTerms').hidden = true;
    return;
  }
  try {
    const { terms, keys } = await api('GET', `/api/videos/${state.videoId}/clips/${c.id}/stock-terms`);
    if (!keys.pixabay && !keys.pexels) return toast('Add PIXABAY_API_KEY (or PEXELS_API_KEY) to .env to search stock', true);
    // Pre-pick the top 3 words that have no footage yet.
    let picked = 0;
    $('stockTermList').replaceChildren(...terms.slice(0, 16).map((t) => termChip(t, !t.have && picked++ < 3)));
    if (!terms.length) $('stockTermList').textContent = 'No places or topic words found in this clip: add your own word below.';
    $('stockTerms').hidden = false;
  } catch (e) {
    toast(e.message, true);
  }
});
$('stockTermAdd').addEventListener('click', () => {
  const word = $('stockTermCustom').value.trim().toLowerCase();
  if (!word) return;
  if ($('stockTermList').querySelector('input') === null) $('stockTermList').textContent = '';
  $('stockTermList').append(termChip({ word, query: word, lang: 'es', from: 'custom', count: 1, have: 0 }, true));
  $('stockTermCustom').value = '';
});
$('stockTermCustom').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('stockTermAdd').click();
  }
});
$('stockGo').addEventListener('click', async () => {
  const c = selectedClip();
  const terms = [...$('stockTermList').querySelectorAll('input:checked')].map((i) => JSON.parse(i.dataset.term));
  if (!c || !terms.length) return toast('Pick at least one word', true);
  if (terms.length > 8) return toast('At most 8 words per search', true);
  try {
    const job = await api('POST', `/api/videos/${state.videoId}/clips/${c.id}/stock-search`, { terms });
    $('stockTerms').hidden = true;
    renderJob(job);
    pollJob();
  } catch (e) {
    toast(e.message, true);
  }
});

/** The strip of searched clips waiting for review (all clips, newest first). */
async function refreshPendingStock(job) {
  // A finished search on the clip on screen: show the results for the words it searched.
  if (job && job.clipId === state.selected) state.stockWords = (job.result || []).map((r) => r.word);
  if (job && job.state === 'done') {
    const res = job.result || [];
    const added = res.reduce((s, r) => s + r.added.length, 0);
    const blank = res.reduce((s, r) => s + r.blank.length, 0);
    const errors = res.filter((r) => r.error).map((r) => `${r.word}: ${r.error}`);
    toast(`${added} stock clip${added === 1 ? '' : 's'} to review${blank ? ` · ${blank} blank one${blank === 1 ? '' : 's'} dropped` : ''}${errors.length ? ` · ${errors.join('; ')}` : ''}`, Boolean(errors.length && !added));
  }
  const box = $('stockPending');
  if (!state.stockWords) {
    box.hidden = true;
    return box.replaceChildren();
  }
  let list = [];
  try {
    const words = new Set(state.stockWords);
    list = (await api('GET', '/api/stock/pending')).filter((s) => s.terms.some((t) => words.has(t)));
  } catch {
    /* keep the strip as it is */
  }
  box.hidden = !list.length;
  if (!list.length) return box.replaceChildren();
  box.innerHTML = `<div class="head">Found stock to review (${list.length}) · approved clips cut away when their word is said</div>
    <div class="pending-grid">${list
      .map(
        (s) => `<div class="pending-card" data-id="${esc(s.id)}">
          <video src="${s.url}#t=1" muted loop playsinline preload="metadata"></video>
          <span class="why">"${esc(s.terms.join(', '))}" · <a href="${esc(s.sourceUrl)}" target="_blank" rel="noopener">${esc(s.source)}</a></span>
          <span class="acts"><button type="button" class="btn sm" data-verdict="approve" title="Add to the library">✓</button><button type="button" class="btn sm danger" data-verdict="reject" title="Delete and never fetch again">✕</button></span>
        </div>`,
      )
      .join('')}</div>`;
  for (const v of box.querySelectorAll('video')) {
    v.addEventListener('mouseenter', () => v.play().catch(() => {}));
    v.addEventListener('mouseleave', () => v.pause());
  }
}
$('stockPending').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-verdict]');
  if (!b) return;
  const card = b.closest('.pending-card');
  try {
    await api('POST', '/api/stock/review', { ids: [card.dataset.id], verdict: b.dataset.verdict });
    toast(b.dataset.verdict === 'approve' ? 'Added to the stock library · re-render a clip to use it' : 'Removed and blocked');
    await refreshPendingStock();
    if (b.dataset.verdict === 'approve') await loadClips({ keepSelection: true });
  } catch (err) {
    toast(err.message, true);
  }
});

// ------------------------------------------------------------ playback speed (kept across clips and reloads)

const SPEEDS = [1, 1.25, 1.5, 2];
function setSpeed(v) {
  const p = $('player');
  // defaultPlaybackRate survives a new src (each clip/source load); playbackRate applies now.
  p.defaultPlaybackRate = p.playbackRate = v;
  for (const b of $('speedGroup').querySelectorAll('[data-speed]')) b.classList.toggle('on', Number(b.dataset.speed) === v);
  try {
    localStorage.setItem('clipper.speed', String(v));
  } catch {
    /* private mode: just don't remember */
  }
}
$('speedGroup').addEventListener('click', (e) => {
  const b = e.target.closest('[data-speed]');
  if (b) setSpeed(Number(b.dataset.speed));
});
$('player').addEventListener('loadedmetadata', () => {
  const p = $('player');
  if (p.playbackRate !== p.defaultPlaybackRate) p.playbackRate = p.defaultPlaybackRate;
});
setSpeed(
  (() => {
    try {
      const v = Number(localStorage.getItem('clipper.speed'));
      return SPEEDS.includes(v) ? v : 1;
    } catch {
      return 1;
    }
  })(),
);

document.addEventListener('keydown', (e) => {
  if (e.target.matches('input, select, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
  if ($('reelDialog').open) return; // the clip shortcuts (A approve, X reject...) don't reach behind the studio
  if (document.querySelector('dialog[open]')) return; // nor behind any other dialog (help, upload, settings…)
  if (e.key === '?') {
    openHelp();
    e.preventDefault();
    return;
  }
  if (e.key === '<' || e.key === '>') {
    const i = SPEEDS.indexOf($('player').defaultPlaybackRate);
    setSpeed(SPEEDS[Math.max(0, Math.min(SPEEDS.length - 1, (i < 0 ? 0 : i) + (e.key === '>' ? 1 : -1)))]);
    return;
  }
  const list = clips().filter((c) => state.filter === 'all' || c.status === state.filter);
  const i = list.findIndex((c) => c.id === state.selected);
  const busy = state.data && state.data.busy;
  switch (e.key.toLowerCase()) {
    case 'j':
      if (list[i + 1]) select(list[i + 1].id);
      break;
    case 'k':
      if (i > 0) select(list[i - 1].id);
      break;
    case 'a':
      if (!busy) setStatus('approved');
      break;
    case 'x':
      if (!busy) setStatus('rejected');
      break;
    case 'r':
      if (!busy) rerender();
      break;
    case '[':
      if (!busy) nudge('start', -1);
      break;
    case ']':
      if (!busy) nudge('start', 1);
      break;
    case ',':
      if (!busy) nudge('end', -1);
      break;
    case '.':
      if (!busy) nudge('end', 1);
      break;
    case 'i':
      if (!busy) setSegEdge('in');
      break;
    case 'o':
      if (!busy) setSegEdge('out');
      break;
    case 'p':
      if (!busy) pickPerson();
      break;
    case '/':
      $('searchInput').focus();
      $('searchInput').select();
      break;
    case 'escape':
      if (framing.picking) hideFaces();
      else showClip();
      break;
    default:
      return;
  }
  e.preventDefault();
});

(async () => {
  try {
    await loadProjects();
    await loadVideos();
    await loadClips();
    const v = currentVideo();
    if (v && v.job && (v.job.state === 'running' || v.job.state === 'queued')) pollJob();
    // Pick up downloads that were running before a page refresh.
    watchJobs();
  } catch (e) {
    toast(e.message, true);
  }
})();

// ------------------------------------------------------------ card layout banner (per clip)

/** The banner editor shows for card-layout clips: the clip's own text, or the project default as a hint. */
function renderBanner(c) {
  const on = Boolean(c.effective.card);
  $('bannerField').hidden = !on;
  if (!on) return;
  const own = c.banner !== undefined && c.banner !== null;
  if (document.activeElement !== $('banner')) $('banner').value = own ? c.banner : '';
  $('banner').placeholder = c.effective.banner || 'e.g. Así es una operación de cirugía estética de [15.000 dólares] desde dentro';
  $('bannerNote').textContent = own ? 'Own text for this clip' : 'Project default (type to change it for this clip)';
  $('bannerReset').hidden = !own;
  // Preview in the project's highlight colour.
  $('bannerPreview').style.setProperty('--banner-hi', c.effective.bannerColor || '#FFD400');
  previewBanner(own ? c.banner : c.effective.banner || '');
  showHookCount(c);
}
$('banner').addEventListener('change', (e) => {
  const v = e.target.value.trim();
  patch({ banner: v || null }, v ? 'Banner saved; re-render to see it' : 'Back to the project banner');
});
$('bannerReset').addEventListener('click', () => {
  $('banner').value = '';
  patch({ banner: null }, 'Back to the project banner');
});

/** Live preview of the banner with the part that will be highlighted (same rules as the render). */
let bannerTimer = null;
function previewBanner(text) {
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(async () => {
    if (!text.trim()) return ($('bannerPreview').textContent = '');
    try {
      const parts = await api('GET', `/api/banner-preview?text=${encodeURIComponent(text)}`);
      $('bannerPreview').innerHTML = parts.map((p) => (p.hi ? `<b>${esc(p.text)}</b>` : esc(p.text))).join('');
    } catch {
      /* keep the last preview */
    }
  }, 200);
}
$('banner').addEventListener('input', (e) => previewBanner(e.target.value || e.target.placeholder));

/** How many hand-written hooks this project has collected (they guide future hook generation). */
async function showHookCount(c) {
  const v = currentVideo();
  if (!v || !v.project) return;
  try {
    const list = await api('GET', `/api/hook-examples?project=${encodeURIComponent(v.project)}`);
    const own = c.banner !== undefined && c.banner !== null;
    $('bannerNote').textContent = `${own ? 'Own text for this clip' : 'Project default (type to change it for this clip)'} · ${list.length} hand-written hook${list.length === 1 ? '' : 's'} saved as examples`;
  } catch {
    /* note stays as it is */
  }
}

// ------------------------------------------------------------ split layout: bottom image (per clip)

state.imgFor = null;
state.imgWords = null;
/** Shown for split-layout clips: the bottom image now, and a search to pick another. */
function renderSplitImage(c) {
  const split = c.effective.reframe === 'split' || (c.effective.layout && c.effective.layout.kind === 'split');
  $('splitImageBox').hidden = !split;
  if (!split) return;
  const img = c.effective.splitImage;
  if (img) $('splitImageNow').src = img.url;
  else $('splitImageNow').removeAttribute('src');
  $('splitImageNote').textContent = !img
    ? 'No image yet: the bottom half shows the video, blurred. Find one below.'
    : img.picked
      ? 'Picked for this clip'
      : "Found for the clip's words (pick another below)";
  $('imgAuto').hidden = !(img && img.picked);
  if (c.effective.splitMotion) $('splitImageNote').textContent = `Not shown: the motion loop "${c.effective.splitMotion.title}" fills the bottom half (pick "Image" below to use it)`;
  renderMotionGrid(c);
  const why = c.effective.layout && c.effective.layout.kind === 'split' ? c.effective.layout.reason : '';
  $('splitReason').textContent = why ? `· split because: ${why}` : '';
  // A new clip closes the picker and clears the results.
  if (state.imgFor !== c.id) {
    state.imgFor = c.id;
    state.imgWords = null;
    $('imgTerms').hidden = true;
    $('imgResults').hidden = true;
    $('imgResults').replaceChildren();
  }
}
$('imgFind').addEventListener('click', async () => {
  const c = selectedClip();
  if (!c) return;
  if (!$('imgTerms').hidden) return ($('imgTerms').hidden = true);
  try {
    const { terms, keys } = await api('GET', `/api/videos/${state.videoId}/clips/${c.id}/stock-terms`);
    if (!keys.pixabay && !keys.pexels) return toast('Add PIXABAY_API_KEY (or PEXELS_API_KEY) to .env to search images', true);
    $('imgTermList').replaceChildren(...terms.slice(0, 16).map((t, i) => termChip({ ...t, have: 0 }, i < 2)));
    if (!terms.length) $('imgTermList').textContent = 'No places or topic words found in this clip: add your own word below.';
    $('imgTerms').hidden = false;
  } catch (e) {
    toast(e.message, true);
  }
});
$('imgTermAdd').addEventListener('click', () => {
  const word = $('imgTermCustom').value.trim().toLowerCase();
  if (!word) return;
  if ($('imgTermList').querySelector('input') === null) $('imgTermList').textContent = '';
  $('imgTermList').append(termChip({ word, query: word, lang: 'es', from: 'custom', count: 1, have: 0 }, true));
  $('imgTermCustom').value = '';
});
$('imgTermCustom').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    $('imgTermAdd').click();
  }
});
$('imgGo').addEventListener('click', async () => {
  const c = selectedClip();
  const terms = [...$('imgTermList').querySelectorAll('input:checked')].map((i) => JSON.parse(i.dataset.term));
  if (!c || !terms.length) return toast('Pick at least one word', true);
  try {
    const job = await api('POST', `/api/videos/${state.videoId}/clips/${c.id}/image-search`, { terms });
    $('imgTerms').hidden = true;
    renderJob(job);
    pollJob();
  } catch (e) {
    toast(e.message, true);
  }
});
/** The images found for the last search on this clip; click one to use it. */
async function refreshImages(job) {
  if (job && job.clipId === state.selected) state.imgWords = (job.result || []).map((r) => r.word);
  if (job && job.state === 'done') {
    const errors = (job.result || []).filter((r) => r.error).map((r) => `${r.word}: ${r.error}`);
    toast(errors.length ? errors.join('; ') : job.label || 'Images found', Boolean(errors.length));
  }
  const box = $('imgResults');
  if (!state.imgWords) return;
  const list = await api('GET', `/api/stock/images?words=${encodeURIComponent(state.imgWords.join(','))}`);
  const now = selectedClip()?.effective.splitImage?.id;
  box.hidden = !list.length;
  box.innerHTML = list
    .map((i) => `<button type="button" data-img="${esc(i.id)}" class="${i.id === now ? 'on' : ''}" title="${esc(i.terms.join(', '))} · ${esc(i.source)} · ${esc(i.author)}"><img src="${i.url}" alt="" loading="lazy"></button>`)
    .join('');
}
$('imgResults').addEventListener('click', (e) => {
  const b = e.target.closest('[data-img]');
  if (b) patch({ splitImage: b.dataset.img }, 'Bottom image picked; re-render to see it').then(() => refreshImages());
});
$('imgAuto').addEventListener('click', () => patch({ splitImage: null }, "Bottom image: found from the clip's words"));

// ------------------------------------------------------------ split layout: motion loop (per clip) + motion studio

state.motions = null;
/** Motion jobs from the server (newest first), and which ones this page already announced. */
state.motionJobs = [];
state.motionSeen = new Set();
state.motionTimer = null;

const MOTION_PHASES = [
  ['writing', 'Writing the animation'],
  ['fixing', 'Fixing what broke'],
  ['reviewing', 'Looking at its frames'],
  ['revising', 'Polishing it'],
  ['rendering', 'Rendering the loop'],
];
const MOTION_STYLES = ['calm and smooth', 'energetic', 'neon glow', 'minimal and clean', 'dark background', 'bright colours', 'finance / money', 'fitness / energy', 'medical / clinical', 'luxury gold'];

const runningMotion = () => state.motionJobs.filter((j) => j.state === 'running');
const elapsed = (from, to) => {
  const s = Math.max(0, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

async function loadMotions(force = false) {
  if (state.motions && !force) return state.motions;
  try {
    state.motions = await api('GET', '/api/motions');
  } catch {
    state.motions = [];
  }
  return state.motions;
}

/** The clip panel's tiles: "Image", the library, and a placeholder per animation being made. */
async function renderMotionGrid(c) {
  await loadMotions();
  const now = c.effective.splitMotion ? c.effective.splitMotion.id : null;
  const making = runningMotion()
    .map((j) => `<button type="button" class="making" data-studio="1" title="${esc(j.prompt)}">⏳ ${esc(motionPhaseLabel(j))}</button>`)
    .join('');
  $('motionGrid').innerHTML =
    `<button type="button" data-motion="none" class="${now ? '' : 'on'}" title="Use the bottom image"><span class="none">Image</span></button>` +
    state.motions
      .map(
        (m) =>
          `<button type="button" data-motion="${esc(m.id)}" class="${m.id === now ? 'on' : ''}" title="${esc(m.prompt)}"><video src="${m.loop}" poster="${m.poster}" muted loop playsinline preload="none"></video><span>${esc(m.title)}</span></button>`,
      )
      .join('') +
    making;
}
$('motionGrid').addEventListener('click', (e) => {
  if (e.target.closest('[data-studio]')) return openMotionStudio();
  const b = e.target.closest('[data-motion]');
  if (!b) return;
  const id = b.dataset.motion;
  patch({ splitMotion: id }, id === 'none' ? 'Bottom half: image; re-render to see it' : 'Motion loop picked; re-render to see it');
});
// Previews play on hover only (a dozen looping videos at once would be heavy).
$('motionGrid').addEventListener('mouseover', (e) => e.target.closest('video')?.play().catch(() => {}));
$('motionGrid').addEventListener('mouseout', (e) => e.target.closest('video')?.pause());

/** What the current phase is doing right now: "thinking", "1,234 characters written", "45%". */
function motionActivity(j) {
  const cur = j.steps.length ? j.steps[j.steps.length - 1].step : 'writing';
  if (cur === 'rendering') return `${Math.round((j.render || 0) * 100)}%`;
  if (j.activity && j.activity.phase === 'writing') return `${j.activity.chars.toLocaleString()} characters written`;
  if (j.activity && j.activity.phase === 'thinking') return 'thinking';
  return 'starting';
}
/** Short label of what a job is doing now. */
function motionPhaseLabel(j) {
  const cur = j.steps.length ? j.steps[j.steps.length - 1].step : 'writing';
  const label = (MOTION_PHASES.find(([k]) => k === cur) || [, 'Working'])[1];
  return `${label} · ${motionActivity(j)}`;
}

/** One job in the studio: phase checklist with times, live activity, progress bar, cancel/dismiss. */
function motionJobHtml(j) {
  const reached = new Set(j.steps.map((s) => s.step));
  const cur = j.steps.length ? j.steps[j.steps.length - 1].step : null;
  // Only show "fixing"/"polishing" when they happen.
  const phases = MOTION_PHASES.filter(([k]) => (k !== 'fixing' && k !== 'revising') || reached.has(k));
  const steps = phases
    .map(([k, label]) => {
      const i = j.steps.findIndex((s) => s.step === k);
      const next = j.steps[i + 1];
      let cls = 'todo';
      let extra = '';
      if (i >= 0 && k === cur && j.state === 'running') {
        cls = 'now';
        extra = ` <small>· ${esc(motionActivity(j))} · ${elapsed(j.steps[i].at)}</small>`;
      } else if (i >= 0) {
        // Finished phase (or the one a failed/cancelled job stopped in).
        cls = k !== cur || j.state === 'done' ? 'done' : 'todo';
        extra = ` <small>${elapsed(j.steps[i].at, next ? next.at : j.finishedAt)}</small>`;
      }
      return `<li class="${cls}">${esc(label)}${extra}</li>`;
    })
    .join('');
  let bar = '';
  if (j.state === 'running') {
    bar = cur === 'rendering' ? `<div class="ms-bar"><div style="width:${Math.round((j.render || 0) * 100)}%"></div></div>` : '<div class="ms-bar indeterminate"><div></div></div>';
  }
  const head =
    j.state === 'running'
      ? `<span class="ms-job-time">${elapsed(j.startedAt)}</span><button type="button" class="btn sm" data-cancel="${j.id}">Cancel</button>`
      : `<span class="ms-job-time">${j.state === 'done' ? '✓ done' : j.state === 'cancelled' ? 'cancelled' : 'failed'} · ${elapsed(j.startedAt, j.finishedAt)}</span><button type="button" class="btn sm" data-dismiss-motion="${j.id}" aria-label="Dismiss">×</button>`;
  const after =
    j.state === 'done' && j.result
      ? `<div class="ms-job-actions"><small class="muted" style="margin-right:auto">"${esc(j.result.title)}"${j.result.revised ? ' · polished after review' : ''}</small>${selectedSplitClip() ? `<button type="button" class="btn sm primary" data-use="${esc(j.result.id)}">Use on this clip</button>` : ''}</div>`
      : j.state === 'error'
        ? `<p class="err">${esc(j.error || 'failed')}</p><div class="ms-job-actions"><button type="button" class="btn sm" data-retry="${j.id}">Try again</button></div>`
        : j.state === 'cancelled'
          ? `<div class="ms-job-actions"><button type="button" class="btn sm" data-retry="${j.id}">Start again</button></div>`
          : '';
  return `<div class="ms-job ${j.state}"><div class="ms-job-top"><div class="ms-job-prompt" title="${esc(j.prompt)}">${j.seconds ? `<b>${j.seconds} s</b> · ` : ''}${esc(j.prompt)}</div>${head}</div><ul class="ms-steps">${steps}</ul>${bar}${after}</div>`;
}

/** The selected clip when it is in the split layout (only then can a loop be used on it). */
function selectedSplitClip() {
  const c = selectedClip();
  return c && (c.effective.reframe === 'split' || c.effective.reframe === 'split_face' || (c.effective.layout && c.effective.layout.kind === 'split')) ? c : null;
}

function renderMotionStudio() {
  if (!$('motionDialog').open) return;
  $('msJobs').innerHTML = state.motionJobs.map(motionJobHtml).join('');
  const usage = state.motionJobs.find((j) => j.usage)?.usage;
  $('msUsage').textContent = usage && usage.fiveHour != null ? `Plan usage: ${Math.round(usage.fiveHour * 100)}% of the 5-hour window${usage.sevenDay != null ? ` · ${Math.round(usage.sevenDay * 100)}% of the week` : ''}` : '';
  $('msCreate').disabled = runningMotion().length >= 3;
}

/** The library cards (rebuilt only when the library changes, so playing videos don't restart). */
function renderMotionLibrary() {
  const clip = selectedSplitClip();
  const now = clip && clip.effective.splitMotion ? clip.effective.splitMotion.id : null;
  const list = state.motions || [];
  $('msCount').textContent = list.length ? `(${list.length})` : '';
  $('msClipNote').textContent = clip ? `"Use" puts a loop under clip ${clip.id}` : 'Select a split clip to use a loop on it';
  $('msGrid').innerHTML = list.length
    ? list
        .map(
          (m) => `<div class="ms-card ${m.id === now ? 'on' : ''}">
  <video src="${m.loop}" poster="${m.poster}" muted loop playsinline autoplay preload="metadata"></video>
  <div class="ms-card-body"><div class="ms-card-title">${esc(m.title)} <small class="muted">${m.seconds}s</small></div><div class="ms-card-prompt" title="${esc(m.prompt)}">${esc(m.prompt)}</div></div>
  <div class="ms-card-actions">${clip ? `<button type="button" class="btn sm ${m.id === now ? '' : 'primary'}" data-use="${esc(m.id)}">${m.id === now ? '✓ On this clip' : 'Use on this clip'}</button>` : ''}<button type="button" class="btn sm" data-remix="${esc(m.id)}" title="Start a new description from this one">Remix</button><button type="button" class="btn sm del" data-delete="${esc(m.id)}" title="Delete from the library">🗑</button></div>
</div>`,
        )
        .join('')
    : '<p class="ms-empty">No loops yet: describe one on the left.</p>';
}

/** Floating progress while the studio is closed: what's being made and how far along; click to open. */
function renderMotionPill() {
  const pill = $('motionPill');
  const running = runningMotion();
  const fresh = state.motionJobs.filter((j) => j.state !== 'running' && state.motionSeen.has(j.id) && !state.motionPillDismissed?.has(j.id));
  if ($('motionDialog').open || (!running.length && !fresh.length)) {
    pill.hidden = true;
    return;
  }
  pill.hidden = false;
  if (running.length) {
    const j = running[0];
    pill.innerHTML = `<span class="spin"></span><span><b>${running.length > 1 ? `${running.length} motion loops` : 'Motion loop'}</b> · ${esc(motionPhaseLabel(j))} · ${elapsed(j.startedAt)}<span class="sub">${esc(j.prompt.slice(0, 70))}${j.prompt.length > 70 ? '…' : ''}</span></span>`;
  } else {
    const j = fresh[0];
    pill.innerHTML =
      j.state === 'done'
        ? `<span class="ok">✓</span><span><b>"${esc(j.result ? j.result.title : 'Motion loop')}" is ready</b><span class="sub">Click to see it in the motion studio</span></span>`
        : `<span class="bad">!</span><span><b>Motion loop ${j.state === 'cancelled' ? 'cancelled' : 'failed'}</b><span class="sub">${esc((j.error || '').slice(0, 90))}</span></span>`;
  }
}
state.motionPillDismissed = new Set();
$('motionPill').addEventListener('click', () => {
  for (const j of state.motionJobs) if (j.state !== 'running') state.motionPillDismissed.add(j.id);
  openMotionStudio();
});

/** Poll the motion jobs while any is running (and once on page load, to resume after a refresh). */
async function pollMotionJobs() {
  let jobs;
  try {
    jobs = await api('GET', '/api/motions/jobs');
  } catch {
    jobs = state.motionJobs; // server restarting: keep what we had
  }
  const before = new Map(state.motionJobs.map((j) => [j.id, j.state]));
  state.motionJobs = jobs;
  let libraryChanged = false;
  for (const j of jobs) {
    if (j.state === 'running') state.motionSeen.add(j.id);
    if (before.get(j.id) === 'running' && j.state !== 'running') {
      if (j.state === 'done') {
        libraryChanged = true;
        toast(`Motion loop "${j.result ? j.result.title : ''}" is ready`);
      } else if (j.state === 'error') toast(`Motion loop failed: ${j.error}`, true);
    }
  }
  if (libraryChanged) {
    await loadMotions(true);
    if ($('motionDialog').open) renderMotionLibrary();
  }
  renderMotionStudio();
  renderMotionPill();
  const c = selectedClip();
  if (c && !$('splitImageBox').hidden) renderMotionGrid(c);
  clearTimeout(state.motionTimer);
  state.motionTimer = runningMotion().length ? setTimeout(pollMotionJobs, 1000) : null;
}

async function openMotionStudio() {
  await loadMotions(true);
  if (!$('motionDialog').open) $('motionDialog').showModal();
  renderMotionLibrary();
  renderMotionStudio();
  renderMotionPill();
  if (!$('msPrompt').value) $('msPrompt').focus();
}
function closeMotionStudio() {
  // Seen in the studio: no need for the "ready" pill.
  for (const j of state.motionJobs) if (j.state !== 'running') state.motionPillDismissed.add(j.id);
  $('motionDialog').close();
}
$('motionStudioBtn').addEventListener('click', openMotionStudio);
$('motionStudioOpen').addEventListener('click', openMotionStudio);
$('msClose').addEventListener('click', closeMotionStudio);
$('motionDialog').addEventListener('close', () => {
  renderMotionPill();
  // Stop the library previews while hidden.
  $('msGrid').querySelectorAll('video').forEach((v) => v.pause());
});
$('motionDialog').addEventListener('click', (e) => {
  if (e.target === $('motionDialog')) closeMotionStudio(); // click on the backdrop
});

$('msChips').innerHTML = MOTION_STYLES.map((s) => `<button type="button" data-style="${esc(s)}">+ ${esc(s)}</button>`).join('');
$('msChips').addEventListener('click', (e) => {
  const b = e.target.closest('[data-style]');
  if (!b) return;
  const t = $('msPrompt');
  t.value = t.value.trim() ? `${t.value.trim().replace(/[.,]$/, '')}, ${b.dataset.style}` : `${b.dataset.style[0].toUpperCase()}${b.dataset.style.slice(1)}`;
  t.focus();
});

async function createMotion(prompt, text, seconds) {
  if (!prompt || prompt.length < 5) return toast('Describe the animation first', true);
  try {
    const job = await api('POST', '/api/motions', { prompt, text: text || undefined, seconds: seconds || undefined });
    state.motionSeen.add(job.id);
    state.motionJobs = [job, ...state.motionJobs.filter((j) => j.id !== job.id)];
    renderMotionStudio();
    pollMotionJobs();
    return job;
  } catch (e) {
    toast(e.message, true);
  }
}
$('msCreate').addEventListener('click', async () => {
  const job = await createMotion($('msPrompt').value.trim(), $('msText').value.trim(), Number($('msSeconds').value) || undefined);
  if (job) {
    $('msPrompt').value = '';
    $('msText').value = '';
    $('msSeconds').value = '';
  }
});
$('msPrompt').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) $('msCreate').click();
});

// Job and library actions (event delegation over the whole studio).
$('motionDialog').addEventListener('click', async (e) => {
  const t = e.target.closest('button');
  if (!t) return;
  if (t.dataset.cancel) {
    t.disabled = true;
    await api('POST', `/api/motions/jobs/${t.dataset.cancel}/cancel`).catch((err) => toast(err.message, true));
    pollMotionJobs();
  } else if (t.dataset.dismissMotion) {
    await api('DELETE', `/api/motions/jobs/${t.dataset.dismissMotion}`).catch(() => {});
    state.motionJobs = state.motionJobs.filter((j) => j.id !== t.dataset.dismissMotion);
    renderMotionStudio();
  } else if (t.dataset.retry) {
    const j = state.motionJobs.find((x) => x.id === t.dataset.retry);
    if (j) await createMotion(j.prompt, j.text, j.seconds);
  } else if (t.dataset.use) {
    await patch({ splitMotion: t.dataset.use }, 'Motion loop picked; re-render to see it');
    renderMotionLibrary();
  } else if (t.dataset.remix) {
    const m = (state.motions || []).find((x) => x.id === t.dataset.remix);
    if (m) {
      $('msPrompt').value = m.prompt;
      $('msSeconds').value = [5, 10, 15, 20, 30, 45, 60].includes(m.seconds) ? String(m.seconds) : '';
      $('msText').value = (m.params && m.params.text) || '';
      $('msPrompt').focus();
    }
  } else if (t.dataset.delete) {
    const m = (state.motions || []).find((x) => x.id === t.dataset.delete);
    if (!m || !(await askConfirm(`Delete "${m.title}" from the library?`, 'Clips using it go back to their image at the next render.', { ok: 'Delete', danger: true }))) return;
    try {
      await api('DELETE', `/api/motions/${m.id}`);
      await loadMotions(true);
      renderMotionLibrary();
      const c = selectedClip();
      if (c) await loadClips({ keepSelection: true });
    } catch (err) {
      toast(err.message, true);
    }
  }
});

// Resume after a page refresh: show anything still being made.
pollMotionJobs();

// ------------------------------------------------------------ search inside the video

/** Show the results instead of the clip list while a query or a quick filter is on. */
function renderSearchChrome() {
  const s = state.search;
  const on = searchActive();
  $('tabs').hidden = on;
  $('clipList').hidden = on;
  $('searchResults').hidden = !on;
  $('searchNote').hidden = !on;
  if (!on) renderList();
  else $('emptyList').hidden = true;
  document.querySelectorAll('[data-smode]').forEach((b) => b.classList.toggle('on', b.dataset.smode === s.mode));
  document.querySelectorAll('[data-sfilter]').forEach((b) => {
    b.classList.toggle('on', b.dataset.sfilter === s.filter);
    b.setAttribute('aria-pressed', String(b.dataset.sfilter === s.filter));
  });
  const sort = searchSort();
  document.querySelectorAll('[data-ssort]').forEach((b) => b.classList.toggle('on', b.dataset.ssort === sort));
}

/** The order results come in: the one picked, else best-first for a meaning query, else time. */
function searchSort() {
  return state.search.sort || (state.search.mode === 'meaning' && state.search.q.trim() ? 'score' : 'time');
}

async function runSearch() {
  const s = state.search;
  clearTimeout(s.timer);
  clearTimeout(s.retry);
  renderSearchChrome();
  if (!searchActive() || !state.videoId) {
    s.last = null;
    drawTimeline();
    return;
  }
  const my = ++s.seq;
  const videoId = state.videoId;
  const params = new URLSearchParams({ q: s.q.trim(), mode: s.mode });
  if (s.filter) params.set('filter', s.filter);
  params.set('sort', searchSort());
  if (s.forVideo !== videoId || !s.last) $('searchNote').textContent = 'Searching…';
  try {
    const r = await api('GET', `/api/videos/${videoId}/search?${params}`);
    if (my !== s.seq) return;
    s.last = r;
    s.forVideo = videoId;
    s.picked = -1;
    renderSearchResults();
    // The semantic index is built once per video in the background: ask again until it's ready.
    if (r.semantic === 'indexing' && s.mode === 'meaning' && s.q.trim()) s.retry = setTimeout(runSearch, 2500);
  } catch (e) {
    if (my !== s.seq) return;
    s.last = null;
    s.forVideo = videoId;
    $('searchResults').innerHTML = '';
    $('searchNote').textContent = e.message;
    drawTimeline();
  }
}

/** Snippet HTML: highlighted words in <mark>, neighbours merged into one mark. */
function snippetHtml(h) {
  const hit = new Set(h.hits);
  let out = '';
  h.words.forEach((w, i) => {
    const sep = i ? ' ' : '';
    if (hit.has(i) && hit.has(i - 1)) out = out.replace(/<\/mark>$/, () => `${sep}${esc(w)}</mark>`);
    else out += hit.has(i) ? `${sep}<mark>${esc(w)}</mark>` : `${sep}${esc(w)}`;
  });
  return `${h.cutHead ? '… ' : ''}${out}${h.cutTail ? ' …' : ''}`;
}

const SEMANTIC_NOTE = {
  ready: 'ranked by meaning',
  off: 'keyword ranking (semantic model not installed)',
  error: 'keyword ranking (semantic model failed)',
};

function renderSearchResults() {
  const s = state.search;
  const r = s.last;
  if (!r) return;
  const n = r.results.length;
  const shown = r.total > n ? ` · showing ${n}` : '';
  const how =
    r.query.mode === 'words' || !r.query.q
      ? ''
      : r.semantic === 'indexing'
        ? ` · building semantic index ${Math.round((r.progress || 0) * 100)}%, keyword results for now`
        : ` · ${SEMANTIC_NOTE[r.semantic] || r.semantic}`;
  $('searchNote').textContent = `${r.total} result${r.total === 1 ? '' : 's'}${shown}${how}`;
  $('searchNote').title = r.note || '';
  const sel = selectedClip();
  const busy = Boolean(state.data && state.data.busy);
  const inReview = clips().filter((c) => c.inReview);
  $('searchResults').innerHTML = n
    ? r.results
        .map((h, i) => {
          const inClip = inReview.find((c) => h.at + 0.3 >= c.start && h.at + 0.3 < c.end);
          const kind = h.question ? `<span class="chip">${h.question}</span>` : '';
          const clipChip = inClip ? `<button type="button" class="chip" data-act="open" data-clip="${inClip.id}" title="This moment is inside clip #${rankOf(inClip.id)}: open it">in #${rankOf(inClip.id)}</button>` : '';
          const speaker = h.speaker ? `<span class="chip">${esc(h.speaker)}</span>` : '';
          const selName = sel ? `#${rankOf(sel.id)}` : 'the clip';
          return `<li class="hit ${i === s.picked ? 'sel' : ''}" data-i="${i}">
            <div class="hit-head"><button type="button" class="hit-time" data-act="play" title="Play the source from here">▶ ${fmt(h.at)}</button>${speaker}${kind}${clipChip}<span class="hit-score" title="Match score (0-1)">${h.score.toFixed(2)}</span></div>
            <div class="hit-text">${snippetHtml(h)}</div>
            <div class="hit-acts">
              <button type="button" class="link" data-act="clip" ${busy ? 'disabled' : ''} title="New clip in the review list that opens on this sentence and ends on a sentence (not rendered until you approve or re-render it)">✂ New clip here</button>
              <button type="button" class="link" data-act="start" ${sel && !busy ? '' : 'disabled'} title="Move the start of ${selName} to this sentence">⇤ ${selName} starts here</button>
              <button type="button" class="link" data-act="end" ${sel && !busy ? '' : 'disabled'} title="Move the end of ${selName} to the end of this passage">${selName} ends here ⇥</button>
            </div>
          </li>`;
        })
        .join('')
    : `<li class="empty">${r.query.mode === 'words' ? 'No exact matches. Try Meaning, or a shorter word with *.' : 'Nothing found.'}</li>`;
  drawTimeline();
}

async function clipFromResult(h) {
  try {
    const c = await api('POST', `/api/videos/${state.videoId}/clips`, { at: h.at, query: state.search.q.trim() || state.search.filter || '' });
    // New clips live in the review list: switch to it if a preset's set is showing.
    if (state.clipSet && state.clipSet !== 'all') {
      state.clipSet = '';
      $('clipSet').value = '';
    }
    await loadClips({ keepSelection: true });
    select(c.id);
    toast(`New clip ${fmt(c.start)} → ${fmt(c.end)} (${(c.end - c.start).toFixed(0)} s) in the review list: not rendered yet`);
  } catch (e) {
    toast(e.message, true);
  }
}

async function edgeFromResult(edge, h) {
  const c = selectedClip();
  if (!c) return toast('Select a clip first', true);
  const dur = state.data.video.durationS;
  const t = edge === 'start' ? Math.max(0, +(h.start - 0.25).toFixed(2)) : Math.min(dur, +(h.end + 0.3).toFixed(2));
  await patch({ [edge]: t }, `${edge === 'start' ? 'Start' : 'End'} of #${rankOf(c.id)} moved to ${fmt(t)}: re-render to update it`);
  renderRange(true);
}

$('searchResults').addEventListener('click', (e) => {
  const li = e.target.closest('.hit');
  const r = state.search.last;
  if (!li || !r) return;
  const h = r.results[Number(li.dataset.i)];
  if (!h) return;
  const act = e.target.closest('[data-act]');
  const what = act ? act.dataset.act : 'play';
  if (what === 'open') return select(act.dataset.clip);
  if (what === 'clip') return clipFromResult(h);
  if (what === 'start' || what === 'end') return edgeFromResult(what, h);
  pickSearchResult(Number(li.dataset.i));
});

/** Pick result i (from the list or a timeline tick): highlight it, mark it, play the source there. */
function pickSearchResult(i) {
  const h = state.search.last && state.search.last.results[i];
  if (!h) return;
  state.search.picked = i;
  document.querySelectorAll('#searchResults .hit').forEach((x) => {
    const on = Number(x.dataset.i) === i;
    x.classList.toggle('sel', on);
    if (on) x.scrollIntoView({ block: 'nearest' });
  });
  drawTimeline();
  playSource(h.at);
}

$('searchInput').addEventListener('input', (e) => {
  state.search.q = e.target.value;
  clearTimeout(state.search.timer);
  state.search.timer = setTimeout(runSearch, 300);
});
$('searchInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    runSearch();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    e.target.value = '';
    state.search.q = '';
    state.search.filter = null;
    runSearch();
    e.target.blur();
  }
});
document.querySelector('.search-opts').addEventListener('click', (e) => {
  const m = e.target.closest('[data-smode]');
  const f = e.target.closest('[data-sfilter]');
  const o = e.target.closest('[data-ssort]');
  if (o) state.search.sort = o.dataset.ssort;
  else if (m) state.search.mode = m.dataset.smode;
  else if (f) state.search.filter = state.search.filter === f.dataset.sfilter ? null : f.dataset.sfilter;
  else return;
  runSearch();
});

// ------------------------------------------------------------ animations studio (explainer reels)
// Script line by line (text, key words, big words, cards, pose, flash, CTA), brand + palette, voice
// (ElevenLabs/Gemini, cached per line on the server), quick stills, then voice/render jobs in /api/jobs.

const RS_STYLE_KEYS = [
  ['background', 'Page'],
  ['ink', 'Ink'],
  ['accent', 'Key words'],
  ['card', 'Cards'],
  ['muted', 'Read-ahead'],
  ['panel', 'Panels'],
  ['panelText', 'Panel text'],
  ['decor', 'Decoration'],
];
/** The card fields each card type draws (src/reel_scene.ts). */
const RS_CARD_FIELDS = {
  stat: ['label', 'value', 'unit', 'badge', 'icon', 'chart'],
  bubble: ['tag', 'label', 'text'],
  phone: ['label', 'text', 'screen'],
  chat: ['label', 'title', 'text', 'badge'],
  checklist: ['label', 'items'],
  timeline: ['label', 'items', 'badge'],
  comment: ['value', 'items'],
};
const RS_CARD_LABELS = { label: 'Label', text: 'Text', value: 'Value', unit: 'Unit', tag: 'Tag', badge: 'Badge', title: 'Title', icon: 'Icon', chart: 'Chart', screen: 'Screen', items: 'Items (one per line)', at: 'On word #' };
const RS_CARD_MAX = { label: 80, text: 120, value: 24, unit: 16, tag: 24, badge: 32, title: 60 };
const RS_TIMING = { tts: 'timing: generated voice', voice: 'timing: recorded voice', estimate: 'timing: estimated pace' };
const rs = { setup: null, list: [], reel: null, script: null, dirty: false, t: 0, timeline: null, voice: null, previewTimer: null, previewSeq: 0, job: null, jobTimer: null, voices: {} };

const plainTitle = (t) => String(t || '').replace(/[[\]]/g, '');
const newCard = (type) => ({ type, label: '', text: '', value: '', unit: '', tag: '', badge: '', title: '', icon: 'none', chart: 'none', screen: 'accent', items: [] });
/** The project the studio works in: the current video's, else the one picked in the menu. */
const reelProjectId = () => (rulesProject() ? rulesProject().id : null);
const reelBrand = () => (rs.setup && rs.script ? rs.setup.brands.find((b) => b.id === rs.script.brand) || null : null);

async function loadReelSetup(force = false) {
  if (!rs.setup || force) rs.setup = await api('GET', '/api/reels/setup');
  return rs.setup;
}

async function loadReelList() {
  rs.list = await api('GET', '/api/reels');
  state.reelCounts = {};
  for (const r of rs.list) state.reelCounts[r.project || 'none'] = (state.reelCounts[r.project || 'none'] || 0) + 1;
  renderReelList();
  const c = selectedClip();
  if (c) renderAnimBox(c);
}

function renderReelList() {
  const pid = reelProjectId();
  const all = $('rsAllProjects').checked || !pid;
  const list = rs.list.filter((r) => all || r.project === pid);
  const pname = pid ? (state.projects.find((p) => p.id === pid) || { name: pid }).name : null;
  $('rsCount').textContent = `(${list.length})`;
  $('rsProjectNote').textContent = pname ? `${pname} · exports to exports/${pname}/reels/, named by the project's title variations + {n}` : 'No project picked: showing every reel';
  $('rsReels').innerHTML = list.length
    ? list
        .map((r) => {
          const meta = [`${r.lines} lines`, r.voice === 'tts' ? 'voice' : r.voice === 'recorded' ? 'recorded voice' : 'no voice', r.render ? (r.render.durationS ? `${r.render.durationS.toFixed(1)} s` : 'rendered') : 'not rendered', r.stale ? 'changed since render' : ''].filter(Boolean).join(' · ');
          return `<li class="${rs.script && rs.script.id === r.id ? 'on' : ''}">
  <button type="button" class="rs-item" data-open="${esc(r.id)}" ${r.error ? 'disabled' : ''}>
    ${r.render ? `<img src="/reel-media/${esc(r.id)}/poster.jpg?v=${encodeURIComponent(r.render.renderedAt)}" alt="">` : '<span class="rs-noposter">🎞</span>'}
    <span><b>${esc(plainTitle(r.title))}</b><small class="muted">${esc(r.id)} · ${esc(meta)}</small>${r.exported ? `<small class="ok">✓ ${esc(r.exported.name)}.mp4</small>` : ''}${r.error ? `<small class="bad">${esc(r.error)}</small>` : ''}</span>
  </button>
  <button type="button" class="btn sm" data-archive="${esc(r.id)}" title="Archive: moves the script to profiles/reels/archive/ (renders and exports stay)">🗄</button>
</li>`;
        })
        .join('')
    : '<p class="ms-empty">No reels yet here. Start one above.</p>';
}

async function openReelStudio(id) {
  if (!$('reelDialog').open) $('reelDialog').showModal();
  renderStudioIntro();
  try {
    await loadReelSetup(true);
    await loadReelList();
    if (id) await openReel(id);
    else if (rs.script) {
      renderReelForm();
      renderReelLines();
      schedulePreview();
    } else showReelEditor(false);
  } catch (e) {
    toast(e.message, true);
  }
}

function showReelEditor(on) {
  $('rsForm').hidden = !on;
  $('rsEmpty').hidden = on;
  $('rsVoiceBtn').disabled = !on;
  $('rsRenderBtn').disabled = !on;
  if (!on) {
    $('rsFrame').removeAttribute('src');
    $('rsNotes').innerHTML = '';
    $('rsVideo').hidden = true;
    $('rsExported').textContent = '';
  }
}

async function confirmDiscard() {
  return !rs.dirty || !rs.script || askConfirm('Discard unsaved changes?', `Reel ${rs.script.id} has changes that are not saved.`, { ok: 'Discard', danger: true });
}

async function openReel(id) {
  if (rs.script && rs.script.id !== id && !(await confirmDiscard())) return;
  setReel(await api('GET', `/api/reels/${id}`));
}

function setReel(d) {
  rs.reel = d;
  rs.script = d.script;
  rs.voice = d.voice;
  rs.dirty = false;
  rs.t = 0;
  rs.timeline = null;
  $('rsDirty').hidden = true;
  showReelEditor(true);
  renderReelForm();
  renderReelLines();
  renderReelMedia();
  renderReelList();
  schedulePreview(0);
  if (d.job) trackReelJob(d.job);
}

function markReelDirty(rebuildLines = false) {
  rs.dirty = true;
  $('rsDirty').hidden = false;
  if (rebuildLines) renderReelLines();
  schedulePreview();
}

const rsOpt = (value, label, on) => `<option value="${esc(value)}" ${on ? 'selected' : ''}>${esc(label)}</option>`;

/** The top of the editor (everything but the lines) from rs.script. */
function renderReelForm() {
  const s = rs.script;
  const setup = rs.setup;
  $('rsId').textContent = `profiles/reels/${s.id}.yaml`;
  $('rsTitles').value = s.titles.join('\n');
  $('rsProject').innerHTML = [rsOpt('', 'No project', !s.project), ...setup.projects.map((p) => rsOpt(p.id, p.name, p.id === s.project))].join('');
  $('rsLanguage').value = s.language;
  $('rsBrand').innerHTML = [...setup.brands.map((b) => rsOpt(b.id, `${b.id} (${b.poses.length} poses)`, b.id === s.brand)), rsOpt('', 'No mascot', !s.brand)].join('');
  $('rsMusic').innerHTML = [rsOpt('none', 'No music', s.music === 'none'), ...setup.music.map((m) => rsOpt(m.file, m.label, m.file === s.music))].join('');
  $('rsMusicDb').value = String(s.musicDb);
  $('rsMusicDbOut').textContent = `${s.musicDb} dB`;
  $('rsMusicDb').disabled = s.music === 'none';
  $('rsWpm').value = String(s.wpm);
  $('rsWpmOut').textContent = `${s.wpm} wpm`;
  $('rsStyle').innerHTML = RS_STYLE_KEYS.map(([k, label]) => `<label class="rs-swatch"><input type="color" data-style="${k}" value="${esc(s.style[k])}"> ${esc(label)}</label>`).join('');
  $('rsBrandPalette').disabled = !(reelBrand() && reelBrand().palette);
  renderReelVoice();
}

function renderReelVoice() {
  const tts = rs.script.tts;
  const engine = tts ? tts.engine : '';
  $('rsEngine').value = engine;
  for (const id of ['rsVoiceList', 'rsVoice', 'rsModel', 'rsSpeed', 'rsStability', 'rsSimilarity', 'rsStyleTts', 'rsLoadVoices']) $(id).disabled = !engine;
  const eng = engine ? rs.setup.engines[engine] : null;
  $('rsKeyNote').hidden = !eng || eng.key;
  $('rsKeyNote').textContent = eng && !eng.key ? `${eng.keyName} is not set in .env: the voice can't be generated. Add the key to .env (no restart needed), or pick "No voice".` : '';
  $('rsModelDefault').textContent = eng ? `(default ${eng.defaultModel})` : '';
  $('rsVoice').value = tts ? tts.voice : '';
  $('rsModel').value = (tts && tts.model) || '';
  $('rsStyleTts').value = (tts && tts.style) || '';
  const num = (id, v, def) => {
    $(id).value = String(v ?? def);
    $(`${id}Out`).textContent = v == null ? 'voice default (move to set)' : String(v);
  };
  num('rsSpeed', tts ? tts.speed : 1, 1);
  $('rsSpeedOut').textContent = `${tts ? tts.speed : 1}×`;
  num('rsStability', tts ? tts.stability : null, 0.5);
  num('rsSimilarity', tts ? tts.similarity : null, 0.75);
  const voices = rs.voices[rsVoiceKey(engine)] || [];
  $('rsVoiceList').innerHTML = [rsOpt('', voices.length ? 'Pick a voice…' : '— load list —', false), ...voices.map((v) => rsOpt(v.id, `${v.name}${v.labels ? ` · ${v.labels}` : ''}`, tts && v.id === tts.voice))].join('');
  renderVoiceButton();
}

/** Spanish reels with ElevenLabs list only Spain-Spanish (es-ES) voices; the "Voice id" field still takes any id. */
const rsVoiceKey = (engine) => (engine === 'elevenlabs' && rs.script && rs.script.language === 'es' ? 'elevenlabs:es' : engine);

async function loadVoices(engine) {
  if (!engine) return;
  const key = rsVoiceKey(engine);
  try {
    rs.voices[key] = await api('GET', `/api/reels/voices?engine=${engine}${key === 'elevenlabs:es' ? '&lang=es' : ''}`);
    renderReelVoice();
  } catch (e) {
    $('rsKeyNote').hidden = false;
    $('rsKeyNote').textContent = e.message;
  }
}

// -------- key words: click a word to bracket it

/** Words of a line with their key-word flag ([brackets]); punctuation stays on its word. */
function rsParseWords(text) {
  const out = [];
  let cur = '';
  let curHi = false;
  let hi = false;
  const push = () => {
    if (cur) out.push({ w: cur, hi: curHi });
    cur = '';
    curHi = false;
  };
  for (const ch of text) {
    if (ch === '[') hi = true;
    else if (ch === ']') hi = false;
    else if (/\s/.test(ch)) push();
    else {
      if (hi && /[\p{L}\p{N}]/u.test(ch)) curHi = true;
      cur += ch;
    }
  }
  push();
  return out;
}
/** Back to text: runs of key words in one bracket, opening/closing punctuation outside it ("¿[madrugarías]", "[SÍ]."). */
function rsBuildWords(words) {
  const out = [];
  for (let k = 0; k < words.length; ) {
    if (!words[k].hi) {
      out.push(words[k++].w);
      continue;
    }
    let e = k;
    while (e + 1 < words.length && words[e + 1].hi) e++;
    const group = words.slice(k, e + 1).map((w) => w.w);
    const lead = (group[0].match(/^[¿¡«"(]+/) || [''])[0];
    group[0] = group[0].slice(lead.length);
    const trail = (group[group.length - 1].match(/[.,;:!?…»")]+$/) || [''])[0];
    group[group.length - 1] = group[group.length - 1].slice(0, group[group.length - 1].length - trail.length);
    const inner = group.join(' ').trim();
    out.push(inner ? `${lead}[${inner}]${trail}` : `${lead}${trail}`);
    k = e + 1;
  }
  return out.join(' ');
}
function rsToggleWord(text, k) {
  const bracketed = /\[[^\]]+\]/.test(text);
  // Without brackets the engine highlights numbers by itself: keep them highlighted once brackets appear.
  const words = rsParseWords(text).map((w) => ({ ...w, hi: w.hi || (!bracketed && /\d/.test(w.w)) }));
  if (!words[k]) return text;
  words[k].hi = !words[k].hi;
  return rsBuildWords(words);
}
function rsWordChips(text) {
  const bracketed = /\[[^\]]+\]/.test(text);
  return rsParseWords(text)
    .map((w, k) => `<button type="button" class="rs-w ${w.hi ? 'hi' : !bracketed && /\d/.test(w.w) ? 'auto' : ''}" data-w="${k}">${esc(w.w)}</button>`)
    .join('');
}

// -------- lines

function rsCardHtml(c, j) {
  const sel = (k, list) => `<select data-cf="${k}">${list.map((v) => rsOpt(v, v, v === c[k])).join('')}</select>`;
  const input = (k) => {
    if (k === 'icon') return sel(k, rs.setup.cardIcons);
    if (k === 'chart') return sel(k, ['none', 'spark', 'bars']);
    if (k === 'screen') return sel(k, ['accent', 'white', 'dark']);
    if (k === 'items') return `<textarea rows="2" data-cf="items">${esc((c.items || []).join('\n'))}</textarea>`;
    return `<input type="text" data-cf="${k}" maxlength="${RS_CARD_MAX[k]}" value="${esc(c[k] || '')}">`;
  };
  const fields = [...(RS_CARD_FIELDS[c.type] || []), 'at'];
  return `<div class="rs-card" data-j="${j}">
  <div class="rs-card-head"><select data-cf="type" aria-label="Card type">${rs.setup.cardTypes.map((t) => rsOpt(t, `${t} card`, t === c.type)).join('')}</select><span class="spacer"></span><button type="button" class="btn sm" data-act="cdel" title="Remove this card">✕</button></div>
  <div class="rs-card-fields">${fields.map((k) => `<label><span>${RS_CARD_LABELS[k]}</span>${k === 'at' ? `<input type="number" min="0" step="1" data-cf="at" value="${c.at ?? ''}" placeholder="auto">` : input(k)}</label>`).join('')}</div>
  ${rsCardWidthHtml(c)}
</div>`;
}

/** The card's width range (px in the 1080 frame) from the server: natural = the look without a width. */
const rsWidthRange = (type) => (rs.setup && rs.setup.cardWidths ? rs.setup.cardWidths[type] : null);
const rsWidthLabel = (c, r) => (c.w == null ? `auto · ${r.natural} px` : `${Math.min(r.max, Math.max(r.min, c.w))} px`);

/** Width slider of a card: Auto = the type's own width, Full = the whole card zone (cards line up). */
function rsCardWidthHtml(c) {
  const r = rsWidthRange(c.type);
  if (!r) return '';
  const v = c.w == null ? r.natural : Math.min(r.max, Math.max(r.min, c.w));
  return `<div class="rs-card-width">
    <span>Width <small class="muted" data-cwout>${rsWidthLabel(c, r)}</small></span>
    <input type="range" data-cf="w" min="${r.min}" max="${r.max}" step="10" value="${v}" aria-label="Card width">
    <button type="button" class="btn sm" data-act="cwauto" title="Back to this card type's own width" ${c.w == null ? 'disabled' : ''}>Auto</button>
    <button type="button" class="btn sm" data-act="cwfull" title="As wide as the card zone (${r.max} px), so stacked cards line up">Full</button>
  </div>`;
}

function rsLineHtml(l, i) {
  const brand = reelBrand();
  const poses = [...new Set([l.pose, ...(brand ? brand.poses : [])])];
  return `<li class="rs-line" data-i="${i}">
  <div class="rs-line-head"><b>${i + 1}</b>
    <button type="button" class="link" data-act="seek" title="Show this line in the preview">▶ <span data-ls></span></button>
    <span data-vs></span>
    <span class="spacer"></span>
    <button type="button" class="btn sm" data-act="up" title="Move up" ${i === 0 ? 'disabled' : ''}>↑</button><button type="button" class="btn sm" data-act="down" title="Move down" ${i === rs.script.lines.length - 1 ? 'disabled' : ''}>↓</button><button type="button" class="btn sm" data-act="dup" title="Duplicate">⧉</button><button type="button" class="btn sm" data-act="del" title="Remove this line">✕</button>
  </div>
  <textarea rows="2" maxlength="240" data-f="text" aria-label="Line ${i + 1}: what the voice says ([brackets] = key words)">${esc(l.text)}</textarea>
  <div class="rs-words" data-words>${rsWordChips(l.text)}</div>
  <div class="rs-line-opts">
    <label><span>Pose</span><select data-f="pose">${poses.map((p) => rsOpt(p, p, p === l.pose)).join('')}</select></label>
    <label><span>Big words</span><input type="text" maxlength="40" data-f="big" value="${esc(l.big || '')}" placeholder="LAS [CUENTAS]"></label>
    <label><span>Pause after</span><input type="number" min="0" max="3" step="0.1" data-f="pause" value="${l.pause ?? ''}" placeholder="0.3"></label>
    <label class="check"><input type="checkbox" data-f="keep" ${l.keep ? 'checked' : ''}> keep cards</label>
    <label class="check"><input type="checkbox" data-f="qmarks" ${l.qmarks ? 'checked' : ''}> ? marks</label>
    <label class="check"><input type="checkbox" data-f="flash" ${l.flash ? 'checked' : ''}> flash</label>
    <button type="button" class="btn sm" data-act="cta" title="Call to action: dark flash before it + a comment card">CTA</button>
  </div>
  <div class="rs-cards">${l.cards.map(rsCardHtml).join('')}${l.cards.length < 3 ? `<select data-addcard aria-label="Add a card">${['<option value="">＋ Add a card…</option>', ...rs.setup.cardTypes.map((t) => rsOpt(t, `${t} card`, false))].join('')}</select>` : ''}</div>
</li>`;
}

function renderReelLines() {
  if (!rs.script) return;
  $('rsLines').innerHTML = rs.script.lines.map(rsLineHtml).join('');
  $('rsAddLine').disabled = rs.script.lines.length >= 40;
  updateLineBadges();
}

/** Per line: its start in the preview timeline and whether its voice is cached (no rebuild, so typing isn't interrupted). */
function updateLineBadges() {
  const tts = rs.script && rs.script.tts && rs.script.tts.voice;
  $('rsLines').querySelectorAll('.rs-line').forEach((li) => {
    const i = Number(li.dataset.i);
    const tl = rs.timeline && rs.timeline.lines[i];
    li.querySelector('[data-ls]').textContent = tl ? `${tl.start.toFixed(1)} s` : '';
    const cached = rs.voice && rs.voice.lines && rs.voice.lines[i];
    li.querySelector('[data-vs]').innerHTML = !tts
      ? ''
      : cached && !rs.dirty
        ? '<button type="button" class="link" data-act="listen" title="Listen to the cached voice of this line">🔊</button>'
        : cached
          ? '<span title="Voice cached (save to listen)">🔊</span>'
          : '<small class="muted" title="Not spoken yet: Generate voice speaks only these lines">○ no voice yet</small>';
  });
}

const lineOf = (el) => {
  const li = el.closest('.rs-line');
  return li ? { li, i: Number(li.dataset.i), line: rs.script.lines[Number(li.dataset.i)] } : null;
};

$('rsLines').addEventListener('input', (e) => {
  const t = e.target;
  const at = lineOf(t);
  if (!at) return;
  const { li, line } = at;
  if (t.dataset.f === 'text') {
    line.text = t.value;
    li.querySelector('[data-words]').innerHTML = rsWordChips(t.value);
  } else if (t.dataset.f === 'big') {
    if (t.value.trim()) line.big = t.value;
    else delete line.big;
  } else if (t.dataset.f === 'pause') {
    if (t.value === '') delete line.pause;
    else line.pause = Number(t.value);
  } else if (t.dataset.cf && t.dataset.cf !== 'type') {
    const card = line.cards[Number(t.closest('.rs-card').dataset.j)];
    const k = t.dataset.cf;
    if (k === 'items') card.items = t.value.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 8);
    else if (k === 'w') {
      // Live while dragging: no rebuild of the lines, the preview follows (debounced).
      card.w = Math.round(Number(t.value));
      const box = t.closest('.rs-card-width');
      const r = rsWidthRange(card.type);
      if (r) box.querySelector('[data-cwout]').textContent = rsWidthLabel(card, r);
      box.querySelector('[data-act="cwauto"]').disabled = false;
    } else if (k === 'at') {
      if (t.value === '') delete card.at;
      else card.at = Math.max(0, Math.round(Number(t.value)));
    } else card[k] = t.value;
  } else return;
  markReelDirty();
});
$('rsLines').addEventListener('change', (e) => {
  const t = e.target;
  const at = lineOf(t);
  if (!at) return;
  const { line } = at;
  if (t.dataset.f === 'pose') line.pose = t.value;
  else if (['keep', 'qmarks', 'flash'].includes(t.dataset.f)) line[t.dataset.f] = t.checked;
  else if (t.dataset.cf === 'type') {
    line.cards[Number(t.closest('.rs-card').dataset.j)].type = t.value;
    return markReelDirty(true);
  } else if (t.dataset.cf === 'icon' || t.dataset.cf === 'chart' || t.dataset.cf === 'screen') line.cards[Number(t.closest('.rs-card').dataset.j)][t.dataset.cf] = t.value;
  else if (t.matches('[data-addcard]')) {
    if (t.value) line.cards.push(newCard(t.value));
    return markReelDirty(true);
  } else return;
  markReelDirty();
});
$('rsLines').addEventListener('click', async (e) => {
  const w = e.target.closest('[data-w]');
  const b = e.target.closest('[data-act]');
  const at = lineOf(e.target);
  if (!at || (!w && !b)) return;
  const { li, i, line } = at;
  const lines = rs.script.lines;
  if (w) {
    line.text = rsToggleWord(line.text, Number(w.dataset.w));
    li.querySelector('[data-f="text"]').value = line.text;
    li.querySelector('[data-words]').innerHTML = rsWordChips(line.text);
    return markReelDirty();
  }
  switch (b.dataset.act) {
    case 'seek':
      if (rs.timeline && rs.timeline.lines[i]) schedulePreview(rs.timeline.lines[i].start + 0.8);
      return;
    case 'listen':
      $('rsVoicePreview').hidden = false;
      $('rsVoicePreview').src = `/reel-media/${rs.script.id}/line/${i}.wav?v=${Date.now()}`;
      $('rsVoicePreview').play().catch(() => {});
      return;
    case 'up':
    case 'down': {
      const j = b.dataset.act === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= lines.length) return;
      [lines[i], lines[j]] = [lines[j], lines[i]];
      return markReelDirty(true);
    }
    case 'dup':
      if (lines.length >= 40) return toast('40 lines at most', true);
      lines.splice(i + 1, 0, JSON.parse(JSON.stringify(line)));
      return markReelDirty(true);
    case 'del':
      if (lines.length <= 1) return toast('A reel needs at least one line', true);
      lines.splice(i, 1);
      return markReelDirty(true);
    case 'cta': {
      line.flash = true;
      const brand = reelBrand();
      if (brand && brand.poses.includes('cta')) line.pose = 'cta';
      if (!line.cards.some((c) => c.type === 'comment') && line.cards.length < 3) {
        const en = rs.script.language === 'en';
        line.cards.push({ ...newCard('comment'), value: en ? 'YES NO' : 'SÍ NO', items: en ? ['YES', 'NO'] : ['SÍ', 'NO'] });
      }
      return markReelDirty(true);
    }
    case 'cdel':
      line.cards.splice(Number(b.closest('.rs-card').dataset.j), 1);
      return markReelDirty(true);
    case 'cwauto':
    case 'cwfull': {
      const card = line.cards[Number(b.closest('.rs-card').dataset.j)];
      const r = rsWidthRange(card.type);
      if (b.dataset.act === 'cwauto' || !r) delete card.w;
      else card.w = r.max;
      return markReelDirty(true);
    }
  }
});
$('rsAddLine').addEventListener('click', () => {
  const lines = rs.script.lines;
  if (lines.length >= 40) return;
  // Before a CTA at the end, a new line goes above it.
  const at = lines.length && lines[lines.length - 1].flash ? lines.length - 1 : lines.length;
  lines.splice(at, 0, { text: rs.script.language === 'en' ? 'A new line.' : 'Una frase nueva.', pose: (reelBrand() && reelBrand().poses.includes('talk')) || !reelBrand() ? 'talk' : reelBrand().poses[0], cards: [], keep: false, qmarks: false, flash: false });
  markReelDirty(true);
  const li = $('rsLines').querySelector(`.rs-line[data-i="${at}"] textarea`);
  if (li) li.focus();
});

// -------- top fields

$('rsTitles').addEventListener('input', (e) => {
  rs.script.titles = e.target.value.split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 20);
  markReelDirty();
});
$('rsProject').addEventListener('change', (e) => {
  rs.script.project = e.target.value || null;
  markReelDirty();
});
$('rsLanguage').addEventListener('input', (e) => {
  rs.script.language = e.target.value.trim() || 'es';
  markReelDirty();
});
$('rsBrand').addEventListener('change', (e) => {
  rs.script.brand = e.target.value || null;
  $('rsBrandPalette').disabled = !(reelBrand() && reelBrand().palette);
  markReelDirty(true); // pose lists change
});
$('rsMusic').addEventListener('change', (e) => {
  rs.script.music = e.target.value;
  $('rsMusicDb').disabled = e.target.value === 'none';
  markReelDirty();
});
$('rsMusicDb').addEventListener('input', (e) => {
  rs.script.musicDb = Number(e.target.value);
  $('rsMusicDbOut').textContent = `${e.target.value} dB`;
  markReelDirty();
});
$('rsWpm').addEventListener('input', (e) => {
  rs.script.wpm = Number(e.target.value);
  $('rsWpmOut').textContent = `${e.target.value} wpm`;
  markReelDirty();
});
$('rsStyle').addEventListener('input', (e) => {
  if (!e.target.dataset.style) return;
  rs.script.style[e.target.dataset.style] = e.target.value;
  markReelDirty();
});
$('rsBrandPalette').addEventListener('click', () => {
  const b = reelBrand();
  if (!b || !b.palette) return;
  rs.script.style = { ...rs.setup.defaultStyle, ...b.palette };
  renderReelForm();
  markReelDirty();
});
$('rsResetPalette').addEventListener('click', () => {
  rs.script.style = { ...rs.setup.defaultStyle };
  renderReelForm();
  markReelDirty();
});

// -------- voice fields

$('rsEngine').addEventListener('change', (e) => {
  const engine = e.target.value;
  const prev = rs.script.tts;
  rs.script.tts = engine ? { engine, voice: prev && prev.engine === engine ? prev.voice : '', speed: prev ? prev.speed : 1 } : null;
  renderReelVoice();
  markReelDirty(true);
  if (engine && rs.setup.engines[engine].key && !rs.voices[rsVoiceKey(engine)]) loadVoices(engine);
});
$('rsLoadVoices').addEventListener('click', () => loadVoices($('rsEngine').value));
$('rsVoiceList').addEventListener('change', (e) => {
  if (!rs.script.tts || !e.target.value) return;
  rs.script.tts.voice = e.target.value;
  $('rsVoice').value = e.target.value;
  const v = (rs.voices[rsVoiceKey(rs.script.tts.engine)] || []).find((x) => x.id === e.target.value);
  if (v && v.previewUrl) {
    // The engine's own sample of the voice (no credits).
    $('rsVoicePreview').hidden = false;
    $('rsVoicePreview').src = v.previewUrl;
  }
  renderVoiceButton();
  markReelDirty(true);
});
$('rsVoice').addEventListener('input', (e) => {
  if (!rs.script.tts) return;
  rs.script.tts.voice = e.target.value.trim();
  markReelDirty();
});
for (const [id, key] of [['rsModel', 'model'], ['rsStyleTts', 'style']]) {
  $(id).addEventListener('input', (e) => {
    if (!rs.script.tts) return;
    if (e.target.value.trim()) rs.script.tts[key] = e.target.value.trim();
    else delete rs.script.tts[key];
    markReelDirty();
  });
}
for (const [id, key] of [['rsSpeed', 'speed'], ['rsStability', 'stability'], ['rsSimilarity', 'similarity']]) {
  $(id).addEventListener('input', (e) => {
    if (!rs.script.tts) return;
    rs.script.tts[key] = Number(e.target.value);
    $(`${id}Out`).textContent = key === 'speed' ? `${e.target.value}×` : e.target.value;
    markReelDirty();
  });
}
for (const [id, key] of [['rsStability', 'stability'], ['rsSimilarity', 'similarity']]) {
  // Double-click: back to the voice's own setting.
  $(id).addEventListener('dblclick', () => {
    if (!rs.script.tts) return;
    delete rs.script.tts[key];
    renderReelVoice();
    markReelDirty();
  });
}

// -------- preview, save, jobs

/** The script as the server takes it: no tts without a voice id, no empty optional fields. */
function payloadScript() {
  const s = JSON.parse(JSON.stringify(rs.script));
  if (s.tts) {
    if (!s.tts.voice) s.tts = null;
    else for (const k of ['model', 'style']) if (!s.tts[k]) delete s.tts[k];
  }
  if (!s.titles.length) s.titles = [plainTitle(s.lines[0] ? s.lines[0].text : 'Reel').slice(0, 150) || 'Reel'];
  return s;
}

function schedulePreview(t) {
  if (t != null) rs.t = t;
  clearTimeout(rs.previewTimer);
  rs.previewTimer = setTimeout(runPreview, 200);
}

async function runPreview() {
  if (!rs.script || !$('reelDialog').open) return;
  const seq = ++rs.previewSeq;
  try {
    const r = await api('POST', '/api/reels/preview', { script: payloadScript(), t: rs.t });
    if (seq !== rs.previewSeq) return;
    $('rsFrame').src = r.image;
    rs.timeline = r.timeline;
    rs.voice = r.voice;
    rs.t = r.t;
    $('rsTime').max = String(r.timeline.duration);
    $('rsTime').value = String(r.t);
    $('rsTimeOut').textContent = `${r.t.toFixed(1)} / ${r.timeline.duration.toFixed(1)} s`;
    $('rsTiming').textContent = RS_TIMING[r.timeline.source] || '';
    $('rsNotes').innerHTML = r.notes.map((n) => `<li>${esc(n)}</li>`).join('');
    updateLineBadges();
    renderVoiceButton();
  } catch (e) {
    if (seq === rs.previewSeq) $('rsNotes').innerHTML = `<li class="bad">${esc(e.message)}</li>`;
  }
}
$('rsTime').addEventListener('input', (e) => {
  rs.t = Number(e.target.value);
  $('rsTimeOut').textContent = `${rs.t.toFixed(1)} s`;
  clearTimeout(rs.previewTimer);
  rs.previewTimer = setTimeout(runPreview, 60);
});

function renderVoiceButton() {
  const b = $('rsVoiceBtn');
  const s = rs.script;
  const v = rs.voice;
  if (!s || !s.tts || !s.tts.voice) {
    b.disabled = true;
    b.textContent = s && s.tts ? '🔊 Generate voice (pick a voice first)' : '🔊 No voice: pick an engine to add one';
    return;
  }
  const eng = rs.setup.engines[s.tts.engine];
  const missing = v ? v.missing : null;
  b.disabled = Boolean(rs.job) || (missing > 0 && !eng.key);
  b.textContent = missing ? `🔊 Generate voice: ${missing} line${missing === 1 ? '' : 's'} · ${v.chars} characters` : '🔊 Voice ready: play it';
  b.title = missing ? 'Only the lines without a cached voice are sent (each one costs credits)' : 'Every line is cached: playing costs nothing';
}

async function saveReel(quiet = false) {
  if (!rs.script) return false;
  const lost = rs.script.tts && !rs.script.tts.voice;
  try {
    const d = await api('PUT', `/api/reels/${rs.script.id}`, { script: payloadScript() });
    rs.reel = d;
    rs.script = d.script;
    rs.voice = d.voice;
    rs.dirty = false;
    $('rsDirty').hidden = true;
    renderReelForm();
    updateLineBadges();
    if (!quiet) toast(lost ? 'Saved without a voice: pick a voice id to add one' : 'Reel saved');
    loadReelList().catch(() => {});
    return true;
  } catch (e) {
    toast(e.message, true);
    return false;
  }
}
$('rsSave').addEventListener('click', () => saveReel());

function renderReelJob() {
  const j = rs.job;
  $('rsJob').hidden = !j;
  $('rsRenderBtn').disabled = Boolean(j) || !rs.script;
  if (j) {
    $('rsJobText').textContent = `${j.state === 'queued' ? 'Waiting for the processing slot… ' : ''}${j.label || j.stage}`;
    $('rsJobBar').style.width = `${Math.round((j.fraction || 0) * 100)}%`;
  }
  renderVoiceButton();
}

function trackReelJob(job) {
  rs.job = job;
  renderReelJob();
  clearTimeout(rs.jobTimer);
  rs.jobTimer = setTimeout(pollReelJob, 800);
}

/** Follow the reel's job in /api/jobs (it keeps going with the studio closed; a toast says when it ends). */
async function pollReelJob() {
  if (!rs.job) return;
  let j;
  try {
    j = (await api('GET', '/api/jobs')).find((x) => x.id === rs.job.id);
  } catch {
    j = rs.job; // server restarting: keep waiting
  }
  if (!j) {
    rs.job = null;
    return renderReelJob();
  }
  rs.job = j;
  renderReelJob();
  if (j.state === 'running' || j.state === 'queued') {
    rs.jobTimer = setTimeout(pollReelJob, 1000);
    return;
  }
  rs.job = null;
  renderReelJob();
  if (j.state === 'error') toast(`${j.stage === 'voice' ? 'Voice' : 'Render'} of ${j.reelId} failed: ${j.error}`, true);
  else toast(j.label || 'Done');
  if (rs.script && rs.script.id === j.reelId) {
    const d = await api('GET', `/api/reels/${j.reelId}`).catch(() => null);
    if (d) {
      rs.reel = d;
      if (!rs.dirty) rs.voice = d.voice;
      renderReelMedia(j);
      updateLineBadges();
      renderVoiceButton();
      schedulePreview();
      if (j.stage === 'voice' && d.media.voice && j.state === 'done') {
        $('rsVoicePreview').hidden = false;
        $('rsVoicePreview').src = d.media.voice;
      }
    }
  }
  loadReelList().catch(() => {});
}

/** The last render (player), its export and the notes it left. */
function renderReelMedia(job) {
  const d = rs.reel;
  const v = $('rsVideo');
  if (d && d.media.mp4) {
    if (v.dataset.src !== d.media.mp4) {
      v.src = d.media.mp4;
      v.dataset.src = d.media.mp4;
    }
    v.hidden = false;
  } else {
    v.hidden = true;
    v.removeAttribute('src');
    delete v.dataset.src;
  }
  const s = d && d.summary;
  const notes = (job && job.reel && job.reel.notes) || (s && s.render && s.render.notes) || [];
  $('rsExported').innerHTML = [
    s && s.exported ? `Exported as <b>${esc(s.exported.name)}.mp4</b> (exports/…/reels/)` : s && s.render ? 'Rendered, not exported.' : 'Not rendered yet.',
    s && s.stale ? 'The script changed since: render again.' : '',
    ...notes.map((n) => `<small class="muted">· ${esc(n)}</small>`),
  ]
    .filter(Boolean)
    .join('<br>');
}

$('rsVoiceBtn').addEventListener('click', async () => {
  if (!rs.script) return;
  if (rs.voice && !rs.voice.missing && !rs.dirty && rs.reel && rs.reel.media.voice) {
    $('rsVoicePreview').hidden = false;
    $('rsVoicePreview').src = rs.reel.media.voice;
    $('rsVoicePreview').play().catch(() => {});
    return;
  }
  if (!(await saveReel(true))) return;
  try {
    trackReelJob(await api('POST', `/api/reels/${rs.script.id}/voice`));
  } catch (e) {
    toast(e.message, true);
  }
});
$('rsRenderBtn').addEventListener('click', async () => {
  if (!rs.script || !(await saveReel(true))) return;
  const v = rs.voice;
  if (rs.script.tts && v && v.missing && !(await askConfirm('Render with the voice?', `${v.missing} line${v.missing === 1 ? ' has' : 's have'} no voice yet: the render speaks ${v.missing === 1 ? 'it' : 'them'} first (${v.chars} characters of credits).`, { ok: 'Render' }))) return;
  try {
    trackReelJob(await api('POST', `/api/reels/${rs.script.id}/render`, { export: true }));
  } catch (e) {
    toast(e.message, true);
  }
});

// -------- new reels, list, open/close

async function reelFromClip(hook = true, transcript = true) {
  const c = selectedClip();
  if (!c || !state.videoId) return toast('Select a clip first', true);
  if (!hook && !transcript) return toast('Tick hook and/or transcript', true);
  if (!(await confirmDiscard())) return;
  try {
    await loadReelSetup();
    const d = await api('POST', '/api/reels/draft', { from: 'clip', videoId: state.videoId, clipId: c.id, hook, transcript });
    if (!$('reelDialog').open) $('reelDialog').showModal();
    setReel(d);
    await loadReelList();
    toast(`New reel "${d.script.id}" from clip ${c.id}: edit the lines, then pick a voice`);
  } catch (e) {
    toast(e.message, true);
  }
}
$('rsFromClip').addEventListener('click', () => reelFromClip($('animUseHook').checked, $('animUseTranscript').checked));
$('rsFromTopic').addEventListener('click', async () => {
  if (!(await confirmDiscard())) return;
  try {
    const d = await api('POST', '/api/reels/draft', { from: 'scratch', topic: $('rsTopic').value.trim(), project: reelProjectId() });
    $('rsTopic').value = '';
    setReel(d);
    await loadReelList();
  } catch (e) {
    toast(e.message, true);
  }
});
$('rsTopic').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') $('rsFromTopic').click();
});
$('rsAllProjects').addEventListener('change', renderReelList);
$('rsReels').addEventListener('click', async (e) => {
  const open = e.target.closest('[data-open]');
  const arch = e.target.closest('[data-archive]');
  if (open) {
    try {
      await openReel(open.dataset.open);
    } catch (err) {
      toast(err.message, true);
    }
  } else if (arch) {
    const id = arch.dataset.archive;
    if (!(await askConfirm(`Archive ${id}?`, 'The script moves to profiles/reels/archive/. Its renders and exports stay where they are.', { ok: 'Archive' }))) return;
    try {
      await api('POST', `/api/reels/${id}/archive`);
      if (rs.script && rs.script.id === id) {
        rs.script = null;
        rs.reel = null;
        rs.dirty = false;
        showReelEditor(false);
      }
      await loadReelList();
    } catch (err) {
      toast(err.message, true);
    }
  }
});
function closeReelStudio() {
  $('reelDialog').close();
}
$('rsClose').addEventListener('click', closeReelStudio);
$('reelDialog').addEventListener('click', (e) => {
  if (e.target === $('reelDialog')) closeReelStudio(); // click on the backdrop
});
$('reelDialog').addEventListener('close', () => {
  $('rsVideo').pause();
  $('rsVoicePreview').pause();
  if (rs.dirty) toast('Unsaved reel changes are kept until you reload the page: press Save in the studio to keep them');
});
$('animStudioBtn').addEventListener('click', () => openReelStudio());
// Reel counts for the clip panel (an older server without the studio just answers 404).
loadReelList().catch(() => {});

// ------------------------------------------------------------ Simple / Advanced mode

/**
 * Simple mode (the default) hides the side tools marked data-adv (studios, B-roll search, intros,
 * virality, framing overrides, the highlights timeline) with CSS only: code that toggles `hidden`
 * on those elements keeps working, and Advanced shows them exactly as before.
 */
function storedUiMode() {
  try {
    return localStorage.getItem('clipper.uiMode') === 'advanced' ? 'advanced' : 'simple';
  } catch {
    return 'simple';
  }
}
function setUiMode(mode, save = true) {
  const adv = mode === 'advanced';
  document.body.classList.toggle('mode-simple', !adv);
  document.body.classList.toggle('mode-advanced', adv);
  for (const b of $('modeToggle').querySelectorAll('[data-uimode]')) {
    const on = b.dataset.uimode === mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
  if (!save) return;
  try {
    localStorage.setItem('clipper.uiMode', mode);
  } catch {
    /* private mode: just don't remember */
  }
  // Canvases that were hidden measured 0 px wide: draw them again at their real size.
  window.dispatchEvent(new Event('resize'));
}
$('modeToggle').addEventListener('click', (e) => {
  const b = e.target.closest('[data-uimode]');
  if (b) setUiMode(b.dataset.uimode);
});
setUiMode(storedUiMode(), false);

// ------------------------------------------------------------ collapsible groups in the clip panel (open/closed remembered)

const groupOpen = (() => {
  try {
    return JSON.parse(localStorage.getItem('clipper.groups') || '{}') || {};
  } catch {
    return {};
  }
})();
for (const d of document.querySelectorAll('details[data-group]')) {
  if (d.dataset.group in groupOpen) d.open = Boolean(groupOpen[d.dataset.group]);
  d.addEventListener('toggle', () => {
    groupOpen[d.dataset.group] = d.open;
    try {
      localStorage.setItem('clipper.groups', JSON.stringify(groupOpen));
    } catch {
      /* private mode: just don't remember */
    }
  });
}

// ------------------------------------------------------------ first-run guidance (no videos, not processed, no clip)

/** What to do next: the welcome card, the "Process this video" call to action and the empty-panel hints. */
function renderGuide() {
  const v = currentVideo();
  const none = !state.videos.some(inFilter);
  document.body.classList.toggle('no-videos', none);
  $('welcomeTitle').textContent = state.videos.length ? 'No videos in this project yet' : 'Welcome to Clipper';
  const job = state.job;
  const working = Boolean(v && v.busy) || Boolean(job && (job.state === 'running' || job.state === 'queued') && job.kind !== 'download');
  const sameVideo = Boolean(state.data && v && state.data.video && state.data.video.videoId === v.videoId);
  const count = sameVideo ? clips().length : v ? v.clipCount || 0 : 0;
  const unprocessed = Boolean(v) && !v.clipCount && !count;
  $('processCta').hidden = !unprocessed;
  if (unprocessed) {
    $('processCtaTitle').textContent = working ? 'Processing this video…' : 'This video is not processed yet';
    $('processCtaText').textContent = working
      ? 'Clipper is finding the best moments. The clips appear on the left as soon as it is done; progress is shown at the top.'
      : 'Clipper finds the best moments, cuts them to vertical and adds captions. It takes a few minutes; you can keep this page open.';
    $('processCtaBtn').hidden = working;
    $('processCtaBtn').disabled = false;
  }
  $('emptyList').innerHTML = !v
    ? 'No video selected. Add one with <b>＋ Add video</b>.'
    : unprocessed
      ? working
        ? 'Processing… the clips appear here when it is done.'
        : 'No clips yet. Press <b>Process</b> to find them.'
      : 'No clips in this list.';
  $('noClip').innerHTML = count
    ? '<b>Pick a clip</b> on the left to review it.<br><small><kbd>J</kbd> / <kbd>K</kbd> moves between clips · <kbd>?</kbd> shows all shortcuts</small>'
    : v
      ? 'The clip settings show up here once the video is processed.'
      : 'Add a video to get started.';
}
$('processCtaBtn').addEventListener('click', () => {
  $('processCtaBtn').disabled = true;
  processVideo();
});
$('welcomeAdd').addEventListener('click', openAddDialog);
$('welcomeRefresh').addEventListener('click', async () => {
  try {
    await loadProjects();
    await loadVideos();
    await loadClips();
    toast(state.videos.some(inFilter) ? 'Video list updated' : 'No videos found yet');
  } catch (e) {
    toast(e.message, true);
  }
});

// ------------------------------------------------------------ help: shortcuts + setup status

function openHelp() {
  if (!$('helpDialog').open) $('helpDialog').showModal();
}
$('helpBtn').addEventListener('click', openHelp);
$('helpClose').addEventListener('click', () => $('helpDialog').close());
$('helpDialog').addEventListener('click', (e) => {
  if (e.target === $('helpDialog')) $('helpDialog').close(); // click on the backdrop
});

// ------------------------------------------------------------ setup check (GET /api/health; an older server without it shows nothing)

const setupItem = (t) =>
  `<li><b>${esc(t.name)}</b>${t.detail ? ` <span class="muted">· ${esc(t.detail)}</span>` : ''}${t.fix ? `<span class="fix">${esc(t.fix)}</span>` : ''}</li>`;

async function checkSetup() {
  let h;
  try {
    const res = await fetch('/api/health');
    if (!res.ok) return;
    h = await res.json();
  } catch {
    return;
  }
  if (!h || typeof h !== 'object') return;
  const tools = Array.isArray(h.tools) ? h.tools : [];
  const features = Array.isArray(h.features) ? h.features : [];
  if (!tools.length && !features.length) return;
  // Help dialog: everything, ok or not.
  $('helpSetup').hidden = false;
  $('helpSetupList').innerHTML = [...tools, ...features]
    .map(
      (t) =>
        `<li class="${t.ok ? 'ok' : t.required ? 'bad' : 'warn'}"><span class="mark">${t.ok ? '✓' : t.required ? '✕' : '–'}</span><span><b>${esc(t.name)}</b>${t.required ? ' <small class="muted">required</small>' : ''}${t.detail ? ` <span class="muted">· ${esc(t.detail)}</span>` : ''}${!t.ok && t.fix ? `<span class="fix">${esc(t.fix)}</span>` : ''}</span></li>`,
    )
    .join('');
  const required = tools.filter((t) => t.required && !t.ok);
  const optional = [...tools.filter((t) => !t.required && !t.ok), ...features.filter((f) => !f.ok)];
  if (!required.length) return;
  const sig = required.map((t) => t.name).join('|');
  try {
    if (sessionStorage.getItem('clipper.setupDismissed') === sig) return;
  } catch {
    /* no storage: always show */
  }
  $('setupList').innerHTML = required.map(setupItem).join('');
  $('setupOptional').innerHTML = optional.map(setupItem).join('');
  $('setupDetailsBtn').hidden = !optional.length;
  $('setupDetailsBtn').textContent = `Setup details (${optional.length} optional feature${optional.length === 1 ? '' : 's'} not set up)`;
  $('setupBanner').dataset.sig = sig;
  $('setupBanner').hidden = false;
}
$('setupDetailsBtn').addEventListener('click', () => {
  const show = $('setupOptional').hidden;
  $('setupOptional').hidden = !show;
  $('setupDetailsBtn').setAttribute('aria-expanded', String(show));
});
$('setupDismiss').addEventListener('click', () => {
  $('setupBanner').hidden = true;
  try {
    sessionStorage.setItem('clipper.setupDismissed', $('setupBanner').dataset.sig || '');
  } catch {
    /* no storage: hidden until reload */
  }
});
checkSetup();
