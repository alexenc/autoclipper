# The clipper engine: a map for the developer

A local TypeScript pipeline: a long horizontal video (podcast, interview, stream, match) becomes vertical 9:16 shorts (1080x1920, 30 fps) with burned-in captions, plus a review UI where the human approves, edits and exports clips. Run with `tsx` on Node 22, no build step. Windows machine, portable tools in `./tools` (node, ffmpeg, whisper, tessdata).

This file is a map, not the truth: read the code before you claim how something works. Paths are relative to the repo root (your working directory).

## Commands

- `tools/node/node.exe node_modules/vitest/vitest.mjs run [tests/x.test.ts]`: tests (vitest, ~25 files). Tests generate synthetic videos with ffmpeg; keep new tests fast.
- `tools/node/node.exe node_modules/typescript/bin/tsc --noEmit`: typecheck (strict; `tsconfig.json` includes src, tests, office).
- `npm run clipper -- <cmd>` (src/cli.ts): doctor, scan, run, bench, export, stock, gt-template, auth, serve (review UI on :8765), preview, synth, mascot <brand> (src/mascot.ts), watch <video> (src/watch.ts: stills, contact sheet and timed transcript under work/watch/, so agents can "watch" a video), virality <video> [--platform tiktok|shorts|…] (src/virality.ts: the Virality Predictor skill in office/knowledge/virality-predictor.md, run through Claude Code on the watch output; report saved as virality-<platform>.md).

## Data on disk

- `videos/`: source videos (never modified). Optional sidecar `videos/<stem>.yaml` (profile, language, project, overrides).
- `work/<video_id>/`: everything derived. `video_id` = first 12 hex of SHA-1(`filename|size|floor(mtimeMs)`) (src/catalog.ts).
- `profiles/*.yaml`: generic, podcast (the main one: business/real estate/fitness talk, mostly Spanish), football, lol (League of Legends). Schema in src/config.ts (zod). Precedence: `--profile` > sidecar > generic.
- `projects.json`: projects (a client/show) grouping videos, with per-project interest presets, banner template, brand, export title variations (src/projects.ts).
- `stock/` (B-roll footage + `stock/images/` photos, each with a licence record), `music/` (CC0 tracks + tracks.json), `motion/<id>/` (looping motion graphics), `exports/`.

## Pipeline (src/pipeline.ts)

Stages run in order; each records an input hash in `work/<id>/stages.json`, chained so an upstream change invalidates downstream. `--force <stage>` re-runs one.

| stage | output | code |
|---|---|---|
| ingest | proxy.mp4 (<=720p), audio.wav (16 kHz mono), meta.json | src/ingest.ts |
| detect | signals/<detector>.f32 + .json, 1 value/s in [0,1] | src/detectors/* |
| fuse | candidates.json, fused.f32 | src/fusion.ts (weighted sum, smoothing, peak picking) |
| cut | clips.json | src/boundaries.ts (sentence/pause-aligned starts and ends) |
| reframe | reframe/<clip>.json | src/reframe/* |
| caption | captions/<clip>.ass | src/captions.ts, src/highlight.ts |
| render | clips/<clip>.mp4 + .jpg | src/render.ts, src/layout.ts, src/broll.ts, src/music.ts |

Detectors (src/detectors/index.ts): audio_energy (loudness z-score), transcript (whisper.cpp large-v3-turbo with DTW word timings: keywords + speech-rate spikes; src/whisper.ts, src/transcript.ts), scene_cuts (ffmpeg scene score), scoreboard_ocr (football), game_action (LoL, src/action.ts).

Boundaries (src/boundaries.ts): every sentence-aligned start/end pair containing the peak and within min_len_s..max_len_s is scored: pauses at the cuts, ending on a full sentence and opening on a question add points; opening on a connector ("y", "pero", "porque") or straying from target_len_s costs. Re-cutting keeps human work: approved/edited clips survive. The `Clip` interface (id `c<peak second>`, start, end, title, status, and many per-clip overrides: reframe, captions, music, framing, broll, banner, splitImage, splitMotion) lives here.

Interests (src/interests.ts): per-project topic weights 0-10 (5 = normal) that reweight what makes a moment worth a clip; clip sets in pipeline.ts (`clipSet`).

## Reframing and layouts

Reframers (REFRAMERS in pipeline.ts, src/reframe/): blur_pad (default for horizontal sources; card layout), face_track (full-height 9:16 crop on the active speaker: UltraFace via onnxruntime + lip/head motion + hand gestures, camera-cut detection; editable crop path, human framing overrides), split_screen / split_face, action_track (gameplay), ball_track (stub).

Layouts (src/layout.ts):
- card: top banner (hook text, [brackets] highlighted), the whole 16:9 frame (never cropped), brand icon + name below, black elsewhere.
- split: speaker on top (face-framed when `reframe.split_face`), captions higher up, the bottom half is a stock image or a looping motion graphic (`splitGraph`; loop videos via ffmpeg `movie=...:loop=0`). Clips with burned-in text in the bottom band of the source go split automatically (src/textdetect.ts).

Motion (src/reframe/motion.ts, `reframe.motion`): hook zoom at the start easing out over hook_s, then punch-ins at sentence starts. Captions (src/captions.ts): ASS, 2-3 words per line, current word pops, highlighted words (numbers, keywords, louder words, episode topic words; src/highlight.ts). B-roll (src/broll.ts, src/stock*.ts): stock cutaways timed to spoken nouns, plus a 2-3 s retention cutaway near the start (`broll.hook`). Music (src/music.ts): gain-matched, sidechain-ducked under speech.

Motion graphics (src/motion_gfx.ts, src/motion_gen.ts): Claude writes `draw(ctx, t, W, H, P)` as a pure function of the loop phase; rendered with @napi-rs/canvas into motion/<id>/loop.mp4 (1080x960). src/claude_code.ts runs Claude Code headless on the human's plan.

## Review UI (src/review/server.ts + src/review/static/{index.html,app.js,style.css})

Plain Node http server on :8765, vanilla JS front end. Video list + Process jobs (`/api/jobs`), clip list with reasons, player and score timeline, nudge start/end, approve/reject, titles, per-clip reframe/captions/music/B-roll/banner/split image/motion, re-render, motion studio, stock review, YouTube download (src/download.ts), export (src/export.ts: approved clips named "<n>- <title variation>.mp4"), publish (src/publish/: YouTube + TikTok OAuth; never auto-post). Human edits are kept across re-cuts; feedback goes to feedback.jsonl.

## The office (office/)

This team: office/agents.ts (roles, schemas, how answers apply), office/office.ts (queues, inbox, controls), office/brain.ts (shared brain: clips with platform metrics, insights, hooks, research), office/server.ts + office/web/ (pixel office on :8770). Data in office/data/ (git-ignored).

## House rules for changes

- Match the surrounding code: small modules, a doc comment saying why, no frameworks, no new dependencies without asking.
- Keep caches honest: anything that changes a stage's output must change its hash inputs (INGEST_PARAMS, RENDER_PARAMS, stageHashes).
- Profile options go in the zod schema in src/config.ts with a default, so old profiles keep working.
- You may read everything in the project, .env and `.secrets/` included. Never repeat a secret's value (tokens, keys, passwords) anywhere: name the file instead. Never edit .env, `.secrets/`, videos/, work/ or the SSH keys `winkey*`. Never commit, push, post or publish.
- The review server and the office run from source: a change takes effect only after the human restarts them (they may have jobs running).
- Add or update a vitest test for behaviour you change; run the related test files and the typecheck before saying it works.
