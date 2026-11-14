/**
 * Service worker of the read-only analytics extension. It does nothing until the human presses
 * Run in the popup (no alarms, no schedule). A run works in the Studio tab the popup was opened
 * on: Chrome only lets an extension screenshot a tab it was invoked on (activeTab), and that
 * grant survives navigations that stay on the same site.
 *
 * Run: open the content list, scroll it slowly collecting clips (newest first, up to the popup's
 * "max clips", 15 by default, never more than 20) from the list JSON the page loads (hook.js,
 * kind 'list') merged with the rows drawn on the page (in whichever frame draws them; rows without
 * an id are tied to the data by caption + date, matchRow), then for
 * each clip at least 2 days old (any age with the popup's 'Test: ignore the 2-day rule') open its
 * stats page: TikTok by its real stats link, else its ChartRise icon control, else its stats
 * button (labelled, else found by its hover tooltip; never the thumbnail or title, which open the
 * public video page), else by address; YouTube always by address. Every route must end on that
 * clip's confirmed stats page (confirmStatsPage), else the clip is skipped with a note naming the
 * page reached and the tab goes back to the list (a stats page the click opens in a new tab is
 * moved into the run tab and the extra tab closed). A click that lands on any page other than the
 * stats page or the clip's public video page, or opens a menu or dialog in the list, stops the run
 * (afterStatsClick). Then keep the analytics JSON the page
 * loads (hook.js), read the page text, take 3 screenshots, build metrics.json (normalize.js) and
 * send every file to the review server, falling back to Downloads. Stops at once on Stop, on a
 * login wall or captcha, or when the tab leaves Studio on its own (not after our stats click).
 *
 * Save debug sample (popup, no run needed): saveDebugSample writes what the open Studio page is
 * made of to Downloads/clipper-analytics/debug/, for when the list reads 0 usable clips.
 *
 * Show the stats button (popup, no run needed): showStatsButtons outlines, in each visible list
 * row, the control a run would use (link, label or 2nd-button position) for 10 s. It never clicks.
 *
 * Read-only: the only clicks are the 'Ver estadísticas' control and the Studio analytics tabs,
 * both matched against the allowlist in PLATFORMS and refused if their text looks like an action,
 * comments or a '…' menu (DENY), or if they hold a denied icon (DENY_ICONS: Pen, Comments, Earth...),
 * sit in a denied component (DENY_TT: the privacy cell, the '…' menu) or open a menu (aria-haspopup).
 * A click counts only if it lands on that clip's stats page.
 * Finding an unlabelled TikTok stats button only hovers the row's icon buttons (no click), never
 * a denied one.
 * With the popup's 'Allow 2nd-button fallback' (off by default) a clip whose link, label and
 * address all failed may have the 2nd of its row's 4 icon buttons clicked (openByPosition).
 */
import {
  AGE_RULE_OFF,
  DENY,
  DENY_ICONS,
  DENY_TT,
  LIST_COLUMNS,
  LIST_DATE_RE,
  RETENTION_HEADINGS,
  STATS_ICON,
  STATS_PAGES,
  STATS_PATH,
  TEXT_LABELS,
  TRAFFIC_HEADINGS,
  clampMaxClips,
  controlVerdict,
  describeList,
  detectWall,
  eligibleClips,
  fileName,
  hostPath,
  isStatsUrl,
  isValidVideoId,
  landingNote,
  landingVerdict,
  listStopMessage,
  listSummary,
  listingFromRow,
  listingsFromJson,
  localDate,
  looksLikeStatsPage,
  matchRow,
  mergeListing,
  minAgeFor,
  pageDataScan,
  positionVerdict,
  shiftDate,
  statsAddress,
  statsPick,
  stripQuery,
  toMetrics,
} from './normalize.js';

const SERVER = 'http://127.0.0.1:8765';
const UPLOAD_TIMEOUT_MS = 10_000;
/** Keep reaching back this far before the last run, so the 7-day snapshot (note_87d28b6e) isn't skipped. */
const RESNAPSHOT_DAYS = 7;
const MAX_LIST_SCROLLS = 40;
/** How long to wait for the list (its JSON or its first rows) after opening it. */
const LIST_WAIT_MS = 15_000;
const MAX_LIST_CAPTURES = 50;
/** Popup notes for a clip opened by address (openByAddress). */
const BY_ADDRESS_NOTE = 'stats opened by address (no labelled button)';
const BY_ADDRESS_NOT_FOUND = 'stats page not found by address';
/** Popup notes for the 2nd-button fallback (openByPosition, popup 'Allow 2nd-button fallback'). */
const BY_POSITION_NOTE = 'stats opened by position (2nd button)';
const BY_POSITION_SKIP = '2nd-button fallback not used';
/** How long a route may take to reach the clip's stats page (confirmStatsPage), and the status of a clip that didn't. */
const STATS_WAIT_MS = 12_000;
const NOT_STATS_STATUS = 'skipped: not the stats page';
const CLICK_RETRY_NOTE = 'stats button led elsewhere; opened by address';
/** What the page refuses to click or hover besides DENY text (regex sources, passed into the page). */
const GUARD = { denyIcons: DENY_ICONS, denyTt: DENY_TT };
/** TikTok Studio's inline page data, scanned by the debug sample for a stats link (pageDataScan). */
const PAGE_DATA_ID = '__Creator_Center_Context__';

const YT_DEFAULT_CHANNEL = 'UCg0GqN8nEOJwSyLxYWY5IMw';
const YT_SORT = 'filter=%5B%5D&sort=%7B%22columnType%22%3A%22date%22%2C%22sortOrder%22%3A%22DESCENDING%22%7D';

/**
 * Per-platform pages and the click allowlist. Selectors and texts are unverified (note_1874f08d).
 * stats.icon: the stats control's icon name (data-icon / data-testid, STATS_ICON: ChartRise);
 * stats.text: a control's whole visible text (or, TikTok only, its hover tooltip: stats.probe);
 * stats.attr: its aria-label / title / data-e2e / data-tt (icon-only controls); idFromHref: a
 * stats link, the clip's stats page path only (STATS_PATH); rowIdFromHref: any link that names the
 * clip (read for its id, never clicked); idAttr: a data-* value that is the clip id.
 * openBy: 'click' follows the row's real stats button (TikTok, note_1874f08d); 'address' always
 * opens statsAddress and clicks nothing in the list (YouTube).
 */
const PLATFORMS = {
  tiktok: {
    label: 'TikTok Studio',
    host: STATS_PAGES.tiktok.host,
    pathPrefix: '/tiktokstudio',
    openBy: 'click',
    listUrl: () => 'https://www.tiktok.com/tiktokstudio/content',
    stats: {
      selectors: ['a', 'button', '[role="button"]', '[role="link"]'],
      icon: STATS_ICON,
      text: '^(ver estad[ií]sticas|ver an[aá]lisis|view analytics|view stats)$',
      attr: 'estad[ií]stic|an[aá]lisis|anal[ií]tic|analytics|stats|insight',
      idFromHref: STATS_PATH.tiktok,
      rowIdFromHref: '/(?:analytics|video)/(\\d{15,21})(?:[/?#]|$)',
      idAttr: '^\\d{15,21}$',
      probe: true,
    },
    tabs: { selectors: ['[role="tab"]'], retention: null, traffic: null },
  },
  youtube: {
    label: 'YouTube Studio',
    host: STATS_PAGES.youtube.host,
    pathPrefix: '/',
    openBy: 'address',
    listUrl: (tabUrl) => {
      const ch = /\/channel\/(UC[A-Za-z0-9_-]{20,})/.exec(tabUrl)?.[1] ?? YT_DEFAULT_CHANNEL;
      return `https://studio.youtube.com/channel/${ch}/videos/short?${YT_SORT}`;
    },
    stats: {
      selectors: ['a[href*="/analytics"]'],
      icon: null,
      text: null,
      attr: 'analytics|an[aá]lisis|estad[ií]stic',
      idFromHref: STATS_PATH.youtube,
      rowIdFromHref: '/video/([A-Za-z0-9_-]{11})/(?:analytics|edit)',
      idAttr: null,
      probe: false,
    },
    tabs: {
      selectors: ['tp-yt-paper-tab', '[role="tab"]'],
      retention: '^(interacci[oó]n|engagement)$',
      traffic: '^(alcance|reach)$',
    },
  },
};

class StopRun extends Error {}

/** The live run (in memory) and its mirror in chrome.storage.local for the popup. */
let run = null;
let state = { running: false };

async function setState(patch) {
  state = { ...state, ...patch };
  await chrome.storage.local.set({ runState: state });
}

// A service worker restarted mid-run has lost the run: say so instead of showing "running" forever.
chrome.storage.local.get('runState').then(({ runState }) => {
  if (runState?.running && !run) {
    state = { ...runState, running: false, error: 'The run was interrupted (Chrome stopped the extension). Press Run again.' };
    chrome.storage.local.set({ runState: state });
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !msg) return;
  if (msg.type === 'captured') {
    if (!run || sender.tab?.id !== run.tabId || typeof msg.text !== 'string') return;
    const item = { url: stripQuery(msg.url), text: msg.text };
    if (msg.kind !== 'list') run.buffer.push(item);
    else if (run.listBuffer.length < MAX_LIST_CAPTURES) run.listBuffer.push(item);
    return;
  }
  if (sender.tab) return; // commands come only from the popup
  if (msg.type === 'run') {
    startRun(msg).then(
      () => sendResponse({ ok: true }),
      (err) => sendResponse({ ok: false, error: err.message }),
    );
    return true;
  }
  if (msg.type === 'stop') {
    if (run) run.stop = 'Stopped by you.';
    sendResponse({ ok: true });
  }
  if (msg.type === 'debug') {
    saveDebugSample(msg.tabId).then(
      (file) => sendResponse({ ok: true, file }),
      (err) => sendResponse({ ok: false, error: err.message }),
    );
    return true;
  }
  if (msg.type === 'show') {
    showStatsButtons(msg.tabId).then(
      (counts) => sendResponse({ ok: true, counts }),
      (err) => sendResponse({ ok: false, error: err.message }),
    );
    return true;
  }
});

chrome.tabs.onRemoved.addListener((tabId) => {
  if (run && tabId === run.tabId) run.stop = 'The run tab was closed.';
});

