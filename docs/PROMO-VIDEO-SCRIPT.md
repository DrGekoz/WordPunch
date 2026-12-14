# WordPunch — Chrome Web Store promo video script

Target: **35–45 seconds**, 1920x1080, no narration required (on-screen type does the work).
Purpose: the **Global promo video** field on the Chrome Web Store listing, plus the pinned post on
the WordPunch channel and the landing link in the README.

Two ways to shoot it, both scripted below:

- **A — Screen recording** (recommended). Real browser, real YouTube page, real WordPunch.
- **B — Capture-free** (if you would rather not record). Stills + slow push-ins, cut to a beat.

---

## Before you hit record

1. Launch Opera GX with the unpacked extension so what you record is the build you ship:
   `opera.exe --remote-debugging-port=9222 --load-extension="F:\aaaaaVIBECODING\WordPunch\ext"`
2. Open a **YouTube video with a caption track and a talking head** — the on-camera face sells it.
   Pick one with dense speech early. Mute the tab.
3. In the WordPunch popup, set: preset **Action**, animation **Karaoke**, lines shown **1**,
   font **Montserrat**, weight 900, size 54. That is the look in the store screenshots.
4. Browser window exactly **1280x800**, no bookmarks bar, no other tabs. Record at 1080p and scale.
5. Turn off notifications. Nothing should slide in over the player.

---

## Shot list

| # | Time | On screen | Action | On-screen text |
|---|------|-----------|--------|----------------|
| 1 | 0.0–2.5s | YouTube player, captions already animating as the video plays | Nothing is clicked. Let it run. | **No button. No popup.** |
| 2 | 2.5–6.0s | Same frame, one word lighting up gold as it is spoken | Hold. Slow 5% push-in on the caption. | **The words land on the beat.** |
| 3 | 6.0–10.0s | Cut to the popup, scrolled to the preset grid | Hover two presets, then click **Hormozi** | **28 presets.** |
| 4 | 10.0–13.0s | Player again — caption has changed face/weight instantly, video still playing | Let it run two seconds | **Change it mid-video.** |
| 5 | 13.0–17.0s | Popup → FONT field, type "Bebas" in the search | Click the face | **1,839 Google Fonts.** |
| 6 | 17.0–20.5s | Player, new face in place, word highlight still in sync | Hold | **Searchable. Instant.** |
| 7 | 20.5–24.5s | Popup → ANIMATION → **Word bounce**, speed slider drag | One drag only | **Eight animations.** |
| 8 | 24.5–30.0s | A video where a word is printed as `[_]`; the real word appears in red on its own timing | Do not touch anything | **Censored words come back.** |
| 9 | 30.0–33.5s | Same frame, red word sitting in the line as the audio says it | Hold | **On your machine. Nothing uploaded.** |
| 10 | 33.5–38.0s | Player full frame, WordPunch captions rolling, everything else quiet | Hold, then fade to black | **WordPunch**<br>Kinetic YouTube subtitles |
| 11 | 38.0–41.0s | End card on black, mark + wordmark | Fade in | **Free on the Chrome Web Store** |

Total: **41 seconds**. Every cut is a hard cut except the last two fades.

---

## Optional voice-over

Read at a calm pace, roughly one line per shot group. Leave the first two seconds silent so the
captions on screen do the introducing.

> **(0:03)** Most subtitle extensions make you click something first.
>
> **(0:07)** WordPunch just applies itself, and every word lands on the beat it is spoken.
>
> **(0:13)** Twenty-eight presets, eighteen hundred fonts, eight animations, and you can change any
> of it while the video is still playing.
>
> **(0:25)** Where YouTube printed a blank, it works the word out from the video's own audio —
> on your machine, never uploaded.
>
> **(0:34)** WordPunch. Free on the Chrome Web Store.

**Rendered read (Higgs Audio v3, Joe clone):** `F:\-1-1-1-1- Screen Recording\Captures\wordpunch-promo-vo.wav`
— one continuous take, **26.99 s**, 24 kHz mono, no tags. It runs to the end of shot 10, so drop it
at 0:03 and let it play across the cut into the end card, or cut at the sentence boundaries above
to land each line on its shot.

---

## Shot 8 is the one that has to be true

The censored-word shot is the proof shot. Before you record it:

- Pick a video where the caption track actually shows `[_]` or a blanked word — not one where
  YouTube simply printed the swear. WordPunch colours both, but the *reveal* is the story.
- Let the engine finish. The word appears after the audio is decoded and scored, which can take a
  few seconds on first play. Record from before the cue and let it fill in on camera — that is a
  better shot than a word that is already there.
- If nothing resolves on that video, cut shot 8 and keep the other 10. Never fake it with an
  overlay: the claim is the product.

---

## Capture notes

- Record the **window**, not the screen, at 1280x800, then scale the 41s cut to 1920x1080.
- Keep the mouse still except for the four deliberate clicks (presets, font search, animation).
  Park the pointer bottom-right between actions so no hover state flickers.
- Hide YouTube's control bar: press **k** to pause playback, move the pointer off the player, wait
  for the chrome to fade, then capture. Do not crop the control bar out — it comes back on hover and
  the crop looks stepped.
- No background music under the VO. If you want a bed, keep it under −28 LUFS so the words on
  screen read as the loudest thing.
- No captions burned into the promo itself beyond the on-screen type above — the Chrome Web Store
  plays this muted for most viewers, so every claim has to be legible as text.

---

## Upload

- **YouTube title:** WordPunch — kinetic YouTube subtitles that apply themselves
- **Description:** 41-second look at WordPunch: word-level timing from YouTube's own caption track,
  28 presets, 1,839 Google Fonts, eight animations, and censored words restored locally in the
  browser. Free on the Chrome Web Store. `<store link once published>`
- **Visibility:** Public, not made-for-kids, no age restriction.
- **Thumbnail:** the store hero frame — caption word in gold, dark background, mark top-left.
- Paste the YouTube URL into **Store listing → Global promo video** in the developer dashboard.
  This is the one field on the listing that is still waiting on the video.

---

## After the video exists

The listing is otherwise ready as a draft: package **1.8.1**, description, category (Just for Fun),
language, store icon, two 1280x800 screenshots, small promo tile. Remaining before **Submit for
review**:

1. This video → Global promo video field.
2. Privacy policy URL on the Privacy tab — the policy lives at PRIVACY.md in this repo and is
   served from https://github.com/DrGekoz/WordPunch/blob/main/PRIVACY.md.
3. Test instructions (drafted in the dashboard notes).
