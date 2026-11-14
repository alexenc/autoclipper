/**
 * Popup: Run / Stop and progress. The run happens in the Studio tab you opened the popup on
 * (Chrome only lets the extension screenshot that tab). Progress comes from runState in
 * chrome.storage.local, so closing and reopening the popup is fine.
 * Captions come from the Studio pages, so everything is written with textContent, never HTML.
 * Since one run covers one platform, the popup also shows which platform is still not run today
 * (lastRun, written by background.js) and offers to open that Studio next.
 * On a Studio tab with no run going it offers 'Save debug sample' (background.js saveDebugSample).
 * A run stays on its own site: a TikTok Studio tab offers only 'Run on TikTok Studio' and says
 * YouTube runs from a YouTube Studio tab (and the other way round); background.js refuses a tab
 * on the other site anyway. 'Test: ignore the 2-day rule' (saved as ignoreAge, off by default)
 * goes with the run message, as does 'Allow 2nd-button fallback' (allowPosition, off by default).
 * On a TikTok Studio content list with no run going it offers 'Show the stats button'
 * (background.js showStatsButtons: outlines only, no click) and shows its counts (describeShow).
 * The title shows the loaded extension version (manifest), so a copy not reloaded after an update is visible.
 */
import { describeList, describeShow, localDate, pendingPlatforms } from './normalize.js';

const $ = (id) => document.getElementById(id);
const LISTS = {
  tiktok: 'https://www.tiktok.com/tiktokstudio/content',
  youtube: 'https://studio.youtube.com/',
};
const LABELS = { tiktok: 'TikTok', youtube: 'YouTube' };

function platformOf(url) {
  try {
    const u = new URL(url);
    if (u.hostname === 'www.tiktok.com' && u.pathname.startsWith('/tiktokstudio')) return 'tiktok';
    if (u.hostname === 'studio.youtube.com') return 'youtube';
  } catch {
    /* not a URL */
  }
  return null;
}

/** A TikTok Studio content list (where 'Show the stats button' makes sense). */
function onTikTokList(url) {
  try {
    const u = new URL(url);
    return u.hostname === 'www.tiktok.com' && u.pathname.startsWith('/tiktokstudio/content');
  } catch {
    return false;
  }
}

let activeTab = null;
let platform = null;
let lastRun = {};
let lastState = {};

/** "Today: TikTok ✓ · YouTube not yet", plus a button to open each pending Studio other than this tab's. */
function renderToday(running) {
  const pending = pendingPlatforms(lastRun, localDate(new Date()));
  $('today').hidden = running;
  $('today').textContent = `Today: ${Object.keys(LABELS)
    .map((p) => `${LABELS[p]} ${pending.includes(p) ? 'not yet' : '✓'}`)
    .join(' · ')}`;
  const next = $('next');
  next.replaceChildren();
  if (!running && platform) {
    for (const p of pending.filter((p) => p !== platform)) {
      const b = document.createElement('button');
      b.textContent = `Open ${LABELS[p]} Studio next`;
      b.addEventListener('click', () => chrome.tabs.create({ url: LISTS[p] }));
      next.append(b);
    }
  }
  next.hidden = !next.childElementCount;
}

function render(s = {}) {
  lastState = s ?? {};
  const running = !!s.running;
  renderToday(running);
  $('run').disabled = running || !platform;
  $('stop').disabled = !running;
  $('max').disabled = running;
  $('ignore-age').disabled = running;
  $('allow-position').disabled = running;
  $('debug').hidden = running || !platform; // a Studio tab and no run going
  $('show').hidden = running || !onTikTokList(activeTab?.url);
  if (running) $('shown').hidden = true;
  $('debugsaved').hidden = running || !s.debugFile;
  $('debugsaved').textContent = s.debugFile ? `Debug sample saved to ${s.debugFile}. Send that file to the developer.` : '';
  $('run').textContent = platform ? `Run on ${platform === 'tiktok' ? 'TikTok Studio' : 'YouTube Studio'}` : 'Run';
  $('where').textContent = running
    ? `Running on ${s.platform === 'tiktok' ? 'TikTok' : 'YouTube'}: keep that tab in front.`
    : platform
      ? 'Ready. The run uses this tab and goes slowly (a few seconds per page).'
      : 'Open TikTok Studio or YouTube Studio in this tab, then open this popup there.';
  $('openers').hidden = running || !!platform;
  const other = platform === 'tiktok' ? 'youtube' : platform === 'youtube' ? 'tiktok' : null;
  $('other-site').hidden = running || !other;
  $('other-site').textContent = other ? `${LABELS[other]} runs from a ${LABELS[other]} Studio tab.` : '';

  $('message').textContent = s.message ?? ''; // "Clip x of y" while running
  const listLine = describeList(s.list); // what the content list read, e.g. "List: 29 seen · 29 read · ..."
  $('list').hidden = !listLine || listLine === s.message;
  $('list').textContent = listLine;
  $('error').hidden = !s.error;
  $('error').textContent = s.error ?? '';
  $('server').hidden = !s.serverNote;
  $('server').textContent = s.serverNote ?? '';
  $('downloads').hidden = !s.downloadsFolder;
  $('downloads').textContent = s.downloadsFolder
    ? `Some files were saved to ${s.downloadsFolder}. Copy that folder into office/data/analytics/ so the office can read them.`
    : '';

  const ul = $('clips');
  ul.replaceChildren();
  for (const c of s.clips ?? []) {
    const li = document.createElement('li');
    const st = document.createElement('span');
    st.className = 'st';
    st.textContent = c.status;
    const caption = (c.caption ?? '').slice(0, 60);
    li.append(st, ` ${c.video_id}${c.age_days != null ? ` (${c.age_days} d)` : ''} ${caption}`);
    for (const n of c.notes ?? []) {
      const note = document.createElement('div');
      note.className = 'note';
      note.textContent = n;
      li.append(note);
    }
    ul.append(li);
  }
}

