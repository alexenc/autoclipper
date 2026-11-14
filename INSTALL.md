# Installing clipper

Clipper turns long videos (podcasts, streams, matches) into vertical 9:16 shorts. It includes a review UI, B-roll, music, export and uploads to YouTube Shorts and TikTok. Everything runs on your own machine.

These steps are written for Windows 10 and 11. Use the **Easy install** unless you have a reason not to.

## Easy install

1. Put the clipper folder somewhere with a short path and no special characters, for example `C:\clipper`. Make sure the disk has about 6 GB free.
2. Double-click `setup.bat`.
3. Wait. It does everything below, then prints a check list:
   - downloads a portable Node.js, ffmpeg, whisper.cpp with its model (about 1.6 GB), yt-dlp and the face model into `tools\`
   - runs `npm install`
   - creates `.env` from `.env.example` (only if there is no `.env` yet)
   - runs the doctor (`npm run clipper -- doctor`), which lists **Required**, **Optional tools** and **Optional features**, with a fix line for anything missing
4. If everything under **Required** is ok, double-click `start.bat`. The review UI opens at <http://localhost:8765>.

You can run `setup.bat` again at any time. It is the fix for most "tool not found" problems.

### Setup options

Run these from a terminal in the clipper folder (right-click the folder background, **Open in Terminal**):

```bash
.\setup.bat -SkipModel     # skip the 1.6 GB whisper model (for example, you will copy it from another PC)
.\setup.bat -Cpu           # get the CPU build of whisper.cpp (no NVIDIA GPU, or the GPU build fails)
.\setup.bat -Football      # also get the Tesseract data for the football profile
.\setup.bat -DryRun        # only show what would be downloaded and changed
```

### Starting clipper every day

Double-click `start.bat`. Keep its window open while you work: closing it stops the review UI. To stop clipper, press `Ctrl+C` in that window or close it.

## Manual install

Use this if `setup.bat` can't run on your PC, or on macOS and Linux (same steps; install the tools with your package manager and use `/` in paths).

### 1. Requirements

| What | Needed for | Where it goes |
|---|---|---|
| **Node.js 22+** | everything | on PATH, or unzipped into `tools/node` |
| **ffmpeg + ffprobe** | everything | on PATH, `FFMPEG_PATH`/`FFPROBE_PATH`, or `tools/ffmpeg/bin` |
| **whisper.cpp** (`whisper-cli`) + model | transcripts, captions, transcript-based cuts | `tools/whisper` + `tools/whisper-models` |
| **yt-dlp** | "Add video" from a YouTube link | `tools/yt-dlp/yt-dlp.exe` |
| UltraFace ONNX model | face-aware vertical framing | `tools/models/ultraface-rfb-320.onnx` |
| Tesseract `eng.traineddata` | football profile only (reading the score) | `tools/tessdata/eng.traineddata` |
| multilingual-e5-small (optional) | better "Meaning" search inside a video | `tools/models/multilingual-e5-small/` |
| NVIDIA GPU + CUDA 12 driver | optional, makes whisper much faster | — |

`tools/` is git-ignored, so each machine downloads its own copies.

### 2. Get the code and install packages

```bash
git clone <your-repo-url> clipper
cd clipper
npm install
```

To use a portable Node from `tools/node` instead of a system install, add it to PATH in each new PowerShell window:

```bash
$env:Path = "$PWD\tools\node;$env:Path"
```

### 3. Download the tools

1. **Node.js:** <https://nodejs.org/en/download>. Pick the Windows *.zip* (x64) and unzip it so `tools/node/node.exe` exists. You can skip this if Node 22+ is already installed.
2. **ffmpeg:** <https://www.gyan.dev/ffmpeg/builds/> ("release essentials" zip). Unzip it so that `tools/ffmpeg/bin/ffmpeg.exe` and `ffprobe.exe` exist.
3. **whisper.cpp:** <https://github.com/ggml-org/whisper.cpp/releases>.
   - With an NVIDIA GPU, download `whisper-cublas-12.*-bin-x64.zip`; without one, download `whisper-bin-x64.zip`.
   - Unzip it into `tools/whisper/` so that `tools/whisper/whisper-cli.exe` exists.
4. **Whisper model:** download `ggml-large-v3-turbo.bin` (about 1.6 GB) from <https://huggingface.co/ggerganov/whisper.cpp/tree/main> into `tools/whisper-models/`.
5. **yt-dlp:** download `yt-dlp.exe` from <https://github.com/yt-dlp/yt-dlp/releases/latest> into `tools/yt-dlp/`.
6. **Face model:** get `version-RFB-320.onnx` from the ONNX Model Zoo (UltraFace, <https://github.com/onnx/models>). Save it as `tools/models/ultraface-rfb-320.onnx`.
7. **Football profile only:** download `eng.traineddata` from <https://github.com/tesseract-ocr/tessdata_fast> into `tools/tessdata/`.
8. **Optional, meaning search:** from <https://huggingface.co/Xenova/multilingual-e5-small>, save `onnx/model_quantized.onnx` as `tools/models/multilingual-e5-small/model_quantized.onnx` and `tokenizer.json` as `tools/models/multilingual-e5-small/tokenizer.json`. Without it, search still works with words and built-in topic lists.

When you're done, `tools/` looks like this:

```
tools/
  node/node.exe
  ffmpeg/bin/ffmpeg.exe, ffprobe.exe
  whisper/whisper-cli.exe (+ its .dll files)
  whisper-models/ggml-large-v3-turbo.bin
  yt-dlp/yt-dlp.exe
  models/ultraface-rfb-320.onnx
  models/multilingual-e5-small/model_quantized.onnx, tokenizer.json   (optional)
  tessdata/eng.traineddata                                            (football only)
