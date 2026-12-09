# WordPunch — spec

Clean-room replacement for the SubStyle extension Joe runs in Opera GX. Nothing from the store
bundle is shipped; every line here is new code.

## Problem

The store extension only shows styled subtitles after you open the popup and press
"Load YouTube Transcript". It reads timings by scraping the transcript panel (slow, often blocked),
it has keyframes for exactly one animation (`pop`), so the `fade` / `slide` presets animate nothing,
the font list is four families, and style changes are only pushed to the tab while the popup is open.

## Solution

1. **Auto-apply on every video, no clicks.** Timing comes from YouTube's own caption track
   (`timedtext` `fmt=json3`), read from the player response captured in the page world, so it works
   on load, on SPA navigation and on Shorts. Panel scraping stays as a last-resort fallback.
2. **Word-level animation.** `json3` gives per-word `tOffsetMs`; the renderer builds word spans and
   runs a rAF loop against `video.currentTime`, so karaoke highlight, word-by-word reveal, pop, slide,
   fade and typewriter all work off real timings.
3. **Real font catalogue.** 1839 Google families bundled, searchable, favourites starred. The chosen
   family is downloaded as woff2 bytes and registered with `FontFace` + `document.fonts.add()`, so it
   loads from memory (no page-CSP dependency) and is ready before the first cue paints.
4. **Style persistence you can see.** `chrome.storage.local` for speed, mirrored to a local server on
   `127.0.0.1:8799` that writes `wordpunch-style.json` and serves an editor page. Auto-save on every
   control change, debounced.
5. **Independent switches.** `Videos` and `Shorts` toggles, plus `Alt+S` and a master switch.

## User stories

- I open any YouTube video and styled subtitles appear on their own.
- If a video has no captions, my native subtitles are left completely alone.
- I pick a font, it renders in that font immediately, and it is still that font tomorrow.
- I switch Shorts off but keep videos on.
- I edit the style on `http://127.0.0.1:8799` and the open video updates.

## Decisions

| Decision | Choice |
|---|---|
| Timing source | player-response caption track (`json3`), panel scrape fallback |
| Track pick | own track → English auto-generated → first available |
| Default animation | word-level karaoke |
| Extra knobs | animation speed, accent colour, uppercase |
| Off switch | `Alt+S` + popup master switch |
| Persistence | storage.local + localhost mirror (port 8799) |
| Localhost server | standalone `WordPunch-Server.bat` + Start Menu shortcut |
| Fonts | full catalogue, search + favourites |
| Build | clean-room, publishable as Joe's own extension |
| Scope | `/watch` and `/shorts/` |
| Name | WordPunch |

## Out of scope

- Publishing to the Chrome Web Store (needs a listing, screenshots, privacy policy).
- Burned-in caption export / video transcoding.
- Non-YouTube sites.

## Acceptance

- `npm test` style harness: caption parser, cue grouper, karaoke index math, font CSS parser.
- Live check over CDP on a real YouTube video: overlay present, cue count > 0, word-level true,
  font loaded (`document.fonts.check`), native captions hidden, style POSTed to 127.0.0.1:8799.
