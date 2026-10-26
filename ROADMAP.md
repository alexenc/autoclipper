# Roadmap

The core track is domain-agnostic: podcasts, streams, long-form talk. Football-specific work lives in an optional track at the bottom. Its detectors and reframers plug into the same interfaces and are enabled only by `profiles/football.yaml`.

Each milestone runs on the real benchmark video before the next one starts.

## Core track

| # | Milestone | Status |
|---|---|---|
| 1 | Scaffold + catalog: folder scan, `video_id`, selection, capability check | ✅ done |
| 2 | Ingest + audio_energy + fuse + cut + blur_pad render | ✅ done |
| 3 | Transcript (whisper.cpp) + context-aware boundaries + highlighted captions | ✅ done |
| 4 | Benchmark harness (`clipper bench`, `clipper gt-template`): precision/recall (overall, per type, importance-weighted) vs `videos/<name>.gt.csv`, P@5/P@10, peak offset, `--variants` ablation on cached signals, per-stage + cold detector timings, review stats, `bench/history.csv` | ✅ built, waiting for the podcast's labels |
| 5 | Review UI (`clipper serve`): video selector + Process, clip list with reasons, player + score timeline + source preview, nudge start/end, re-render, approve/reject, titles, per-clip reframe/captions; edits kept across re-cuts; `feedback.jsonl`; dummy publish | ✅ done (first version) |
| 6 | LLM judge (optional, `ANTHROPIC_API_KEY`): 0–10 standalone score, title, keep/drop; bench with and without, incl. cost | ⏳ |
| 7 | face_track reframer: full-height 9:16 crop on the active speaker (UltraFace + lip-vs-head motion, turn-level decisions, `min_turn_s`, instant cuts or `switch: pan`), editable crop path | ✅ done (v2) |
| 7c | Background music: CC0 tracks in `music/` with a licence record (`tracks.json`), gain-matched and sidechain-ducked under speech, per-clip choice in the UI | ✅ done |
| 7e | Projects (`projects.json`, sidecar `project:`) + YouTube downloader in the review UI (＋ Add video: ≤1080p, optional auto-process); `work_id` / `source_offset_s` to swap in a better copy of an analysed video; `clipper export` of approved clips for manual upload | ✅ done |
| 7d | **Human-in-the-loop framing**: next to the range slider, a person selector (who to frame) and range selection (from–to on the source) to override face_track per segment, so the framing is always right after review | ⏳ planned |
| 7b | Motion: opening hook zoom + jump-cut punch-ins at sentence starts (blur_pad, `reframe.motion` in the profile) | ✅ done |
| 8 | Generalisation: scene_cuts detector (generic) ✅, `chat_rate` stub, docs for adding a profile | 🔄 scene_cuts done |
| 9 | **Entropy seed + niche A/B testing** (last milestone): a JSON "seed" per niche listing selector values with an importance for each (detector weights, keywords, highlight cues, boundary preferences…). Variants of the seed are A/B tested (benchmark metrics + review-UI approvals from `feedback.jsonl`) until the best selectors for each niche (business podcast, gaming stream, football…) are found | ⏳ last |

## Optional: football track

Starts once a full match is available as a benchmark video. Everything here is enabled through `profiles/football.yaml`; the core pipeline doesn't depend on any of it.

| # | Item | Notes |
|---|---|---|
| F1 | scoreboard_ocr detector | ✅ built (tesseract.js, local `tools/tessdata`); verified on a synthetic match. Auto ROI (top corners) or `roi: [x,y,w,h]`, digit-whitelisted OCR every `sample_every_s`, goal = +1 stable for 3 samples (other changes need 3× stability), back-dated 20–90 s to the loudest second. Needs a real match to tune |
| F2 | Replay-burst scoring | Uses scene_cuts (core milestone 8): bursts of ≥3 cuts within `replay_window_s` after big moments |
| F3 | ball_track reframer | YOLO ball + person at ~5 fps on clips only, interpolation, player-centroid fallback, smoothed and speed-limited 9:16 crop |
| F4 | Football benchmark | Ground truth with goal/shot/save/card/foul/var types, ablation audio / +asr / +ocr / all, ball_track vs blur_pad visual comparison |

## Not planned yet

Auto-posting, Twitch/YouTube downloading, hosted deployment, training a ranker (only `feedback.jsonl` is collected).
