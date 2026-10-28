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
};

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
  const name = window.prompt('Project name (e.g. Reental)');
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
  if (!job) {
    box.hidden = true;
    return;
  }
  box.hidden = false;
  box.classList.toggle('error', job.state === 'error');
  const what =
    job.kind === 'render' ? `Re-rendering ${job.clipId}` : job.kind === 'download' ? 'Adding video' : job.kind === 'publish' ? `Uploading ${job.clipId}` : job.kind === 'stock' ? 'Stock search' : 'Processing';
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
      if (!job || (job.state !== 'running' && job.state !== 'queued')) {
        clearInterval(state.pollTimer);
        state.pollTimer = null;
        if (job && job.state === 'error') toast(job.error, true);
        await loadVideos();
        await loadClips({ keepSelection: true, reloadPlayer: true });
        if (job && job.kind === 'stock') await refreshPendingStock(job);
        else if (job && job.state === 'done') toast(job.kind === 'render' ? 'Clip re-rendered' : job.kind === 'publish' ? 'Upload finished' : 'Processing finished');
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
  $('emptyList').hidden = clips().length > 0;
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
  $('startOut').textContent = fmt(c.start);
  $('endOut').textContent = fmt(c.end);
  $('lenOut').textContent = `${(c.end - c.start).toFixed(1)} s long${c.end - c.start > SHORTS_MAX_S ? ' (over 3 min: not a YouTube Short)' : ''}`;

  $('reframe').innerHTML = state.data.reframeChoices
    .map((r) => `<option value="${r.name}" ${r.name === c.effective.reframe ? 'selected' : ''}>${r.name}${r.implemented ? '' : ' (not built yet: renders as blur_pad)'}</option>`)
    .join('');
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
    dl.textContent = c.status === 'approved' ? '⬇ Download this clip (.mp4)' : '⬇ Download this clip (.mp4, not approved yet)';
  }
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
  if (!confirm(`Upload "${$('pubTitle').value}" to ${summary}?`)) return;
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
$('rulesAddTopic').addEventListener('click', () => {
  const name = (window.prompt('Topic name (e.g. "real estate", "crypto")') || '').trim().toLowerCase();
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
$('rulesPresetNew').addEventListener('click', () => {
  storePreset();
  const name = (window.prompt('Preset name (e.g. "Places + economy", "Stories")') || '').trim();
  if (!name) return;
  if (presetEdit.list.some((p) => p.name.toLowerCase() === name.toLowerCase())) return toast(`"${name}" already exists`, true);
  // A new id the server will slug; starts from the weights on screen.
  presetEdit.list.push({ id: `new-${Date.now().toString(36)}`, name, interests: readInterests() });
  showPreset(presetEdit.list.length - 1);
});
$('rulesPresetDel').addEventListener('click', () => {
  const p = presetEdit.list[presetEdit.current];
  if (!p || presetEdit.list.length < 2 || !confirm(`Delete preset "${p.name}"? Its clip sets are recomputed if you add it again; reviewed clips stay.`)) return;
  presetEdit.list.splice(presetEdit.current, 1);
  if (presetEdit.active === p.id) presetEdit.active = presetEdit.list[0].id;
  showPreset(0);
});

function fillRules(s) {
  fillPresets(s);
  $('rulesHashtags').value = s.hashtags.join(' ');
  $('rulesMentions').value = s.mentions.map((m) => `@${m}`).join(' ');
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
  if (!confirm(`Move all ${$('rulesVideoCount').textContent} of ${$('rulesProjectName').textContent} to ${to.name}?`)) return;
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
  if (!confirm(`Delete project "${name}"?\n\nIts ${count} move to ${to.name}. Video files, clips and exports are kept.`)) return;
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
  if (dis && confirm(`Disconnect ${PLATFORM_LABEL[dis.dataset.disconnect]}? Saved tokens are deleted from .secrets/.`)) {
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

  const axis = $('axis');
  const step = dur > 4 * 3600 ? 3600 : dur > 3600 ? 900 : dur > 600 ? 300 : 60;
  let html = '';
  for (let t = 0; t <= dur; t += step) html += `<span style="left:${(t / dur) * 100}%">${fmtShort(t)}</span>`;
  axis.innerHTML = html;
}

$('timeline').addEventListener('click', (e) => {
  if (!state.data || !state.data.video) return;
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
  return c && c.media ? c.start + p.currentTime : null;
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
    : '<li class="empty-ov">No overrides: face_track decides who to frame.</li>';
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
  if (c.effective.reframe !== 'face_track') changes.reframe = 'face_track'; // overrides only apply to the face crop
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
$('reframe').addEventListener('change', (e) => patch({ reframe: e.target.value }));
$('captions').addEventListener('change', (e) => patch({ captions: e.target.checked }));
$('music').addEventListener('change', (e) => patch({ music: e.target.value }));
$('broll').addEventListener('change', (e) => patch({ broll: e.target.checked }, e.target.checked ? 'Stock B-roll on: Re-render to apply' : 'Stock B-roll off: Re-render to apply'));
$('musicLevel').addEventListener('input', () => showLevel($('musicLevel'), $('musicLevelOut')));
$('musicLevel').addEventListener('change', (e) => patch({ musicLevel: Number(e.target.value) }, `Music level ${levelPct(Number(e.target.value))}%: Re-render to apply`));
$('brollDensity').addEventListener('change', (e) => patch({ brollDensity: Number(e.target.value) }, 'B-roll density changed: Re-render to apply'));
$('brollHook').addEventListener('change', (e) => patch({ brollHook: e.target.checked }, e.target.checked ? '2–3 s cutaway on: Re-render to apply' : '2–3 s cutaway off: Re-render to apply'));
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
/** A new clip closes the term picker; the review strip (all pending stock) stays. */
function resetStockSearch(c) {
  if (state.stockFor === c.id) return;
  state.stockFor = c.id;
  $('stockTerms').hidden = true;
  refreshPendingStock();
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
  if (job && job.state === 'done') {
    const res = job.result || [];
    const added = res.reduce((s, r) => s + r.added.length, 0);
    const blank = res.reduce((s, r) => s + r.blank.length, 0);
    const errors = res.filter((r) => r.error).map((r) => `${r.word}: ${r.error}`);
    toast(`${added} stock clip${added === 1 ? '' : 's'} to review${blank ? ` · ${blank} blank one${blank === 1 ? '' : 's'} dropped` : ''}${errors.length ? ` · ${errors.join('; ')}` : ''}`, Boolean(errors.length && !added));
  }
  let list = [];
  try {
    list = await api('GET', '/api/stock/pending');
  } catch {
    /* keep the strip as it is */
  }
  const box = $('stockPending');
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
