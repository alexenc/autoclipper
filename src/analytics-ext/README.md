# Clipper analytics extension (read-only)

A small unpacked Chrome extension (Manifest V3) that reads each clip's stats in **TikTok Studio** and
**YouTube Studio** inside your everyday Chrome, using the logins you already have, and sends the files
to the office (`office/data/analytics/{date}/{platform}_{video_id}/`). Specs: note_87d28b6e,
note_1874f08d, note_e30cfca9, note_2ac6b21d.

It never posts, edits, deletes, replies or changes settings. The only things it clicks are the
'Ver estadísticas' control and the Studio analytics tabs (Reach/Alcance, Engagement/Interacción),
checked against an allowlist, plus, only if you tick **Allow 2nd-button fallback**, the 2nd icon of a
row (see below). Anything is refused (never clicked, never hovered) when (all in `normalize.js`):

- its text or label says edit, comments, '…' / more options / menu, publish, delete, reply, settings,
  share... (`DENY`);
- it holds a denied icon: Pen, Comments, Earth/Globe/Lock/Friends (privacy), Trash/Delete, Share, More/Ellipsis (`DENY_ICONS`);
- it or one of its parents in the row is the privacy cell, the '…' menu (`ActionCell_Clickable`), a select or
  a popover (`DENY_TT`, by `data-tt`), or opens a menu (`aria-haspopup`).

A click only counts if it lands on the clip's stats page; see "Confirm, skip or stop" below.
It stores no passwords or cookies.

**After every update of these files, reload the extension** in `chrome://extensions` (the round arrow on
its card) **and reload the Studio tab**. The popup title shows the loaded version (`v0.2.0`), and so does
the debug sample (`extension_version`): if it shows an older number, Chrome is still running the old copy.

## Install (once)

1. Open `chrome://extensions`.
2. Turn on **Developer mode** (top right).
3. Click **Load unpacked** and pick the folder `src/analytics-ext` in the clipper repo.
4. Run `npm run clipper -- analytics-password` in the clipper folder, open the extension's **Options**
   and paste what it prints. The token is kept in `.secrets/analytics-upload-token.txt` (created on first
   use, by that command or by the review server when it starts).

Chrome will show a warning about developer-mode extensions when it starts. That's normal for unpacked
extensions. If you move the folder, load it again.

## Run

1. Start the review server (`npm run clipper -- serve`, port 8765) so the files go straight to the office.
2. Open **TikTok Studio** (or YouTube Studio) in a tab, click the extension icon, and press **Run on TikTok Studio**.
   The run uses *that* tab: Chrome only lets an extension screenshot a tab you opened it on. Keep the tab
   in front until it finishes. Then do the same for the other platform: YouTube runs from a YouTube Studio
   tab, TikTok from a TikTok Studio tab (the popup's **Open YouTube Studio next** opens it in a new tab).
   **First run: set Max clips to 2**, check the files in `office/data/analytics/{date}/` and send the
   Analyst the folder path. Later runs: the default is 15 (at most 20).
3. It reads the content list (newest first, up to *Max clips* clips that are at least 2 days old). Then it opens each
   clip's stats page, one every 4-8 s. **Stop** halts it at once. It also stops by itself on a login
   page or captcha. If that happens, solve it in the tab yourself and press Run again.

For each clip the popup says **sent to office**, **saved to Downloads**, **mixed** or **skipped: not the
stats page**. If anything went to Downloads (`Downloads/clipper-analytics/{date}/`), copy that folder into
`office/data/analytics/`.

## How each clip's stats page is opened

- **TikTok**: the row's real stats button, never the thumbnail or the title (those open the public video
  page `/@user/video/{id}`). In order:
  1. a real `/tiktokstudio/analytics/{id}` link;
  2. the **chart icon** (`span[data-icon=ChartRise]`, inside a `div` with a pointer cursor, as in the debug
     sample of 2026-10-30): the run looks for that icon in the row, takes the nearest clickable box around it
     (at most 4 levels up, holding that one icon only) and clicks it only if `controlVerdict` allows it
     (exactly one icon, ChartRise, nothing denied). Just before the click the page finds the same box again
     (same signature) and checks the denylist once more. The note says `stats button found by its icon ChartRise`;
  3. the button labelled 'Ver estadísticas' (text, aria-label or title);
  4. a hover probe: the run hovers the icon buttons of that one row (never a denied one, so not the '…'
     menu, edit, comments or privacy), reads each tooltip and clicks only the single button whose tooltip is
     exactly 'Ver estadísticas'. Nothing is clicked while probing;
  5. the stats address (and, only if you allow it, the 2nd-button fallback).
- **YouTube**: always by address, `studio.youtube.com/video/{ID}/analytics/tab-overview/period-default`. Nothing
  in the YouTube list is clicked.
