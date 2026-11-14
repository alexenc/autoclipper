# Ingenio Empresario: anime design system (v1, 2026-11-02)

Machine-readable values are in `tokens.json` (same folder). Pixel values are for a 1080x1920 frame.

> **Reference status (updated 2026-11-02):** the reel was studied from 24 stills and its transcript. The study is in `../reference/style.md`. The former [REF] items are now settled below, marked **[REF ✓]**.

---

## 1. Look in one line
A cel-shaded anime sticker world on top of real podcast footage. Flat colours, thick ink outlines, a hard shadow and no blur. The brand is yellow + ink, and green means money.

## 2. Palette
| Token | Hex | Use |
|---|---|---|
| brandYellow | `#FFE000` | Logo yellow: highlight word, card edge bar, marker behind key words |
| ink | `#161616` | All outlines, card text, caption stroke, hard shadows |
| white | `#FFFFFF` | Caption fill, card fill |
| black | `#0B0B0B` | Frame background (card layout) |
| moneyGreen | `#3FCF5A` | Money amounts (caption word or card marker), Chispa's irises |
| moneyGreenDark | `#1F7A36` | "$" glyph, iris shadow |
| orange | `#F7A21B` | Cel shadow on the bulb. Never used for text |
| glass / glassLit | `#FFE34A` / `#FFF5A0` | Chispa body / "lit" state |
| steel / steelShadow / navy | `#AEBDCE` / `#7186A0` / `#2C3846` | Screw base, feet, pointer stick |
| sweatBlue | `#8FD8FF` | Anime sweat drops and tears only |
| alertRed | `#E8102E` | Only in the existing split-layout banner. Not used in the anime style |

Rules: at most 2 accent colours on screen besides ink and white (yellow + green). No gradients, glows, blur or opacity fades on brand graphics.

## 3. Typography
| Role | Font | Size | Case | Colour |
|---|---|---|---|---|
| Topic card | Arial Black 900 | 84 px, 98 px line height, max 3 lines, ≤14 chars/line | UPPER | ink on white; key word on a yellow marker, amount on a green marker |
| Docked banner | the card at 62% scale (≈52 px) | | UPPER | same as the card |
| Captions | Arial Black 900 | 78 px full-frame, 64 px card layout | Sentence case **[REF ✓]** (the reel uses sentence case) | white, 8 px ink stroke, 6 px hard ink shadow straight down |
| Brand line | Arial Bold 700 | 70 px (current engine) | Title | white |

Arial Black is already installed and used by the engine (`captions.font`). The reel uses a bold geometric sans, like Poppins Bold (OFL). It reads cleanly on a flat page, but over footage Arial Black with an ink stroke reads better, so Arial Black stays. Poppins Bold is an optional A/B for the card layout. **[REF ✓]**

## 4. Captions
- Max 3 words per line and max 2 lines. Each new line pops in: scale 112% → 100% in 90 ms, back-out easing.
- Highlight about 40% of lines with one word: brandYellow, scaled to 108%. Money amounts ("60.000€", "15%") always go in moneyGreen.
- Full-frame layouts: baseline at y 1360 (`captions.margin_v: 560`). Card layout: on the video's bottom edge (current engine).
- Key words never go inside the right rail or below y 1440.
- During the topic intro (0–1.75 s) captions are OFF, because the card carries the topic. They start at the handoff.
- Engine mapping: `captions.highlight_color` → `#FFE000` (today it is `#FFE600`), `font: Arial Black`, `font_size: 78`, `max_words_per_line: 3`, `margin_v: 560`.

## 5. Safe zones (TikTok + Reels + Shorts together)
| Zone | Area | Rule |
|---|---|---|
| Top tabs / status bar | y 0–220 | no text |
| Bottom (description, audio row, Shorts title + subscribe) | y 1440–1920 | no key text. The mascot may stand here (feet ≤ 1720) |
| Button rail (Shorts is widest) | x 880–1080, y 860–1640 | nothing important |
| Left edge | x 0–60 | margin |
| **Key-text area** | (60,220)→(1020,220)→(1020,860)→(880,860)→(880,1440)→(60,1440) | all text that matters |

