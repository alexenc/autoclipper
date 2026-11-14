# Ingenio Empresario: anime edition

One line: **a good idea that makes money**. The logo's bulb (the idea) holds a bill (the business). Logo: `brands/ingenio-empresario/logo.png`.
Design system: `design-system/design-system.md` + `design-system/tokens.json`.

## Status
- Proposal of 2026-11-02 for the "reference reel" look (instagram.com/reel/De7Fjd3omfT). The reel was studied the same day: `reference/style.md`. From it came 3 new poses (`hook`, `awkward`, `fistpump`), the ink impact frame and read-ahead captions.
- The live mascot stays `brands/ingenio-empresario-v2b` (config `overlays.brand`) until the human approves.
- Swap: set `overlays.brand: ingenio-empresario-anime` in `profiles/podcast.yaml`. Every engine pose name (idle wave point surprised celebrate thinking fly land talk cta) is kept, so the swap needs config only.

## Palette
Same as the logo. See design-system §2: yellow `#FFE000`, ink `#161616`, money green `#3FCF5A` / `#1F7A36`, orange cel shadow `#F7A21B`, steel/navy base. New colour: sweat/tears `#8FD8FF` (anime symbols only).

## Shapes and line
- Cel shading: flat fills, 1 hard shadow tone, light from the top-left.
- Ink silhouette ≈14 px (at 720 px), inner lines 6 px, thick upper eyelids 11 px.
- No gradients, no blur, no alpha fades. "Lit" = flat light yellow + the logo's 5 rays.

## Tone
Sharp, direct, cheeky. Concrete numbers, not hype. Celebrates smart moves, not showing off.

## Mascot: Chispa (anime)
The logo bulb, alive, with an anime face:
- Big glossy eyes with money-green irises and 2 highlights, thick upper lids with an outer flick, thin brows.
- A small mouth that opens huge, hatched blush.
- One "ahoge" curl on top. It sways, stands straight up in shock, and bends into a "?" when thinking.
- Body as before: bill in the belly, wire arms, white gloves, screw base, feet.

- **Personality:** sharp, cheeky, enthusiastic.
- **Signature gesture:** "¡Ding!": lights up, the logo's rays pop, the curl stands up. In `eureka` the eyes turn into "$".
- **Never:** sad or crying about money, mocks the guest, covers the speaker's face or the captions, appears more than 3 times in a clip.

### Poses (720x720 transparent, 30 fps, every one starts and ends in the neutral stance)
| Pose | Loop | Use |
|---|---|---|
| `present` | 2.4 s | **Topic intro**: "Chispa-sensei" points a star-tipped pointer up-right at the topic card and taps twice (phases 0.245, 0.405), then "says" the topic (0.50–0.83). Stick tip ≈ (0.93, 0.30) of the canvas |
| `hook` | 2 s | Hook that talks to the viewer: points straight at the camera ("I want YOU" hand), cocky one-sided grin, 2 jabs |
| `surprised` | 1.5 s | Hook pop: hop, sparkle star eyes, rays |
| `fistpump` | 2 s | Big number said out loud: fist beside the face pumps 3 times, determined brows, lights up |
| `awkward` | 2.5 s | "Es difícil" / a downside: scratches its head, sheepish ^^ eyes, flat grin, sweat, the curl droops |
| `shock` | 1.6 s | Risk / shocking number: jolts back, blank eyes, jaw drop, hands on cheeks, gloom lines, sweat, zig-zag shock marks |
| `eureka` | 2 s | Money / smart idea: crouch → pop, finger up, lights up, $-eyes, grin, bill flips, glints |
| `thinking` | 3 s | Before a reveal: hand on chin, half-lidded eye, curl becomes "?", thought dots, sweat drop |
| `laugh` | 2 s | Funny line: >< eyes, wide-open mouth, holds its belly, shakes, tears of joy |
| `thumbsup` | 2 s | Good advice: wink, thumb up, "kira!" glints |
| `point` | 2 s | Key number: index finger up-right (put the number there) |
| `celebrate` | 2.5 s | Payoff: jumps, fists up, happy ^ ^ eyes, flying bills |
| `cta` | 2.5 s | Outro: hops and points down-right at follow/comment |
| `wave` | 2.5 s | Bye, with a wink |
| `talk` | 3 s | Speaks toward a bubble up-right |
| `fly` / `land` | 1 / 3 s | Overlay travel. `land` neutral window is 1.08–1.65 s. `fly` is a held loop (flies to screen-right), not neutral |
| `idle` | 3 s | Filler: breathes, blinks, curl sways |

