# Configuration

Clipper has three levels of settings:

| Level | Where | Applies to | Edited in |
|---|---|---|---|
| Profile | `profiles\<name>.yaml` | every video that uses the profile | a text editor |
| Per-video settings (sidecar) | `videos\<video name>.yaml` | one video | mostly the UI; a text editor for extras |
| Project settings | `projects.json` | every video in a project | the UI: **⚙ Project settings** |

Per-video settings override the profile. Project settings cover titles, uploads, export names, the card layout, music level and interests.

After changing a profile or a sidecar, select the video and press **Process** again. Only the stages affected by the change run again, and your review decisions (approvals, trims, titles) are kept.

## Profiles

A profile describes a kind of video: what makes a moment worth clipping, how long clips are, how they are framed and captioned. A video gets the profile picked when it was added (or `generic`).

### Profiles that ship with clipper

| Profile | For | Clip length | Clips per video | Notes |
|---|---|---|---|---|
| `podcast` | podcasts, interviews, business talk (Spanish and English) | 20–60 s, aims at 35 s | 10 | music on; peaks at least 75 s apart |
| `generic` | anything else | 10–60 s | 10 | no music |
| `football` | football matches with Spanish commentary | 8–45 s | 10 | reads the score bug (needs `setup.bat -Football`) |
| `lol` | League of Legends broadcasts | 15–50 s, cut around the fight | 15 | follows the action instead of faces |

`profiles\reels\` holds explainer-reel scripts for the Animations studio. They are not clip profiles.

### Making your own profile

Don't edit the shipped profiles in place: an update may replace them. Copy one instead.

1. In the `profiles` folder, copy `podcast.yaml` to a new name, for example `agency-podcast.yaml`.
2. Open the copy in a text editor (Notepad is fine) and change the first line to `name: agency-podcast`.
3. Change the settings below.
4. Reload the review page. The new profile shows up in the **Profile** list of **＋ Add video**.

If a setting is wrong, processing stops with a message that names the file and the setting.

### Settings an agency usually changes

Only these are listed here; every other key keeps its default. The names below are exactly as they appear in the YAML file.

#### Language

```yaml
language: es        # es, en, ...; null = detect automatically
```

Setting the language helps transcription and punctuation. Usually you set it per video instead (see the sidecar below).

#### Clip length and number of clips

```yaml
boundaries:
  min_len_s: 20       # shortest clip, seconds
  max_len_s: 60       # longest clip, seconds
  target_len_s: 35    # preferred length; clips close to it score a little higher
  top_n: 10           # how many clips Process puts in the review list
fusion:
  min_peak_distance_s: 75   # two clips' peaks are at least this far apart
```

`boundaries.mode` is `auto` (cut on sentences when there is a transcript), `transcript` (always on sentences) or `fixed` (from `pre_s` seconds before the peak to `post_s` seconds after it, for action without speech).

#### Default framing

```yaml
reframe:
  strategy: blur_pad    # blur_pad | face_track | split | split_face | action_track | ball_track
  split_face: true      # when a clip switches to the split layout, follow the speaker in the top half
```

`blur_pad` is the card layout: the whole video on black, with a banner above it and the brand name below. It switches to the split layout by itself when it finds burned-in text where the captions go; `auto_split: false` turns that off. Editors can change the framing per clip in the UI (see [USER-GUIDE.md](USER-GUIDE.md#framing)).

#### Captions

```yaml
captions:
  enabled: true
  font: Arial Black
  font_size: 78
  uppercase: false
  max_words_per_line: 3     # 1-8
  highlight_color: "#FFE600"
  highlight_ratio: 0.4      # roughly this share of lines get one highlighted word
  margin_v: 560             # distance from the bottom edge, px at 1080x1920 (keeps clear of the app buttons)
```

The font must be installed on the PC. In the card layout, captions stay white with a black outline and have no highlighted words.

#### Music

```yaml
music:
  enabled: true
  track: auto        # auto = varied per clip, or a file name from music/tracks.json
  volume_db: -38     # level with nobody speaking (-60 to -10); it ducks about 10 dB more under speech
  fade_s: 1
```

Each project and each clip can still make the music louder or quieter in the UI.

#### B-roll

```yaml
broll:
  enabled: false      # stock cutaways for every clip (editors can switch it per clip)
  max_inserts: 3      # cutaways per clip, 0-10
  duration_s: 2.5     # length of each cutaway, 1-6 s
  min_gap_s: 8        # at least this long between cutaways
```

B-roll needs a stock library and a Pixabay or Pexels key (see [INSTALL.md](../INSTALL.md#5-media-that-isnt-in-git)).

#### What counts as a good moment

```yaml
detectors:
  audio_energy: {weight: 0.35, smooth_s: 2}
  transcript:
    weight: 0.65
    keywords: [importante, clave, secreto, error, dinero, nadie, nunca]
  scene_cuts: {weight: 0.10, threshold: 0.3, replay_window_s: 20, min_cuts: 3}
