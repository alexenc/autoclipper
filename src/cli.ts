import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import chalk from 'chalk';
import { Command } from 'commander';
import { detectCapabilities, requireTool, type Capabilities } from './capabilities.js';
import { scanVideos, type VideoEntry } from './catalog.js';
import { ConfigError, resolveConfig } from './config.js';
import { RunLogger } from './log.js';
import { PROFILES_DIR, ROOT, VIDEOS_DIR, WORK_DIR, videoWorkDir } from './paths.js';
import { buildContext, runPipeline } from './pipeline.js';
import { writePreview } from './preview.js';
import { gtTemplate, reportMarkdown, runBenchmark, writeBenchOutputs } from './benchmark.js';
import { exportApproved } from './export.js';
import { loadEnv } from './env.js';
import { analyzeStock, DEFAULT_TOPIC_QUERIES, fetchPexels, fetchPixabay, importStock, loadStock, removeStock, STOCK_DIR, tagPixabay } from './stock.js';
import { loadProjects } from './projects.js';
import { serveStatic } from './static-server.js';
import { promptSelection, resolveSelection, SelectionError } from './select.js';
import { STAGES, type Stage } from './status.js';
import { makeSyntheticVideo } from './synth.js';
import { ToolError } from './tools.js';
import { printCapabilities, printCatalog, printStageSummary, printWarnings } from './ui.js';

function parseStages(list: string | undefined, flag: string): Stage[] {
  if (!list) return [];
  const names = list.split(',').map((s) => s.trim()).filter(Boolean);
  const bad = names.filter((n) => !(STAGES as readonly string[]).includes(n));
  if (bad.length) throw new ConfigError(`Unknown stage(s) in ${flag}: ${bad.join(', ')}. Valid: ${STAGES.join(', ')}`);
  return names as Stage[];
}

async function startup(quiet: boolean): Promise<Capabilities> {
  const caps = await detectCapabilities();
  if (!quiet) printCapabilities(caps);
  return caps;
}

async function loadCatalog(caps: Capabilities): Promise<VideoEntry[]> {
  const { entries, warnings } = await scanVideos({
    videosDir: VIDEOS_DIR,
    workDir: WORK_DIR,
    ffprobe: requireTool(caps, 'ffprobe'),
  });
  printWarnings(warnings);
  return entries;
}

function noVideosMessage(): string {
  return `No videos found in ${VIDEOS_DIR}. Copy .mp4/.mkv/.mov/.webm files there (or run \`clipper synth\`).`;
}

const program = new Command()
  .name('clipper')
  .description('Long video -> vertical 9:16 shorts')
  .option('-q, --quiet', 'skip the capability summary');

program
  .command('doctor')
  .description('check the install: detected tools, GPU, encoders and optional features, with a fix for each gap')
  .action(async () => {
    const caps = await startup(false);
    loadEnv(); // feature keys (stock, uploads, voice); only "set"/"not set" is printed
    const [{ checkHealth }, { printHealth }] = await Promise.all([import('./health.js'), import('./ui.js')]);
    const health = checkHealth(caps, process.env);
    printHealth(health);
    if (!health.ok) process.exitCode = 1;
  });

program
  .command('scan')
  .description(`list videos in ./videos with metadata and processing status`)
  .option('--json', 'print the catalog as JSON')
  .action(async (opts: { json?: boolean }) => {
    const caps = await startup(Boolean(opts.json) || program.opts().quiet);
    const entries = await loadCatalog(caps);
    if (opts.json) {
      console.log(JSON.stringify(entries, null, 2));
      return;
    }
    if (entries.length === 0) {
      console.log(chalk.yellow(noVideosMessage()));
      return;
    }
    printCatalog(entries);
  });