Placement: mascot band below the video (or below the captions), left side. 440 px canvas by default, 600 px in the topic intro.

## Concept: mascot hook maker / reaction format (idea, 2026-11-04, not approved to build)
The human's idea: "our mascot is a professional hook maker and the video format ends up being mascot reaction". Recorded only: no code, no render. It builds on the mascot intro (`src/mascot_intro.ts`: 1.5-3 s pre-roll, Chispa flies in next to the topic in big sticker text, says "¡Ding!", hands over to the clip). Same concept as in `brands/ingenio-empresario/brand.md`.

**Persona: Chispa, professional hook maker**
- Chispa "serves" the hook. The on-screen opening line comes from Chispa, like a pro pitching the best moment before showing it.
- Voice: first person, straight to the viewer, short lines, number or place first. Hooks stay in the clip's language (Spanish: "60-80k€ y 4-5 años…"). Confident, cheeky, fast. Never "hoy os traigo…".
- Attitude: it has already watched the whole clip and knows where the gold is. It only promises what the guest delivers (brand tone: numbers, not hype).
- Delivery: "¡Ding!" (lights up, rays, curl up) → points at the hook text → steps aside for the guest. The hookmaster writes the hook text; Chispa only presents it.
- Optional signature (to decide): "gancho" = hook, so a hook prop as the trade's tool.

**Format: every clip = a mascot reaction video**
Opens with the hook → pops up at key moments to react → maybe closes.

| Moment | Pose needed | Existing anime pose | Gap |
|---|---|---|---|
| Hook pitch (0-3 s) | presents the hook to camera | `present` (topic card), `hook` (points at viewer), `talk`, `surprised` (¡Ding!) | Covered. A merged "pitch" (open palm to the text + wink) would be optional |
| Shocked at a number | jolts back, huge eyes | `shock` (risk/bad number), `fistpump` / `eureka` (good number) | — |
| Key number | points at it | `point` | — |
| Approving nod at the payoff | small "that's it" | `thumbsup` (wink + thumb) | No real head nod; `celebrate` is too big for mid-clip |
| Thinking before a reveal | hand on chin | `thinking` | — |
| Sign-off | bye / follow | `cta`, `wave` | — |

Coverage: 5 of 5 jobs have a usable pose today; only the nod is approximate.

**Conflict with the current rule:** "max 3 appearances per clip". Hook + 2 reactions + sign-off = 4. The human decides (keep 3 = hook, 1 reaction, sign-off; or allow 4 only on clips over ~60 s).

**Why it fits the data (low confidence: clips were 0-4 days old)**
- Originality: reused guest footage needs clear editing or commentary to count as original on TikTok (note_5d0d074c, general knowledge, unverified). 7 of 20 clips got no For You traffic (ins_ced1e80d, cause unknown). A reacting mascot is visible commentary in every clip.
- First seconds: the Reental "poco capital / desde cero" clips lose 28-43% in the first second; the opening is the problem, not the length (ins_0b6f7cda). At 3 s only 22-23% remain on clip_b2e669d6 / clip_1a4bba80, vs 70% on clip_49bfe5c4, which opens on a concrete price question. A hook served by Chispa targets exactly those 1-3 s.
- Risk to measure: the pre-roll delays the guest's first line. Test intro vs no intro, one change per clip, and compare stayed at 1 s / 3 s at 48 h and 7 d.
