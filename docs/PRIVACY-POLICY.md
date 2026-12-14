# WordPunch privacy policy

WordPunch is a browser extension that draws animated subtitles over YouTube videos. This policy
covers the extension and the optional local style server it ships with.

## What WordPunch does with your data

Nothing leaves your browser. WordPunch has no account, no sign-in, no analytics, no telemetry and no
remote server of its own. It does not sell, transfer or share user data with anyone.

## What WordPunch reads, and why

**YouTube caption text.** WordPunch reads the caption track the page has already loaded so it knows
which words are spoken and when. That text is used to draw the captions on the page and is not
stored after the video is closed.

**The video's own audio segments.** When you turn on censored-word recovery, WordPunch reads the
audio the player is already streaming, decodes it locally in your browser, and scores candidate
words against it. This is how a word YouTube printed as a blank is recovered. The audio is processed
in memory and discarded; it is never uploaded, recorded or written to disk.

**Your style settings.** The font, size, colours, outline, shadow, animation, position and switches
you choose are stored with `chrome.storage.local` in your own browser profile, so the captions look
the same on every video. If you run the bundled local server, the same settings are mirrored to a
JSON file under your Windows user profile (`%LOCALAPPDATA%\WordPunch\wordpunch-style.json`).

**Google Fonts.** If you pick one of the bundled Google Fonts, the font's stylesheet and font file
are downloaded from `fonts.googleapis.com` / `fonts.gstatic.com` so the caption can render in that
face. Only the font you selected is requested. Nothing about you or the page is sent with it.

## What WordPunch never does

- It does not read pages other than YouTube watch pages and Shorts pages.
- It does not record your microphone, your camera, or your tab audio.
- It does not track the videos you watch, and it keeps no history of them.
- It does not run code downloaded from the internet. The word-recovery model, the rules and the
  speech model (`whisper-tiny.en`) all ship inside the extension package.
- It does not contact any server of ours, because there is none.

## The optional local server

`WordPunch-Server.bat` runs a small Python HTTP server on `127.0.0.1:8799` so you can edit your
caption style from a normal browser tab. It binds to loopback only. It is entirely optional: with
the server off, the extension works and your style still saves to `chrome.storage.local`.

## Children

WordPunch is not directed at children and collects no personal information from anyone.

## Changes

If this policy ever changes, the new version is published at this URL and the change is noted in
the extension's changelog.

## Contact

Questions about this policy: ads.doctor.melbourne@gmail.com

_Last updated: 14 December 2026_