async function startRun({ tabId, platform, maxClips, ignoreAge, allowPosition }) {
  if (run) throw new Error('A run is already going.');
  const cfg = PLATFORMS[platform];
  if (!cfg) throw new Error('Unknown platform.');
  const tab = await chrome.tabs.get(tabId);
  if (!onStudio(cfg, tab.url)) throw new Error(`Open ${cfg.label} in this tab first.`);
  const { token = '', lastRun = {} } = await chrome.storage.local.get(['token', 'lastRun']);
  const now = new Date();
  run = {
    platform,
    cfg,
    tabId,
    startUrl: tab.url,
    runDate: localDate(now),
    token: /^[0-9a-f]{64}$/.test(token) ? token : '',
    lastRun: lastRun[platform] ?? null,
    maxClips: clampMaxClips(maxClips),
    minAge: minAgeFor(ignoreAge), // 0 = the popup's 'Test: ignore the 2-day rule'; age_days is still recorded
    allowPosition: allowPosition === true, // the popup's 'Allow 2nd-button fallback' (off by default)
    stop: null,
    buffer: [],
    listBuffer: [],
    listItems: [], // the clips read from the list's page data, to match rows drawn without an id
    listFrame: null, // the frame drawing the list (listInPage)
    listClickable: null, // false once the list showed rows but no stats control: go by address
    lastShot: 0,
    lastPing: Date.now(),
    serverOff: null,
  };
  await setState({
    running: true,
    platform,
    runDate: run.runDate,
    startedAt: now.toISOString(),
    endedAt: null,
    phase: 'listing',
    message: `Reading the ${cfg.label} content list${run.minAge ? '' : ` (${AGE_RULE_OFF})`}${run.allowPosition ? ' (2nd-button fallback on)' : ''}...`,
    error: null,
    serverNote: run.token ? null : 'No upload token set (Options): files go to Downloads.',
    current: 0,
    total: 0,
    clips: [],
    list: null,
    debugFile: null,
    downloadsFolder: null,
  });
  doRun().then(
    async (msg) => {
      lastRun[platform] = run.runDate;
      await chrome.storage.local.set({ lastRun });
      await setState({ running: false, phase: 'done', message: msg, endedAt: new Date().toISOString() });
    },
    async (err) => {
      const stopped = err instanceof StopRun;
      const said = /^Stopped:/.test(err.message) ? err.message : `Stopped: ${err.message}`; // listStopMessage says it already
      await setState({ running: false, phase: stopped ? 'stopped' : 'failed', error: stopped ? said : `Something failed: ${err.message}`, endedAt: new Date().toISOString() });
    },
  ).finally(() => {
    run = null;
  });
}

async function doRun() {
  const { cfg } = run;
  run.listBuffer = [];
  await navigate(cfg.listUrl(run.startUrl));
  await waitForList(0);
  const clips = await collectList();
  const ageOff = run.minAge ? '' : ` (${AGE_RULE_OFF})`;
  if (!clips.length) return describeList(state.list) || (run.minAge ? `No clips at least ${run.minAge} days old were found in the list.` : `No clips were found in the list${ageOff}.`);
  await setState({ phase: 'clips', total: clips.length, clips: clips.map((c) => ({ video_id: c.video_id, caption: c.caption, age_days: c.age_days, status: 'pending', notes: [] })) });
  for (let i = 0; i < clips.length; i++) {
    if (i > 0) await pause(4000 + Math.random() * 4000);
    await setState({ current: i + 1, message: `Clip ${i + 1} of ${clips.length}` });
    await captureClip(clips[i], i);
  }
  return `Done: ${clips.length} clip(s)${ageOff}.`;
}

// ------------------------------------------------------------------ listing

/**
 * After opening the list, wait (1 s polls, up to 15 s) until list JSON has arrived since `mark`
 * or the page has drawn rows: a tab is 'complete' long before the Studio app draws its table.
 * mark = Infinity waits for drawn rows only (to click one). Returns the rows last read.
 */
async function waitForList(mark) {
  const end = Date.now() + LIST_WAIT_MS;
  for (;;) {
    if (run.listBuffer.length > mark) return [];
    const res = await listInPage({ type: 'list' });
    if (res?.rows?.length || Date.now() >= end) return res?.rows ?? [];
    await pause(1000);
  }
}

/**
 * pageList in the frame that draws the list (TikTok may draw it in an iframe): a 'list' read
 * runs in every frame and keeps the one with the most rows (the top frame on a tie); scroll and
 * click go to that frame.
 */
async function listInPage(action) {
  checkStop();
  if (action.type === 'list' || run.listFrame === null) {
    const results = await inFrames(run.tabId, pageList, [run.cfg.stats, { type: 'list' }, DENY, LIST_DATE_RE.source, LIST_COLUMNS, GUARD]);
    let best = null;
    for (const r of results) if (!best || (r.result?.rows?.length ?? 0) > (best.result?.rows?.length ?? 0)) best = r;
    run.listFrame = best?.frameId ?? 0;
    if (action.type === 'list') return best?.result ?? null;
  }
  try {
    const target = { tabId: run.tabId, frameIds: [run.listFrame] };
    const [res] = await chrome.scripting.executeScript({ target, func: pageList, args: [run.cfg.stats, action, DENY, LIST_DATE_RE.source, LIST_COLUMNS, GUARD] });
    return res?.result;
  } catch {
    run.listFrame = null; // the frame went away: the next read looks again
    return null;
  }
}

/**
 * The clip a drawn row shows: the id the row names (a link or data value), else the page-data
 * clip it matches by caption start + post date (+ time), else null.
 */
function rowVideoId(item) {
  if (isValidVideoId(item.video_id)) return item.video_id;
  return matchRow(item, run.listItems)?.video_id ?? null;
}

/**
 * Scroll the list, merging every list response (page data) with the drawn rows (page layout) by
 * video_id. The data comes first (ids, exact dates, lengths); a drawn row without an id is tied to
 * its data clip with matchRow and adds the thumbnail length and the stats control to click.
 * state.list keeps a summary for the popup; when nothing usable was read the run stops
 * saying how many rows the page drew against how many had a video id (listStopMessage), and asks
 * the human to press Save debug sample (saveDebugSample).
 */
async function collectList() {
  const { cfg, platform } = run;
  const now = new Date();
  const boundary = run.lastRun ? shiftDate(run.lastRun, -RESNAPSHOT_DAYS) : null;
  const fromJson = new Map();
  const fromDom = new Map();
  const noId = new Map(); // rows drawn without a readable id, kept only to count them
  let jsonRead = 0;
  let stale = 0;
  let merged = [];
  const { minAge } = run;
  let summary = listSummary([], now, minAge, boundary);
  for (let step = 0; step < MAX_LIST_SCROLLS; step++) {
    const before = fromJson.size + fromDom.size + noId.size;
    for (; jsonRead < run.listBuffer.length; jsonRead++) {
      let json;
      try {
        json = JSON.parse(run.listBuffer[jsonRead].text);
      } catch {
        continue;
      }
      for (const item of listingsFromJson(platform, json, now)) if (!fromJson.has(item.video_id)) fromJson.set(item.video_id, item);
    }
    run.listItems = [...fromJson.values()];
    const res = await listInPage({ type: 'list' });
    const rows = res?.rows ?? [];
    if (rows.length) run.listClickable = run.listClickable || rows.some((r) => clickable(cfg, r));
    for (const row of rows) {
      const item = listingFromRow(row, now);
      const key = JSON.stringify(row.lines ?? []);
      const id = rowVideoId(item);
      if (!id) {
        noId.set(key, item);
        continue;
      }
      noId.delete(key); // seen before its page data arrived
      item.video_id = id;
      item.stats_href = validStatsHref(platform, item.stats_href, id);
      if (!fromDom.has(item.video_id)) fromDom.set(item.video_id, item);
    }
    const ids = [...new Set([...fromDom.keys(), ...fromJson.keys()])];
    merged = ids
      .map((id) => mergeListing(fromJson.get(id), fromDom.get(id)))
      .sort((a, b) => (b.post_date ?? '').localeCompare(a.post_date ?? '')); // newest first; stable for equal dates
    summary = listSummary([...merged, ...noId.values()], now, minAge, boundary);
    const source = fromJson.size ? 'page data' : 'page layout';
    await setState({
      message: minAge
        ? `Reading the list: ${summary.seen} clip(s) seen, ${summary.eligible} at least ${minAge} days old`
        : `Reading the list: ${summary.seen} clip(s) seen, ${summary.eligible} usable (${AGE_RULE_OFF})`,
      list: { ...summary, source, minAge, maxClips: run.maxClips },
    });
    if (summary.eligible >= run.maxClips || summary.olderThanLastRun > 0) break;
    stale = fromJson.size + fromDom.size + noId.size === before ? stale + 1 : 0;
    if (stale >= 3) break;
    await listInPage({ type: 'scroll' });
    await pause(1500 + Math.random() * 1500);
  }
  if (!summary.seen || !summary.parsed) {
    // Rows drawn on the page (with or without a readable id) against those with a valid video id.
    throw new StopRun(listStopMessage(cfg.label, fromDom.size + noId.size, fromDom.size));
  }
  return eligibleClips(merged, now, minAge, run.maxClips, boundary);
}

// ------------------------------------------------------------------ debug sample

/**
 * The popup's 'Save debug sample': what the open Studio page is made of, so a list that reads 0
 * usable clips can be fixed from a file. Needs no run and clicks nothing: it reads every frame it
 * may (pageSample), runs the list reader once without scrolling (pageList, counts only) and copies
 * hook.js's window.__clipper_seen__. It also scans TikTok's inline page data
 * (script#__Creator_Center_Context__) for stats links: page_data_scan keeps only the analytics
 * paths found and the key names that hold links (pageDataScan), never other values, so the human
 * can tell whether a run could take a clip's stats link from the data instead of the layout.
 * Query strings are removed everywhere (only parameter names
 * stay in __clipper_seen__); the rows' visible text (captions) stays, it is the human's own page.
 * Saved to Downloads/clipper-analytics/debug/{date}_{platform}_{HHMMSS}.json; returns that path.
 */
async function saveDebugSample(tabId) {
  if (run) throw new Error('A run is going: stop it first.');
  const tab = await chrome.tabs.get(tabId);
  const platform = Object.keys(PLATFORMS).find((p) => onStudio(PLATFORMS[p], tab.url));
  if (!platform) throw new Error('Open TikTok Studio or YouTube Studio in this tab first.');
  const cfg = PLATFORMS[platform];
  const now = new Date();
  const { runState } = await chrome.storage.local.get('runState');

  const frames = await inFrames(tabId, pageSample, [LIST_DATE_RE.source]);
  const reader = (await inFrames(tabId, pageList, [cfg.stats, { type: 'list' }, DENY, LIST_DATE_RE.source, LIST_COLUMNS, GUARD])).map(({ frameId, result }) => {
    const items = (result?.rows ?? []).map((r) => listingFromRow(r, now));
    return {
      frameId,
      strategy: result?.strategy ?? null,
      rows: items.length,
      with_control: (result?.rows ?? []).filter((r) => r.hasControl).length,
      with_icon: (result?.rows ?? []).filter((r) => r.statsIcon).length,
      with_id: items.filter((i) => isValidVideoId(i.video_id)).length,
      with_date: items.filter((i) => i.post_date).length,
      // Each row's actions cell (icon buttons left to right, index 0-3) and how a run would open its stats.
      actions: (result?.rows ?? []).slice(0, 10).map((r) => ({
        first_line: r.lines?.[0] ?? null,
        pick: statsPick(r, !!validStatsHref(platform, r.statsHref)),
        stats_icon: r.statsIcon ? { ...r.statsIcon.desc, verdict: controlVerdict(r.statsIcon.desc) } : null,
        right_end: r.actions?.rightEnd ?? null,
        buttons: r.actions?.buttons ?? null,
      })),
    };
  });
  let seen;
  try {
    const [res] = await chrome.scripting.executeScript({ target: { tabId }, world: 'MAIN', func: pageSeen });
    seen = res?.result ?? '(hook.js is not in this tab: reload the tab after loading or reloading the extension)';
  } catch (err) {
    seen = `(could not read: ${err?.message ?? err})`;
  }
  // Does the page data hold a stats link? Only paths and key names are kept (pageDataScan).
  let pageData;
  try {
    const texts = (await inFrames(tabId, pageContextText, [PAGE_DATA_ID])).map((r) => r.result).filter((t) => typeof t === 'string');
    pageData = texts.length ? { id: PAGE_DATA_ID, ...pageDataScan(texts[0]) } : `(no script#${PAGE_DATA_ID} on this page)`;
  } catch (err) {
    pageData = `(could not read: ${err?.message ?? err})`;
  }

  const sample = {
    what: 'Clipper analytics extension: debug sample of a Studio page (Save debug sample). Query strings removed; no cookies or storage.',
    platform,
    extension_version: chrome.runtime.getManifest().version, // a stale loaded copy shows here
    captured_at: now.toISOString(),
    url: stripQuery(tab.url),
    last_run: runState ? { platform: runState.platform ?? null, phase: runState.phase ?? null, error: runState.error ?? null, list: runState.list ?? null } : null,
    reader,
    frames,
    page_data_scan: pageData,
    json_responses: seen,
  };
  const p = (n) => String(n).padStart(2, '0');
  const name = `clipper-analytics/debug/${localDate(now)}_${platform}_${p(now.getHours())}${p(now.getMinutes())}${p(now.getSeconds())}.json`;
  await chrome.downloads.download({
    url: `data:application/json;charset=utf-8,${encodeURIComponent(JSON.stringify(sample, null, 1))}`,
    filename: name,
    conflictAction: 'uniquify',
    saveAs: false,
  });
  // Show it in the popup (it may close when the download starts); keep the last run's lines.
  state = { ...(runState ?? {}), ...state, running: false };
  await setState({ debugFile: `Downloads/${name}` });
  return `Downloads/${name}`;
}

