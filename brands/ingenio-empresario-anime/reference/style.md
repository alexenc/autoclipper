# Reference reel: instagram De7Fjd3omfT (studied 2026-11-02)

Source: `videos/reference/instagram-De7Fjd3omfT.mp4`. 1080x1920, 50.5 s, Spanish voice-over.
Stills (24, one every ~2.1 s) + contact sheet + transcript: `work/watch/instagram-de7fjd3omft-ec985b75/` (made with `src/cli.ts watch`).
Limits: 24 stills, so nothing shorter than ~2 s is measured (flash length, pose transitions, caption timing per word). Colours are eyeballed, not sampled.

## What it is
A fully illustrated explainer (no footage, no speaker). A flat beige page, one graphic in the middle, captions at the top and an anime narrator at the bottom-left who reacts to every sentence.

## Layout (same in all 24 stills)
| Zone | Where (of the frame) | What |
|---|---|---|
| Captions | top-left, y ≈ 4–14 %, left margin ≈ 8 % | the spoken sentence |
| Graphic | centre, y ≈ 15–62 % | one card, phone or panel per beat |
| Narrator | bottom-left, x ≈ 0–45 %, y ≈ 62–100 % | waist-up, cut off by the frame's bottom edge, ≈ 38 % of the height |

## Narrator (the part that matters for Chispa)
- On screen 100 % of the reel, same place and size. The pose changes on every sentence (13 different poses in 24 stills).
- The pose always acts out the line:

| Line | Pose |
|---|---|
| Hook "Esta skill… te deja" (0:01) | points straight at the viewer, cocky grin |
| "Te enseño cómo funciona" / explaining | index finger up |
| "Primero, pensarás que…" | hand on chin, doubtful |
| "…no se van a hacer virales" | both hands up, shocked, mouth open |
| "cada tres décimas… 0,3 s" (big number) | fist pump, open grin |
| "pensarás que es difícil" | hand on its head, awkward grin, sweat |
| CTA "Comenta SKILL" | finger up, smiling |
- Style: shonen anime, clean ink lineart, flat cel colours with 1 shadow tone, limited palette, a signature accessory (orange headband).

## Captions
- Sentence case, left-aligned, max 3 lines, bold geometric sans (Poppins-like), dark navy on beige.
- They build word by word. The next 1–2 words are already shown in light grey ("no con **un**", "todos **se**"), so the eye reads ahead.
- 1–2 key words per sentence in the accent orange ("skill", "virales", "tres décimas", "difícil", "una sola línea").

## Graphics
- White rounded cards with a thin navy outline, no gradients, small hard shadow.
- Monospace micro-labels ("// visitas · desde que se publicó"), numbered navy tags ("1 PRIMERO", "2 SEGUNDO", "3 TERCERO").
- Big numbers: icon + the number in orange ("⏱ 0,3 s", "12 visitas", "7,8").
- Doubt beats: speech-bubble cards with a "?" and loose "?" marks on the page.
- Dark-navy app/terminal panels and orange phone mock-ups.

## Palette (eyeballed)
Beige ≈ `#E9DFCB` page, navy ink ≈ `#1C2433`, orange ≈ `#F26A1B` (the only accent), white cards, light grey for read-ahead words.

## Rhythm and structure
- The voice-over claims "every 0.3 s something happens on screen". Every 2.1 s still shows a different composition, which fits, but 0.3 s can't be checked at this sampling.
- Script: hook + promise → 3 objections ("Primero / Segundo / Tercero, pensarás que…") each answered with "Pero…" → comment-keyword CTA ("Comenta SKILL y te mando el sistema").
- 0:47.3: a full dark-navy frame right before the CTA (a cut-to-dark beat; its length isn't measurable here).

## What Chispa takes from it (done or proposed)
1. **Pose = line.** Every Chispa appearance acts out the exact sentence. Added the 3 poses Chispa lacked: `hook` (points at the viewer), `awkward` ("es difícil"), `fistpump` (big number). Done.
2. **Bigger and cut off by the bottom edge.** The narrator is ≈ 38 % of the height. Proposed: Chispa at 600 px canvas (not 440), base allowed to sit in the bottom UI zone, face above y 1440. Developer change.
3. **Read-ahead captions + 1 accent word.** Proposed for the engine: the next word shown flat grey `#9AA0A6`, the key word in brand yellow (our accent, not their orange). Developer change.
4. **Number card:** icon + big number in the accent + mono micro-label, timed with `point` or `fistpump`. Developer change.
5. **Numbered beat tags** ("1 PRIMERO") for list clips. Proposed.
6. **Impact frame = ink, not white:** a 2-frame `#161616` cut before the biggest reveal or the CTA. Duration unverified.
7. **Not taken:** the always-on narrator. Our clips are podcast footage, so the speaker's face carries the hold (clip_c905d0aa 86 %, clip_49bfe5c4 85 % at 1 s with no mascot). Max 3 appearances stays the default. A "narrator mode" (Chispa on all the time, a pose per sentence) is worth one A/B test on a list clip.
8. **Not copied:** the boy, his headband, the orange palette or the beige page. Those are that creator's identity.
