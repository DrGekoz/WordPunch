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
- **Eight animations:** karaoke, word-by-word reveal, typewriter, pop, slide, bounce, fade, none. The
  typewriter caret follows the last revealed letter without taking up room in the caption row.
- **Censored-word recovery:** With local captions enabled, speech recognition runs on the device to
  fill gaps left by YouTube's caption track. If the surrounding words don't match, WordPunch tries
  a wider audio slice and leaves the gap masked if it can't verify a replacement. Recovered text
  stays in the original caption slot. When YouTube exposes a readable audio stream, WordPunch can
  queue recovery up to 60 seconds ahead without changing video playback. Otherwise it uses audio
  already played. If WebGPU inference fails, WordPunch can try Moonshine on WASM.
- **Drop stuttering** shows a word repeated in a row only once, and **Remove ums and ahs** cuts the verbal
  tics — both keep the caption's own timing, and a cue made entirely of a stutter or filler disappears.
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
- `Alt+S` toggles WordPunch on the current page.

## Tests

```
node tests/run_tests.mjs
```

---

If WordPunch saves you time: [buy me a coffee](https://www.buymeacoffee.com/drgekoz).