/**
 * The popup's 'Show the stats button' (no run needed, never clicks): read the list in the frame
 * with the most rows, judge each row as a run would (statsPick: link, ChartRise icon, label,
 * 2nd-button position, none) and have the page outline the chosen control for 10 s (pageList
 * 'show'). Returns the counts over the visible rows: {rows, link, icon, label, position, none}.
 */
async function showStatsButtons(tabId) {
  if (run) throw new Error('A run is going: stop it first.');
  const tab = await chrome.tabs.get(tabId);
  const platform = Object.keys(PLATFORMS).find((p) => onStudio(PLATFORMS[p], tab.url));
  if (!platform) throw new Error('Open the TikTok Studio content list in this tab first.');
  const cfg = PLATFORMS[platform];
  const args = (action) => [cfg.stats, action, DENY, LIST_DATE_RE.source, LIST_COLUMNS, GUARD];
  let best = null;
  for (const r of await inFrames(tabId, pageList, args({ type: 'list' }))) if (!best || (r.result?.rows?.length ?? 0) > (best.result?.rows?.length ?? 0)) best = r;
  const rows = best?.result?.rows ?? [];
  if (!rows.length) throw new Error('No list rows found on this page. Open the content list and let it load.');
  const marks = rows.map((r) => ({ lines: r.lines, ...statsPick(r, !!validStatsHref(platform, r.statsHref)) }));
  const [res] = await chrome.scripting.executeScript({ target: { tabId, frameIds: [best.frameId ?? 0] }, func: pageList, args: args({ type: 'show', marks }) });
  return res?.result?.shown ?? { rows: 0, link: 0, icon: 0, label: 0, position: 0, none: 0 };
}

/** Run a page function in every frame we may read (the list may sit in an iframe); the top frame only if that fails. */
async function inFrames(tabId, func, args) {
  let results;
  try {
    results = await chrome.scripting.executeScript({ target: { tabId, allFrames: true }, func, args });
  } catch {
    results = await chrome.scripting.executeScript({ target: { tabId }, func, args });
  }
  return results.map((r) => ({ frameId: r.frameId, result: r.result ?? null }));
}

/**
 * A stats link is followed only if it is a clip's stats page (isStatsUrl): that clip's, when
 * videoId is given, else the one its own path names.
 */
function validStatsHref(platform, href, videoId = null) {
  if (!href) return null;
  let u;
  try {
    u = new URL(href);
  } catch {
    return null;
  }
  const id = videoId ?? new RegExp(STATS_PATH[platform]).exec(u.pathname)?.[1];
  return isStatsUrl(platform, u.href, id) ? u.href : null;
}

/** A row a run may open by click: it has a stats control or ChartRise icon, or (TikTok) icon buttons to hover-probe. */
function clickable(cfg, row) {
  return !!row.hasControl || !!row.statsIcon || (cfg.stats.probe === true && !!row.actions?.buttons?.length);
}

// ------------------------------------------------------------------ one clip

async function captureClip(clip, index) {
  const { cfg, platform } = run;
  const notes = [];
  run.buffer = [];
  if ((await openStats(clip, notes)) !== true) {
    // No confirmed stats page (confirmStatsPage): nothing shot, read or sent for this clip; back
    // to the list so the next clip starts from there, and the run goes on.
    const clips = state.clips.slice();
    clips[index] = { ...clips[index], status: NOT_STATS_STATUS, notes, files: 0 };
    await setState({ clips });
    await navigate(cfg.listUrl(run.startUrl));
    return;
  }
  await settle();
  const texts = [(await readPage()).text];

  const shots = {};
  await inPage(pageScrollTo, TEXT_LABELS.views.labels, true);
  await pause(800);
  shots.overview = await shoot(notes);

  const tooltips = {};
  if (await findSection(RETENTION_HEADINGS, cfg.tabs.retention, texts)) {
    if (clip.length_s) {
      for (const t of [1, 3]) tooltips[t] = await inPage(pageHover, RETENTION_HEADINGS, t, clip.length_s);
    }
    await pause(500);
    shots.retention = await shoot(notes);
    await inPage(pageUnhover);
  } else notes.push('retention graph not found');

  if (await findSection(TRAFFIC_HEADINGS, cfg.tabs.traffic, texts)) {
    await pause(800);
    shots.traffic = await shoot(notes);
  } else notes.push('traffic sources not found');

  const rawJsons = [];
  for (const r of run.buffer) {
    try {
      rawJsons.push(JSON.parse(r.text));
    } catch {
      /* hook.js only forwards JSON that parses */
    }
  }
  const metrics = toMetrics(platform, rawJsons, texts.join('\n'), clip, { now: new Date(), tooltips });

  const files = [];
  for (const kind of ['overview', 'retention', 'traffic']) if (shots[kind]) files.push({ name: fileName(platform, clip.video_id, kind), png: shots[kind] });
  run.buffer.forEach((r, n) => files.push({ name: fileName(platform, clip.video_id, 'raw', n + 1), text: r.text }));
  files.push({ name: fileName(platform, clip.video_id, 'metrics'), text: JSON.stringify(metrics, null, 2) });

  let office = 0;
  let downloads = 0;
  for (const f of files) {
    if ((await deliver(clip, f, notes)) === 'office') office++;
    else downloads++;
  }
  const status = downloads === 0 ? 'sent to office' : office === 0 ? 'saved to Downloads' : 'mixed';
  if (!run.buffer.length) notes.push('no analytics JSON was captured (numbers come from the page text)');
  const clips = state.clips.slice();
  clips[index] = { ...clips[index], status, notes, files: files.length };
  await setState({ clips, ...(downloads ? { downloadsFolder: `Downloads/clipper-analytics/${run.runDate}/` } : {}) });
}

/**
 * Open the clip's stats page. YouTube (openBy 'address'): always by address. TikTok, in order: its
 * real stats link; its ChartRise icon control (controlVerdict here, the same element and deniedEl
 * re-checked in the page just before the click); its labelled stats control (text or aria-label /
 * title / data-e2e); the hover probe (tooltip); the stats page address; and (only if the popup
 * allows it) the 2nd-button fallback. Never the thumbnail or title link. The row is found by its
 * id, or by matchRow against the page data. Every click ends in afterStatsClick and every route in
 * confirmStatsPage: returns true only on that clip's confirmed stats page, else skip the clip.
 */
async function openStats(clip, notes) {
  const { cfg } = run;
  if (cfg.openBy === 'address') return openByAddress(clip, notes);
  if (clip.stats_href) {
    await load(clip.stats_href);
    return confirmStatsPage(clip, notes);
  }
  if (run.listClickable === false) return byAddressThenPosition(clip, notes); // the list has rows but nothing to click
  await navigate(cfg.listUrl(run.startUrl));
  if (!(await waitForList(Infinity)).length) {
    run.listClickable = false; // no rows drawn in 15 s: don't wait again for the next clips
    return byAddressThenPosition(clip, notes);
  }
  const now = new Date();
  let stale = 0;
  let lastRows = null;
  for (let step = 0; step < MAX_LIST_SCROLLS && stale < 3; step++) {
    const rows = (await listInPage({ type: 'list' }))?.rows ?? [];
    const target = rows.find((r) => rowVideoId(listingFromRow(r, now)) === clip.video_id);
    // The row is there with nothing to click, or the list has nothing to click at all: scrolling won't help.
    if (target && !clickable(cfg, target)) break;
    if (target) {
      run.buffer = []; // keep the list page's own responses out of this clip's raw files
      // The ChartRise icon control first (the real 'Ver estadísticas' of the 2026-10-30 debug sample).
      const icon = target.statsIcon ? controlVerdict(target.statsIcon.desc) : null;
      if (icon?.ok) {
        const snap = await beforeClick();
        const res = await listInPage({ type: 'click', id: target.id ?? null, lines: target.lines, icon: true, sig: target.statsIcon.sig });
        if (res?.refused) throw new StopRun(`the chart icon of clip ${clip.video_id} failed the last check before the click (${res.why ?? 'denied'}), so it was not clicked.`);
        if (res?.clicked || !res) {
          // No answer at all: the click may have happened, so judge where the tab went instead of clicking again.
          notes.push(res ? `stats button found by its ${icon.reason}` : `no answer from the page after the chart icon click (${icon.reason})`);
          return afterStatsClick(clip, snap, notes, 'the chart icon');
        }
        notes.push('chart icon not clicked: the row changed');
      } else if (icon) notes.push(`chart icon not used: ${icon.reason}`);
      // A row without a labelled control: the page hovers its icon buttons and clicks the one whose tooltip says 'Ver estadísticas'.
      const probe = !target.hasControl;
      const snap = await beforeClick();
      const res = await listInPage({ type: 'click', id: target.id ?? null, lines: target.lines, probe });
      if (res?.refused) throw new StopRun(`the stats control of clip ${clip.video_id} looks like an action, so it was not clicked.`);
      if (res?.clicked || !res) {
        if (res?.probed) notes.push(`stats button found by its tooltip ("${res.probed}")`);
        if (!res) notes.push('no answer from the page after the stats control click');
        return afterStatsClick(clip, snap, notes);
      }
      if (probe) {
        notes.push(`hover probe: ${res?.probe ?? 'the row changed'}`);
        break;
      }
    }
    if (!rows.some((r) => clickable(cfg, r))) break;
    const key = JSON.stringify(rows.map((r) => r.lines));
    stale = key === lastRows ? stale + 1 : 0;
    lastRows = key;
    await listInPage({ type: 'scroll' });
    await pause(1500 + Math.random() * 1000);
  }
  return byAddressThenPosition(clip, notes);
}

/** The address (openByAddress), then, only if the popup allowed it, the 2nd-button fallback. */
async function byAddressThenPosition(clip, notes) {
  if (await openByAddress(clip, notes)) return true;
  return run.allowPosition ? openByPosition(clip, notes) : false;
}

