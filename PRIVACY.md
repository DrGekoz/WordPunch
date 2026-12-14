# WordPunch privacy policy

Applies to the **WordPunch — Kinetic YouTube Subtitles** extension for Chrome, Opera GX and Edge
(Chrome Web Store item `gkcpdiofhcjfefemaokodikaklaaeeoe`) and to the optional local style server
that ships beside it.

**Last updated: 14 December 2026 · Version 1.9.0**

---

## The short version

WordPunch draws animated subtitles over YouTube videos. Everything it reads is processed on your
own computer. There is no account, no analytics, no telemetry, no advertising and no server of ours
to send anything to, because none exists. WordPunch has never transmitted user data off your device
and does not sell or share it with anyone.

---

## 1. What information WordPunch handles

Chrome's User Data Policy counts a product as handling user data when it collects, transmits, uses
or shares it — **including when that data never leaves the device**. WordPunch handles the
following, and only the following.

### 1.1 Website content on YouTube pages — processed in memory, never stored

| What | Why |
|---|---|
| The caption track the YouTube player has already loaded (word timings and text) | To know which words are spoken and when, so each word can light up in sync |
| The video's own audio segments from the stream the player is already receiving | Only when censored-word recovery is on: to work out which word was spoken where YouTube printed a blank |
| The video's current playback position | To place each caption on the correct frame |

This is the same content your browser has already downloaded to show you the video. It is held in
memory while a video plays and **discarded when the video is closed**. Nothing is written to disk,
nothing is uploaded, and no copy is kept.

### 1.2 Your style settings — stored locally on your device

The look you choose (font, weight, size, colours, outline, drop shadow, animation, position, line
count) and your own saved presets are stored in `chrome.storage.local` inside your browser profile,
so the captions look the same on every video. If you run the optional local style server, the same
settings are mirrored to `%LOCALAPPDATA%\WordPunch\wordpunch-style.json` on your own computer.

These settings contain no personal information: they are a font name, numbers and colour values.

### 1.3 What WordPunch does **not** collect

- No name, email address, phone number, postal address or any other personally identifiable
  information.
- No account, sign-in, username or password — WordPunch has no login of any kind.
- No financial or payment information.
- No health information.
- No authentication information or cookies.
- No personal communications (emails, texts, chat messages).
- No location data.
- No web history: WordPunch does not record which videos or pages you visit, and keeps no list of
  them.
- No user activity monitoring: no keystroke logging, no mouse tracking, no network monitoring.
- No form data, and no content from any site other than YouTube watch pages and Shorts pages.
- No persistent identifiers: WordPunch does not read, store or transmit the extension ID, a device
  ID, or any generated identifier.

---

## 2. How that information is used

Strictly to provide the extension's single purpose, which is stated on the Chrome Web Store page:

1. **Website content** is used to render animated, word-timed subtitles over the video you are
   watching, and — when you have censored-word recovery switched on — to restore words YouTube
   printed as a blank.
2. **Your style settings** are used to style those subtitles consistently across videos.

That is the complete list of uses. The data is never used for advertising, profiling, credit or
lending decisions, market research, analytics, or any purpose unrelated to drawing subtitles on the
video you asked to watch.

---

## 3. What is shared

**Nothing.** WordPunch does not sell, rent, transfer or disclose user data to any third party. There
is no developer-operated server, no analytics provider, no ad network, and no third-party SDK.

Two kinds of traffic leave the extension, and neither carries user data:

- **Google Fonts** (`fonts.googleapis.com`, `fonts.gstatic.com`) — when you pick one of the bundled
  Google Fonts, the font's stylesheet and font file are requested over HTTPS so the caption can
  render in that face. Only the font you selected is requested. No page content, caption text, audio
  or identifier is sent with the request.
- **YouTube and its video CDN** (`www.youtube.com`, `*.googlevideo.com`) — the extension reads the
  caption track and stream segments the page already loaded. It does not add requests of its own to
  YouTube and sends no information about you to it.

