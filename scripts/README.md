# scripts

Windows helpers for installing and running clipper without developer tools.

| File | What it does |
|---|---|
| `..\setup.bat` → `setup.ps1` | Downloads everything into `tools\` (portable Node 22, ffmpeg, whisper.cpp, the whisper model, yt-dlp, the face model), runs `npm install`, creates `.env` and `videos\`, then runs `clipper doctor`. Safe to re-run: anything already present is skipped. |
| `..\start.bat` → `start.ps1` | Starts the review UI on <http://localhost:8765> and opens the browser. If it's already running, it just opens the browser. Close the window (or Ctrl+C) to stop. |

`setup.bat` options (add them after the name, e.g. in a terminal: `setup.bat -SkipModel`):

- `-SkipModel` skip the 1.6 GB whisper model
- `-Cpu` use the CPU whisper build even if an NVIDIA GPU is present
- `-Football` also download Tesseract `eng.traineddata` (football profile)
- `-UpdatePackages` re-run `npm install` (after updating the code)
- `-DryRun` only print what would be downloaded and where

`start.bat` options: `-Port <n>`, `-NoBrowser`.

Downloads come only from nodejs.org, gyan.dev (or its GitHub mirror), GitHub releases and huggingface.co. If a download fails, setup prints the manual link from [INSTALL.md](../INSTALL.md), continues, and lists the failures at the end.