/**
 * Last of all, after the link, the label and the address failed, and only with the popup's
 * 'Allow 2nd-button fallback': find the clip's row in the list and click the 2nd of the 4 icon
 * buttons at its right end, if positionVerdict allows it (pageList re-checks the same cell and
 * DENY before clicking). Any failed check skips the clip with a note, nothing clicked (returns
 * false). After the click afterStatsClick must confirm that clip's stats page (confirmStatsPage),
 * else the clip is skipped (no second address try: the address already failed). The note names
 * the address it opened.
 */
async function openByPosition(clip, notes) {
  const skip = (why) => {
    notes.push(`${BY_POSITION_SKIP}: ${why}`);
    return false;
  };
  await navigate(run.cfg.listUrl(run.startUrl));
  if (!(await waitForList(Infinity)).length) return skip('the list showed no rows');
  const now = new Date();
  let stale = 0;
  let lastRows = null;
  for (let step = 0; step < MAX_LIST_SCROLLS && stale < 3; step++) {
    const rows = (await listInPage({ type: 'list' }))?.rows ?? [];
    const target = rows.find((r) => rowVideoId(listingFromRow(r, now)) === clip.video_id);
    if (target) {
      const verdict = positionVerdict(target.actions?.buttons ?? null, { rightEnd: target.actions?.rightEnd });
      if (verdict.index === null) return skip(verdict.reason);
      const snap = await beforeClick();
      run.buffer = [];
      const res = await listInPage({ type: 'click', id: target.id ?? null, lines: target.lines, position: { index: verdict.index, buttons: target.actions.buttons } });
      if (res?.refused) return skip(`the 2nd button looks like an action (${res.why ?? 'denied'})`);
      if (res && !res.clicked) return skip('the row changed before the click');
      if (!(await afterStatsClick(clip, snap, notes, 'the 2nd button', false))) return false;
      notes.push(`${BY_POSITION_NOTE}: ${stripQuery((await chrome.tabs.get(run.tabId)).url)}`);
      return true;
    }
    const key = JSON.stringify(rows.map((r) => r.lines));
    stale = key === lastRows ? stale + 1 : 0;
    lastRows = key;
    await listInPage({ type: 'scroll' });
    await pause(1500 + Math.random() * 1000);
  }
  return skip("the clip's row was not found in the list");
}

/** The run tab's address, the tabs open and the menus/dialogs showing, just before a click in the list. */
async function beforeClick() {
  return {
    url: (await chrome.tabs.get(run.tabId)).url,
    tabs: new Set((await chrome.tabs.query({})).map((t) => t.id)),
    menus: await countMenus(),
  };
}

/** Visible [role=dialog] / [role=menu] in every frame of the run tab, or null when they can't be counted. */
async function countMenus() {
  try {
    return (await inFrames(run.tabId, pageMenus, [])).reduce((n, r) => n + (Number(r.result) || 0), 0);
  } catch {
    return null;
  }
}

/** A menu or dialog that opened in the list after our click: stop the run, no further clicks. */
async function stopOnMenu(clip, snap, what) {
  if (snap.menus === null) return;
  const now = await countMenus();
  if (now !== null && now > snap.menus) throw new StopRun(`a menu or dialog opened in the list after the click on ${what} of clip ${clip.video_id}; stopped with no further clicks to be safe.`);
}

/**
 * After clicking a clip's stats control (snap: beforeClick). While the run tab stays on the list,
 * a menu or dialog appearing there stops the run (stopOnMenu). If the run tab moved, wait for it
 * to load and settle (up to 5 s for the stats address); if the click opened a new tab (its opener
 * is the run tab), take its address and close it (it came from our click). Then landingVerdict:
 * 'stats' (a new tab's address is opened in the run tab: screenshots only work there) goes on to
 * confirmStatsPage; 'public' (the clip's public video page, harmless) is noted; 'other' (any other
 * page: edit, comments, privacy, another clip) stops the run. A click that opened nothing, or
 * reached 'public' or an unconfirmed stats page, gets one try by address with retry (TikTok, openBy
 * 'click'), also confirmed. Returns true only on a confirmed stats page; a login wall or captcha
 * stops the run.
 */
async function afterStatsClick(clip, snap, notes, what = 'the stats control', retry = run.cfg.openBy === 'click') {
  const end = Date.now() + 8000;
  let extra = null;
  let moved = false;
  for (;;) {
    if ((await chrome.tabs.get(run.tabId)).url !== snap.url) {
      moved = true;
      break;
    }
    extra = (await chrome.tabs.query({})).find((t) => t.openerTabId === run.tabId && !snap.tabs.has(t.id)) ?? null;
    if (extra) break;
    await stopOnMenu(clip, snap, what);
    if (Date.now() >= end) break;
    await pause(300);
  }
  if (extra || moved) {
    let href = '';
    if (extra) {
      try {
        const until = Date.now() + 8000;
        for (;;) {
          const t = await chrome.tabs.get(extra.id).catch(() => null);
          href = [t?.url, t?.pendingUrl].find((u) => u && /^https:/.test(u)) ?? '';
          if (href || !t || Date.now() >= until) break;
          await pause(300);
        }
      } finally {
        await chrome.tabs.remove(extra.id).catch(() => {});
      }
      wallByUrl(href); // a login page or captcha in that tab still stops the run
    } else {
      await waitComplete();
      const until = Date.now() + 5000;
      for (;;) {
        href = (await chrome.tabs.get(run.tabId)).url ?? '';
        if (landingVerdict(run.platform, href, clip.video_id) === 'stats' || Date.now() >= until) break;
        await pause(300);
      }
      wallByUrl(href);
    }
    const landed = landingVerdict(run.platform, href, clip.video_id);
    if (landed === 'other') throw new StopRun(`the click on ${what} of clip ${clip.video_id} opened ${hostPath(href)}, which is not a stats page; stopped to be safe.`);
    if (landed === 'stats') {
      if (extra) {
        notes.push('stats opened in a new tab: opened in the run tab instead');
        await load(validStatsHref(run.platform, href, clip.video_id));
      }
      if (await confirmStatsPage(clip, notes)) return true;
    } else notes.push(`${what} opened the public video page ${hostPath(href)}${extra ? ' (that tab was closed)' : ''}`);
  } else notes.push(`${what} opened nothing`);
  if (!retry) return false;
  notes.push(CLICK_RETRY_NOTE);
  const address = statsAddress(run.platform, clip.video_id);
  if (!address) return false;
  await load(address);
  return confirmStatsPage(clip, notes);
}

/**
 * The stats page by address (statsAddress): YouTube's only route, TikTok's last resort when the
 * list gave no stats link or button for the clip. Returns false, with a note, when it isn't that
 * clip's confirmed stats page (confirmStatsPage): the clip is skipped and the run goes on, nothing
 * clicked. A login wall or captcha still stops the run.
 */
async function openByAddress(clip, notes) {
  const url = statsAddress(run.platform, clip.video_id);
  if (!url) {
    notes.push(`${BY_ADDRESS_NOT_FOUND} (no stats address for id ${clip.video_id})`);
    return false;
  }
  await load(url);
  if (!(await confirmStatsPage(clip, notes))) {
    notes.push(BY_ADDRESS_NOT_FOUND);
    return false;
  }
  if (run.cfg.openBy !== 'address') notes.push(BY_ADDRESS_NOTE); // YouTube's normal route needs no note
  return true;
}

/**
 * Whether the run tab is on this clip's own stats page, polling up to 12 s. The tab URL is read
 * first, without scripting (the public video pages are outside the host permissions): it must
 * pass isStatsUrl, and then the page must show a stats label (looksLikeStatsPage) or have loaded
 * at least one analytics response (run.buffer). True: note 'stats page: {path}'. False: note the
 * page reached (landingNote); the caller skips the clip. A login wall or captcha stops the run.
 */
async function confirmStatsPage(clip, notes) {
  const end = Date.now() + STATS_WAIT_MS;
  let url = '';
  for (;;) {
    url = (await chrome.tabs.get(run.tabId)).url ?? '';
    wallByUrl(url);
    if (isStatsUrl(run.platform, url, clip.video_id)) {
      let page = null;
      try {
        page = await inPage(pageRead);
      } catch (err) {
        if (err instanceof StopRun) throw err; // Stop pressed
        /* the page is still changing: read it on the next poll */
      }
      const wall = page && detectWall(page.url, page.text, page.captcha);
      if (wall) throw new StopRun(`${wall}. Solve it in the tab yourself, then run again.`);
      if ((page && looksLikeStatsPage(page.text)) || run.buffer.length) {
        notes.push(`stats page: ${new URL(url).pathname}`);
        return true;
      }
    }
    if (Date.now() >= end) break;
    await pause(1000);
  }
  notes.push(landingNote(url));
  return false;
}

/** Make a section visible: scroll to its heading, else click the Studio tab that holds it (allowlisted). */
async function findSection(headings, tabText, texts) {
  if (await inPage(pageScrollTo, headings, false)) return true;
  if (!tabText) return false;
  const clicked = await inPage(pageClickTab, run.cfg.tabs.selectors, tabText, DENY, GUARD);
  if (!clicked) return false;
  await settle();
  texts.push((await readPage()).text);
  return !!(await inPage(pageScrollTo, headings, false));
}

// ------------------------------------------------------------------ delivery