program
  .command('run')
  .description('run pipeline stages on the selected video(s)')
  .option('--video <sel>', 'filename, video_id or index from `scan`')
  .option('--all', 'process every video in ./videos')
  .option('--profile <name>', 'profile name from ./profiles (overrides the sidecar)')
  .option('--stages <list>', 'comma-separated stages to run', STAGES.join(','))
  .option('--force <list>', 'comma-separated stages whose cache to invalidate')
  .action(async (opts: { video?: string; all?: boolean; profile?: string; stages?: string; force?: string }) => {
    const stages = parseStages(opts.stages, '--stages');
    const force = parseStages(opts.force, '--force');
    const caps = await startup(program.opts().quiet);
    const ffmpeg = requireTool(caps, 'ffmpeg');
    const entries = await loadCatalog(caps);

    const sel = resolveSelection(entries, opts);
    if (sel.kind === 'empty') throw new SelectionError(noVideosMessage());
    let selected: VideoEntry[];
    if (sel.kind === 'prompt') {
      printCatalog(entries);
      selected = [await promptSelection(entries)];
    } else {
      selected = sel.entries;
    }

    for (const video of selected) {
      const cfg = resolveConfig({ profilesDir: PROFILES_DIR, profileFlag: opts.profile, sidecarPath: video.sidecarPath });
      const dir = videoWorkDir(WORK_DIR, video.videoId);
      const log = new RunLogger(path.join(dir, 'run.log'));
      fs.writeFileSync(
        path.join(dir, 'config.json'),
        JSON.stringify({ profileName: cfg.profileName, profileSource: cfg.profileSource, hash: cfg.hash, profile: cfg.profile }, null, 2),
      );
      log.info(`run video=${video.filename} id=${video.videoId} profile=${cfg.profileName}(${cfg.hash}) stages=${stages.join(',')} force=${force.join(',')}`);

      console.log(
        `${chalk.bold(video.filename)} ${chalk.dim(video.videoId)} → ${path.relative(process.cwd(), dir)}\n` +
          `  profile ${chalk.cyan(cfg.profileName)} (${cfg.profileSource}, hash ${cfg.hash})\n` +
          `  stages  ${stages.join(' → ')}`,
      );

      const started = Date.now();
      const records = await runPipeline(buildContext(video, cfg, dir, ffmpeg, log), { stages, force });
      const wallS = (Date.now() - started) / 1000;
      printStageSummary(records, stages, video.durationS, wallS);
      log.info(`run finished in ${wallS.toFixed(1)}s`);
    }
  });

program
  .command('bench')
  .description('benchmark detection vs videos/<name>.gt.csv (+ ablations over cached signals)')
  .option('--video <sel>', 'filename, video_id or index from `scan`')
  .option('--variants <list>', 'comma-separated: current, all, or detector subsets like audio+asr', 'current,audio,audio+asr,audio+asr+cuts,all')
  .option('--tolerance <s>', 'a clip hits a moment within this many seconds of its edges', '10')
  .action(async (opts: { video?: string; variants: string; tolerance: string }) => {
    const caps = await startup(true);
    const ffmpeg = requireTool(caps, 'ffmpeg');
    const entries = await loadCatalog(caps);
    const sel = resolveSelection(entries, opts);
    if (sel.kind === 'empty') throw new SelectionError(noVideosMessage());
    const video = sel.kind === 'prompt' ? await promptSelection(entries) : sel.entries[0]!;
    const dir = videoWorkDir(WORK_DIR, video.videoId);
    if (!fs.existsSync(path.join(dir, 'clips.json'))) throw new SelectionError(`${video.filename} has not been processed yet; run \`clipper run\` first.`);

    const cfg = resolveConfig({ profilesDir: PROFILES_DIR, sidecarPath: video.sidecarPath });
    const ctx = buildContext(video, cfg, dir, ffmpeg, new RunLogger(path.join(dir, 'run.log')));
    const report = await runBenchmark(ctx, {
      variants: opts.variants.split(',').map((v) => v.trim()).filter(Boolean),
      toleranceS: Number(opts.tolerance),
      caps,
    });
    const out = writeBenchOutputs(dir, report);
    console.log(reportMarkdown(report));
    const hist = out.history
      ? `; appended ${report.variants.length} rows to ${path.relative(process.cwd(), out.history)}`
      : '; history not updated (no ground-truth moments yet)';
    console.log(`${chalk.green('✓')} wrote ${path.relative(process.cwd(), out.md)}, ${path.relative(process.cwd(), out.json)}${hist}`);
  });

