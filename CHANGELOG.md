# Changelog

## 1.9.0

- **Context fill works again, and it is the fallback it was meant to be.** 1.8.0 stopped loading
  `ext/src/evidence.js` and stopped calling `applyRecovered`, so *Context fill when the model is
  silent* stored a setting and then did nothing at all. The evidence gate is wired back in and runs on
  the markers the censored-word engine could not answer: a strong measured prior fills them
  (`what the [_] out` is *fuck*), a weak context fills nothing, and a word the engine hears later
  replaces the fill on the next repaint — audio still outranks it. On by default, and an explicit off
  is kept.
- **The type size can no longer be wedged by a bad style.** Every style that enters the popup or the
  overlay is coerced to real numbers — size, weight, outline, position, speed, lines, shadow — so a
  `null`, a string or an empty value from an older build, a hand-edited style file or the localhost
  editor takes the default. Before this, such a value painted `font-size:undefinedpx` (the browser's
  inherited size) while the panel's Size slider showed something else, and moving it looked like it
  did nothing.
- **One failing step no longer freezes the panel or the overlay.** The popup saves and broadcasts a
  change *before* it repaints itself, and guards the repaint, so a paint error cannot take the save
  and the live apply down with it — which is what made the size control look dead and stopped every
  other setting refreshing too. `content.js` guards each apply step and always clears the row-repair
  latches, so a throw can never leave the previous look on screen for the rest of the session.
- **The Minimal preset sets its own spacing, shadow and position again** — three of its keys had been
  swallowed into a comment, so picking it inherited whatever the previous style happened to have.
- The load-verification script reads the version from the package instead of a pinned literal.

## 1.8.1

The settings panel had three things left over from the local-transcript pipeline that the
censored-word engine replaced. They answered nothing, and one of them was holding a working
feature hostage.

- **No more local-captions UI.** "Local captions" has not selected a transcript since the engine
  arrived — it decorates YouTube's own track instead of replacing it. The switch, its note about
  caption sync, the speech-model download bar and the `Model: …` read-out are gone; `Model: No
  model loaded yet · starts with the first video` was the panel asking a document that no longer
  exists.
- **Restore censored words stands on its own switch.** The engine was enabled by
  `recoverSwears && localCaptions`, so with the dead switch off the engine was off, and the panel
  only showed the row when the dead switch was on. The gate now reads `recoverSwears` alone: on by
  default, always visible, with *Context fill when the model is silent* under it.
- **The NSFW colour row is always shown, and its swatch is finally visible.** The chip rule that
  hides a chip's own checkbox (`opacity: 0; width: 1px`) was hiding the colour input too, so the row
  offered no control at all.
- **YouTube's caption box is hidden while WordPunch draws**, with no switch in the way.
- The suite prints its totals once, at the end, after every check has run — it used to report from
  inside a timer, before a third of its own checks.

## 1.8.0