```

- `weight`: how much each signal counts. `audio_energy` is loud or animated speech, `transcript` is keyword hits and fast speech, `scene_cuts` is bursts of camera cuts.
- `transcript.keywords`: words and phrases that mark a strong moment for this kind of content. Accents and small typos are ignored.

For a single client, project interest presets are usually easier than editing keywords (see [Interests](#interests)).

#### Transcription

```yaml
whisper:
  model: ggml-large-v3-turbo.bin   # file in tools\whisper-models
  prompt: auto                     # auto = a built-in punctuated prompt for es/en; null = none
```

Leave these alone unless you install a different whisper model.

## Per-video settings (sidecar)

Each video can have a small file next to it with the same name and `.yaml` at the end:

```
videos\My episode.mp4
videos\My episode.yaml
```

The UI writes it when you add a video or move it to another project:

```yaml
profile: podcast
project: eric-ponce
language: es
```

| Key | Meaning |
|---|---|
| `profile` | the profile this video uses (a name from `profiles\`) |
| `project` | the project id (from `projects.json`) |
| `language` | the spoken language, `es`, `en`… |
| `work_id` | links a renamed or re-saved video to its existing work: the old 12-character video id, in quotes, for example `work_id: "4825e1934217"` |
| `source_offset_s` | for a `work_id` link: how many seconds this file is shifted from the analysed one (up to ±10) |

Any profile setting can be added too, and it overrides the profile for this video only. For example, a shorter episode that needs fewer clips:

```yaml
profile: podcast
project: eric-ponce
language: es
boundaries:
  top_n: 5
  max_len_s: 45
```

Find a video's id with:

```bash
npm run clipper -- scan
```

## Project settings

Open **⚙ Project settings** in the top bar. The settings are stored in `projects.json` and apply to every video in the project. **Reset to defaults** clears them; **Save rules** saves.

### Titles, uploads and export names

| Field | What it does |
|---|---|
| Fixed hashtags | added to every upload, as `{hashtags}` |
| Fixed mentions | accounts named in every upload, as `{mentions}`; also shown in the clip intro |
| YouTube channel | the `@handle` shown in the clip intro; empty = not shown |
| Title concept | a note: the one idea every title says |
| Title variations | one per line; clip 1 gets line 1, clip 2 line 2, and so on, then they repeat; used as `{variant}` |
| Export file name | default `{n}- {variant}`; `{n}` is the clip's number in the export folder |
| YouTube title | default `{title}`; at most 100 characters after filling in |
| YouTube description | default `{description}` and `{hashtags}`; `#Shorts` is added if missing |
| TikTok caption | default `{title} {hashtags}` |

Placeholders for the templates:

| Placeholder | Filled with |
|---|---|
| `{variant}` | the clip's title variation (its own title when the project has none) |
| `{n}` | the clip's number in the project's export folder |
| `{title}` | the clip's title |
| `{description}` | the description typed in the upload dialog |
| `{hashtags}` | the fixed hashtags (plus extra ones from the upload dialog) |
| `{mentions}` | the fixed mentions |
| `{project}` | the project name |
| `{video}` | the source video's file name |
| `{date}` | the date, as `YYYY-MM-DD` |

Title variations themselves may use `{mentions}`, `{hashtags}` and `{project}`.

### Music level

**Music level for this project** makes the music louder or quieter (−12 to +12 dB) for all its clips. Each clip can still adjust its own level.

### Card layout

For horizontal videos in the `blur_pad` card layout:

| Field | What it does |
|---|---|
| Brand under the video | the name shown below the video, for example the host; empty = none |
| Icon | `YouTube` or `None`, next to the brand name |
| Banner text | the default banner above the video; may use `{title}`, `{project}`, `{brand}`; each clip can override it |
| Highlight colour | colour of the `[bracketed]` banner words |

### Interests

**Clip interests** decide what Process looks for in this project's videos. See [USER-GUIDE.md](USER-GUIDE.md#clip-sets-and-interest-presets) for how editors use them.

- A project can have up to 12 presets. One of them is **Used by Process**.
- Each preset weights up to 30 topics from 0 to 10 (0 = ignore, 5 = normal, 10 = double).
- Built-in topics: Expressiveness, Hooks, Stories, Facts & numbers, Economy, Places. The default preset only uses Expressiveness and Hooks.
- Extra words (comma-separated) add to a topic. A custom topic uses only the words you give it.

### Videos

Move all of the project's videos to another project, or delete the project. Deleting moves its videos to the project you pick; video files, clips and exports are kept.