program
  .command('export')
  .description('sync approved (rendered, up-to-date) clips into exports/<Project>/approved for manual upload')
  .option('--video <sel>', 'filename, video_id or index from `scan`')
  .option('--status <s>', 'which clips: approved | pending | rejected', 'approved')
  .action(async (opts: { video?: string; status: string }) => {
    if (!['approved', 'pending', 'rejected'].includes(opts.status)) throw new SelectionError('--status must be approved, pending or rejected');
    const caps = await startup(true);
    const entries = await loadCatalog(caps);
    const sel = resolveSelection(entries, opts);
    if (sel.kind === 'empty') throw new SelectionError(noVideosMessage());
    const video = sel.kind === 'prompt' ? await promptSelection(entries) : sel.entries[0]!;
    const dir = videoWorkDir(WORK_DIR, video.videoId);
    const projectName = video.project ? loadProjects().find((p) => p.id === video.project)?.name ?? video.project : null;
    const res = exportApproved({
      video,
      workDir: dir,
      exportsRoot: path.join(ROOT, 'exports'),
      projectName,
      status: opts.status as 'approved' | 'pending' | 'rejected',
    });
    for (const s of res.skipped) console.log(chalk.yellow(`  skipped ${s.clipId}: ${s.reason}`));
    for (const f of res.removed) console.log(chalk.dim(`  removed ${f} (no longer ${opts.status})`));
    for (const r of res.rows) console.log(`  ${chalk.green('✓')} ${r.file} · ${r.durationS} s · ${r.sourceStart}–${r.sourceEnd}${res.copied.includes(r.file) ? '' : chalk.dim(' (already there)')}`);
    if (!res.rows.length) console.log(chalk.yellow(`No ${opts.status} clips for this video. Approve clips in the review UI (A) and run this again.`));
    console.log(`${chalk.green('✓')} ${res.dir} now has this video's ${res.rows.length} ${opts.status} clips (${res.copied.length} copied, ${res.removed.length} removed)`);
  });

