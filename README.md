# clipper

Local, modular pipeline: long video (football match, stream, podcast) → detected highlights → vertical 9:16 shorts with burned-in captions, plus a review UI and a benchmark harness.

TypeScript on Node 22+, run with `tsx` (no build step).

## Setup

Full step-by-step guide (tools, models, keys): [INSTALL.md](INSTALL.md).

Requirements: Node.js 22+, ffmpeg + ffprobe (on PATH, via `FFMPEG_PATH` / `FFPROBE_PATH`, or unzipped into `./tools/ffmpeg`). An NVIDIA GPU is optional.

```bash
npm install
npm run clipper -- doctor
```

Portable installs: Node unzipped into `./tools/node` and ffmpeg into `./tools/ffmpeg` (git-ignored). The CLI finds ffmpeg there by itself. For Node, put it on PATH in each new PowerShell session:

```bash
$env:Path = "$PWD\tools\node;$env:Path"
```

Copy `.env.example` to `.env` if you want the optional LLM judge.

## Input

Put source videos in `./videos/` (`.mp4`, `.mkv`, `.mov`, `.webm`). Originals are never modified; all outputs go to `./work/<video_id>/`.

- `video_id` = first 12 hex chars of SHA-1 of `filename|size|floor(mtimeMs)`.
- Optional sidecar `videos/<stem>.yaml`: `profile: football` picks the base profile; any other keys (e.g. `language: en`, `boundaries: {top_n: 5}`) override it.
- Optional ground truth `videos/<stem>.gt.csv` with columns `t_seconds,type,importance`.

Profile precedence: `--profile` flag > sidecar `profile:` > `generic`.

## Usage

```bash
npm run clipper -- scan                      # catalog table: index, id, duration, resolution, status
npm run clipper -- scan --json
npm run clipper -- run --video <filename|video_id|index> [--profile football]
npm run clipper -- run --all
npm run clipper -- preview --serve          # http://localhost:8765: score timeline + playable clips
npm run clipper -- synth --out videos/synthetic_60s.mp4 --beep-at 30
npm test
npm run typecheck
```

Video selection: `--video`/`--all`, otherwise the only video, otherwise an interactive numbered prompt.

## Layout

```
src/
  cli.ts            commands: doctor, scan, run, synth
  catalog.ts        folder scan + ffprobe + video_id (probe cache in work/catalog.json)
  config.ts         profile YAML + sidecar overrides (zod)
  status.ts         per-video stage status from work/<video_id>/ markers
  select.ts         --video / --all / prompt selection
  capabilities.ts   ffmpeg, ffprobe, GPU, NVENC detection
  detectors/base.ts Detector interface (per-second ScoreTimeline + point events)
  reframe/base.ts   Reframer interface (filtergraph or editable crop path)
profiles/           generic.yaml, football.yaml
tests/              vitest; scan tests generate synthetic videos with ffmpeg
```

## Pipeline

`run` executes the stages in order. Each one records a hash of its inputs in `work/<id>/stages.json`, chained so a change upstream invalidates everything downstream. Unchanged stages are skipped, and `--force <stage>` re-runs one.

| stage | output in `work/<video_id>/` | notes |
|---|---|---|
| ingest | `proxy.mp4`, `audio.wav`, `meta.json` | one ffmpeg pass; proxy ≤720p (never upscaled), 16 kHz mono PCM |
| detect | `signals/<detector>.f32` + `.json` | Float32 LE, 1 value/s in [0,1]; cached per detector config hash |
| fuse | `candidates.json`, `fused.f32` | weighted sum, smoothed over `window_s`, peaks ≥ `min_peak_distance_s` apart |
| cut | `clips.json` | with a transcript: starts/ends on sentence and pause boundaries within `min_len_s`–`max_len_s`; otherwise `[peak-pre_s, peak+post_s]` |
| reframe | `reframe/<clip>.json` | `blur_pad` filtergraph (other strategies fall back to it for now) |
| caption | `captions/<clip>.ass` | 2–3 words per line, current word pops, important words in `highlight_color` |
| render | `clips/<clip>.mp4` + `.jpg` | from the original source, 1080×1920 30 fps, x264 CRF 20, AAC 160k, faststart, captions burned in |

**transcript** runs whisper.cpp (`tools/whisper`, CUDA) with `ggml-large-v3-turbo.bin` from `tools/whisper-models`, using DTW word timings. It caches `transcript.json` and only re-transcribes when the model, DTW preset or language changes. The score blends keyword hits (accent-insensitive, fuzzy, multi-word) with speech-rate spikes.

**Context-aware boundaries** (`boundaries.mode: auto|transcript|fixed`): every sentence-aligned start/end pair that contains the peak and fits the length limits is scored. Pauses at the cut points, ending on a full sentence and opening on a question all add points; opening on a connector ("y", "pero", "porque"…) and straying from `target_len_s` cost points.

**scene_cuts** uses ffmpeg's scene-change score on a 180p copy of the proxy (`threshold`, default 0.3). Its score rises when ≥ `min_cuts` cuts land inside `replay_window_s`, and each cut is saved as an event. With `snap_to_scene_cut`, context-aware boundaries get a bonus when they coincide with a cut.

**scoreboard_ocr** (football profile) reads the score bug with tesseract.js. The trained data must be at `tools/tessdata/eng.traineddata` (tessdata_fast, sha256 `7d4322bd…70b2`).

**Motion** (`reframe.motion`): clips open zoomed in to `hook_zoom` and ease out over `hook_s`. After that the framing alternates between 1.0× and `punch_zoom` at sentence starts, at least `punch_min_s` apart. It's done with zoompan on a 2× foreground, and captions are drawn on top unaffected.

**Highlighted words** are chosen locally, at most one per caption line and on roughly `highlight_ratio` of the lines. Numbers and amounts, profile keywords, words spoken louder than the clip's median, and recurring topic words of the episode all score; stopwords never do.

**audio_energy** works like this: RMS per 0.5 s → per-second max → dBFS → moving average over `smooth_s` → robust z-score (median/MAD) against a rolling `baseline_s` (300 s) window → `z / z_max` (3) clamped to [0, 1]. Options: `window_s`, `smooth_s`, `baseline_s`, `z_max`, `mad_floor_db`.

## Status

See [ROADMAP.md](ROADMAP.md). Done: catalog, ingest, audio and transcript detectors, context-aware cuts, highlighted captions, blur_pad render. Football-specific work is an optional track there.