The apps publish no exact official numbers for organic posts. These are conservative values taken from vendor checkers that disagree with each other (TikTok checker: 220 top / 480 bottom / 140 right; Shorts right rail ≈ 18.6% ≈ 200 px). Check them on a phone before locking them in.

## 6. Layout grid (9:16)
- 8 px unit, 60 px outer margin, 6 columns with 24 px gutters.
- **Card layout** (16:9 sources, the engine default today), top to bottom:
  - title slot y 230–570 (topic card, which then becomes the docked banner)
  - video y 586–1194 (full 16:9, never cropped)
  - brand line ~y 1238
  - mascot band y 1210–1720 (x 40–940)
- **Full-frame layouts** (face_track and similar): the topic card sits in the same title slot over the video. Captions use baseline 1360. Mascot band y 1400–1720, left side.
- Mascot size:
  - default overlay: 440 px canvas (character ≈ 1/4 of frame width)
  - topic intro: 600 px canvas (≈ 1/3 of frame width, the brand maximum)
- Mascot side: left by default. Mirroring flips the "$" on the bill, so prefer entering from the left.

## 7. Motion rules
- **Cuts:** hard cuts only. No crossfades, dissolves or whooshing 3D transitions.
- **Hook zoom:** open at 125% and ease out to 100% over 0.8 s (current `reframe.motion`).
- **Zoom punches:** 112% in 100 ms at a sentence start or a key number, at least 4 s apart. One extra punch (110%) marks the intro handoff.
- **Impact frame:** a 2-frame **ink `#161616`** frame on the single biggest reveal or right before the CTA (max 1 per clip). The reel cuts to a full dark frame at 0:47.3, just before its CTA. Its length can't be measured from the stills, so 2 frames is our choice. Pair it with `shock`, `eureka` or `fistpump`. **[REF ✓]**
- **Read-ahead captions (from the reel):** the next 1–2 words are shown early in flat grey `#9AA0A6` and turn white when spoken, with 1 key word in brandYellow. No alpha: grey is a solid colour. Developer change, A/B it.
- **Number card (from the reel):** icon + the number in brandYellow (green if it's money) + a small monospace label above it, e.g. "// inversión inicial". It shows with `point` or `fistpump`.
- **Easing:** entrances use back-out (overshoot), exits use ease-in, moves use ease-in-out. Nothing linear.
- **Mascot:**
  - Max 3 appearances per clip (intro, one mid moment, outro).
  - Never over the speaker's face or the captions. Lives in the mascot band.
  - Enters in ≤ 250 ms (pops from below, or `fly` → `land`). Exits in ≤ 300 ms (drops down, or `fly` out).
  - Holds a pose for at least 1 loop. Never two reactions back to back without the neutral stance in between. Every pose starts and ends neutral, so poses can be chained.

### Which pose for which moment
| Moment in the clip | Pose | Loop |
|---|---|---|
| Hook that talks to the viewer ("Si tienes 80.000€…", "tú") | `hook` (points at the viewer) | 2 s |
| Hook pop (first 2 s, when there is no topic intro) | `surprised` | 1.5 s |
| Big number said out loud ("0,3 s", "60-80k€") | `fistpump` | 2 s |
| "Es difícil" / a downside / an awkward truth | `awkward` (scratches its head, sweat) | 2.5 s |
| Topic intro | `present` | 2.4 s |
| Key number on screen | `point` (finger up-right) | 2 s |
| Before a reveal ("¿cuánto gana?") | `thinking` (curl becomes "?") | 3 s |
| Shocking fact / loss / risk | `shock` | 1.6 s |
| Money figure / smart idea | `eureka` ($-eyes) | 2 s |
| Funny line | `laugh` | 2 s |
| Good advice / "do this" | `thumbsup` | 2 s |
| Payoff | `celebrate` | 2.5 s |
| Outro: follow / comment | `cta` (points down-right at the rail) | 2.5 s |
| Outro: bye | `wave` | 2.5 s |
| Travel / speech | `fly`, `land`, `talk` | 1 / 3 / 3 s |
| Filler | `idle` | 3 s |

## 8. Topic intro (the mascot opens the clip)
Storyboard: `brands/ingenio-empresario-anime-storyboard/mascot/sheet.png` (0.0 / 0.6 / 1.2 / 1.8 s) and `poses/intro.webm`.

**Principle:** this is an overlay on the clip's first 2 seconds, not a segment added before it. The speaker is visible and audible from frame 1. Our best clips keep 79–86% of viewers at 1 s (clip_c905d0aa 86%, clip_49bfe5c4 85%), and the outside advice we collected says not to open on a title card (note_bc545dfc). A silent intro would put that first second at risk.

| Time | Card | Chispa | Video / audio | Captions |
|---|---|---|---|---|
| 0.00 | On screen at 107%, tilt −2.3°. Readable on frame 1, which doubles as the thumbnail | Pops up from below the band (`surprised`, phase 0.10→0.24), back-out | Speaker from frame 0, hook zoom running. Optional "ding" SFX | off |
| 0.15 | Settled at 100% | | | |
| 0.25 | | `present` from phase 0: pointer up by ~0.5 s, aimed up-right at the card / speaker | | |
| 0.84, 1.22 | Bump +4% scale / +1.1° on each tap | Tap 1, tap 2 (stick tip star grows). Optional tap SFX | | |
| 1.45–1.75 | Docks: scales to 62% and moves to cy 468 (above the video), tilt → 0. **It stays for the whole clip as the banner** | Drops out downward from 1.50 to 1.80 (ease-in) | | |
| 1.75 | | gone | Handoff punch: 110% in 100 ms, settles at ~107.5% | start, pop-in |
| 2.00 | Banner | | Speaker only | normal |

- **Card spec:**
  - 960x340 at x 60, y 230. White, 10 px ink border, 36 px radius, hard ink shadow offset (14, 16), 26 px brandYellow bar on the left edge.
  - Text: 1–3 UPPERCASE lines in Arial Black 84 px, max 14 chars per line. One key word on a yellow marker and at most one amount on a green marker (`[brackets]` mark them, same as the banner today).
- **Card text:** the clip's topic in 2–6 words. It is not the full hook sentence (e.g. "MONTAR UNA / LAVANDERÍA / CON 60-80K€").
- **Mascot:**
  - 600 px canvas, feet at (300, 1730).
  - The `present` pose's stick tip sits at about (0.93, 0.30) of the mascot canvas.
  - Phases: raise 0–0.1, taps peak at 0.245 and 0.405, "talking" mouth 0.50–0.83, lowers from 0.88. The intro leaves before the lower phase starts.
- **Full-frame layouts:** same timeline. The card sits over the top of the video. At the handoff it docks to 62% at the top (y ≈ 300), or, if the speaker's face is in the top third, it exits upward.
- **When to skip the intro:** when the clip's first spoken line is already the hook and lands in under 1 s. **A/B test the intro on 3–5 clips first**, one change per clip, posts spaced out. Compare % still watching at 1 s / 3 s against the Ponce baseline (79–86% / 60–70%).
- **Engine notes (developer):**
  - Swap in with `overlays.brand: ingenio-empresario-anime`.
  - The intro needs a new card element, the mascot at 600 px (today `MASCOT_MAX` is 440) and captions held until 1.75 s.
  - `land`'s neutral window is 1.08–1.65 s if it's used instead of the pop.

## 9. Do / Don't
| Do | Don't |
|---|---|
| One idea per card: "MONTAR UNA LAVANDERÍA CON 60-80K€" | Full sentences or a question longer than 3 lines on the card |
| Yellow marker on 1 word, green on the amount | Highlight 3+ words, or put green on non-money words |
| Show and play the speaker from frame 1, with the card over him | Black or silent intro frames, fade from black |
| Mascot in the band below the video, one pose per beat | Mascot over the face, the captions or the right rail |
| Hard cuts + 1 punch per sentence start | Crossfades, spins, glitch transitions, a punch on every word |
| Flat colour + ink outline + hard shadow (sticker look) | Drop shadows with blur, gradients, glows, bevels |
| `shock` for a risk, `eureka` for money: the reaction matches the line | Reactions that contradict the speaker, or laughing at the guest |
| Max 3 mascot appearances | Mascot in every scene |