```

Check that everything was found:

```bash
npm run clipper -- doctor
```

### 4. Settings and keys (`.env`)

```bash
Copy-Item .env.example .env
```

Every key is optional. Fill in only the ones for features you use. `.env.example` groups them by feature, with one comment line each.

| Key | Enables | Get it at |
|---|---|---|
| `PIXABAY_API_KEY` / `PEXELS_API_KEY` | stock B-roll downloads and per-clip stock search | <https://pixabay.com/api/docs/>, <https://www.pexels.com/api/> |
| `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET` | uploading to YouTube Shorts | see [docs/UPLOAD.md](docs/UPLOAD.md) |
| `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET` | uploading to TikTok | see [docs/UPLOAD.md](docs/UPLOAD.md) |
| `CLAUDE_CODE_OAUTH_TOKEN` | virality score, Optimize to 90+, Motion studio, on your Claude subscription | run `claude setup-token` after installing Claude Code from <https://claude.com/claude-code> |
| `CLAUDE_CODE_BIN` | only if `claude.exe` isn't found automatically | — |

Signing in once by running `claude` in a terminal works too; then `CLAUDE_CODE_OAUTH_TOKEN` can stay empty.

Restart clipper (close the `start.bat` window and start it again) after you change `.env`.

`.env` and `.secrets/` (upload sign-in tokens) are git-ignored. Never commit or share them.

### 5. Media that isn't in git

- **Stock B-roll:** `stock/library.json` records each clip's source and licence, but the video files aren't in the repo. With a Pixabay or Pexels key in `.env`, download a library with:

  ```bash
  npm run clipper -- stock fetch
  ```

  If you add your own files to `stock/<topic>/`, register them with:

  ```bash
  npm run clipper -- stock import
  ```

- **Music:** `music/tracks.json` records the CC0 tracks with their source links. Download the files from those links into `music/` under the file names listed. Without them, clips simply have no music.
- **Videos, work files and exports** (`videos/`, `work/`, `exports/`) stay local.
- **Projects:** `projects.json` (your projects and their upload rules) also stays local. The UI creates it the first time you add a project.

### 6. Run it

Start the review UI:

```bash
npm run clipper -- serve
```

Open <http://localhost:8765>. From there you can:

- add a YouTube link or copy a video into `videos/`
- **Process** it, then review, trim, approve and export or upload the clips

Command-line use:

```bash
npm run clipper -- scan                  # list videos in videos/
npm run clipper -- run --video <name|id> # process one video
npm run clipper -- export                # copy approved clips to exports/
npm run clipper -- auth status           # YouTube / TikTok connection status
```

### 7. Check the install

```bash
npm run typecheck
npm test
```

The tests make their own small synthetic videos with ffmpeg, so they need ffmpeg but none of your media.

## Installing on a second PC

Every PC has its own install, videos and work files. Clipper can't be shared over the network.

1. Copy or clone the clipper folder to the new PC, **without** `tools\`, `node_modules\`, `videos\`, `work\` and `exports\` (or with `tools\`, to skip the downloads).
2. Run `setup.bat` on the new PC.
3. Copy `.env` from the first PC if the new one should use the same stock and upload keys.
4. Copy `projects.json` if the new PC should have the same projects and rules.
5. Copy the music files in `music\` (or download them from `music/tracks.json`).
6. Connect the upload accounts again on the new PC (see [docs/UPLOAD.md](docs/UPLOAD.md)).

## Updating

Close clipper first, and make a backup (see [docs/FAQ.md](docs/FAQ.md#how-do-i-back-up-my-work)).

With git:

```bash
git pull
npm install
npm run clipper -- doctor
```

With a zip:

1. Unzip the new version into a new folder.
2. Copy these from the old folder into the new one: `videos\`, `work\`, `exports\`, `tools\`, `music\`, `stock\`, `projects.json`, `.env`, `.secrets\`.
3. Run `setup.bat` in the new folder. It keeps the tools that are already there and runs `npm install`.
4. When the new folder works, delete the old one.

## Moving an install

The whole folder is portable: all tool paths are relative to it.

1. Close clipper.
2. Copy or move the whole folder (File Explorer or `robocopy` both keep file dates).
3. Double-click `start.bat` in the new place.

Keep the video files' names and dates unchanged. Clipper recognises a video by its file name, size and modified date. A renamed or re-saved video looks like a new video and loses its clips (see [docs/CONFIGURATION.md](docs/CONFIGURATION.md#per-video-settings-sidecar) for `work_id`, which links it back).

## Uninstalling

1. Close clipper.
2. Copy anything you want to keep out of `exports\` (and `videos\`).
3. Delete the clipper folder.

Clipper keeps its tools and data inside its folder. Claude Code, if you installed it, is uninstalled separately.

## Troubleshooting

- **`npx`/`npm` not recognized:** Node isn't on PATH. Use `start.bat`, or run the `$env:Path` line from step 2 of the manual install.
- **`setup.bat` closes at once, or says running scripts is disabled:** PowerShell's execution policy blocks `scripts\setup.ps1`. Run it this way from a terminal in the clipper folder:

  ```bash
  powershell -NoProfile -ExecutionPolicy Bypass -File scripts\setup.ps1
  ```

  This changes nothing on the system; it only allows this one run.
- **Antivirus removed `yt-dlp.exe` or `ffmpeg.exe`:** some antivirus products quarantine them by mistake. Restore the file from the quarantine, add the clipper `tools\` folder as an exception, then run `setup.bat` again. The doctor shows which file is missing.
- **`EADDRINUSE` ("address already in use") when starting, or the page doesn't open:** clipper is probably already running in another window; use that one. If another program uses the port, start clipper on a different one and open <http://localhost:8766>:

  ```bash
  npm run clipper -- serve --port 8766
  ```

- **No GPU found:** the doctor says "no NVIDIA GPU" on PCs without an NVIDIA card. That's fine: clipper works, transcription is just slower. If the PC has an NVIDIA card, update its driver from <https://www.nvidia.com/Download/index.aspx> and run the doctor again. If transcription fails to start on a PC without an NVIDIA card, install the CPU build:

  ```bash
  .\setup.bat -Cpu
  ```

- **Whisper model download was interrupted:** delete the partial file `tools\whisper-models\ggml-large-v3-turbo.bin` and run `setup.bat` again. The finished file is about 1.6 GB; a smaller one is incomplete.
- **"video is busy":** something is already working on that video (processing, a render, or `clipper run` in another window). Wait for the progress bar in the top bar to finish, then try again. If clipper was closed in the middle of a job, the lock is released by itself when it starts again.
- **"YouTube is asking this machine to sign in":** download the video yourself with your browser's cookies, then press Process in the UI:

  ```bash
  tools\yt-dlp\yt-dlp.exe --cookies-from-browser chrome -f "bv*[height<=1080]+ba/b" --merge-output-format mp4 --ffmpeg-location tools\ffmpeg\bin -o "videos/%(title)s [%(id)s].%(ext)s" "<url>"
  ```

  Close Chrome first. If Chrome refuses, use `firefox` instead.
- **A download left separate `.f399.mp4` and `.f251.webm` files:** yt-dlp couldn't find ffmpeg to merge them. Add `--ffmpeg-location tools\ffmpeg\bin` as in the command above.
- **EPERM when re-rendering:** the clip is open in a video player. Close the player and try again.