- **Confirm, skip or stop**: whatever the route, the run captures only once the tab is on that clip's own stats
  page (`isStatsUrl`: https, the Studio host, `/tiktokstudio/analytics/{id}` or `/video/{ID}/analytics`, same id)
  and the page shows a stats label or has loaded analytics data (up to 12 s). The note then says
  `stats page: /tiktokstudio/analytics/…`. Where a click landed is judged by `landingVerdict` (an allowlist):
  - the clip's stats page: go on;
  - the clip's public video page (`www.tiktok.com/@user/video/{same id}`, harmless): noted, and the run tries
    the stats address once (note `stats button led elsewhere; opened by address`);
  - **any other page** (edit, comments, privacy, another clip, another site): the **run stops** with
    `the click on … opened {host/path}, which is not a stats page; stopped to be safe`;
  - a menu or dialog (`[role=menu]` / `[role=dialog]`) appearing in the list after the click: the **run stops**
    with no further clicks.

  A route that isn't a click (the address) and doesn't reach the stats page only skips the clip: nothing shot or
  sent, the note says `landed on … (not the stats page): skipped`, and the run goes on. A login page or captcha
  still stops the run.

**One-clip test** (after reloading the extension in `chrome://extensions` and the Studio tab; check the popup says
`v0.2.0`): on the TikTok content list press **Show the stats button**: the green outline must sit on the chart
icon of each row (`by icon ChartRise`). Then set **Max clips** to 1 and run once on TikTok and once on YouTube.
Check that the clip's note says `stats page: /tiktokstudio/analytics/…` and that `_overview.png` shows the
clip's stats (not the Publicaciones list or the public video) before a full run.

While it reads the list, the popup shows one line such as
`List: 29 seen · 29 read · 17 under 2 days old (normal for clips from the last 2 days) · 12 to capture`.
Clips under 2 days old are skipped on purpose; if all of them are, the popup says on which date the
oldest one becomes eligible.

**Test: ignore the 2-day rule** (popup checkbox, off by default, remembered) captures clips of any age, for
testing with recent clips. The popup lines then say `age rule off (test)`. `age_days` is still written to
every `metrics.json`, so the Analyst can tell those snapshots apart. Untick it for real runs.

## Show the stats button (check before a real run)

On the TikTok Studio content list, with no run going, press **Show the stats button**. It clicks nothing:
for 10 s it draws a 3px outline around the control a run would use in each visible row and writes the
reason above it. **Green** = found by its stats link, its chart icon or its label (aria-label/title/text),
**orange** = it would come from position (the 2nd-button fallback below), red text without an outline = none,
with the reason. The popup sums it up: `Rows 8 · by link 0 · by icon 8 · by label 0 · by position 0 · none 0`.
Check that the outline sits on the chart icon before any real run. If it doesn't, press **Save debug
sample** and send the file: it lists each row's actions cell (buttons 0-3 with tag, aria-label, title,
data-e2e, data-tt, link path and the icon name: `data-icon`, else the svg's title/aria-label), the chart-icon
control it found (`stats_icon`, with the verdict) and how the run would pick.

**Allow 2nd-button fallback** (popup checkbox, off by default, remembered). Used only after the stats link,
the labelled button and the stats address have all failed for a clip. It finds the 4 same-size icon buttons
side by side at the right end of the clip's row and clicks the 2nd, only if no button's label contradicts
the order edit · stats · comments · … and the 2nd isn't denied itself (`positionVerdict` in `normalize.js`;
the page checks the same cell and `DENY` again just before the click). If any check fails the clip is
skipped with the note `2nd-button fallback not used: <why>` and nothing is clicked. After the click the tab
must be on that clip's confirmed stats page, else the clip is skipped (see confirm or skip above). A clip
opened this way gets the note `stats opened by position (2nd button): <address>`.

## If the list reads 0 clips

The run stops with a line such as `Stopped: 10 rows seen on the TikTok Studio list, 0 matched (no video id
found)` (or `0 rows seen ... (the page layout may have changed)`). Leave the tab on that list, open the popup
and press **Save debug sample** (shown on a Studio tab when no run is going). It saves
`Downloads/clipper-analytics/debug/{date}_{platform}_{HHMMSS}.json` and the popup names it: send that file
to the developer. It holds the rows the reader found (by structure and by `tr`/`[role=row]`), the HTML of the
first 3 rows (20 KB each, captions included, query strings removed from links and images), their buttons'
aria-label/title/data-e2e, the iframes, inline JSON script tags (id and size only), a `page_data_scan` of
TikTok's inline page data (`script#__Creator_Center_Context__`: up to 20 analytics paths found in it, query
removed, and the key names whose values are links, e.g. `routes.stats`; no other values), and the last 200 JSON
responses the page loaded (method, address with parameter names only, status, size, top-level keys; for a
TikTok `item_list`, `item_keys` = the key names of its first item, 4 levels deep). No
cookies, storage, tokens or query values. The response list needs the tab to have loaded with the extension
on: if the file says hook.js is missing, reload the tab and press it again. Before re-running after a fix,
reload the extension in `chrome://extensions` and reload the Studio tab.