async function init() {
  // The loaded version, so a stale copy (extension not reloaded after an update) is visible.
  document.querySelector('h1 .muted').textContent = `(read-only · v${chrome.runtime.getManifest().version})`;
  [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  platform = activeTab ? platformOf(activeTab.url) : null;
  const stored = await chrome.storage.local.get(['runState', 'maxClips', 'lastRun', 'ignoreAge', 'allowPosition']);
  if (stored.maxClips) $('max').value = String(stored.maxClips);
  $('ignore-age').checked = stored.ignoreAge === true;
  $('allow-position').checked = stored.allowPosition === true;
  lastRun = stored.lastRun ?? {};
  render(stored.runState);
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local') return;
  if (changes.lastRun) lastRun = changes.lastRun.newValue ?? {};
  if (changes.runState) render(changes.runState.newValue);
  else if (changes.lastRun) render(lastState);
});

$('run').addEventListener('click', async () => {
  $('run').disabled = true;
  const maxClips = Math.min(20, Math.max(1, Math.floor(Number($('max').value)) || 15)); // background.js clamps it again
  $('max').value = String(maxClips);
  const ignoreAge = $('ignore-age').checked;
  const allowPosition = $('allow-position').checked;
  await chrome.storage.local.set({ maxClips, ignoreAge, allowPosition });
  const res = await chrome.runtime.sendMessage({ type: 'run', tabId: activeTab.id, platform, maxClips, ignoreAge, allowPosition });
  if (!res?.ok) {
    $('error').hidden = false;
    $('error').textContent = res?.error ?? 'Could not start the run.';
    $('run').disabled = false;
  }
});
$('ignore-age').addEventListener('change', () => chrome.storage.local.set({ ignoreAge: $('ignore-age').checked }));
$('allow-position').addEventListener('change', () => chrome.storage.local.set({ allowPosition: $('allow-position').checked }));
$('show').addEventListener('click', async () => {
  $('show').disabled = true;
  const res = await chrome.runtime.sendMessage({ type: 'show', tabId: activeTab.id });
  $('show').disabled = false;
  $('shown').hidden = false;
  $('shown').textContent = res?.ok
    ? `${describeShow(res.counts)}. Outlines stay 10 s: green = link, chart icon or label, orange = 2nd-button position.`
    : `Could not show the stats button: ${res?.error ?? 'no answer from the extension'}`;
});
$('stop').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'stop' }));
// The saved path comes back through runState.debugFile (render), so it still shows if the popup reopens.
$('debug').addEventListener('click', async () => {
  $('debug').disabled = true;
  $('debug').textContent = 'Saving...';
  const res = await chrome.runtime.sendMessage({ type: 'debug', tabId: activeTab.id });
  $('debug').disabled = false;
  $('debug').textContent = 'Save debug sample';
  if (!res?.ok) {
    $('error').hidden = false;
    $('error').textContent = `Could not save the debug sample: ${res?.error ?? 'no answer from the extension'}`;
  }
});
$('options').addEventListener('click', () => chrome.runtime.openOptionsPage());
$('open-tiktok').addEventListener('click', () => chrome.tabs.create({ url: LISTS.tiktok }));
$('open-youtube').addEventListener('click', () => chrome.tabs.create({ url: LISTS.youtube }));

init();