The optional local style server listens on `127.0.0.1` (loopback) only. Traffic between the extension
and that server stays on your own computer and never crosses a network.

---

## 4. Limited Use disclosure

WordPunch's use of user data complies with the Chrome Web Store User Data Policy, including the
Limited Use requirements:

- **Allowed use.** Data is used only to provide or improve the extension's single, user-facing
  purpose: drawing word-timed subtitles over YouTube videos you are watching, and restoring words
  YouTube printed as a blank when you have that feature enabled. Its use is limited to what that
  feature requires.
- **Allowed transfer.** Data is not transferred to anyone. There is no transfer for advertising, for
  sale, or for any purpose other than the extension's own functionality. WordPunch does not transfer
  user data to third parties for any reason other than compliance with applicable law, and no such
  transfer has ever occurred.
- **Prohibited advertising.** WordPunch does not use or transfer user data to serve personalised,
  retargeted or interest-based advertising, and contains no advertising code.
- **Prohibited human interaction.** No human — the developer included — can read your data. It is
  processed in memory on your device and is never transmitted to a person, and no developer tooling
  exists that could read it. WordPunch does not collect data for the purpose of aggregating or
  anonymising it.

---

## 5. Security

- All network requests WordPunch makes use HTTPS (TLS). There is no plaintext HTTP request to any
  internet host.
- The extension-to-local-server channel is loopback-only (`127.0.0.1`), which the User Data Policy
  treats as a transmission between your browser and a native program on the same computer and does
  not require encryption. No such traffic leaves the machine.
- Data held on disk is limited to your style settings, which contain no personal information.
- WordPunch runs no code fetched from the internet. The word-recovery rules, the text model, the
  acoustic head and the `whisper-tiny.en` speech model all ship inside the extension package, so the
  installed package is exactly what was reviewed. It declares `script-src 'self'` in its content
  security policy.

---

## 6. Retention and deletion

- **Caption text and audio:** not retained at all — memory only, released when the video closes.
- **Style settings:** retained until you change them. They are removed when you clear the
  extension's storage (`chrome://extensions` → WordPunch → *Remove*, or *Clear site data* for the
  extension), and `%LOCALAPPDATA%\WordPunch\` can be deleted at any time if you ran the local server.

Because nothing is transmitted, there is no server-side copy to request, correct or delete.

---

## 7. Permissions and why each one exists

WordPunch asks for the narrowest set of permissions that its features need. It requests no optional
permissions and no permission it does not use today.

| Permission | Why it is required |
|---|---|
| `storage` | To save your caption style and presets locally so they survive a restart |
| `offscreen` | To run the bundled speech model that restores censored words; Chrome requires audio work that is not attached to a visible page to happen in an offscreen document |
| `https://www.youtube.com/*` | To run on watch pages and Shorts, read the caption track the player already loads, and draw the caption layer |
| `https://*.googlevideo.com/*` | To read the video's own audio segments, locally, when censored-word recovery is on |
| `http://127.0.0.1:8799/*`, `http://127.0.0.1:8801/*` | The optional local style server and its editor page, on your own machine only |
| `https://fonts.googleapis.com/*`, `https://fonts.gstatic.com/*` | To fetch the Google Font you chose for your caption style |

Full justification text for each of these is published on the Chrome Web Store listing.

---

## 8. Children

WordPunch is not directed at children under 13 and collects no personal information from anyone,
of any age.

---

## 9. Changes to this policy

If this policy changes, the updated version is published at this URL and the change is noted in the
repository's `CHANGELOG.md`. The date at the top always reflects the current version. Material
changes to what the extension collects would also be described on the Chrome Web Store listing, and
would require new permissions to be accepted by you before they take effect.

---

## 10. Contact

Questions about this policy or about data handling in WordPunch:

**ads.doctor.melbourne@gmail.com**

Developer: Joseph Williams (DrGekoz) — https://github.com/DrGekoz