If the popup says **No upload token set**: run `npm run clipper -- analytics-password` in the clipper
folder, open the extension's **Options**, paste what it prints and press Save. Files go to Downloads until then.

## Files per clip

- `{platform}_{video_id}_overview.png`, `_retention.png` (taken while hovering the graph at 3 s), `_traffic.png`
- `raw_1.json`, `raw_2.json`... every analytics response the page loaded, unchanged (except a leading
  `)]}'` anti-script guard, which is removed so the file is valid JSON)
- `metrics.json`: the fields of note_87d28b6e plus `pair_hint` (`post_date`, `post_time`, `length_s`, `caption`)
  and `list_row`: what the content list row showed, as a second source to compare with the stats page:
  `{caption_shown, date_shown, length_shown, views, likes, comments}` (e.g. `'30 oct, 08:10'`, `'01:17'`,
  1297, 20, 0). A value that couldn't be read is `null`. The row's counts come from the cells sitting
  under the headers `Visualizaciones`/`Views`, `Me gusta`/`Likes`, `Comentarios`/`Comments` (found by
  their text and position, never by class name or by the order of the numbers): a header that isn't
  found leaves its count `null`. If YouTube's likes column is headed `Me gusta (frente a No me gusta)`
  and shows a % (unverified), it doesn't match, so `list_row.likes` stays `null` there. `list_row` is `null` when the clip came only from the page data.

## Not verified yet (check on the first run, with ONE clip per platform)

- The endpoints, JSON keys, selectors and labels come from general knowledge. `normalize.js` has an
  **empty JSON-key mapping** on purpose, so for now the numbers come from the page text. After the first
  run, a small follow-up fills `JSON_KEYS` from the real `raw_*.json`.
- The TikTok list data is recognised by its content (JSON from www.tiktok.com with `create_time`/`createTime`
  and an item id), not by its address. Its shape is guessed: ids as 15-21 digit strings, the caption in
  `desc`/`title`/`caption`, and the length in `duration` (read as ms when it is 1000 or more, else seconds)
  or in `duration_ms`. Check `length_s` against the thumbnail on the first run.
- TikTok rows have icon buttons only. A row without an id is tied to its data clip by the start of its
  caption plus its post date and time (`matchRow`). Its stats button is found by its ChartRise icon (seen in
  the debug sample of 2026-10-30; TikTok may rename it), else by aria-label / title /
  data-e2e (`estadístic|analytic|stats|insight`), else by its hover tooltip (`[role=tooltip]` saying 'Ver
  estadísticas', unverified), never by position (unless you tick the 2nd-button fallback), never inside a
  link that isn't a stats link or holding the thumbnail, and is refused if it looks like an action.
- If the stats button opens a new tab, its address is opened in the run tab (if it is that clip's stats page)
  and the extra tab is closed. The real TikTok stats address is unverified: the `stats page: …` note of the
  one-clip test shows it.
- The list may be drawn in an iframe: hook.js and relay.js run in every Studio frame, and the reader uses
  the frame that has rows.
- Relative dates ('hace 2 h', 'ayer', '2h ago') are read, counted from the time of the run.
- Screenshots need the `activeTab` grant: if `_*.png` files are missing, the popup note says why.
- The upload relies on Chrome sending `Origin: chrome-extension://...` and skipping CORS for
  `http://127.0.0.1:8765` (host permission). If the popup says the office refused the upload, the reason is shown.

## Code

- `normalize.js`: pure parsing (no `chrome.*`), reusable from Playwright later; tested in `tests/analytics_ext.test.ts`.
- `hook.js` (page world) copies analytics and content-list responses (URL without query string);
  `relay.js` forwards them only while a run is going.
- The list is read from the page's own data first (`listingsFromJson`: ids, exact post dates, lengths),
  merged with the rows drawn on the page (found by their stats controls, else by structure: `tr`/`[role=row]`,
  or the box around each thumbnail length overlay that holds one date line; never by class names). A clip's
  stats page is opened as described in "How each clip's stats page is opened" (`confirmStatsPage` in
  `background.js`; a TikTok clip opened by address as a last resort gets the note 'stats opened by address (no
  labelled button)', or 'stats page not found by address' and is skipped). When no row is
  found any other way, rows are read around the links that name a clip (`/video/{id}`), never clicked.
  The TikTok address pattern (`/tiktokstudio/analytics/{id}`), the list endpoints and data shapes are
  unverified, like the rest.
- `background.js`: the run. `popup.*`: Run/Stop and progress. `options.*`: the upload token.