/** POST one file to the review server; on any failure save it to Downloads. Returns where it went. */
async function deliver(clip, file, notes) {
  const fields = { run_date: run.runDate, platform: run.platform, video_id: clip.video_id, filename: file.name };
  if (run.token && !run.serverOff) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), UPLOAD_TIMEOUT_MS);
    try {
      const body = file.png ? await (await fetch(file.png)).blob() : new Blob([file.text], { type: 'application/json' });
      const res = await fetch(`${SERVER}/api/analytics/upload?${new URLSearchParams(fields)}`, {
        method: 'POST',
        headers: { 'X-Clipper-Token': run.token },
        body,
        signal: ctrl.signal,
      });
      if (res.status === 201) return 'office';
      const reason = (await res.json().catch(() => null))?.error ?? `HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403) {
        // A token/origin problem is a bug, not bad luck: don't keep sending.
        run.serverOff = reason;
        await setState({ serverNote: `The office refused the upload: ${reason}. The rest of this run goes to Downloads.` });
      } else notes.push(`${file.name}: the office refused it (${reason})`);
    } catch (err) {
      run.serverOff = err.name === 'AbortError' ? 'timed out' : 'not reachable';
      await setState({ serverNote: `The office server is ${run.serverOff} (is the review server running on port 8765?). The rest of this run goes to Downloads.` });
    } finally {
      clearTimeout(timer);
    }
  }
  const url = file.png ?? `data:application/json;charset=utf-8,${encodeURIComponent(file.text)}`;
  await chrome.downloads.download({
    url,
    filename: `clipper-analytics/${run.runDate}/${run.platform}_${clip.video_id}/${file.name}`,
    conflictAction: 'uniquify',
    saveAs: false,
  });
  return 'downloads';
}

// ------------------------------------------------------------------ tab helpers

function onStudio(cfg, url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && u.hostname === cfg.host && u.pathname.startsWith(cfg.pathPrefix);
  } catch {
    return false;
  }
}

function checkStop() {
  if (run.stop) throw new StopRun(run.stop);
}

/** Wait, but react to Stop within ~250 ms and keep the service worker awake. */
async function pause(ms) {
  const end = Date.now() + ms;
  for (;;) {
    checkStop();
    const left = end - Date.now();
    if (left <= 0) return;
    if (Date.now() - run.lastPing > 5000) {
      run.lastPing = Date.now();
      await chrome.runtime.getPlatformInfo();
    }
    await new Promise((r) => setTimeout(r, Math.min(250, left)));
  }
}

async function navigate(url) {
  await load(url);
  await checkWall();
}

/**
 * Open url in the run tab and wait for it to load, checking only its address for a wall: where a
 * stats route lands is judged by confirmStatsPage, which skips the clip rather than stop the run.
 */
async function load(url) {
  checkStop();
  run.buffer = [];
  run.listFrame = null;
  await chrome.tabs.update(run.tabId, { url });
  await pause(500);
  await waitComplete();
}

/** Until the tab has loaded (30 s at most); a login page or captcha by its address stops the run. */
async function waitComplete() {
  const end = Date.now() + 30_000;
  while (Date.now() < end && (await chrome.tabs.get(run.tabId)).status !== 'complete') await pause(300);
  wallByUrl((await chrome.tabs.get(run.tabId)).url);
}

function wallByUrl(url) {
  const wall = detectWall(url ?? '', '', false);
  if (wall) throw new StopRun(`${wall}. Solve it in the tab yourself, then run again.`);
}

/** Let the page finish its data calls: at least 2.5 s, then until no new JSON for 2 s (max 20 s). */
async function settle() {
  const start = Date.now();
  let count = run.buffer.length;
  let quietSince = Date.now();
  while (Date.now() - start < 20_000) {
    await pause(300);
    if (run.buffer.length !== count) {
      count = run.buffer.length;
      quietSince = Date.now();
    }
    if (Date.now() - start >= 2500 && Date.now() - quietSince >= 2000) break;
  }
  await checkWall();
}

/** The tab is still Studio and not a login wall or captcha (by its address, then its page). */
async function checkWall() {
  const tab = await chrome.tabs.get(run.tabId);
  wallByUrl(tab.url);
  if (!onStudio(run.cfg, tab.url)) throw new StopRun(`the tab left ${run.cfg.label} (${tab.url}).`);
  const page = await readPage();
  const wall = detectWall(page.url, page.text, page.captcha);
  if (wall) throw new StopRun(`${wall}. Solve it in the tab yourself, then run again.`);
}

async function readPage() {
  return (await inPage(pageRead)) ?? { url: '', text: '', captcha: false };
}

async function inPage(func, ...args) {
  checkStop();
  const [res] = await chrome.scripting.executeScript({ target: { tabId: run.tabId }, func, args });
  return res?.result;
}

async function shoot(notes) {
  const tab = await chrome.tabs.get(run.tabId);
  if (!tab.active) {
    notes.push('no screenshot: the run tab was not in front');
    return null;
  }
  const wait = 700 - (Date.now() - run.lastShot);
  if (wait > 0) await pause(wait); // Chrome allows only ~2 captures per second
  try {
    const png = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'png' });
    run.lastShot = Date.now();
    return png;
  } catch (err) {
    notes.push(`no screenshot: ${err.message}`);
    return null;
  }
}

// ------------------------------------------------------------------ functions run inside the page
// (chrome.scripting serializes them: each must be self-contained.)

function pageRead() {
  const captcha = [...document.querySelectorAll('iframe[src*="captcha" i], [id*="captcha" i], [class*="captcha" i], #recaptcha, [class*="verify-wrap" i]')].some((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 20 && r.height > 20; // SDKs may keep an empty hidden container around
  });
  return { url: location.href, text: (document.body?.innerText ?? '').slice(0, 200_000), captcha };
}

/**
 * Rows of the content list, then list them, scroll, or click one row's stats control.
 * Strategy 1 (works for YouTube): find the stats controls by their text (allowlist) and climb to
 * their rows. When 1 gives no row with an id, rows by structure (never class names), the first of:
 * 'table': tr / [role=row] holding a date line; 'structure': around each thumbnail length overlay
 * ("01:17"), the highest ancestor holding only that overlay, kept if it holds exactly one date
 * line; 'dates': the largest ancestor holding exactly one date line. Date lines match dateSrc
 * (normalize.js LIST_DATE_RE). These replace strategy 1 only when they find more rows.
 * In a row the id comes from a link, else from one unambiguous data-* value; the stats control is
 * matched by its text or its aria-label / title / data-e2e / data-tt, never by its position (the
 * first icon is Edit), and skipped if its text or attributes look like an action (deny).
 * Never a stats control: anything that is or sits inside a link whose path isn't a stats path
 * (idFromHref; the TikTok thumbnail and title open the public video page), nor anything holding
 * the row's thumbnail or a thumbnail-sized image.
 * The ChartRise control (stats.icon): in each row, the [data-icon] / svg[data-testid] named like
 * stats.icon, climbed at most 4 levels to the nearest element that is clickable (clickSel) or
 * where cursor:pointer starts, inside the row and holding exactly one icon; the row gives it as
 * statsIcon {desc, sig} (normalize.js controlVerdict judges desc in the service worker).
 * deniedEl refuses an element with a DENY_TT data-tt or aria-haspopup on it or an ancestor (up to
 * the row), a DENY_ICONS icon inside, or DENY text / labels: every click and hover checks it.
 * Click: the row with action.id, else the row whose lines equal action.lines (rows without an id,
 * matched to the page data by the service worker). With action.icon, only the row's statsIcon
 * element with the same signature (action.sig), deniedEl-checked again. With action.probe (a row without a labelled
 * control, TikTok), first hover each icon button of that row's actions cell, read the visible
 * [role=tooltip] text, unhover, and click only the one button whose tooltip is the stats text
 * (stats.text) and passes DENY; no click while probing, none if 0 or 2+ buttons say it.
 * Each listed row also carries its date line (dateText), its count-shaped cells with their
 * horizontal span (countCells: '1,297', '12,3 mil') and the spans of the count column headers
 * (columns: found by their whole text from `headers`, normalize.js LIST_COLUMNS, outside the rows
 * and across the rows' width; a label seen at two different places is left out). normalize.js
 * countsByColumn puts each cell under its header, never by order.
 */
async function pageList(stats, action, deny, dateSrc, headers, guard) {
  const textRe = stats.text ? new RegExp(stats.text, 'i') : null;
  const attrRe = stats.attr ? new RegExp(stats.attr, 'i') : null;
  const iconRe = stats.icon ? new RegExp(stats.icon, 'i') : null;
  const denyIconRe = guard && guard.denyIcons ? new RegExp(guard.denyIcons, 'i') : null;
  const denyTtRe = guard && guard.denyTt ? new RegExp(guard.denyTt) : null;
  const idRe = new RegExp(stats.idFromHref);
  const rowIdRe = new RegExp(stats.rowIdFromHref || stats.idFromHref);
  const idAttrRe = stats.idAttr ? new RegExp(stats.idAttr) : null;
  const dateRe = dateSrc ? new RegExp(dateSrc, 'i') : null;
  const denyRe = new RegExp(deny, 'i');
  const clickSel = ['a', 'button', '[role="button"]', '[role="link"]', ...stats.selectors].join(',');
  const textOf = (el) => (el.textContent || '').trim().replace(/\s+/g, ' ');
  const labelOf = (el) => (el.getAttribute ? ['aria-label', 'title', 'data-e2e', 'data-tt'].map((a) => el.getAttribute(a) || '').join(' ').trim() : '');
  const pathOf = (href) => {
    try {
      return new URL(href, location.href).pathname;
    } catch {
      return '';
    }
  };
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };
  // The thumbnail and title links (public video page) and the thumbnail itself are never the stats control.
  const inOtherLink = (el) => {
    const a = el.closest('a[href]');
    return !!a && !idRe.test(pathOf(a.getAttribute('href') || ''));
  };
  const holdsThumb = (el, thumb) =>
    (!!thumb && el.contains(thumb)) ||
    [...(el.tagName === 'IMG' ? [el] : []), ...el.querySelectorAll('img')].some((i) => {
      const r = i.getBoundingClientRect();
      return r.width > 80 || r.height > 80;
    });
  const notAControl = (el, thumb) => inOtherLink(el) || holdsThumb(el, thumb);
  // Named icons: one per [data-icon] (its svg[data-testid] inside is the same icon), or a lone svg[data-testid].
  const ICON_SEL = '[data-icon], svg[data-testid]';
  const iconName = (n) => (n.getAttribute('data-icon') || n.getAttribute('data-testid') || '').trim();
  const iconUnits = (el) => {
    const all = [...(el.matches(ICON_SEL) ? [el] : []), ...el.querySelectorAll(ICON_SEL)];
    return all.filter((n) => n.hasAttribute('data-icon') || !all.some((o) => o !== n && o.hasAttribute('data-icon') && o.contains(n)));
  };
  const allIconNames = (el) => [...(el.matches('[data-icon], [data-testid]') ? [el] : []), ...el.querySelectorAll('[data-icon], [data-testid]')].map(iconName).filter(Boolean);
  // Where a pointer cursor starts (cursor is inherited: the icon inside a pointer box doesn't count).
  const pointerStart = (el) =>
    el.getAttribute('cursor') === 'pointer' || (getComputedStyle(el).cursor === 'pointer' && !(el.parentElement && getComputedStyle(el.parentElement).cursor === 'pointer'));
  // From an icon, at most 4 levels up to the nearest clickable or pointer box inside the row; it must hold that one icon only.
  const boxOfIcon = (icon, row) => {
    let n = icon;
    for (let up = 0; up <= 4 && n && n !== row && row.contains(n); up++, n = n.parentElement) {
      if (n.matches(clickSel) || pointerStart(n)) return iconUnits(n).length === 1 ? n : null;
    }
    return null;
  };
  const iconBoxes = (row, nameRe) => {
    const out = [];
    for (const u of iconUnits(row)) {
      if (nameRe && !nameRe.test(iconName(u))) continue;
      const box = boxOfIcon(u, row);
      if (box && visible(box) && !out.includes(box)) out.push(box);
    }
    return out;
  };
  // Why an element must not be clicked or hovered, or null (the page-side twin of controlVerdict).
  const deniedEl = (el, row) => {
    for (let n = el, up = 0; n && n.getAttribute && up < 15; n = n.parentElement, up++) {
      const tt = n.getAttribute('data-tt') || '';
      if (denyTtRe && tt && denyTtRe.test(tt)) return `it sits in ${tt}`;
      const hp = n.getAttribute('aria-haspopup');
      if (hp && hp !== 'false') return 'it opens a menu (aria-haspopup)';
      if (n === row || n === document.body) break;
    }
    const bad = denyIconRe ? allIconNames(el).find((x) => denyIconRe.test(x)) : null;
    if (bad) return `it holds the ${bad} icon`;
    if (denyRe.test(`${textOf(el)} ${labelOf(el)}`)) return 'its text or label looks like an action';
    return null;
  };
  // What the service worker's controlVerdict needs to judge a control.
  const describeCtl = (el, row) => {
    const tts = [];
    let popup = false;
    for (let n = el; n && n.getAttribute; n = n.parentElement) {
      const tt = n.getAttribute('data-tt');
      if (tt) tts.push(tt.slice(0, 80));
      const hp = n.getAttribute('aria-haspopup');
      if (hp && hp !== 'false') popup = true;
      if (n === row || n === document.body) break;
    }
    const link = el.closest('a[href]');
    return {
      tag: el.tagName.toLowerCase(),
      text: textOf(el).slice(0, 80),
      labels: ['aria-label', 'title', 'data-e2e'].map((a) => el.getAttribute(a) || '').join(' ').trim().slice(0, 160),
      tts,
      icons: iconUnits(el).map(iconName).filter(Boolean),
      popup,
      insideLink: inOtherLink(el) ? pathOf(link.getAttribute('href') || '') || '(a link)' : null,
      tooltip: null,
    };
  };
  // The row's one ChartRise control: {el, desc, sig}, or null (none, or two of them).
  const statsIconOf = (row) => {
    if (!iconRe) return null;
    const boxes = iconBoxes(row, iconRe);
    if (boxes.length !== 1) return null;
    const desc = describeCtl(boxes[0], row);
    return { el: boxes[0], desc, sig: JSON.stringify([desc.tag, desc.text, desc.labels, desc.tts, desc.icons]) };
  };
  const countRe = /^\d+(?:[.,\s]\d+)*\s*(?:k|mil|m|mill|millones|mln|b)?\.?$/i; // as normalize.js parseCount
  const fold = (s) => String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  // Where each count column header sits across the page: {views: {left, right} | absent, ...}.
  const columnsOf = (rowEls) => {
    const out = {};
    if (!headers || !rowEls.length) return out;
    const boxes = rowEls.map((r) => r.getBoundingClientRect());
    const minL = Math.min(...boxes.map((b) => b.left));
    const maxR = Math.max(...boxes.map((b) => b.right));
    const want = new Map();
    for (const [field, labels] of Object.entries(headers)) for (const l of labels) want.set(fold(l), field);
    const spots = {};
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const own = (n.nodeValue || '').trim();
      const field = own && own.length <= 30 ? want.get(fold(own)) : undefined;
      const el = n.parentElement;
      if (!field || !el || want.get(fold(textOf(el))) !== field || !visible(el) || rowEls.some((r) => r.contains(el))) continue;
      const r = (el.closest('th, [role="columnheader"]') || el).getBoundingClientRect();
      const mid = (r.left + r.right) / 2;
      if (mid < minL || mid > maxR) continue; // a sidebar link or a filter beside the list
      (spots[field] = spots[field] || []).push({ left: Math.round(r.left), right: Math.round(r.right) });
    }
    for (const [field, s] of Object.entries(spots)) {
      if (s.every((p) => Math.abs(p.left - s[0].left) <= 4 && Math.abs(p.right - s[0].right) <= 4)) out[field] = s[0];
    }
    return out;
  };
  const idOf = (row, el) => {
    for (const a of [el, el && el.closest && el.closest('a[href]'), ...row.querySelectorAll('a[href]')]) {
      const href = a && a.getAttribute && a.getAttribute('href');
      if (!href) continue;
      const p = pathOf(href);
      const m = idRe.exec(p) || rowIdRe.exec(p);
      if (m) return m[1];
    }
    if (!idAttrRe) return null;
    const ids = new Set();
    for (const node of [row, ...row.querySelectorAll('*')]) {
      for (const at of node.attributes) if (at.name.startsWith('data-') && idAttrRe.test(at.value.trim())) ids.add(at.value.trim());
    }
    return ids.size === 1 ? [...ids][0] : null; // two different ids (clip and author?): don't guess
  };
  // The row's actions cell: from its rightmost small icon button (svg / img inside, short text),
  // the smallest box holding 4 of them (or the whole row if it never does), left to right.
  // rightEnd: no other icon button of the row sits right of the cell. Read for the debug sample,
  // 'show' and the 2nd-button fallback (normalize.js positionVerdict judges it).
  const isIconBtn = (el) => {
    if (!visible(el) || textOf(el).length > 40 || !el.querySelector('svg, img')) return false;
    const r = el.getBoundingClientRect();
    return r.width <= 80 && r.height <= 80;
  };
  // The cursor-pointer icon boxes (one named icon each: Pen · ChartRise · Comments · …) count too.
  const isIconBox = (el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.width <= 80 && r.height <= 80 && textOf(el).length <= 40;
  };
  const actionsOf = (row) => {
    const all = [...new Set([...[...row.querySelectorAll(clickSel)].filter(isIconBtn), ...iconBoxes(row, null).filter(isIconBox)])];
    const icons = all.filter((el) => !all.some((o) => o !== el && o.contains(el)));
    if (!icons.length) return null;
    const right = (el) => el.getBoundingClientRect().right;
    let box = icons.reduce((a, b) => (right(b) > right(a) ? b : a));
    while (box !== row && box.parentElement && icons.filter((o) => box.contains(o)).length < 4) box = box.parentElement;
    const els = icons.filter((o) => box.contains(o)).sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    const cellLeft = els[0].getBoundingClientRect().left;
    return { els, rightEnd: icons.every((o) => els.includes(o) || right(o) <= cellLeft + 1) };
  };
  const describeBtn = (el, index) => {
    const r = el.getBoundingClientRect();
    const o = { index, tag: el.tagName.toLowerCase(), text: textOf(el).slice(0, 40) };
    for (const a of ['aria-label', 'title', 'data-e2e', 'data-tt']) {
      const v = el.getAttribute(a);
      if (v) o[a] = v.slice(0, 80);
    }
    const href = el.getAttribute('href') || (el.closest('a[href]') && el.closest('a[href]').getAttribute('href'));
    if (href) o.href = pathOf(href);
    // The icon's name: its data-icon (ChartRise, Pen...), else the svg's title / aria-label.
    const named = iconUnits(el).map(iconName).find(Boolean);
    const svg = el.querySelector('svg');
    const icon = named || (svg && ((svg.querySelector('title') && svg.querySelector('title').textContent) || svg.getAttribute('aria-label')));
    if (icon) o.icon = icon.trim().slice(0, 80);
    return { ...o, left: Math.round(r.left), right: Math.round(r.right), top: Math.round(r.top), bottom: Math.round(r.bottom) };
  };
  // Hover only (synthetic pointer/mouse over and out events, never a click) the icon buttons and
  // icon boxes of one row's actions cell, never one deniedEl refuses (the '…' popover, privacy,
  // edit, comments), and read each one's tooltip: {el, said} for the single button whose tooltip
  // is the stats text and passes DENY, else {why}.
  const probeRow = async (row) => {
    const cell = actionsOf(row);
    const btns = cell ? cell.els.slice(0, 6) : [];
    if (!btns.length) return { why: 'no icon buttons in the row' };
    const wait = (ms) => new Promise((res) => setTimeout(res, ms));
    const tips = () => [...document.querySelectorAll('[role="tooltip"]')].filter(visible).map(textOf).filter(Boolean);
    const fire = (el, types) => {
      const r = el.getBoundingClientRect();
      const o = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 };
      for (const t of types) el.dispatchEvent(t.startsWith('pointer') ? new PointerEvent(t, o) : new MouseEvent(t, o));
    };
    btns[0].scrollIntoView({ block: 'center' });
    await wait(300);
    const hits = [];
    const heard = [];
    for (const b of btns) {
      if (notAControl(b, null) || deniedEl(b, row)) continue;
      fire(b, ['pointerover', 'pointerenter', 'mouseover', 'mouseenter']);
      await wait(500);
      const said = tips();
      fire(b, ['pointerout', 'pointerleave', 'mouseout', 'mouseleave']);
      for (let i = 0; i < 6 && tips().length; i++) await wait(100); // let it close before the next button
      heard.push(said[0] ? said[0].slice(0, 40) : '-');
      const stat = said.find((t) => textRe.test(t));
      if (stat && !denyRe.test(`${stat} ${textOf(b)} ${labelOf(b)}`)) hits.push({ el: b, said: stat });
    }
    if (hits.length === 1) return hits[0];
    return { why: hits.length ? `${hits.length} buttons showed "${hits[0].said}", none clicked` : `no button's tooltip said the stats text (tooltips: ${heard.join(' · ')})` };
  };
  const rowInfo = (row, control) => {
    const link = control && (control.tagName === 'A' ? control : control.closest('a[href]'));
    const cell = actionsOf(row);
    let statsHref = link && idRe.test(pathOf(link.getAttribute('href') || '')) ? link.href : null;
    if (!statsHref) {
      for (const a of row.querySelectorAll('a[href]')) {
        if (idRe.test(pathOf(a.getAttribute('href')))) {
          statsHref = a.href;
          break;
        }
      }
    }
    const titleEl = row.querySelector('#video-title, [id*="title" i], [class*="title" i]');
    const img = row.querySelector('img');
    let thumbText = null;
    for (let box = img && img.parentElement, up = 0; box && box !== row && up < 3; box = box.parentElement, up++) {
      const t = (box.innerText || '').trim();
      if (t) {
        thumbText = t.slice(0, 40);
        break;
      }
    }
    // The date line as shown (it may be split over a few text nodes) and the innermost visible
    // elements whose whole text is a count, with where they sit across the page.
    let dateText = null;
    const countCells = [];
    for (const el of row.querySelectorAll('*')) {
      const t = textOf(el);
      if (!t || t.length > 40) continue;
      if (dateText === null && dateRe && dateRe.test(t)) dateText = t;
      if (countCells.length < 20 && countRe.test(t) && ![...el.children].some((c) => textOf(c) === t) && visible(el)) {
        const r = el.getBoundingClientRect();
        countCells.push({ text: t, left: Math.round(r.left), right: Math.round(r.right) });
      }
    }
    const statsIcon = statsIconOf(row);
    return {
      id: idOf(row, control),
      statsHref,
      statsIcon,
      title: titleEl ? textOf(titleEl) : null,
      lines: (row.innerText || '').split('\n').map((s) => s.trim()).filter(Boolean).slice(0, 30),
      thumbnail: img ? img.src || null : null,
      thumbText,
      dateText,
      countCells,
      hasControl: !!control,
      controlSays: control
        ? [textOf(control), labelOf(control)].filter(Boolean).join(' ').slice(0, 80)
        : statsIcon
          ? `icon ${statsIcon.desc.icons[0] || ''}`
          : null,
      actions: cell ? { rightEnd: cell.rightEnd, buttons: cell.els.slice(0, 8).map(describeBtn) } : null,
      // What each button says about itself, for the debug sample (icon buttons have no text).
      buttons: [...row.querySelectorAll('button, [role="button"], a[href]')].slice(0, 12).map((b) => {
        const o = { text: textOf(b).slice(0, 40) };
        for (const a of ['aria-label', 'title', 'data-e2e']) {
          const v = b.getAttribute(a);
          if (v) o[a] = v.slice(0, 80);
        }
        return o;
      }),
    };
  };

  // Strategy 1: rows around the stats controls.
  const found = [];
  for (const sel of stats.selectors) {
    for (const el of document.querySelectorAll(sel)) {
      if (found.includes(el)) continue;
      // An icon-only control may carry its words in aria-label / title instead of its text.
      const said = [textOf(el), (el.getAttribute('aria-label') || '').trim(), (el.getAttribute('title') || '').trim()];
      if (textRe ? !said.some((s) => s && textRe.test(s)) : !idRe.test(pathOf(el.getAttribute('href') || ''))) continue;
      if (textRe && denyRe.test(`${textOf(el)} ${labelOf(el)}`)) continue;
      if (notAControl(el, null)) continue;
      found.push(el);
    }
  }
  const controls = found.filter((el) => !found.some((o) => o !== el && o.contains(el)));
  const rowOf = (el) => {
    let row = el;
    for (let up = 0; up < 8 && row.parentElement && row.parentElement !== document.body; up++) {
      if (controls.filter((o) => row.parentElement.contains(o)).length > 1) break;
      row = row.parentElement;
    }
    return row;
  };
  let entries = controls.map((el) => ({ row: rowOf(el), control: el }));
  let strategy = 'controls';

  // Strategy 2: rows by structure.
  const withId = entries.filter((e) => idOf(e.row, e.control));
  if (!withId.length && dateRe) {
    const lenRe = /^\d{1,2}:\d{2}$/;
    const count = (box, els) => els.filter((o) => box.contains(o)).length;
    let dateEls = [];
    let lens = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const el = n.parentElement;
      const own = (n.nodeValue || '').trim().replace(/\s+/g, ' ');
      if (!el || !own || own.length > 40) continue;
      if (lenRe.test(own) && !lens.includes(el) && visible(el)) lens.push(el);
      // The date may be split over a few text nodes ("30 oct," + "08:10"): also try a small element's (or its parent's) whole text.
      for (const box of [el, el.parentElement]) {
        if (!box || box === document.body || dateEls.includes(box)) continue;
        const t = box === el ? own : textOf(box);
        if (t.length > 40) break;
        if ((dateRe.test(own) && box === el) || (box.childElementCount <= 4 && dateRe.test(textOf(box)))) {
          if (visible(box)) dateEls.push(box);
          break;
        }
      }
    }
    dateEls = dateEls.filter((el) => !dateEls.some((o) => o !== el && el.contains(o)));
    lens = lens.filter((el) => !dateEls.some((d) => d.contains(el))); // "08:10" in a date line is not a length

    const table = [...document.querySelectorAll('tr, [role="row"]')].filter((r) => visible(r) && count(r, dateEls) > 0);
    const byTable = table.filter((r) => !table.some((o) => o !== r && r.contains(o)));

    const byStructure = [];
    for (const ov of lens) {
      let row = ov;
      for (let up = 0; up < 15 && row.parentElement && row.parentElement !== document.body; up++) {
        if (count(row.parentElement, lens) > 1) break;
        row = row.parentElement;
      }
      if (count(row, dateEls) === 1 && !byStructure.includes(row)) byStructure.push(row);
    }

    const byDates = [];
    for (const d of dateEls) {
      let row = d;
      for (let up = 0; up < 15 && row.parentElement && row.parentElement !== document.body; up++) {
        const p = row.parentElement;
        if (dateEls.some((o) => o !== d && p.contains(o))) break;
        row = p;
      }
      if (!byDates.includes(row)) byDates.push(row);
    }

    const [name, rows] = byTable.length ? ['table', byTable] : byStructure.length ? ['structure', byStructure] : ['dates', byDates];
    if (rows.length > entries.length) {
      const denied = (el) => denyRe.test(`${textOf(el)} ${labelOf(el)}`);
      // A clickable control first; a labelled element that isn't clickable itself only as a last resort.
      const controlIn = (row) => {
        let loose = null;
        // The row's thumbnail: its first image that isn't the icon of an icon button.
        const thumb =
          [...row.querySelectorAll('img')].find((i) => {
            const b = i.closest(clickSel);
            return !(b && row.contains(b) && isIconBtn(b));
          }) ?? null;
        for (const el of row.querySelectorAll('*')) {
          const href = el.getAttribute('href');
          const isCtl = el.matches(clickSel);
          if (!((isCtl && textRe && textRe.test(textOf(el))) || (attrRe && attrRe.test(labelOf(el))) || (href && idRe.test(pathOf(href))))) continue;
          const ctl = el.closest(clickSel);
          const pick = ctl && row.contains(ctl) ? ctl : el;
          if (denied(pick) || denyRe.test(labelOf(el))) continue;
          if (notAControl(el, thumb) || notAControl(pick, thumb)) continue;
          if (pick !== el || isCtl) return pick;
          if (!loose) loose = el;
        }
        return loose;
      };
      entries = rows.map((row) => ({ row, control: controlIn(row) }));
      strategy = name;
    }
  }

  // Strategy 3, only when 1 and 2 found no row at all: rows around the links that name a clip
  // (/video/{id} on the TikTok list). They are never clicked (control null, so statsHref stays
  // null unless the row also holds a stats link): such a clip is opened by address.
  if (!entries.length) {
    const links = [];
    for (const a of document.querySelectorAll('a[href]')) {
      const m = rowIdRe.exec(pathOf(a.getAttribute('href') || '')) || idRe.exec(pathOf(a.getAttribute('href') || ''));
      if (m && visible(a)) links.push({ a, id: m[1] });
    }
    const rowsById = new Map();
    for (const { a, id } of links) {
      if (rowsById.has(id)) continue; // thumbnail and caption may both link to the clip
      let row = a;
      for (let up = 0; up < 8 && row.parentElement && row.parentElement !== document.body; up++) {
        if (links.some((o) => o.id !== id && row.parentElement.contains(o.a))) break;
        row = row.parentElement;
      }
      rowsById.set(id, row);
    }
    entries = [...rowsById.values()].map((row) => ({ row, control: null }));
    if (entries.length) strategy = 'links';
  }

  if (action.type === 'scroll') {
    const scrollBoxOf = (el) => {
      for (let b = el; b && b !== document.body && b !== document.documentElement; b = b.parentElement) {
        if (b.scrollHeight > b.clientHeight + 10 && /(auto|scroll)/.test(getComputedStyle(b).overflowY)) return b;
      }
      return null;
    };
    const largestBox = () => {
      let best = null;
      let area = 0;
      for (const el of document.querySelectorAll('body *')) {
        if (el.scrollHeight <= el.clientHeight + 10 || !/(auto|scroll)/.test(getComputedStyle(el).overflowY)) continue;
        if (el.clientWidth * el.clientHeight > area) {
          area = el.clientWidth * el.clientHeight;
          best = el;
        }
      }
      return best;
    };
    const last = entries.length ? entries[entries.length - 1].row : null;
    // The last drawn row still below the fold: bring it up (no row is skipped in virtualised lists).
    if (last && last.getBoundingClientRect().bottom > window.innerHeight + 4) {
      last.scrollIntoView({ block: 'end', behavior: 'smooth' });
      return { scrolled: 'row' };
    }
    const box = (last && scrollBoxOf(last)) || largestBox();
    if (box) box.scrollBy({ top: box.clientHeight * 0.8, behavior: 'smooth' });
    else window.scrollBy({ top: window.innerHeight * 0.8, behavior: 'smooth' });
    return { scrolled: box ? 'box' : 'window' };
  }

  const columns = action.type === 'list' ? columnsOf(entries.map((e) => e.row)) : {};
  const rows = entries.map((e) => ({ ...rowInfo(e.row, e.control), columns, control: e.control, rowEl: e.row }));
  if (action.type === 'click') {
    const ids = rows.map((r) => r.id).filter(Boolean).join(',');
    const nControls = rows.filter((r) => r.control).length;
    const sameLines = (r) => Array.isArray(action.lines) && JSON.stringify(r.lines) === JSON.stringify(action.lines);
    const hit = (action.id && rows.find((r) => r.id === action.id)) || rows.find(sameLines);
    if (!hit) return { clicked: false, rowFound: false, controls: nControls, ids };
    if (action.position) {
      // The 2nd-button fallback: only the very cell the service worker judged (still 4 buttons at
      // the right end, saying the same things), and only its 2nd button, DENY-checked again.
      const cell = actionsOf(hit.rowEl);
      const sig = (b) => JSON.stringify(['text', 'aria-label', 'title', 'data-e2e', 'icon', 'href'].map((k) => (b && b[k]) || ''));
      const now = cell ? cell.els.map(describeBtn) : [];
      const was = Array.isArray(action.position.buttons) ? action.position.buttons : [];
      if (!cell || !cell.rightEnd || now.length !== 4 || was.length !== 4 || now.some((b, i) => sig(b) !== sig(was[i]))) return { clicked: false, rowFound: true, changed: true };
      const btn = cell.els[1];
      if (action.position.index !== 1 || denyRe.test(`${textOf(btn)} ${labelOf(btn)} ${now[1].icon || ''} ${now[1].href || ''}`)) return { clicked: false, refused: true };
      const why = deniedEl(btn, hit.rowEl);
      if (why) return { clicked: false, refused: true, why };
      btn.scrollIntoView({ block: 'center' });
      btn.click();
      return { clicked: true };
    }
    if (action.icon) {
      // The ChartRise control: the very element the service worker judged (same signature), checked again.
      const s = hit.statsIcon;
      if (!s || s.sig !== action.sig) return { clicked: false, rowFound: true, changed: true };
      const why = deniedEl(s.el, hit.rowEl);
      if (why) return { clicked: false, refused: true, why };
      s.el.scrollIntoView({ block: 'center' });
      s.el.click();
      return { clicked: true };
    }
    if (!hit.control && action.probe && stats.probe && textRe) {
      const found = await probeRow(hit.rowEl);
      if (!found.el) return { clicked: false, rowFound: true, probe: found.why };
      const why = deniedEl(found.el, hit.rowEl);
      if (why) return { clicked: false, refused: true, why };
      found.el.scrollIntoView({ block: 'center' });
      found.el.click();
      return { clicked: true, probed: found.said };
    }
    const el = hit.control;
    if (!el) return { clicked: false, rowFound: true, controls: nControls, ids };
    const why = deniedEl(el, hit.rowEl);
    if (why) return { clicked: false, refused: true, why };
    el.scrollIntoView({ block: 'center' });
    if (typeof el.click === 'function') el.click();
    else el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    return { clicked: true };
  }
  if (action.type === 'show') {
    // Read-only: outline the control a run would use in each visible row (green: link or label,
    // orange: 2nd-button fallback), write the reason above it, undo it all after 10 s. No click.
    const clear = () => {
      for (const n of document.querySelectorAll('[data-clipper-show]')) n.remove();
      for (const el of document.querySelectorAll('[data-clipper-outline]')) {
        const [outline, offset] = JSON.parse(el.getAttribute('data-clipper-outline'));
        el.style.outline = outline;
        el.style.outlineOffset = offset;
        el.removeAttribute('data-clipper-outline');
      }
    };
    clear();
    const token = Math.random();
    window.__clipper_show__ = token;
    setTimeout(() => window.__clipper_show__ === token && clear(), 10_000);
    const colors = { link: '#1a9e3a', icon: '#1a9e3a', label: '#1a9e3a', position: '#f08a00', none: '#d22222' };
    const counts = { rows: 0, link: 0, icon: 0, label: 0, position: 0, none: 0 };
    const marks = Array.isArray(action.marks) ? action.marks : [];
    const statsLink = (row) => [...row.querySelectorAll('a[href]')].find((a) => idRe.test(pathOf(a.getAttribute('href') || '')));
    rows.forEach((r, i) => {
      const m = marks[i];
      const box = r.rowEl.getBoundingClientRect();
      if (!m || !Object.hasOwn(colors, m.how) || JSON.stringify(m.lines) !== JSON.stringify(r.lines)) return;
      if (box.bottom <= 0 || box.top >= window.innerHeight || !box.width) return; // visible rows only
      counts.rows++;
      counts[m.how]++;
      let el = null;
      if (m.how === 'link') {
        const own = r.control && (r.control.tagName === 'A' ? r.control : r.control.closest('a[href]'));
        el = own && idRe.test(pathOf(own.getAttribute('href') || '')) ? own : statsLink(r.rowEl);
      } else if (m.how === 'icon') el = r.statsIcon ? r.statsIcon.el : null;
      else if (m.how === 'label') el = r.control;
      else if (m.how === 'position') el = (actionsOf(r.rowEl) || { els: [] }).els[1] || null;
      if (el) {
        el.setAttribute('data-clipper-outline', JSON.stringify([el.style.outline, el.style.outlineOffset]));
        el.style.outline = `3px solid ${colors[m.how]}`;
        el.style.outlineOffset = '2px';
      }
      const at = (el || r.rowEl).getBoundingClientRect();
      const tag = document.createElement('div');
      tag.setAttribute('data-clipper-show', '');
      tag.textContent = String(m.reason || m.how).slice(0, 140);
      Object.assign(tag.style, {
        position: 'fixed',
        top: `${Math.max(0, at.top - 20)}px`,
        left: `${Math.max(0, Math.min(at.left, window.innerWidth - 360))}px`,
        maxWidth: '360px',
        zIndex: '2147483647',
        pointerEvents: 'none',
        background: colors[m.how],
        color: '#fff',
        font: '11px/16px system-ui, sans-serif',
        padding: '1px 5px',
        borderRadius: '3px',
        whiteSpace: 'nowrap',
        overflow: 'hidden',
        textOverflow: 'ellipsis',
      });
      document.documentElement.append(tag);
    });
    return { shown: counts };
  }
  // Elements don't leave the page: statsIcon goes out as {desc, sig} only.
  return { strategy, rows: rows.map(({ control, rowEl, statsIcon, ...r }) => ({ ...r, statsIcon: statsIcon ? { desc: statsIcon.desc, sig: statsIcon.sig } : null })) };
}

