# WordPunch

Kinetic, word-level animated subtitles for YouTube. They style themselves the moment a video
starts — no button, no popup, no "load transcript" click.

Opera GX / Chrome / Edge, Manifest V3, no build step.

## What it does

- **Applies itself.** Every `/watch` page and every Short gets WordPunch subtitles automatically.
  While WordPunch is drawing captions it switches YouTube's own caption track off, so the native ones
  do not run invisibly underneath; if YouTube has no caption track, your native subtitles are left
  exactly as they were.
- **Word-level sync.** Timings come from YouTube's own caption track (`timedtext` `json3`), which
  carries a per-word offset. Each word lights up as it is spoken.
- **1,839 Google Fonts**, searchable, with favourites. The chosen face is downloaded once and
  registered in memory, so it is ready before the first cue paints.
- **Twenty-eight presets**, each carrying its own typeface, weight, colour, stroke and shadow —
  TikTok, Hormozi, MrBeast, Neon, Pixel, VHS, Horror, News, Quiet and more. Filter them by All /
  Built-in / Yours or search by name or font, and press **+** to save whatever you have built as your
  own named preset (delete one by hovering it).
- **Eight animations:** karaoke, word-by-word reveal, typewriter, pop, slide, bounce, fade, none.
- **Drop stuttering** shows a word repeated in a row only once, and **Remove ums and ahs** cuts the verbal
  tics — both keep the caption's own timing, and a cue made entirely of a stutter or filler disappears.
- **Censored words come back, coloured.** A full port of [Uncensored](https://github.com/La5u/Uncensored-Youtube)
  (MIT): the video's own audio stream is decoded locally, rules fill what is provable, a text model scores
  the language, and a closed-set pass over Whisper scores each candidate against the audio — so `fuck`,
  `shit` and their variants replace `[_]` on the word's own timing. Swears are drawn in your NSFW colour
  whether they were restored or YouTube simply printed them. Everything runs on your machine.
- **Context fill covers what the engine cannot hear.** Any `[_]` the engine leaves unanswered is filled
  from the caption's own sentence when the evidence table is sure of it (`what the [_] out` → *fuck*;
  `purple monkey [_] dance` fills nothing). On by default under **Restore censored words**, and audio
  always outranks it.
- **Re-animate stutters** sits under Drop stuttering: the collapsed word still animates again for every
  repetition that was said out loud, so a triple "no no no" pulses three times over one word.
- **Lines shown: 1–4** (default 1), and the count is exact: a cue that will not fit one row is cut, and
  the words that did not fit arrive as the next line straight after — the type stays the size you chose. With *Hide upcoming words* on, extra lines are a hold window — the active line sits at the bottom and earlier lines stay above it; nothing is printed before it is spoken.
- **Separate switches** for videos and Shorts, plus `Alt+S` and a master switch.
- **Auto-saved style** to `chrome.storage.local` and mirrored to `wordpunch-style.json` through a
  local server on `127.0.0.1:8799`, which also serves a live editor page.

Per-animation sync trim with a Resync button for perfect word timing.

**Drop shadow** is its own control: a toggle plus offset X, offset Y, blur, opacity and colour, so the
shadow is exactly what you set rather than a fixed blur riding on the outline. It is a CSS `drop-shadow`
filter, so it is cast from the glyphs as they are actually painted: a 900-weight face, and a stroke
grown outward by the outline, both cast the shadow you see without any arithmetic guessing at it. The font list is a
dropdown — open it when you want a face, collapse it and the rest of the panel is right there.

Live hot-swap: edits apply to the playing video immediately, from the popup or the localhost editor.

## Install

1. Run `WordPunch-Server.bat` (or the Start Menu shortcut) to start the local style server.
2. Open `opera://extensions`, turn on **Developer mode**, click **Load unpacked**, choose the `ext`
   folder in this repo.
3. Open any YouTube video.

## Layout

```
ext/                the extension (load this folder unpacked)
  manifest.json
  src/page-bridge.js   MAIN-world: captures YouTube's player response
  src/captions.js      json3 / srv3 / panel parsing, cue grouping, timeline
  src/fonts.js         Google Fonts download + FontFace registration
  src/hybrid.js        cue plumbing: cues <-> word tokens, line rebuilds
  nsfw/                the censored-word engine, a port of Uncensored (MIT)
    src/page-hook.js     MAIN-world: the caption track and the video's own audio segments
    src/timedtext.js     slot discovery, tokens, time words
    src/rules*.js        measured deterministic fills + the compiled rule data
    src/text-model.js    language priors over candidate words
    src/audio-capture.js slot windows, Whisper calls, fusion, caption patching
    src/whisper-local.js closed-set scoring over whisper-tiny.en (transformers.js + ORT)
    src/acoustic-head.js CNN head over the encoder features
    src/offscreen.js     hosts the worker; the service worker creates it
  src/content.js       overlay renderer + controller
  src/background.js    storage <-> local server mirror
  src/defaults.js      defaults, presets, animation list
  popup/               popup UI
  data/google-fonts.json  bundled catalogue (1,839 latin families)
server/             localhost style server + editor page
tests/              node tests for the pure logic (node tests/run_tests.mjs)
tools/              icon generator
```

## Notes

- Style lives in `%LOCALAPPDATA%\WordPunch\wordpunch-style.json`; the server is the only thing that
  writes it.
- Fonts come from `fonts.googleapis.com` / `fonts.gstatic.com`. Nothing else leaves the machine.
  No analytics, no accounts, no remote code.
- `ext/nsfw/` is a port of [Uncensored](https://github.com/La5u/Uncensored-Youtube), MIT, Copyright (c)
  2026 Lasu — full notice in `THIRD_PARTY_LICENSES/uncensored-youtube-MIT.txt`. The engine's method is
  theirs and is kept as they wrote it: the rule data, the text model, the acoustic head, the slot
  windows and the closed-set Whisper scoring. WordPunch adds only the plumbing — one base64 audio hop
  (this browser build serialises runtime messages as JSON), the manifest wiring, and putting the answer
  into the caption it is already drawing.
- `Alt+S` toggles WordPunch on the current page.

## Privacy and permissions

WordPunch processes everything on your machine. There is no account, no analytics, no telemetry and
no server of ours. What it reads, what it stores, why each permission exists and the Chrome Web
Store Limited Use disclosure are all spelled out in [PRIVACY.md](PRIVACY.md).

## Tests

```
node tests/run_tests.mjs
```

---

If WordPunch saves you time: [buy me a coffee](https://www.buymeacoffee.com/drgekoz).
