# Installing clipper

Clipper turns long videos (podcasts, streams, matches) into vertical 9:16 shorts. It includes a review UI, B-roll, music, export and uploads to YouTube Shorts and TikTok. Everything runs on your own machine.

These steps are written for Windows with PowerShell. On macOS and Linux they're the same, except you install the tools with your package manager and use `/` in paths.

## 1. Requirements

| What | Needed for | Where it goes |
|---|---|---|
| **Node.js 22+** | everything | on PATH, or unzipped into `tools/node` |
| **ffmpeg + ffprobe** | everything | on PATH, `FFMPEG_PATH`/`FFPROBE_PATH`, or `tools/ffmpeg/bin` |
| **whisper.cpp** (`whisper-cli`) + model | transcripts, captions, transcript-based cuts | `tools/whisper` + `tools/whisper-models` |
| **yt-dlp** | "Add video" from a YouTube link | `tools/yt-dlp/yt-dlp.exe` |
| UltraFace ONNX model | face-aware vertical framing | `tools/models/ultraface-rfb-320.onnx` |
| Tesseract `eng.traineddata` | football profile only (reading the score) | `tools/tessdata/eng.traineddata` |
| NVIDIA GPU + CUDA 12 driver | optional, makes whisper much faster | — |

`tools/` is git-ignored, so each machine downloads its own copies.

## 2. Get the code and install packages

```bash
git clone <your-repo-url> clipper
cd clipper
npm install
```

To use a portable Node from `tools/node` instead of a system install, add it to PATH in each new PowerShell window:

```bash
$env:Path = "$PWD\tools\node;$env:Path"
```

## 3. Download the tools

1. **Node.js:** <https://nodejs.org/en/download>. Pick the Windows *.zip* (x64) and unzip it so `tools/node/node.exe` exists. You can skip this if Node 22+ is already installed.
2. **ffmpeg:** <https://www.gyan.dev/ffmpeg/builds/> ("release essentials" zip). Unzip it so that `tools/ffmpeg/bin/ffmpeg.exe` and `ffprobe.exe` exist.
3. **whisper.cpp:** <https://github.com/ggml-org/whisper.cpp/releases>.
   - With an NVIDIA GPU, download `whisper-cublas-12.*-bin-x64.zip`; without one, download `whisper-bin-x64.zip`.
   - Unzip it into `tools/whisper/` so that `tools/whisper/whisper-cli.exe` exists.
4. **Whisper model:** download `ggml-large-v3-turbo.bin` (about 1.6 GB) from <https://huggingface.co/ggerganov/whisper.cpp/tree/main> into `tools/whisper-models/`.
5. **yt-dlp:** download `yt-dlp.exe` from <https://github.com/yt-dlp/yt-dlp/releases/latest> into `tools/yt-dlp/`.
6. **Face model:** get `version-RFB-320.onnx` from the ONNX Model Zoo (UltraFace, <https://github.com/onnx/models>). Save it as `tools/models/ultraface-rfb-320.onnx`.
7. **Football profile only:** download `eng.traineddata` from <https://github.com/tesseract-ocr/tessdata_fast> into `tools/tessdata/`.

When you're done, `tools/` looks like this:

```
tools/
  node/node.exe
  ffmpeg/bin/ffmpeg.exe, ffprobe.exe
  whisper/whisper-cli.exe (+ its .dll files)
  whisper-models/ggml-large-v3-turbo.bin
  yt-dlp/yt-dlp.exe
  models/ultraface-rfb-320.onnx
  tessdata/eng.traineddata
```

Check that everything was found:

```bash
npm run clipper -- doctor
```

## 4. Settings and keys (`.env`)

```bash
Copy-Item .env.example .env
```

Every key is optional. Fill in only the ones for features you use:

| Key | Enables | Get it at |
|---|---|---|
| `PIXABAY_API_KEY` / `PEXELS_API_KEY` | stock B-roll downloads | <https://pixabay.com/api/docs/>, <https://www.pexels.com/api/> |
| `YOUTUBE_CLIENT_ID` / `YOUTUBE_CLIENT_SECRET` | uploading to YouTube Shorts | see [docs/UPLOAD.md](docs/UPLOAD.md) |
| `TIKTOK_CLIENT_KEY` / `TIKTOK_CLIENT_SECRET` | uploading to TikTok | see [docs/UPLOAD.md](docs/UPLOAD.md) |
| `ANTHROPIC_API_KEY` | optional LLM judge | <https://console.anthropic.com/> |

`.env` and `.secrets/` (upload sign-in tokens) are git-ignored. Never commit them.

## 5. Media that isn't in git

- **Stock B-roll:** `stock/library.json` records each clip's source and licence, but the video files aren't in the repo. Download a library with:

  ```bash
  npm run clipper -- stock fetch
  ```

  If you add your own files to `stock/<topic>/`, register them with `stock import`.
- **Music:** `music/tracks.json` records the CC0 tracks with their source links. Download the files from those links into `music/` under the file names listed. Without them, clips simply have no music.
- **Videos, work files and exports** (`videos/`, `work/`, `exports/`) stay local.
- **Projects:** `projects.json` (your projects and their upload rules) also stays local. The UI creates it the first time you add a project.

## 6. Run it

Start the review UI:

```bash
npm run clipper -- serve
```

Open <http://localhost:8765>. From there you can:

- add a YouTube link or drop a video into `videos/`
- **Process** it, then review, trim, approve and export or upload the clips

Command-line use:

```bash
npm run clipper -- scan                  # list videos in videos/
npm run clipper -- run --video <name|id> # process one video
npm run clipper -- export                # copy approved clips to exports/
npm run clipper -- auth status           # YouTube / TikTok connection status
```

## 7. Check the install

```bash
npm run typecheck
npm test
```

The tests make their own small synthetic videos with ffmpeg, so they need ffmpeg but none of your media.

## Troubleshooting

- **`npx`/`npm` not recognized:** Node isn't on PATH. Run the `$env:Path` line from step 2.
- **"YouTube is asking this machine to sign in":** download the video yourself with your browser's cookies, then press Process in the UI:

  ```bash
  tools\yt-dlp\yt-dlp.exe --cookies-from-browser chrome -f "bv*[height<=1080]+ba/b" --merge-output-format mp4 --ffmpeg-location tools\ffmpeg\bin -o "videos/%(title)s [%(id)s].%(ext)s" "<url>"
  ```

  Close Chrome first. If Chrome refuses, use `firefox` instead.
- **A download left separate `.f399.mp4` and `.f251.webm` files:** yt-dlp couldn't find ffmpeg to merge them. Add `--ffmpeg-location tools\ffmpeg\bin` as in the command above.
- **EPERM when re-rendering:** the clip is open in a video player. Close the player and try again.