The censored-word recovery is no longer WordPunch's own approximation of
[Uncensored](https://github.com/La5u/Uncensored-Youtube) (MIT). It is that engine, ported whole.

- **The engine is theirs, kept as written.** `ext/nsfw/` carries their page hook (the caption track and
  the video's own audio segments), slot discovery, the compiled rule data, the text model, the acoustic
  head, the slot windows, the fusion and the closed-set Whisper scoring over `whisper-tiny.en` with
  transformers.js and ORT. Audio comes from the stream itself, not from a microphone or a tab capture.
- **What WordPunch adds is plumbing, and only plumbing.** The manifest wiring; one base64 audio hop,
  because this browser build serialises runtime messages as JSON and an `ArrayBuffer` would arrive as
  `{}`; and the answer put back into the caption WordPunch is already drawing.
- **The native caption box is hidden, not raced.** Clicking YouTube's CC button lost: the player
  re-enables captions on a seek or a track change and then both renderers are visible. A stylesheet now
  hides the box while WordPunch draws, and hands it back when WordPunch stops.
- **A swear is coloured whether or not it was repaired.** YouTube's automatic track prints `shit` and
  `bullshit` in plain sight while masking `fuck`; colouring only the restored words left those white.
  The vocabulary decides, and it survives the karaoke loop that rewrites colour every frame.
- **Fixed: stale captions stacked under the new ones.** The overflow-repair paths returned before the
  block was claimed, so the block stayed in the DOM with nobody owning it and the next cue drew on top.
  The block is claimed the moment it is attached.
- **Fixed: a dead local-transcript branch froze the overlay.** With "Local captions" on, the removed
  Parakeet path still ran, sat in `local-loading` and took the renderer down with it. That switch no
  longer selects a transcript, because the engine decorates YouTube's track instead of replacing it.
- **Fixed: `[_]` slots that could never fill.** The model now preloads the moment the engine is
  enabled rather than when the first slot arrives - a slot whose audio was dropped before the model was
  ready could never be answered.
- The old evidence layer (`ext/src/evidence.js`, the prefetch pass and the local transcript) is no
  longer wired in. The files stay until its tests are retired.

## 1.7.11

- **A recovered swear is checked before it is printed.** Every word the speech model returns for a
  censored slot now goes through an evidence gate (`ext/src/evidence.js`) instead of straight onto the
  screen. Hardening pass built on the architecture of
  [Uncensored](https://github.com/La5u/Uncensored-Youtube) (MIT, attributed in `THIRD_PARTY_LICENSES/`).
- **Impossible recoveries are refused.** Six words in 1.3 seconds, a single word filling the entire
  window, or the same word four times in a row (a decoder loop) are arithmetic rather than judgement:
  the marker stays visible instead. The check runs on everything the engine returned for the window,
  anchors included - the old anchor-stripping could hide a loop by deleting two of its words.
- **A mishearing is corrected from the sentence, narrowly.** When the engine returns a non-swear that
  is one letter from a strong prior on the same consonant skeleton, the prior wins: "sheet" becomes
  "shit", "fuk" becomes "fuck". A different first letter is left alone, so "duck" stays "duck" - a
  visible marker would still have been better than a wrong swear on screen.
- **A marker with no audio can be filled from the caption itself.** `what the [_]` is `fuck`,
  `an [_]` is `asshole`, `all [_] up` is `fucked`; the table is measured data with its support counts
  carried over (772 rows behind `what the [__]`). Fill only happens at probability >= 0.90 with at
  least 10 supporting rows, and audio always outranks it. New switch under
  **Restore censored words**: *Context fill when the model is silent*, on by default.
- **Recovery is measured now, not asserted.** `tests/recovery_evidence.test.mjs` runs eight fixtures
  with known truth through the real pipeline and prints precision and coverage; `npm test` gates on
  precision and on no impossible recovery being printed. Current: precision 83.3% (5/6 words),
  coverage 62.5% (5/8 markers), with the one miss named in the fixture set.
- **The page says what the gate did.** `data-wp-recovery` now carries `gate: { fromAudio, corrected,
  fromContext, rejected, contextOn }` next to the existing heard/ok counts.
- Nothing in the 1.7.10 path was rewritten: `applyRecovered` keeps its old three-argument behaviour
  exactly, and every pre-existing test is untouched and still passing (126 tests).

## 1.7.10

- **No second typing caret.** Splitting a cue at paint time wrote into the live line to measure it, which
  left the caret painted at the old position - a second bar further up the screen. The measurement now
  happens on a hidden copy of the line, and the typing class is cleared from every word before it is
  applied to the current one.
- **Recovery reports itself.** The page exposes `data-wp-recovery` with the pass note, heard/ok counts,
  the last window error, whether audio is running, whether the engine is in buffer-only mode, whether the
  audio-ahead streams are registered, and how many censored markers are on screen - so "which link is
  failing" is answerable instead of guessed.

## 1.7.9

- **Why the swears never landed: `captionsDriving()` was called but never defined.** Every audio segment
  threw a ReferenceError while building the message, before it was sent - so nothing reached the engine,
  the audio ring stayed empty, and every recovery window answered "outside the audio buffer". The captions
  themselves came from YouTube so the screen still looked fine, which is exactly why it looked like only
  the swears were broken. The helper is defined now, and a failed mode check can no longer cost the audio.
- **Moonshine never kept its audio either**, so on that engine the ring was empty regardless. Both engine
  branches now call `rememberAudio`.
- **Stutters now actually collapse.** Cue words carry `text`, and the cleaning pass was reading `t`, so
  every word looked empty and "and and and" survived untouched. Both shapes are read now, and the line
  splitter uses the same accessor instead of producing "undefined".
- **One line means one line.** The overflow check tested `scrollWidth`, which a wrapped line never
  exceeds - so it could not fire. It measures painted rows now, cuts slightly tighter and repaints, and as
  a last resort cuts the cue itself at paint time, where the real layout is known.
- Rows are re-cut once the webfont has loaded, since an unloaded face measures short.

## 1.7.8

- **Re-animate stutters**: a sub-toggle under Drop stuttering. The collapsed word still animates once for
  every repetition that was actually spoken - `animation-iteration-count` is set to the repeat count, and
  in karaoke mode (which has no keyframes of its own) the word pulses instead. The count is cleared again
  as soon as the playhead leaves the word.
- The repeat count is recorded while collapsing, including when the repetition is the first word of the
  *next* cue: in that case the count and the time go on the word in the cue before, which is the one still
  on screen.
- The sub-toggle is indented under Drop stuttering, greyed out and disabled while that is off, since a
  replay only means something if the repeats were collapsed.

## 1.7.7

- **Drop stuttering.** A word repeated in a row - twice or more, including across two caption cues - is
  shown once. The word that is kept absorbs the dropped one's end time, so nothing slides; a cue left
  empty disappears.
- **Remove ums and ahs.** Standalone fillers (um, umm, uh, uhh, uhm, erm, er, ah, ahh, eh, hmm, mm, mmm,
  mhm, hm) are dropped. Whole-word only, so "umbrella", "hammer" and "ahoy" are safe.
- Both run before any measuring or line cutting, and either toggle rebuilds the rows immediately.
- **The live preview panel is gone**, at Joe's request: the box, its snapshot loop and its 140 ms refresh
  are removed, along with the label. The panel is settings only now.
- A name collision caught by the suite: a new `wordKey()` shadowed the token-based one used by the
  duplicate-merge pass, which broke two older tests until it was renamed `spokenKey()`.

## 1.7.6

- **The panel says "Live preview" again**, permanently, with the current state beside it (the track name,
  "no video", "loading captions..."), so the label never disappears when the status changes.
- **The preview box is a fixed size.** It used to be measured from its own content and grew or shrank with
  every caption, which moved the whole panel around. It is now a fixed 124px, content centred, overflow
  clipped.
- **The preview cuts long lines too.** A row wider than the panel is cut at the word that overflows and
  continues on the next line, using the same splitter as the page, so the preview never wraps a line
  underneath itself or shrinks it to fit.

## 1.7.5

- **Swear recovery, every link in the chain made fault-tolerant.** Four things could each silently
  produce "hears nothing": the engine's timestamp unit (seconds vs milliseconds) pinned every word to the
  end of the window; an anchor written as "So," or "then." never matched the caption's "so"/"then" and the
  recovered word was discarded; a dropped anchor threw away an otherwise perfect result; and a marker
  whose narrow window missed the word was never retried with more audio. Now: the unit is detected from
  the raw values, words with no timestamps are spread evenly across the window, anchors compare on
  letters and digits only, a missing anchor falls back to the shape of the heard run (first and last are
  the known words), and every third pass with nothing ever recovered asks for a six-second slice around
  the marker on screen. The breadcrumb now reports `ok:` alongside `heard:` and the last error.
- **Lines are cut again when the width changes.** Only the sound-tag and capital settings used to trigger
  a re-cut, so a new font or size left the old rows in place and the overflow wrapped underneath again.
  The cut is now keyed to a signature of font, size, weight, tracking and case, and a row that still
  overflows its box after layout cuts slightly tighter and paints once more, so the extra words always
  become the next line in time.

## 1.7.4

- **A long line is cut, not squashed.** The overflow words become the next line, which begins at their
  own caption time and follows on afterwards instead of stacking underneath. The type stays the size you
  set; only a single word wider than the whole row is still shrunk, because nothing else can be done
  with it. Measured against the live overlay width with the real font, and cached per style.
- **The drop shadow is a filter now**, not a text-shadow layer: `drop-shadow()` is built from the glyphs
  as they are painted, so font weight and the outline stroke are accounted for by the browser instead of
  being approximated with a scaling factor and a stroke nudge. It is applied per line and combined with
  the idle `saturate()` so dimmed lines keep their shadow.

## 1.7.3

- **Captions genuinely start on a page load now.** `no-video` was in the terminal-stage list, and on a
  normal load the first activation runs before YouTube has built its player - so the page was declared
  finished before it began, and nothing ever tried again. Which is why pressing reload appeared to fix
  it. Retrying is now decided per stage: `no-video` every 1.2 s, `no-captions` every 12 s,
  `no-caption-tracks` every 20 s, anything unexpected every 3 s, and only master/page-type off are
  final.
- **Presets: 6 became 28**, each naming its own typeface and able to carry a drop shadow. Chips show
  their own lettering, sit in a scrollable two-column grid, and filter by All / Built-in / Yours or by
  search over name and font.
- **Custom presets.** `+` opens a naming row and saves the whole current look; custom chips are dashed,
  delete on hover, and survive reloads in `chrome.storage.local`.
- **Sliders read at a glance**: filled track up to the value, larger thumb, hover and focus states.

## 1.7.2

- **The drop shadow follows the type.** Weight scales the offsets and the blur (400 is the base, 900
  throws a 1.2x heavier shadow, lighter weights sit at the base rather than shrinking to nothing), and
  the outline width both widens the blur and pushes the shadow clear in its own direction, so a 4px
  stroke no longer sits on top of a shadow that is smaller than it.
- The shadow stays the last layer of the `text-shadow` stack, so the stroke is painted over it and stays
  crisp.
- Four unit tests pin the arithmetic: weight scaling, stroke push, the base weight, and a zero X offset
  staying centred.

## 1.7.1

- **Drop shadow, with its own controls.** A toggle plus offset X, offset Y, blur, opacity and colour. It
  replaces the soft outline shadow rather than stacking on top of it, and a malformed colour falls back
  to black instead of producing invalid CSS.
- **The font list is a dropdown.** The Font header toggles it and remembers the choice, so the panel
  below is reachable without scrolling past 1,800 names.
- **Scrollbars are styled** to match the panel instead of the platform default.
- **A real bug in the recovery path.** The Moonshine fallback is a callable pipeline, not an object with
  `.transcribe`, so the look-ahead branch threw a TypeError, the request came back empty every time and
  each marker was written off after three attempts - which is exactly why a swear could sit there as
  `[ __ ]` for a whole video. Both engine shapes now go through one `transcribePcm()` adapter.
- **Failures no longer burn a marker's attempts.** "outside the audio buffer", "engine: ...", no reply
  and empty results are retryable, the attempt cap rose from 3 to 8, and a window request that never
  answers times out after 6 s instead of hanging the pass.

## 1.7.0

- **Censored words are read ahead of playback.** The page bridge now exposes the audio-only stream (its
  URL, init range and index range) from the player response. `src/prefetch.js` reads the stream's own
  `sidx` table of contents, fetches only the byte range covering a marker, lets the browser decode it
  through Media Source Extensions into a silent element (gain 0, so nothing is heard), and captures the
  samples at 16 kHz. The model therefore hears the swear before the video reaches it instead of after.
- **The live buffer stays as the fallback.** If the stream cannot be read (no index, refused range, a
  codec the browser will not decode, autoplay refused), `probe()` resolves null and the window request
  falls back to the rolling buffer, which now also asks as soon as the marker itself has been heard
  rather than waiting for the following word.
- `https://*.googlevideo.com/*` added to host permissions, which the range reads require.

## 1.6.5

- **A page starts on its own.** The first activation could be decided before the saved style had
  arrived, so nothing ran and the page looked dead until it was reloaded. Activation is retried once the
  style is actually here, and the watchdog retries a start it never managed (throttled, and never for a
  page that has legitimately decided not to run).
- **The engine warms itself.** The speech model is loaded as soon as captions are on screen rather than
  when the first censored word arrives, and the offscreen document loads it at start-up when it has been
  used before. The weights live in the browser cache, so that is seconds of setup, not a download.
- **Recovery uses the real model.** A window request waits up to 8 s for Parakeet instead of falling
  straight through to Moonshine tiny, which does not reliably catch one short swear in a 1.5 s window.
  Asking to load the engine now answers when Parakeet is ready, so the panel names the model that is
  actually doing the work.

## 1.6.4

- **The recovery never fired because the playhead was read from a remembered element.** It sat at 5.6 s
  while the page played past 95 s, so no censored marker ever qualified as "spoken" and the loop had
  nothing to ask for. The playhead is now the furthest position reported by any <video> on the page, and
  the engine's own recorded position is used as a second opinion - whichever is further along wins.
- **Windows were too narrow to recognise a word.** A marker between two closely spaced words produced a
  few hundred milliseconds of audio; windows now widen to at least 1.5 s of context and take a larger
  pad (300 ms).
- **Running past the buffer is no longer counted as a failure.** It is a timing accident, so the marker
  stays eligible for the next pass instead of being written off after three tries.
- **The settings panel shows the version it is running** (`v1.6.4` beside the title), read from the
  manifest, so a reload can be confirmed at a glance.

## 1.6.3

- **YouTube's own captions are switched off while WordPunch is drawing them.** The stylesheet already
  hid the native caption window, but the track stayed enabled: the player kept fetching and rendering
  it underneath, and it reappeared the instant WordPunch stopped. WordPunch now presses the player's
  subtitle control once the caption track is secured, so the native captions are genuinely off rather
  than merely invisible, and it only ever presses the control when it is on.

## 1.6.2

- **Lines shown is now exact.** A caption that wrapped became two rows while the setting said one, and
  set to two it could reach three - the block was as tall as the text needed, not as tall as the
  setting. Each cue is measured after layout and the type is scaled down (never below 55% of the
  configured size) until it occupies a single row, so one line means one row on screen and the space
  reserved above the text matches the setting.

## 1.6.1

- **The hybrid pass could latch and never run again.** `hybridCues()` awaited `requestTracks()`, a
  message to the page bridge with no timeout. When that reply did not arrive the await never settled,
  the pass stayed marked busy, and every later pass returned at the first guard - which presented as
  captions that simply stopped. Every step is now time-boxed (bridge 1.5 s, page HTML 2.5 s, track
  fetch 3 s, timedtext 2.5 s per try) and a busy flag older than 8 s is aged out rather than trusted.
- **The transcript was stuck behind the recovery work.** Caption lines were only rendered after the
  marker loop, so one slow window request kept the whole transcript off screen. Lines now render as
  soon as the cues load; recovery runs afterwards and cannot take the display down with it.
- **A reset threw away recorded audio.** `wp:whisper-reset` cleared the ring buffer, so the first
  recovery request after any seek was answered with "outside the audio buffer". Ring entries carry
  absolute media times, so they stay valid across a seek - the clear is gone.
- **The engine had two callers at once.** A recovery window could transcribe while a live segment was
  mid-transcribe on the same ONNX session. Both now run through `runExclusive()`; the window request
  also waits for the model to load and falls back to Moonshine when Parakeet is unavailable.
- **Censored words were silently dropped.** `isMarker()` and the tag guard in `applyTextOptions()` had
  been written with doubled backslashes, so they matched a literal backslash and never matched a
  marker - YouTube's `[_]` was treated as a caption tag and filtered out. `[_]`, `[__]` and the
  non-breaking-space form are all recognised now, and the marker survives to the screen.
- **A line's first word was stranded on its own line.** `breakOnCapital` was splitting caption cues
  that YouTube had already broken into lines, pushing the rest of the line down one. Caption-driven
  cues skip that splitter, so lines match the track exactly.
- **The previous word's animation replayed during silence.** Every hybrid pass rebuilt the cue list,
  and a rebuild clears and re-renders the cue, restarting the current word's animation. The rebuild now
  compares a signature (lines, words, swears, first/last time) and returns early when nothing changed.

## 1.6.0

- Caption timing is the caption's own: `tokensFromCues()` takes YouTube's per-word times straight from
  the track, `toCuesByLine()` keeps YouTube's line breaks, and the display uses them. The local model
  contributes only the words YouTube censored.
- Once captions drive the display, segments are sent with `bufferOnly` so the engine records audio for
  recovery and skips transcription entirely.
- `hybrid.js` added: marker and noise handling, recovery windows bounded by the words either side of a
  marker, merging recovered words back with the anchors used as listening points only, and an `nsfw`
  flag that survives re-wrapping.
- Offscreen keeps a three-minute rolling buffer of decoded 16 kHz audio and transcribes any buffered
  span on request (`wp:whisper-window`).

## 1.5.0

- Settings panel names the model actually running (Parakeet TDT 0.6B EN - WebGPU - ready, the Moonshine
  fallback, or the download in progress) instead of a fixed sentence.
- Accuracy harness in `testdata/`: a 19-minute talk with its human caption track, served locally at a
  `/watch` URL so the extension treats it as a real watch page, with capture and comparison scripts.

## 1.4.1

- Segment length 2 s: measured 3.17-4.29x realtime (median 3.7x) against 2.46-2.70x at 1.5 s, with the
  playhead lag settling at 1.8-3.3 s.

## 1.4.0

- Caching that reuses what is already transcribed: seeking no longer wipes the transcript, a segment is
  only transcribed when `cacheCovers()` says the span is unknown, and covered stretches are skipped
  outright. Speaker colours and the multitalker experiment were removed.

## 1.1.3

- **The preview now uses the page's own style function and font loader** — the two things that made it
  disagree with the video. `cssFor()` lives in `captions.js` and both surfaces call it; `loadFontForPreview`
  delegates to `fonts.js`, which maps the requested weight to the weights the family actually ships.
- Root cause of the size bug: the popup carried its own `cssFor` copy with `Math.round(fontSize * 0.42)`
  left over from the old fake demo. 54px rendered at 23px, which also made the text shape and width
  wrong. The popup copy is gone.
- Root cause of the font mismatch: the popup asked Google's CSS2 API for the configured weight directly
  (`wght@900`), which returns **HTTP 400** for a family that only has 400 (Delicious Handrawn), so the
  stylesheet never loaded and the preview drew in Arial while the video drew the real face. `fonts.js`
  already solves this; fonts.js is now loaded in the popup and used.
- The preview draws at **1:1** — exactly the configured font size, no adaptive scaling — wrapping to the
  panel width, with the box height following the text.
- Verified with a differential loop that compares declared family, resolved family, weight, font-size and
  the rendered pixel width of the same string in both contexts: identical (Delicious Handrawn, 900, 54px,
  523.9px) across three samples.

## 1.1.2

- **The preview reads at a glance again.** The caption is drawn at its real size with the real font,
  then scaled to FILL the box width (short lines grow up to 2.9x, long lines shrink only as far as they
  must). The previous version scaled the whole 1920x1080 frame instead, which left a 23px caption
  rendering at about 4px.
- The box height follows the caption: snug around the text with an 18px margin, no dead band above or
  below.
- The font is loaded before measuring, with a 2.5s safety net, so a blocked font shows the fallback
  rather than an empty box, and the scale is never computed against the wrong face.

## 1.1.1

- **The preview is now the overlay's own renderer.** The page and the popup share one stylesheet
  (`overlayCss()`), so the mini caption uses the same font, weight, size, letter-spacing, transform,
  text shadow, padding, accent colour, idle opacity and per-animation rules — it is the real thing
  scaled down, not a lookalike. The font is loaded and confirmed before drawing, so it never flashes a
  fallback face.
- **No dead space.** The preview measures the rendered caption and crops the window to the band it
  actually occupies (caption height plus the bottom offset plus breathing room), sized from the video's
  true 1920x1080 frame rather than the player element, so there are no letterbox bars inside the box.
- Verified in the live popup: box 376x68 with the caption 26px off the bottom against an expected 25px
  for a 12% offset, video aspect preserved, real font reported as loaded, and the text matching the
  playing video's current line.

## 1.1.0

- **A capital letter forces a new line.** Each caption is split into display lines at every
  sentence-style capital, so one spoken line finishes and the next begins on the next capital instead
  of everything running together. All-caps words are ignored (shouting is not a sentence start), and
  leading punctuation still counts, so `"Hello` and `...And` break correctly.
- Splits keep their own word timings, so karaoke, hidden-upcoming words, multi-line windows, the sync
  lead and the live preview all behave exactly as before.
- New **New line on capital letters** toggle in the popup and editor (on by default) for tracks where
  name lists or shouted phrases make the rule too choppy.
- Verified against a real 400-cue caption track: 395 filtered cues became 567 lines and no line held a
  capital after its first word.

## 1.0.10

- **The preview is now the real thing.** The popup asks the content script what is on screen and draws
  that, so the box shows the actual caption line from whichever video is playing, with the same font,
  size, outline, accent highlight, hidden-upcoming words and bottom offset. It is a 16:9 stage sized to
  the real video and scaled down, so what you see is what the overlay is doing at that instant.
- The popup asks through the service worker, which finds the YouTube tab that actually has captions, so
  the preview works even when the popup is not the focused tab.
- Status text under the box reports the live track name, "loading captions...", "no captions on this
  video", or "switched off" instead of a fake demo loop.
- Regression tests lock in that the master switch ships **on** (`enabled`, `videosOn`, `shortsOn` all
  true by default, explicit opt-out still respected).

## 1.0.9

- **Fixed the master switch.** Turning WordPunch off now tears the overlay down and restores YouTube's
  own captions; turning it back on rebuilds the captions straight away. The style-apply refactor had
  reduced the switch to a repaint of the cue already on screen, so it looked dead.
- The style poller no longer skips hidden tabs, so a change made in the editor still lands on a video
  tab that is behind another window (measured: off in 1.25s, back on in 0.93s).
- Sync panel simplified to the **Resync** button only; the slider and nudge arrows are gone from both
  the popup and the editor.

## 1.0.8

- **Every animation style now highlights the spoken word** in the accent colour: pop, slide, bounce and
  typewriter keep their own motion and gain the karaoke highlight on top. Karaoke keeps its extra scale
  lift; the other styles keep a clean transform so their motion is not fought by the highlight.
- **Font filters.** A funnel button sits between the search box and the favourite star, opening filters
  for style (Sans Serif / Serif / Display / Handwriting / Monospace), weight (Light / Regular / Medium /
  Bold, multi-select), favourites-only, and sort (Popular / A-Z / Most weights). The button carries a
  badge with the active filter count, Clear resets everything, and the choice is remembered between
  sessions. Same panel in the localhost editor.

## 1.0.6

- **Timing is now derived from the animation itself.** Entrance animations (pop / slide / bounce) lead
  by their own full duration so they finish exactly when the word is spoken; karaoke and typewriter
  lead by zero and start on the word. The old flat "80% of animMs" fudge is gone.
- **Per-animation sync trim.** Each animation keeps its own offset, so dialling in pop does not move
  karaoke. A global trim sits on top if you want everything shifted together.
- **Sync controls** in the popup and the localhost editor: ◀ / ▶ nudge by 5ms (Shift = 50ms), a
  -400..+400ms slider, and a live readout ("+40 ms earlier").
- **Resync** button: zeroes every animation's trim, returning each one to its computed perfect
  timing.
- The sync values are part of the saved style, so they travel with presets, hot-swap live, and survive
  restarts.

## 1.0.5

- Popup status text is gone: a single bare reload button replaces it (no labels, no context).
- **Realtime hot-swap.** Style changes land on the live video without a reload:
  the popup broadcasts straight to every YouTube tab, and the page itself polls the local server
  every 400ms so edits made in the localhost editor apply just as fast. Storage echoes and stale
  server copies are ignored by timestamp so settings can never bounce backwards.
- The editor loads the current settings from localhost on open and picks up changes made in the
  popup, so it never saves over newer values.

## 1.0.4

- Buy me a coffee link pinned to the bottom of the popup and the localhost editor, showing the
  extension version from the manifest.

## 1.0.3

- **Fixed: real speech could be swallowed.** A lone `(` or `[` in an auto-generated track started a
  tag buffer that consumed the rest of the cue, so spoken words vanished. The buffer is now capped at
  three words and leftover brackets are trimmed instead of eating the word.
- **Fixed: words landed ~0.3s late.** Word visuals (reveal, pop, slide, bounce, typewriter letters)
  are now triggered ahead of the playhead — 80% of the animation length, clamped to 80-400ms — and the
  cue switch is pulled forward by half an animation. Animations now finish on the beat instead of after it.
- Verified on a 2h episode: 1,979 of 24,287 tokens filtered were all `>>`, `[music]`, `[cheering]`,
  `[laughter]` or `[__]` — no spoken word removed.

## 1.0.2

- Animations are now **per word**, not per line. Pop / slide / bounce trigger on every word as it is
  spoken instead of only the first word of each line.
- **Typewriter** prints letter by letter, paced by each word's own measured duration.
- Removed **Word by word reveal** and **Cue fade** — both were indistinguishable from Karaoke.
- **Uppercase** (and every other look change) now repaints the live cue immediately.
- Animations no longer drag font/colour with them: presets change the look, the animation dropdown
  changes only the motion.
- `>>` speaker-change arrows are stripped and can never appear on screen.
- New **Accessibility captions** switch (off by default): `[laughter]`, `(applause)` and friends are
  dropped unless it is on, and render as tagged words with correct spacing when it is.
- `Lines shown` defaults to 1; with hide-upcoming on it holds earlier lines instead of printing ahead.

## 1.0.1

- `Lines shown` now defaults to **1**.
- With **Hide upcoming words** on, `Lines shown` is a hold-window instead of a print-ahead preview:
  the active line sits at the bottom and earlier lines stay on screen above it until newer lines
  push them out. With 2 lines, line 1 is held while line 2 prints, and nothing upcoming is shown
  early. Turn the toggle off and the older top-first preview behaviour returns.
- Popup and localhost previews now use the same row rules as the real overlay, including the
  typewriter caret and cue-level entrance animations.
- Checkbox/chip controls restyled to match the settings panels.

## 1.0.0

- Clean-room WordPunch: auto-applying, word-level subtitle overlay for YouTube videos and Shorts.
- Timings captured from the player's own caption request (YouTube's `timedtext` endpoint now returns
  an empty 200 body, and forged transcript calls 400), with the transcript panel as fallback.
- 1,839 Google Fonts, searchable, loaded as woff2 bytes through the FontFace API.
- Eight animations, 1-4 lines, independent Videos/Shorts switches, `Alt+S`.
- Style auto-saved to chrome.storage and mirrored to a local server on 127.0.0.1:8799 with an editor page.