/** Visible menus and dialogs in this frame (a click that opens one in the list stops the run). */
function pageMenus() {
  return [...document.querySelectorAll('[role="dialog"], [role="menu"]')].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }).length;
}

/**
 * One frame of the debug sample. Rows by structure (pageList's strategy 2: the largest ancestor
 * of a date-shaped text holding only that date) and by table semantics (tr / [role=row]); the
 * first 3 rows (structure first) as outerHTML cut to 20 KB, with the query string removed from
 * every URL-shaped attribute and style url(), plus each row's buttons and links by aria-label /
 * title / data-e2e (no class names). Also the iframes, inline JSON script tags (id and size, not
 * their content) and element counts.
 */
function pageSample(dateSrc) {
  const ROW_MAX = 20_000;
  const noQuery = (u) => String(u ?? '').split(/[?#]/)[0];
  const cut = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const count = (sel) => document.querySelectorAll(sel).length;
  const dateRe = new RegExp(dateSrc, 'i');
  const textOf = (el) => (el.textContent || '').trim().replace(/\s+/g, ' ');

  let dateEls = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const el = n.parentElement;
    const own = (n.nodeValue || '').trim().replace(/\s+/g, ' ');
    if (!el || !own || own.length > 40 || dateEls.includes(el)) continue;
    const r = el.getBoundingClientRect();
    if ((dateRe.test(own) || (el.childElementCount <= 4 && dateRe.test(textOf(el)))) && r.width > 0 && r.height > 0) dateEls.push(el);
  }
  dateEls = dateEls.filter((el) => !dateEls.some((o) => o !== el && el.contains(o)));
  const byDates = [];
  for (const d of dateEls) {
    let row = d;
    for (let up = 0; up < 15 && row.parentElement && row.parentElement !== document.body; up++) {
      if (dateEls.some((o) => o !== d && row.parentElement.contains(o))) break;
      row = row.parentElement;
    }
    if (!byDates.includes(row)) byDates.push(row);
  }
  const byTable = [...document.querySelectorAll('tr, [role="row"]')];

  const urlLike = /^(?:https?:)?\/\/|^\//i;
  const clean = (row) => {
    const copy = row.cloneNode(true);
    for (const el of [copy, ...copy.querySelectorAll('*')]) {
      if (el !== copy && /^(script|style|noscript|template)$/i.test(el.tagName)) {
        el.remove();
        continue;
      }
      for (const name of el.getAttributeNames()) {
        const v = el.getAttribute(name) || '';
        if (name === 'srcset') el.setAttribute(name, v.split(',').map((s) => s.trim().split(/\s+/).map((part, i) => (i === 0 ? noQuery(part) : part)).join(' ')).join(', '));
        else if (name === 'style' && v.includes('url(')) el.setAttribute(name, v.replace(/url\((['"]?)([^'")]*)\1\)/g, (_, q, u) => `url(${q}${noQuery(u)}${q})`));
        else if (urlLike.test(v.trim())) el.setAttribute(name, noQuery(v.trim()));
      }
    }
    return copy.outerHTML.slice(0, ROW_MAX);
  };
  const controlsOf = (row) =>
    [...row.querySelectorAll('button, [role="button"], a[href]')].slice(0, 30).map((el) => {
      const o = { tag: el.tagName.toLowerCase(), text: cut(el.textContent, 40) };
      for (const a of ['aria-label', 'title', 'data-e2e']) {
        const v = el.getAttribute(a);
        if (v) o[a] = cut(v, 80);
      }
      if (el.getAttribute('href')) o.href = noQuery(el.getAttribute('href'));
      return o;
    });

  return {
    url: noQuery(location.href),
    top: window === window.top,
    rows_by_dates: byDates.length,
    rows_by_table: byTable.length,
    sample_from: byDates.length ? 'dates' : byTable.length ? 'table' : null,
    rows: (byDates.length ? byDates : byTable).slice(0, 3).map((r) => ({ html: clean(r), controls: controlsOf(r) })),
    iframes: [...document.querySelectorAll('iframe')].slice(0, 20).map((f) => {
      const r = f.getBoundingClientRect();
      return { src: noQuery(f.getAttribute('src') || ''), width: Math.round(r.width), height: Math.round(r.height) };
    }),
    json_scripts: [...document.querySelectorAll('script')]
      .filter((s) => /json/i.test(s.type || ''))
      .slice(0, 30)
      .map((s) => ({ id: s.id || null, type: s.type, size: (s.textContent || '').length })),
    counts: { a: count('a'), button: count('button'), role_button: count('[role="button"]'), tr: count('tr'), role_row: count('[role="row"]') },
  };
}

/** The text of the page's inline data script (isolated world can read the DOM), or null. Never leaves the extension as is. */
function pageContextText(id) {
  const el = document.getElementById(id);
  return el && el.tagName === 'SCRIPT' ? el.textContent || '' : null;
}

/** hook.js's list of the JSON responses this page loaded (runs in the page world), or null without hook.js. */
function pageSeen() {
  const seen = window.__clipper_seen__;
  return Array.isArray(seen) ? seen.slice() : null;
}

/** Scroll the first element whose own text contains one of the labels to the top of the view. */
function pageScrollTo(labels, toTopFirst) {
  const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  if (toTopFirst) {
    window.scrollTo(0, 0);
    for (const el of document.querySelectorAll('*')) if (el.scrollTop > 0) el.scrollTop = 0;
  }
  const wanted = labels.map(fold);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const t = fold(n.nodeValue || '');
    if (!t || !wanted.some((w) => t === w || t.startsWith(w))) continue;
    const el = n.parentElement;
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) continue;
    if (!toTopFirst) el.scrollIntoView({ block: 'start' });
    return true;
  }
  return toTopFirst;
}

/** Hover the retention graph at second t (synthetic mouse moves only) and return the tooltip text. */
async function pageHover(headings, t, length) {
  const fold = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
  const wanted = headings.map(fold);
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  let heading = null;
  for (let n = walker.nextNode(); n && !heading; n = walker.nextNode()) {
    const s = fold(n.nodeValue || '');
    if (s && wanted.some((w) => s === w || s.startsWith(w)) && n.parentElement.getBoundingClientRect().width) heading = n.parentElement;
  }
  if (!heading) return null;
  let chart = null;
  for (let box = heading, up = 0; box && up < 8 && !chart; box = box.parentElement, up++) {
    let best = 0;
    for (const c of box.querySelectorAll('svg, canvas')) {
      const r = c.getBoundingClientRect();
      if (r.width > 150 && r.height > 60 && r.width * r.height > best) {
        best = r.width * r.height;
        chart = c;
      }
    }
  }
  if (!chart) return null;
  const r = chart.getBoundingClientRect();
  const x = r.left + (r.width * t) / length;
  const y = r.top + r.height / 2;
  const target = document.elementFromPoint(x, y) || chart;
  const opts = { bubbles: true, cancelable: true, clientX: x, clientY: y, view: window };
  for (const type of ['pointerover', 'pointerenter', 'mouseover', 'mouseenter', 'pointermove', 'mousemove']) {
    target.dispatchEvent(type.startsWith('pointer') ? new PointerEvent(type, opts) : new MouseEvent(type, opts));
  }
  await new Promise((res) => setTimeout(res, 600));
  const tips = [...document.querySelectorAll('[role="tooltip"], [class*="tooltip" i], [id*="tooltip" i]')]
    .filter((el) => el.getBoundingClientRect().width > 0)
    .map((el) => el.innerText || '')
    .filter(Boolean);
  return tips.length ? tips.join('\n') : null;
}

function pageUnhover() {
  const opts = { bubbles: true, clientX: 0, clientY: 0, view: window };
  document.body.dispatchEvent(new MouseEvent('mousemove', opts));
  document.body.dispatchEvent(new MouseEvent('mouseout', opts));
}

/**
 * Click one Studio analytics tab, only if it matches the allowlist and doesn't look like an action:
 * DENY text or labels, a DENY_TT data-tt or aria-haspopup on it or its 4 nearest ancestors, or a
 * DENY_ICONS icon inside (guard, as pageList's deniedEl).
 */
function pageClickTab(selectors, text, deny, guard) {
  const re = new RegExp(text, 'i');
  const denyRe = new RegExp(deny, 'i');
  const ttRe = guard && guard.denyTt ? new RegExp(guard.denyTt) : null;
  const iconRe = guard && guard.denyIcons ? new RegExp(guard.denyIcons, 'i') : null;
  const deniedEl = (el) => {
    for (let n = el, up = 0; n && n.getAttribute && up <= 4; n = n.parentElement, up++) {
      const tt = n.getAttribute('data-tt') || '';
      const hp = n.getAttribute('aria-haspopup');
      if ((ttRe && tt && ttRe.test(tt)) || (hp && hp !== 'false')) return true;
    }
    const names = [el, ...el.querySelectorAll('[data-icon], [data-testid]')].map((n) => n.getAttribute('data-icon') || n.getAttribute('data-testid') || '');
    if (iconRe && names.some((x) => x && iconRe.test(x.trim()))) return true;
    return denyRe.test(['aria-label', 'title', 'data-e2e', 'data-tt'].map((a) => el.getAttribute(a) || '').join(' '));
  };
  for (const sel of selectors) {
    for (const el of document.querySelectorAll(sel)) {
      const t = (el.textContent || '').trim().replace(/\s+/g, ' ');
      if (!re.test(t) || denyRe.test(t) || !el.getBoundingClientRect().width) continue;
      if (deniedEl(el)) continue;
      el.click();
      return t;
    }
  }
  return null;
}
