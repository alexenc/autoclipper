# Frequently asked questions

### How long does processing take?

It depends on the length of the video and on the PC. Transcription takes most of the time.

- On the development PC (NVIDIA GPU), a podcast episode took about 1 to 8 minutes to transcribe and score, then usually 1 to 2 minutes to render its 10 clips.
- Without an NVIDIA GPU, transcription runs on the CPU and takes much longer. Start long videos before a break.

Pressing **Process** again on a processed video is quick: finished stages are not repeated.

### Can I keep working while a video processes?

Yes. You can review another video, and you can add more videos. Heavy jobs (processing, rendering) run one at a time and wait for each other. The video being processed shows "video is busy" if you try to change it.

### Can two people use clipper at the same time?

Not on the same install over the network: the review UI only accepts connections from the PC it runs on. Each editor installs clipper on their own PC (see [INSTALL.md](../INSTALL.md#installing-on-a-second-pc)). To share project rules, copy `projects.json` between the PCs. Two browser tabs on the same PC work, but don't edit the same clip in both.

### Where are my clips?

- **Exported clips:** `exports\<Project>\approved\` in the clipper folder. **⬇ Export approved** → **Open folder** takes you there.
- **A single clip:** **⬇ Download** saves it to your Downloads folder.
- **All rendered clips, approved or not:** `work\<video_id>\clips\`. These files are replaced on every re-render, so hand over the exported copies instead.

### Why is a clip missing from the export?

The export only takes clips that are **approved** and rendered with their latest changes. A clip that shows **needs render** is skipped: re-render it, then export again. The export dialog lists skipped clips and why.

### Does clipper upload my videos anywhere?

No, not by itself. Processing, transcription and rendering all run on your PC. Data leaves it only when you use one of these:

- **＋ Add video** with a YouTube link (downloads from YouTube)
- stock search and B-roll (search words to Pixabay or Pexels)
- **⇪ Upload…** (the clip goes to the account you connected, only when you click Upload)
- the Claude features: virality score, Optimize to 90+, Motion studio (stills and transcript of the clip go to Claude)

### Can I run it on a laptop without an NVIDIA GPU?

Yes. Everything works; transcription is slower. If transcription fails to start on such a laptop, install the CPU build of whisper:

```bash
.\setup.bat -Cpu
```

Plan for the disk space too: about 6 GB, plus your videos.

### Which video files can I use?

`.mp4`, `.mkv`, `.mov` and `.webm`, copied into the `videos` folder. Horizontal 16:9 videos work best. YouTube links download at up to 1080p. Make sure you have the rights to clip the video.

### I renamed a video and its clips are gone. What happened?

Clipper recognises a video by its file name, size and modified date. A renamed or re-saved file looks like a new video. Rename it back, or link it to its old work: see `work_id` in [CONFIGURATION.md](CONFIGURATION.md#per-video-settings-sidecar).

### How do I update clipper?

Close clipper, back up (see below), then follow [INSTALL.md](../INSTALL.md#updating). With git it is:

```bash
git pull
npm install
```

Your videos, clips, exports, projects and keys are not touched by an update.

### How do I back up my work?

Close clipper, then copy these from the clipper folder:

| What | Why |
|---|---|
| `projects.json` | your projects and their rules |
| `videos\*.yaml` | which project and profile each video belongs to |
| `work\` | the clip lists and your review decisions (large: it includes renders) |
| `exports\` | the delivered clips |
| `.env` and `.secrets\` | keys and upload sign-ins; keep this copy private |

`videos\` itself (the source videos) is worth backing up if you can't download them again. `tools\` can always be downloaded again with `setup.bat`.

### How do I free disk space?

- Delete old exports you have delivered from `exports\`.
- Delete source videos you are done with from `videos\`, together with their `.yaml` file.
- Each video's work folder is `work\<video_id>\` (find the id with `npm run clipper -- scan`). Deleting it frees the space but loses that video's clips and review decisions.

### The page says a tool is missing. What do I do?

Run `setup.bat` again, then restart clipper with `start.bat`. To see exactly what is missing and how to fix it:

```bash
npm run clipper -- doctor
```

More fixes are in [INSTALL.md](../INSTALL.md#troubleshooting).

### Do I need a Claude subscription?

Only for the Advanced features that use Claude: the virality score, Optimize to 90+ and Motion studio. Clipping, reviewing, exporting and uploading work without one.

### Can clipper post to YouTube and TikTok publicly?

Uploads are private until Google or TikTok audit the app you created for clipper. Make them public afterwards in YouTube Studio or the TikTok app. Details are in [UPLOAD.md](UPLOAD.md).
