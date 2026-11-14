# Clipper user guide

This guide is for editors. It covers the whole job: get a video in, let clipper find the moments, check and fix each clip, and hand the finished shorts over.

Clipper runs in your browser at <http://localhost:8765>. Start it by double-clicking `start.bat` in the clipper folder, and keep that window open while you work. If something is not installed yet, see [INSTALL.md](../INSTALL.md).

## Contents

1. [The screen](#the-screen)
2. [Projects](#projects)
3. [Add a video](#add-a-video)
4. [Process a video](#process-a-video)
5. [Read the clip list](#read-the-clip-list)
6. [Trim a clip](#trim-a-clip)
7. [Title and headline](#title-and-headline)
8. [Framing](#framing)
9. [Captions](#captions)
10. [Music](#music)
11. [Approve, reject, re-render](#approve-reject-re-render)
12. [Export](#export)
13. [Upload to Shorts and TikTok](#upload-to-shorts-and-tiktok)
14. [Find moments with search](#find-moments-with-search)
15. [Clip sets and interest presets](#clip-sets-and-interest-presets)
16. [Keyboard shortcuts](#keyboard-shortcuts)
17. [Advanced features](#advanced-features)

## The screen

- **Top bar:** project, video, **Process**, **＋ Add video**, **⬇ Export approved**, the **Simple / Advanced** switch and a progress bar while something is running.
- **Left:** the clip list, with search above it.
- **Middle:** the player, the range strip (where the clip sits in the source video) and the score timeline of the whole video.
- **Right:** the controls for the selected clip.

**Simple** mode shows only what you need for clipping. The basic B-roll switch is in both modes. **Advanced** adds stock search for B-roll, intros and animations, Motion studio, the highlights timeline, the virality score and the optimize loop (see [Advanced features](#advanced-features)).

If a required tool is missing, a banner at the top says so. Run `setup.bat` again, then restart clipper.

## Projects

A project groups the videos of one client or show. Each project has its own rules: title variations, hashtags, export file names, music level. Exports go to a folder named after the project.

- **Create a project:** open the project list in the top bar and pick **＋ New project…**.
- **Show one project's videos:** pick it in the project list. **All projects** shows everything.
- **Move a video to another project:** select the video, then use the list right next to the video list.
- **Change a project's rules:** click **⚙ Project settings**. See [CONFIGURATION.md](CONFIGURATION.md#project-settings) for every field.
- **Delete a project:** in **⚙ Project settings**, under **Videos**, pick where its videos go and click **Delete project**. Video files, clips and exports are kept.

## Add a video

### From YouTube

1. Click **＋ Add video**.
2. Paste the link (`youtube.com/watch?v=…`, `youtu.be/…` or `/shorts/…`).
3. Pick the **Project** and the **Profile** (see below).
4. Optional: type the **Language** (`es`, `en`…). Leave it empty to detect it automatically.
5. Leave **Process after download** ticked to start processing as soon as the download is done.
6. Click **Download**.

Videos download at up to 1080p into the `videos` folder. Make sure you have the rights to clip the video. Up to 3 downloads can run at once.

### From a file

1. Copy the video file (`.mp4`, `.mkv`, `.mov` or `.webm`) into the `videos` folder inside the clipper folder.
2. Wait until the copy has finished, then reload the page (`F5`).
3. Pick the video in the video list. It is under **No project** until you move it to a project.

Don't rename a video file after processing it. Clipper recognises a video by its name, size and date, and a renamed file looks like a new video.

### Which profile

The profile tells clipper what a good moment sounds like and how long clips should be.

| Profile | Use it for |
|---|---|
| `podcast` | podcasts and interviews: 20–60 s clips, aiming at about 35 s, background music on |
| `generic` | anything else: 10–60 s clips |
| `football` | football matches (Spanish commentary) |
| `lol` | League of Legends broadcasts |

## Process a video

Select the video and click **Process**. The progress bar in the top bar shows the current stage. You can keep working on other videos meanwhile; heavy jobs wait for each other.

| Stage | What happens |
|---|---|
| ingest | makes a small working copy of the video and extracts the audio |
| detect | transcribes the speech and scores every second: loud or animated speech, attention words, camera cuts |
| fuse | combines the scores and picks the peaks |
| cut | turns each peak into a clip that starts and ends on whole sentences |
| reframe | decides the vertical framing for each clip |
| caption | writes the captions |
| render | makes the final 1080x1920 `.mp4` for each clip |

Transcription is the slow part. It is much faster on a PC with an NVIDIA graphics card.

Pressing **Process** again later is safe. Only the stages whose settings changed run again, and clips you approved or edited are kept.

## Read the clip list

Each row shows the clip's thumbnail, rank and title, then its start time in the source, its length, its **score** and its status.

- **Score:** how strongly the moment stood out, from 0 to 1. Higher is better. Clips are ranked by it.
- **Reasons** (the small chips): why it was picked. `speech 0.80` means the transcript scored high, `audio` loud or animated speech, `cuts` many camera cuts, `"dinero"` a keyword heard in the clip, `search: …` a clip you made from search. The full list is under **Why it was picked** in the controls.
- **needs render:** you changed the clip and the video file doesn't show it yet. See [Approve, reject, re-render](#approve-reject-re-render).
- **not rendered:** a clip from a clip set. It plays from the source until you approve it.

The tabs **All**, **Pending**, **Approved** and **Rejected** filter the list. The numbers show how many clips each tab has.

In **Advanced** mode, the **Highlights timeline** under the player shows where the action is. Click anywhere on it to play the source from there; **← Back to clip** (or `Esc`) returns to the clip.

## Trim a clip

Clipper's cut points are a starting point. Fix them in either of two ways.

### With the nudge buttons

Under **Start** and **End** in the controls, the buttons **−5**, **−1**, **+1** and **+5** move that edge by seconds. The keys `[` and `]` move the start by 1 s, `,` and `.` move the end by 1 s.

The line below shows the new length. **▶ Preview bounds on source** plays the new range from the original video, before you re-render.

### With the range strip

The strip under the player shows the clip as a band on the source video.

1. Drag the left or right handle to move the start or end.
2. Drag the band itself (**⇔ move**) to shift the whole clip.
3. For fine control, click a handle and use the arrow keys: 0.1 s per press, 1 s with `Shift`.
4. Zoom with **＋** and **－** (or scroll on the strip). **Fit** goes back to the normal view.

Clips must be at least 5 seconds long. Over 3 minutes, the clip no longer counts as a YouTube Short, and the length line says so.

Changes are saved straight away. The clip shows **needs render** until you re-render it.

## Title and headline

- **Title:** the clip's name in the list. It is also used for uploads and for the export file name when the project has no title variations. Press `Enter` or click elsewhere to save.
- **Headline:** text on screen for the whole clip, in layouts that show one. Put a word in `[brackets]` to highlight it.
- **Top banner:** in the card layout (whole video with a banner above it), the banner is the headline. It starts as the project's default text. Type your own for this clip, or click **Use project default** to go back.

## Framing

Pick the framing in **Framing**. It decides how a horizontal video fills a vertical screen.

| Option | What it does | Use it when |
|---|---|---|
| `blur_pad` | the whole video, uncropped, on black, with the banner above it and the brand name below; switches to `split` by itself if there is burned-in text where the captions go | the default; safe for any video |
| `face_track` | crops to the person speaking and cuts to whoever talks | one or two people on camera, and you want a full-screen face |
| `split` | the video on top, an image or motion loop below | the source already has text at the bottom (lower thirds, subtitles) |
| `split_face` | like `split`, but the top half follows the speaker | wide podcast shots with people at the edges |
| `action_track` | follows the action on screen | gameplay (used by the `lol` profile) |
| `ball_track` | the same tracker, for sports | football |

### Choosing who to frame

With `face_track`, clipper picks the speaker by watching lips and hands. When it picks the wrong person:

1. Move the yellow playhead on the range strip to the part you want to fix.
2. Click **Set in** (`I`) and **Set out** (`O`) to mark that part.
3. Click **Pick person** (`P`). Faces are marked on the player; click the one to frame.
4. Or click **Centre / wide** to hold the centre of the frame (two-shots).
5. Re-render.

Your choices are listed under the buttons and beat the automatic choice. Picking a person switches the clip to `face_track`.

### Bottom image (split layouts)

In `split` and `split_face`, the bottom half shows an image (or the video, blurred, when there is none). **🔎 Find image for this clip** searches for images that match the words in the clip; pick one. **Pick automatically** goes back to clipper's choice. Image search needs a Pixabay or Pexels key.

## Captions

Captions are on by default: 2–3 words per line, the current word pops, important words are highlighted (not in the card layout, where they stay white with a black outline). They sit above the area where TikTok and Shorts put their buttons.

Untick **Captions** to render a clip without them. The caption look for all clips is set in the profile (see [CONFIGURATION.md](CONFIGURATION.md#captions)).

Captions come from the automatic transcript, and their text can't be edited in the UI. If the words are often wrong, check that the video's language is set correctly (see [CONFIGURATION.md](CONFIGURATION.md#per-video-settings-sidecar)), then process it again.

## Music

- **Background music:** **Auto (varied per clip)**, **No music**, or a specific track. Music ducks under speech by itself.
- **Music level:** louder or quieter for this clip. The project's own level (in **⚙ Project settings**) applies on top.

Music needs the track files in the `music` folder. All tracks are CC0 (free to use); the export manifest records which track each clip uses.

## Approve, reject, re-render

- **Approve** (`A`): the clip is good. Approving a clip that has never been rendered renders it.
- **Reject** (`X`): the clip is not used. Press the same key again to put a clip back to pending.
- After a decision, clipper jumps to the next pending clip.
- **Re-render** (`R`): makes the video file again with your changes.

**needs render** (and the banner "Changes not rendered yet" over the player) means the clip's settings changed since its video file was made. Until you re-render:

- the player still shows the old version
- **Export** skips the clip
- **Upload** and **Download** are not available

Re-render after every change you want to see, then approve. If re-rendering fails with EPERM, close any video player that has the clip open.

**⬇ Download** (in the bar at the bottom of the clip panel) saves just this clip, named like the export.

## Export

1. Approve the clips you want, and make sure none says **needs render**.
2. Click **⬇ Export approved** in the top bar.
3. The dialog shows the folder, `exports\<Project>\approved\`, and the files. Click **Open folder** or **Copy path**.

How the export works:

- Clips are numbered across the whole project folder: earlier exports keep their numbers, new clips are added at the end, best score first.
- File names follow the project's **Export file name** rule, by default `{n}- {variant}`: the number, then the project's title variation for that number (or the clip's title when the project has none). For example `3- Invierte en inmobiliario desde 100 €.mp4`.
- Exporting again updates the folder: changed clips are copied again, clips you un-approved are removed.
- `manifest.csv` (the **batch.csv** button) lists every file with its clip, source video, start and end times, framing and music licence.

**Export folders with this video's clips** lists earlier export folders that contain this video.

## Upload to Shorts and TikTok

An approved, re-rendered clip can be uploaded from clipper: **⇪ Upload…** under the clip controls.

1. Check the **Title**, **Description** and **Extra hashtags**.
2. Read **What will be posted**: the project's rules are applied to the title, description and caption.
3. Pick the accounts and privacy, then click **Upload**.

The accounts must be connected first. Until YouTube or TikTok audit the app, uploads are private. Setup and limits are in [UPLOAD.md](UPLOAD.md).

## Find moments with search

Clipper's picks are not the only good moments. Search the transcript of the selected video with the box above the clip list (`/` jumps to it).

- **Meaning:** finds passages about a topic, even with other words (for example "cuando habla de dinero").
- **Words:** exact words, accents ignored. Use `"quoted phrase"` for a phrase and `invers*` for any ending.
- **❓ Questions:** questions people ask. **🔢 Numbers:** figures, amounts and percentages. Type to narrow them down.
- **Best / Time:** sort by best match or in video order.

Each result offers:

- **▶ 0:00** plays the source from there
- **in #3** opens the clip that already contains this moment
- **✂ New clip here** makes a new clip that starts on this sentence and ends on a sentence; it joins the list as pending and renders when you approve or re-render it
- **⇤ #n starts here** / **#n ends here ⇥** move the selected clip's start or end to this passage

Search results also show as ticks on top of the score timeline.

## Clip sets and interest presets

Each project can have **interest presets**: what counts as a good moment for this client. Set them in **⚙ Project settings** under **Clip interests**.

- Each topic has a weight from 0 to 10: 0 = ignore, 5 = normal, 10 = double.
- Built-in topics: Expressiveness (loud, animated speech), Hooks (attention words), Stories, Facts & numbers, Economy, Places. Add words to a topic, or add your own topic with **＋ Add topic**.
- One preset is **Used by Process**: it decides which clips land in the review list.

Every preset finds its own **clip set** in each video, without rendering. Pick a set in the **Clips** list above the search box:

- **Review list (approved + processed):** the normal list.
- **Set: <name>:** what that preset finds. Its clips show **not rendered** and play from the source.
- **All sets:** everything, with a chip naming the preset that found each clip.

Approve or edit a set clip to add it to the review list; approving renders it.

## Keyboard shortcuts

Shortcuts don't work while you type in a text field.

| Key | Action |
|---|---|
| `J` / `K` | next / previous clip |
| `A` | approve (again: back to pending) |
| `X` | reject (again: back to pending) |
| `R` | re-render |
| `[` / `]` | start −1 s / +1 s |
| `,` / `.` | end −1 s / +1 s |
| `I` / `O` | framing: set in / set out at the playhead |
| `P` | framing: pick the person to frame |
| `/` | search this video |
| `Esc` | back to the clip; cancel picking a person |
| `<` / `>` | playback speed down / up (1×, 1.25×, 1.5×, 2×) |
| `←` / `→` on a range handle | move that edge 0.1 s (`Shift`: 1 s) |
| `←` / `→` on the playhead | move the playhead 1 s (`Shift`: 5 s) |

## Advanced features

Switch the top bar to **Advanced** to see these. The Claude features (virality score and optimize) need Claude Code installed and signed in with a Claude subscription; see [INSTALL.md](../INSTALL.md#4-settings-and-keys-env).

### Stock B-roll

Tick **Stock B-roll** to cut away to short stock clips when the speaker says a matching word (verbs first, then nouns). Captions get bigger while a cutaway is on screen.

- **Density:** cutaways per clip, from 0 (hook only) to 6.
- **Insert at 2–3 s:** one extra cutaway right after the opening line, to hold attention.
- **🔎 Find stock for this clip:** searches Pixabay or Pexels for the words in this clip (add your own words too). Up to 3 new clips per word; you approve which ones join the library.

B-roll needs a stock library (`npm run clipper -- stock fetch`) and a Pixabay or Pexels key. Re-render to see it.

### Intros

**Intro preset** draws an animated intro over the speaker for the first 1–4 seconds: the first line as moving text, a punch-in on the video, and the project's mentions and YouTube channel. Pick the preset and the length, then **▶ Preview the first seconds**. Captions start where the intro ends. Re-render to apply.

The **Mascot intro** and **Animations** boxes belong to the brand mascot system and are not part of the clipping workflow.

### Virality score

Pick a platform (TikTok, Shorts or Reels) and click **🔥 Virality score**. Claude watches the rendered clip and gives a score from 0 to 100, with sub-scores and concrete fixes, in **Virality report**. It takes 1–2 minutes and you can keep editing meanwhile. "older render" on the score means the clip was re-rendered since: score it again.

### Optimize to 90+

**🎯 Optimize to 90+** repeats: score, let Claude edit the clip from the fixes (cut points, title, hook texts, intro, captions, B-roll), re-render, score again. It stops when two scores in a row reach 90, or after 4 rounds, and keeps the best version. Each round takes about 3–4 minutes. **Stop** ends it early. Check the result before you approve it.

### Motion studio

**🎬 Motion studio** makes looping animations with Claude for the bottom half of split clips. Describe the loop, click **✨ Create with Claude**, and pick it later under **Motion loop** in the clip's bottom image box.