program
  .command('stock')
  .description('stock B-roll library: import files dropped in stock/<topic>/, fetch from Pixabay/Pexels (API key in .env), or list')
  .argument('<action>', 'import | fetch | list | tag | analyze | remove')
  .option('--topics <list>', 'comma-separated topics', Object.keys(DEFAULT_TOPIC_QUERIES).join(','))
  .option('--per-topic <n>', 'new clips to add per topic', '3')
  .option('--source <s>', 'pixabay | pexels (default: whichever key is in .env, Pixabay first)')
  .option('--query <text>', 'fetch: search text to use instead of the topic default')
  .option('--ids <list>', 'remove: comma-separated stock ids (from `stock list`)')
  .option('--reason <text>', 'remove: why (kept in stock/blocked.json)', 'removed after review')
  .option('--force', 'analyze: re-measure clips that already have detail')
  .action(async (action: string, opts: { topics: string; perTopic: string; source?: string; query?: string; ids?: string; reason: string; force?: boolean }) => {
    if (action === 'remove') {
      const ids = (opts.ids ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      if (!ids.length) throw new ConfigError('stock remove needs --ids id1,id2');
      const removed = removeStock(ids, opts.reason);
      for (const c of removed) console.log(`  ${chalk.green('✓')} removed ${c.topic}/${c.id} (blocked from future fetches)`);
      const missing = ids.filter((id) => !removed.some((c) => c.id === id));
      if (missing.length) console.log(chalk.yellow(`  not in library: ${missing.join(', ')}`));
      return;
    }
    if (action === 'list') {
      const lib = loadStock();
      if (!lib.length) {
        console.log(chalk.yellow('Stock library is empty. Run `npm run clipper -- stock fetch`.'));
        return;
      }
      for (const c of lib) {
        console.log(`  ${c.topic.padEnd(12)} ${c.id.padEnd(16)} ${c.width}x${c.height} ${String(c.durationS).padStart(5)}s  ${c.author} · ${c.sourceUrl}`);
        console.log(chalk.dim(`  ${''.padEnd(12)} tags: ${c.tags?.length ? c.tags.join(', ') : '(none: run `stock tag`)'}`));
      }
      console.log(`${lib.length} clips · ${lib[0]!.license} (${lib[0]!.licenseUrl})`);
      return;
    }
    if (action === 'import') {
      const caps = await startup(true);
      fs.mkdirSync(STOCK_DIR, { recursive: true });
      for (const t of Object.keys(DEFAULT_TOPIC_QUERIES)) fs.mkdirSync(path.join(STOCK_DIR, t), { recursive: true });
      const added = await importStock({ ffprobe: requireTool(caps, 'ffprobe'), log: (m) => console.log(m) });
      const unknown = added.filter((c) => c.source === 'manual').length;
      if (added.length) await analyzeStock({ ffmpeg: requireTool(caps, 'ffmpeg') });
      console.log(`${chalk.green('✓')} imported ${added.length} clips (${loadStock().length} in library)`);
      if (unknown) console.log(chalk.yellow(`  ${unknown} with unknown licence: edit stock/library.json (license, sourceUrl) before posting clips that use them.`));
      if (!added.length) console.log(chalk.dim(`  Drop .mp4 files into ${path.join(STOCK_DIR, '<topic>')} (topics: ${Object.keys(DEFAULT_TOPIC_QUERIES).join(', ')}) and run again.`));
      return;
    }
    if (action === 'analyze') {
      const caps = await startup(true);
      const done = await analyzeStock({ ffmpeg: requireTool(caps, 'ffmpeg'), force: opts.force, log: (m) => console.log(m) });
      console.log(`${chalk.green('✓')} measured ${done.length} clips (cutaways skip stretches whose 9:16 crop is near-blank)`);
      return;
    }
    if (action === 'tag') {
      loadEnv();
      const apiKey = process.env.PIXABAY_API_KEY;
      if (!apiKey) throw new ConfigError('PIXABAY_API_KEY is not set in .env (needed to look up Pixabay tags).');
      const updated = await tagPixabay({ apiKey, log: (m) => console.log(m) });
      const untagged = loadStock().filter((c) => !c.tags?.length);
      console.log(`${chalk.green('✓')} tagged ${updated.length} clips`);
      if (untagged.length) console.log(chalk.yellow(`  no tags: ${untagged.map((c) => c.id).join(', ')} (add "tags": [...] in stock/library.json; until then they match by topic only)`));
      return;
    }
    if (action !== 'fetch') throw new ConfigError('action must be "import", "fetch", "list", "tag", "analyze" or "remove"');
    loadEnv();
    const source = opts.source ?? (process.env.PIXABAY_API_KEY ? 'pixabay' : process.env.PEXELS_API_KEY ? 'pexels' : 'pixabay');
    if (source !== 'pixabay' && source !== 'pexels') throw new ConfigError('--source must be pixabay or pexels');
    const keyName = source === 'pixabay' ? 'PIXABAY_API_KEY' : 'PEXELS_API_KEY';
    const apiKey = process.env[keyName];
    if (!apiKey) {
      const where = source === 'pixabay' ? 'https://pixabay.com/api/docs/ (log in; the key is shown on that page)' : 'https://www.pexels.com/api/';
      throw new ConfigError(`${keyName} is not set. Get a free key at ${where}, then add a line ${keyName}=... to .env in the project folder.`);
    }
    const caps = await startup(true);
    const ffprobe = requireTool(caps, 'ffprobe');
    const label = source === 'pixabay' ? 'Pixabay' : 'Pexels';
    let total = 0;
    for (const topic of opts.topics.split(',').map((t) => t.trim()).filter(Boolean)) {
      const query = opts.query ?? DEFAULT_TOPIC_QUERIES[topic] ?? topic;
      console.log(`${chalk.bold(topic)} (${label}: "${query}")`);
      const args = { apiKey, topic, query, count: Number(opts.perTopic), ffprobe, log: (m: string) => console.log(m) };
      const added = source === 'pixabay' ? await fetchPixabay(args) : await fetchPexels(args);
      if (!added.length) console.log(chalk.dim('  nothing new found'));
      total += added.length;
    }
    // New clips get their 9:16 detail profile so cutaways never land on a blank stretch.
    if (total) await analyzeStock({ ffmpeg: requireTool(caps, 'ffmpeg') });
    console.log(`${chalk.green('✓')} added ${total} clips to stock/ (${loadStock().length} in library)`);
  });

program
  .command('gt-template')
  .description('create videos/<name>.gt.csv with instructions (never overwrites)')
  .option('--video <sel>', 'filename, video_id or index from `scan`')
  .action(async (opts: { video?: string }) => {
    const caps = await startup(true);
    const entries = await loadCatalog(caps);
    const sel = resolveSelection(entries, opts);
    if (sel.kind === 'empty') throw new SelectionError(noVideosMessage());
    const video = sel.kind === 'prompt' ? await promptSelection(entries) : sel.entries[0]!;
    const file = path.join(VIDEOS_DIR, `${video.stem}.gt.csv`);
    if (fs.existsSync(file)) {
      console.log(chalk.yellow(`${file} already exists; not touching it.`));
      return;
    }
    fs.writeFileSync(file, gtTemplate(video.filename, video.durationS, video.sidecarProfile ?? 'generic'));
    console.log(`${chalk.green('✓')} wrote ${file}`);
  });

program
  .command('auth')
  .description('upload accounts: `auth status`, `auth connect <youtube|tiktok>` (opens the platform sign-in in your browser), `auth disconnect <platform>`')
  .argument('<action>', 'status | connect | disconnect')
  .argument('[platform]', 'youtube | tiktok')
  .action(async (action: string, platform?: string) => {
    loadEnv();
    const { Publisher, PLATFORMS } = await import('./publish/index.js');
    const publisher = new Publisher();
    if (action === 'status') {
      for (const a of await publisher.accounts()) {
        const state = !a.configured ? chalk.dim(`not set up (add ${a.needs!.join(', ')} to .env)`) : a.connected ? chalk.green(`connected as ${a.account}`) : chalk.yellow('not connected');
        console.log(`  ${a.platform.padEnd(8)} ${state}${a.privacyOptions.length ? chalk.dim(`  privacy: ${a.privacyOptions.join(', ')}`) : ''}${a.error ? chalk.red(`  ${a.error}`) : ''}`);
      }
      return;
    }
    if (!PLATFORMS.includes(platform as never)) throw new Error(`platform must be one of ${PLATFORMS.join(', ')}`);
    const p = platform as (typeof PLATFORMS)[number];
    if (action === 'disconnect') {
      publisher.disconnect(p);
      console.log(`${chalk.green('✓')} ${p} disconnected (tokens deleted from .secrets/)`);
      return;
    }
    if (action !== 'connect') throw new Error('action must be status, connect or disconnect');
    const { authUrl, done } = await publisher.connect(p);
    console.log(`Sign in with your ${p} test account in the browser tab that opens. If none opens, visit:\n  ${authUrl}`);
    if (process.platform === 'win32') spawn('rundll32', ['url.dll,FileProtocolHandler', authUrl], { detached: true, stdio: 'ignore' }).unref();
    else spawn(process.platform === 'darwin' ? 'open' : 'xdg-open', [authUrl], { detached: true, stdio: 'ignore' }).unref();
    const tokens = await done;
    console.log(`${chalk.green('✓')} ${p} connected as ${tokens.account} (tokens in .secrets/${p}.json)`);
  });

program
  .command('analytics-password')
  .description("print the analytics extension's upload password (created in .secrets/ on first use) to paste in the extension's Options")
  .action(async () => {
    const { ANALYTICS_TOKEN_FILE, loadOrCreateToken } = await import('./analytics_upload.js');
    console.log(loadOrCreateToken(ANALYTICS_TOKEN_FILE));
    console.log(chalk.dim(`paste this in the extension's Options (stored in ${path.relative(ROOT, ANALYTICS_TOKEN_FILE)})`));
  });

program
  .command('mascot <brand>')
  .description("render a brand's mascot (brands/<brand>/mascot/mascot.js): every pose as a transparent loop + PNG, and a contact sheet")
  .action(async (brand: string) => {
    const caps = await startup(true);
    const { renderMascot, mascotPaths } = await import('./mascot.js');
    const results = await renderMascot(requireTool(caps, 'ffmpeg'), brand, { onPose: (p) => console.log(chalk.dim(`rendering ${p}…`)) });
    for (const r of results) {
      const warn = r.blank ? chalk.red(' BLANK: the pose does not move') : r.seam > 2 ? chalk.yellow(` seam ${r.seam}: t=0 and t=1 differ, the loop jumps`) : '';
      console.log(`${r.pose.padEnd(12)} ${r.seconds}s  seam ${r.seam}${warn}`);
    }
    console.log(`contact sheet: ${path.relative(ROOT, mascotPaths(brand).sheet)}`);
  });

program
  .command('reel <script>')
  .description('render an explainer reel (graphics + mascot + voice, no footage) from a script (profiles/reels/<id>.yaml) and export it with its transcript')
  .option('--no-export', 'only render into work/reels/<id>/')
  .action(async (script: string, opts: { export: boolean }) => {
    const caps = await startup(true);
    loadEnv(); // TTS keys (ELEVENLABS_API_KEY / GEMINI_API_KEY) for scripts with `tts`
    const { exportReel, loadReelScript, renderReel, REELS_DIR } = await import('./reel.js');
    const file = fs.existsSync(script) ? script : path.join(REELS_DIR, script.endsWith('.yaml') ? script : `${script}.yaml`);
    const s = loadReelScript(file);
    const whisper = caps.whisper ? { cli: caps.whisper.cli, modelPath: caps.whisper.model } : null;
    let last = -1;
    const r = await renderReel(s, { ffmpeg: requireTool(caps, 'ffmpeg'), ffprobe: caps.ffprobe ? requireTool(caps, 'ffprobe') : null, whisper }, path.join(WORK_DIR, 'reels', s.id), {
      onProgress: (f) => {
        const pct = Math.floor(f * 10) * 10;
        if (pct !== last) console.log(chalk.dim(`rendering ${pct}%…`));
        last = pct;
      },
    });
    console.log(`${chalk.green('✓')} ${path.relative(ROOT, r.mp4)} (${r.timeline.duration.toFixed(1)} s, timing: ${r.timeline.source})`);
    for (const n of r.notes) console.log(chalk.yellow(`  note: ${n}`));
    if (!opts.export) return;
    const e = exportReel({ render: r, script: s });
    for (const f of e.files) console.log(`${chalk.green('✓')} ${path.relative(ROOT, f)}`);
  });

program
  .command('watch <video>')
  .description('turn a video into stills, a contact sheet and a timed transcript (work/watch/), so the office agents can "watch" it')
  .option('--frames <n>', 'how many stills (4-24)', '12')
  .action(async (video: string, opts: { frames: string }) => {
    const caps = await startup(true);
    const { watchVideo } = await import('./watch.js');
    const whisper = caps.whisper ? { cli: caps.whisper.cli, modelPath: caps.whisper.model } : null;
    const r = await watchVideo(video, { ffmpeg: requireTool(caps, 'ffmpeg'), ffprobe: requireTool(caps, 'ffprobe'), whisper }, { frames: Number(opts.frames), onStep: (s) => console.log(chalk.dim(`${s}…`)) });
    console.log(fs.readFileSync(r.summary, 'utf8'));
  });

program
  .command('virality <video>')
  .description('score a clip\'s viral potential (0-100, sub-scores and fixes) with the Virality Predictor skill, via Claude Code')
  .option('--platform <p>', 'tiktok, shorts, instagram, linkedin or x', 'tiktok')
  .option('--title <t>', 'the planned title, to score with the clip')
  .action(async (video: string, opts: { platform: string; title?: string }) => {
    loadEnv();
    const { PLATFORMS, predictVirality } = await import('./virality.js');
    const { findClaudeCode } = await import('./claude_code.js');
    if (!(PLATFORMS as readonly string[]).includes(opts.platform)) throw new ConfigError(`--platform must be one of ${PLATFORMS.join(', ')}`);
    const bin = findClaudeCode();
    if (!bin) throw new ConfigError('Claude Code was not found: install it or set CLAUDE_CODE_BIN in .env');
    const caps = await startup(true);
    const { watchVideo } = await import('./watch.js');
    const whisper = caps.whisper ? { cli: caps.whisper.cli, modelPath: caps.whisper.model } : null;
    console.log(chalk.dim('watching…'));
    const watched = await watchVideo(video, { ffmpeg: requireTool(caps, 'ffmpeg'), ffprobe: requireTool(caps, 'ffprobe'), whisper });
    console.log(chalk.dim('scoring…'));
    const r = await predictVirality(bin, watched, opts.platform as (typeof PLATFORMS)[number], { title: opts.title });
    console.log(r.report);
    console.log(chalk.dim(`\nsaved: ${r.file}`));
  });

program
  .command('serve')
  .description('review UI: pick a video, process it, review/approve/reject/nudge/re-render clips')
  .option('--port <n>', 'port', '8765')
  .action(async (opts: { port: string }) => {
    loadEnv(); // before detection, so tool paths in .env count; also upload credentials and stock keys
    const caps = await startup(program.opts().quiet);
    const { startReviewServer } = await import('./review/server.js');
    const { port } = await startReviewServer({
      videosDir: VIDEOS_DIR,
      workDir: WORK_DIR,
      profilesDir: PROFILES_DIR,
      ffmpeg: requireTool(caps, 'ffmpeg'),
      ffprobe: requireTool(caps, 'ffprobe'),
      port: Number(opts.port),
      // Animations studio: times a reel's voice when the TTS engine gives no word times.
      whisper: caps.whisper ? { cli: caps.whisper.cli, modelPath: caps.whisper.model } : null,
      capabilities: caps, // GET /api/health, without re-probing
    });
    console.log(`${chalk.green('✓')} review UI at http://localhost:${port}  (Ctrl+C to stop)`);
  });

program
  .command('preview')
  .description('write work/<id>/preview.html (score timeline + playable clips) for the selected video')
  .option('--video <sel>', 'filename, video_id or index from `scan`')
  .option('--all', 'write a preview for every processed video')
  .option('--serve', 'serve work/ on localhost so the clips play in a browser')
  .option('--port <n>', 'port for --serve', '8765')
  .action(async (opts: { video?: string; all?: boolean; serve?: boolean; port: string }) => {
    const caps = await startup(true);
    const entries = await loadCatalog(caps);
    const processed = entries.filter((e) => fs.existsSync(path.join(videoWorkDir(WORK_DIR, e.videoId), 'clips.json')));
    let targets: VideoEntry[];
    if (opts.all || (opts.serve && !opts.video)) {
      targets = processed;
    } else {
      const sel = resolveSelection(entries, opts);
      if (sel.kind === 'empty') throw new SelectionError(noVideosMessage());
      targets = sel.kind === 'prompt' ? [await promptSelection(entries)] : sel.entries;
    }
    if (targets.length === 0) throw new SelectionError('No processed videos yet; run `clipper run` first.');
    for (const video of targets) {
      const out = writePreview(videoWorkDir(WORK_DIR, video.videoId), video);
      console.log(`${chalk.green('✓')} wrote ${out}`);
    }
    if (!opts.serve) return;

    const port = Number(opts.port);
    const index = () =>
      `<!doctype html><meta charset="utf-8"><title>Clipper Previews</title><body style="font:15px system-ui;padding:24px">` +
      `<h1 style="font-size:18px">Clipper previews</h1><ul>` +
      targets.map((v) => `<li><a href="/${v.videoId}/preview.html">${v.filename}</a> <small>${v.videoId}</small></li>`).join('') +
      `</ul></body>`;
    await serveStatic(WORK_DIR, port, index);
    const first = targets[0]!;
    console.log(`${chalk.green('✓')} serving work/ at http://localhost:${port}/  (Ctrl+C to stop)`);
    console.log(`  ${first.filename}: http://localhost:${port}/${first.videoId}/preview.html`);
  });

program
  .command('synth')
  .description('generate a synthetic test video with a beep at a known time')
  .option('--out <file>', 'output path', path.join(VIDEOS_DIR, 'synthetic_60s.mp4'))
  .option('--duration <s>', 'duration in seconds', '60')
  .option('--beep-at <s>', 'beep start in seconds', '30')
  .action(async (opts: { out: string; duration: string; beepAt: string }) => {
    const caps = await startup(true);
    await makeSyntheticVideo(requireTool(caps, 'ffmpeg'), opts.out, {
      durationS: Number(opts.duration),
      beepAtS: Number(opts.beepAt),
    });
    console.log(`${chalk.green('✓')} wrote ${opts.out}`);
  });

program.parseAsync().catch((err: unknown) => {
  if (err instanceof SelectionError || err instanceof ConfigError || err instanceof ToolError) {
    console.error(chalk.red(err.message));
  } else {
    console.error(err);
  }
  process.exitCode = 1;
});
