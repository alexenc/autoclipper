# clipper

Clipper turns long videos (podcasts, interviews, streams) into vertical 9:16 shorts with burned-in captions.
It finds the strongest moments, cuts them on sentence boundaries and frames them for a phone screen.
You review, trim, approve and export the clips in a web page on your own PC: <http://localhost:8765>.

## Quick start

1. Get the clipper folder: unzip it, or clone it with git. Put it somewhere short, for example `C:\clipper`.
2. Double-click `setup.bat`. It downloads the tools (about 3 GB), installs the packages and checks the result. This takes 10 to 30 minutes, depending on your connection.
3. Double-click `start.bat`. The review UI opens in your browser.
4. Add a video: click **＋ Add video** and paste a YouTube link, or copy a video file into the `videos` folder and reload the page.
5. Pick the video and click **Process**.
6. Review the clips: play them, trim the start and end, fix the title, then **Approve** (`A`) or **Reject** (`X`).
7. Click **⬇ Export approved**. The clips are copied to `exports\<Project>\approved\`.

The full editor's manual is [docs/USER-GUIDE.md](docs/USER-GUIDE.md).

## Requirements

| What | Details |
|---|---|
| Windows 10 or 11 | 64-bit |
| Disk space | About 6 GB: 3.5 GB for the install, the rest for your first videos. Each processed episode adds roughly 0.5 GB of work files on top of the video itself. |
| NVIDIA GPU | Optional. Transcription (whisper.cpp) runs on the GPU when there is one, which is much faster. Everything else runs on the CPU, and clipper works without a GPU. |
| Internet | For the install, YouTube downloads and the optional online features below. |

## Documentation

| Document | For |
|---|---|
| [INSTALL.md](INSTALL.md) | Easy and manual install, updating, moving, uninstalling, troubleshooting |
| [docs/USER-GUIDE.md](docs/USER-GUIDE.md) | Editors: the whole clipping workflow, step by step |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | Profiles, per-video settings and project rules |
| [docs/FAQ.md](docs/FAQ.md) | Common questions |
| [docs/UPLOAD.md](docs/UPLOAD.md) | Uploading to YouTube Shorts and TikTok |

## What is optional

The core loop (add, process, review, export) needs no keys and no accounts. These features are off until you set them up. Keys go in the `.env` file in the clipper folder; see [INSTALL.md](INSTALL.md#4-settings-and-keys-env).

| Feature | Enabled by |
|---|---|
| Add videos from a YouTube link | yt-dlp (installed by `setup.bat`) |
| Follow-the-speaker framing | the face model (installed by `setup.bat`) |
| Background music | the track files listed in `music/tracks.json` |
| Stock B-roll cutaways and stock search | `PIXABAY_API_KEY` or `PEXELS_API_KEY` |
| Upload to YouTube Shorts | `YOUTUBE_CLIENT_ID` + `YOUTUBE_CLIENT_SECRET` ([docs/UPLOAD.md](docs/UPLOAD.md)) |
| Upload to TikTok | `TIKTOK_CLIENT_KEY` + `TIKTOK_CLIENT_SECRET` ([docs/UPLOAD.md](docs/UPLOAD.md)) |
| Virality score, Optimize to 90+, Motion studio | Claude Code installed and signed in with a Claude subscription (`CLAUDE_CODE_OAUTH_TOKEN`, or sign in once with `claude`) |
| Football profile (reads the score bug) | `tools/tessdata/eng.traineddata` (`setup.bat -Football`) |

The review UI has a **Simple / Advanced** switch in the top bar. Simple shows the core clipping loop. Advanced adds B-roll search, intros and animations, Motion studio, the virality score and the optimize loop.

To see what is installed and what is missing, run:

```bash
npm run clipper -- doctor
```

## Where files live

| Folder or file | Contains |
|---|---|
| `videos\` | Your source videos, plus one small `.yaml` file per video (its profile and project). Originals are never changed. |
| `work\<video_id>\` | Everything clipper makes for one video: transcript, scores, clip list, rendered clips, your review decisions. |
| `exports\<Project>\approved\` | Exported clips, numbered, with `manifest.csv` / `manifest.json` (which file is which clip, source times, music licence). |
| `projects.json` | Your projects and their rules (titles, hashtags, export names). |
| `profiles\` | Clip-finding settings per kind of video ([docs/CONFIGURATION.md](docs/CONFIGURATION.md)). |
| `tools\` | Node, ffmpeg, whisper.cpp and the models. |
| `.env`, `.secrets\` | Your keys and the upload sign-in tokens. Never share or commit these. |

## Privacy

Clipper runs on your PC. Transcription, scoring, framing, captions and rendering all happen locally, and the review UI only listens on this computer (`127.0.0.1`), so nobody else on the network can open it.

Data leaves the machine only for these features, and only when you use them:

- **YouTube downloads:** yt-dlp fetches the video from YouTube.
- **Stock searches:** the search words go to Pixabay or Pexels, and the footage comes back.
- **Uploads:** the clip, title and description go to YouTube or TikTok, to the account you connected.
- **Claude features** (virality score, optimize, Motion studio): stills from the clip and its transcript are sent to Claude through Claude Code.
- **Setup:** `setup.bat` downloads the tools from their official sites.

## Not needed for clipping

The repository also contains side systems that are not part of the clipping workflow. You can ignore them.

- `office/`: an internal multi-agent "office" used during development.
- `brands/` and the mascot (`clipper mascot`, Mascot intro): brand characters for one client's channel.
- Motion studio and Animations (`clipper reel`, `profiles/reels/`): explainer reels and motion graphics made with Claude and a TTS voice.
- `src/analytics-ext/`: a browser extension that collects channel analytics.

## For developers

TypeScript on Node 22+, run with `tsx` (no build step). The tests make their own synthetic videos with ffmpeg.

```bash
npm install
npm run typecheck
npm test
```

### CLI

```bash
npm run clipper -- doctor                         # tools, GPU, optional features
npm run clipper -- serve [--port 8765]            # review UI
npm run clipper -- scan [--json]                  # videos in videos/ with status
npm run clipper -- run --video <name|id|index>    # process one video (--all, --profile, --stages, --force)
npm run clipper -- export --video <sel>           # sync approved clips to exports/<Project>/approved
npm run clipper -- stock fetch|import|list|tag|analyze|remove
npm run clipper -- auth status|connect|disconnect [youtube|tiktok]
npm run clipper -- virality <video> [--platform tiktok] [--title "..."]
npm run clipper -- bench --video <sel>            # detection vs videos/<name>.gt.csv
npm run clipper -- gt-template --video <sel>      # create the ground-truth CSV
npm run clipper -- preview --video <sel> [--serve]
npm run clipper -- synth --out videos/synthetic_60s.mp4 --beep-at 30
```

Video selection: `--video` or `--all`; otherwise the only video; otherwise a numbered prompt. Profile precedence: `--profile` > the sidecar's `profile:` > `generic`.

`video_id` is the first 12 hex characters of SHA-1 of `filename|size|floor(mtimeMs)`. Renaming or re-saving a video gives it a new id; a sidecar `work_id: "<old id>"` links it back to its existing work folder.

### Pipeline

`run` (and **Process** in the UI) executes the stages in order. Each stage records a hash of its inputs in `work/<id>/stages.json`, chained so that a change upstream invalidates everything downstream. Unchanged stages are skipped; `--force <stage>` re-runs one. Review edits (bounds, titles, status) survive a re-cut.

| Stage | Output in `work/<video_id>/` | Notes |
|---|---|---|
| ingest | `proxy.mp4`, `audio.wav`, `meta.json` | one ffmpeg pass; proxy at most 720p (never upscaled), 16 kHz mono audio |
| detect | `signals/<detector>.f32` + `.json`, `transcript.json` | one score per second in [0,1] per detector: `audio_energy`, `transcript` (whisper.cpp, keyword hits and speech-rate spikes), `scene_cuts`; `scoreboard_ocr` (football) and `game_action` (lol) where the profile enables them |
| fuse | `candidates.json`, `fused.f32` | weighted sum, smoothed over `window_s`, peaks at least `min_peak_distance_s` apart; project interest weights apply here |
| cut | `clips.json` | with a transcript, starts and ends on sentence and pause boundaries within `min_len_s`..`max_len_s`; otherwise `[peak - pre_s, peak + post_s]` |
| reframe | `reframe/<clip>.json` | `blur_pad` (card layout; switches to the split layout when burned-in text sits where captions go), `split`, `split_face`, `face_track`, `action_track`, `ball_track` |
| caption | `captions/<clip>.ass` | up to `max_words_per_line` words per line, the current word pops, important words in `highlight_color` |
| render | `clips/<clip>.mp4`, `.jpg`, `.meta.json` | from the original source, 1080x1920, 30 fps, x264 CRF 20, AAC, faststart; captions, music and B-roll mixed in |

Clip sets (one per project interest preset) are computed into `work/<id>/` without rendering; a set clip renders when it is approved.

See [ROADMAP.md](ROADMAP.md) for milestones.
