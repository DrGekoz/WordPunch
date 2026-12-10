/* WordPunch — caption parsing and timeline.
 * Pure functions are exported on globalThis.WordPunchCaptions so they can be unit-tested in node
 * without a DOM. Only parseSrv3 / readPanelCues touch browser APIs.
 */
(function () {
  const BREAK_GAP_MS = 900;
  const BREAK_AFTER_SENTENCE = true;
  const MAX_WORDS_PER_CUE = 9;
  const MAX_CUE_MS = 4200;
  const MIN_WORD_MS = 90;

  function tidy(text) {
    return String(text == null ? '' : text).replace(/\u200b/g, '').replace(/\s+/g, ' ').trim();
  }

  /** json3 -> raw word records. Segments without offsets keep the event's own start. */
  function wordsFromJson3(data) {
    const words = [];
    const events = (data && data.events) || [];
    for (const ev of events) {
      if (typeof ev.tStartMs !== 'number' || !ev.segs) continue;
      const dur = typeof ev.dDurationMs === 'number' && ev.dDurationMs > 0 ? ev.dDurationMs : 600;
      let offset = 0;
      for (const seg of ev.segs) {
        const text = tidy(seg.utf8);
        const start = ev.tStartMs + (typeof seg.tOffsetMs === 'number' ? seg.tOffsetMs : offset);
        if (text) words.push({ text: text, start: start, end: start + dur });
        offset = typeof seg.tOffsetMs === 'number' ? seg.tOffsetMs : offset;
      }
    }
    return words;
  }

  const TAG_BUFFER_MAX = 3; // a real tag is 1-3 words; anything longer is stray punctuation

  /**
   * Keep "[sighs heavily]" as one token instead of splitting it on the space.
   * The buffer is deliberately capped: a lone "(" or "[" in an auto-generated track must never
   * swallow the rest of the line, which reads as missing speech.
   */
  function mergeTagParts(parts) {
    const out = [];
    let buffer = null;
    let held = 0;
    for (const part of parts) {
      if (buffer) {
        buffer += ' ' + part;
        held++;
        if (/[\])]$/.test(part) || held >= TAG_BUFFER_MAX) {
          out.push(buffer);
          buffer = null;
          held = 0;
        }
        continue;
      }
      if (/^[\[(]/.test(part) && !/[\])]$/.test(part)) {
        buffer = part;
        held = 1;
        continue;
      }
      out.push(part);
    }
    if (buffer) out.push(buffer);
    return out;
  }

  /**
   * Speech-duration weighting.
   *
   * A phrase-level caption gives us two true times: when the phrase starts and when it ends. Everything
   * between them has to be estimated, and spreading it by character count is why a line is in sync at
   * the start and slips through the middle before snapping back on the next phrase ("strength" is 8
   * characters but one syllable; "it's" is 4 characters and also one).
   *
   * Syllables track speech far more closely, and a pause after punctuation gets extra weight so a beat
   * in the middle of a phrase does not drag the following words early. Only timing values change here:
   * the word list, its order and the phrase's endpoints are untouched, so rendering cannot glitch.
   */
  const VOWEL_GROUP = /[aeiouy]+/g;

  function syllables(word) {
    const w = String(word == null ? '' : word).toLowerCase().replace(/[^a-z']/g, '');
    if (!w) return 1;
    const groups = w.match(VOWEL_GROUP);
    let n = groups ? groups.length : 1;
    if (n > 1 && /e$/.test(w)) n -= 1;                 // silent final e
    return Math.max(1, n);
  }

  function pauseWeight(part) {
    const t = String(part == null ? '' : part);
    if (/(\.\.\.|\u2026)["')\]]*$/.test(t)) return 2.0;
    if (/[.!?]["')\]]*$/.test(t)) return 2.4;
    if (/[,;:]["')\]]*$/.test(t)) return 1.2;
    return 0;
  }

  function wordWeight(part) {
    return Math.max(0.75, syllables(part) + pauseWeight(part));
  }

  /** Split phrases that carry several words, spreading the span by speech weight. */
  function expandPhrases(words) {
    const out = [];
    for (const w of words) {
      const parts = mergeTagParts(w.text.split(' ').filter(Boolean));
      if (parts.length <= 1) {
        out.push({ text: w.text, start: w.start, end: Math.max(w.start + MIN_WORD_MS, w.end) });
        continue;
      }
      const weights = parts.map(wordWeight);
      const total = weights.reduce(function (a, b) { return a + b; }, 0) || 1;
      const span = Math.max(MIN_WORD_MS * parts.length, w.end - w.start);
      let cursor = w.start;
      for (let i = 0; i < parts.length; i++) {
        const d = Math.max(MIN_WORD_MS, Math.round(span * (weights[i] / total)));
        out.push({ text: parts[i], start: Math.round(cursor), end: Math.round(cursor + d) });
        cursor += d;
      }
    }
    out.sort(function (a, b) { return a.start - b.start; });
    for (let i = 0; i < out.length - 1; i++) {
      if (out[i].end > out[i + 1].start) out[i].end = out[i + 1].start;
      if (out[i].end <= out[i].start) out[i].end = out[i].start + MIN_WORD_MS;
    }
    return out;
  }

  function endsSentence(text) {
    return /[.!?\u2026]["'\u201d\u2019)\]]*$/.test(text);
  }

  /** Group words into short, punchy cues: sentence end, a gap, a length cap or a time cap. */
  function groupCues(words) {
    const cues = [];
    let cur = null;
    for (const w of words) {
      if (!cur) {
        cur = { start: w.start, end: w.end, words: [w] };
        continue;
      }
      const last = cur.words[cur.words.length - 1];
      const gap = w.start - last.end;
      const text = cur.words.map(function (x) { return x.text; }).join(' ');
      const wouldBe = w.start + MIN_WORD_MS - cur.start;
      const breakHere =
        gap > BREAK_GAP_MS ||
        (BREAK_AFTER_SENTENCE && endsSentence(text)) ||
        cur.words.length >= MAX_WORDS_PER_CUE ||
        wouldBe > MAX_CUE_MS;
      if (breakHere) {
        cues.push(cur);
        cur = { start: w.start, end: w.end, words: [w] };
      } else {
        cur.words.push(w);
        cur.end = Math.max(cur.end, w.end);
      }
    }
    if (cur) cues.push(cur);
    for (const c of cues) {
      c.text = c.words.map(function (x) { return x.text; }).join(' ');
      c.level = 1;
      if (c.end <= c.start) c.end = c.start + 1200;
    }
    return cues;
  }

  function buildFromJson3(data) {
    return groupCues(expandPhrases(wordsFromJson3(data)));
  }

  /** srv3 XML: <p t="start" d="dur"><s t="offset">word</s> ...</p> */
  function parseSrv3(xmlText) {
    const doc = new DOMParser().parseFromString(xmlText, 'text/xml');
    const ps = Array.from(doc.getElementsByTagName('p'));
    if (!ps.length) return [];
    const events = [];
    for (const p of ps) {
      const tStartMs = Number(p.getAttribute('t') || 0);
      const dDurationMs = Number(p.getAttribute('d') || 0);
      const ss = Array.from(p.getElementsByTagName('s'));
      if (ss.length) {
        events.push({
          tStartMs: tStartMs,
          dDurationMs: dDurationMs,
          segs: ss.map(function (s) {
            return { utf8: s.textContent, tOffsetMs: Number(s.getAttribute('t') || 0) };
          })
        });
      } else {
        events.push({ tStartMs: tStartMs, dDurationMs: dDurationMs, segs: [{ utf8: p.textContent }] });
      }
    }
    return buildFromJson3({ events: events });
  }

  /** Last-resort: read the transcript panel the user has opened. */
  function readPanelCues() {
    let nodes = Array.from(document.querySelectorAll('ytd-transcript-segment-renderer'));
    if (!nodes.length) nodes = Array.from(document.querySelectorAll('transcript-segment-view-model'));
    const rows = [];
    for (const n of nodes) {
      const timeEl = n.querySelector('.segment-timestamp, .ytwTranscriptSegmentViewModelTimestamp');
      const textEl = n.querySelector('.segment-text, .ytAttributedStringHost');
      const text = tidy(textEl && textEl.textContent);
      if (!text) continue;
      rows.push({ start: parseTimestamp(timeEl && timeEl.textContent), text: text });
    }
    if (!rows.length) return [];
    rows.sort(function (a, b) { return a.start - b.start; });
    const words = [];
    for (let i = 0; i < rows.length; i++) {
      const end = i + 1 < rows.length ? rows[i + 1].start : rows[i].start + 2200;
      words.push({ text: rows[i].text, start: rows[i].start, end: Math.max(rows[i].start + 300, end) });
    }
    return groupCues(expandPhrases(words));
  }

  function parseTimestamp(value) {
    const parts = String(value || '').trim().split(':').map(Number).reverse();
    let ms = 0;
    if (parts[0] > 0) ms += parts[0];
    if (parts[1] > 0) ms += parts[1] * 60;
    if (parts[2] > 0) ms += parts[2] * 3600;
    return Math.round(ms * 1000);
  }

  /** InnerTube transcript segments [[startMs, durMs, text], ...] -> cues. */
  function buildFromSegments(segments) {
    const words = [];
    for (const seg of segments || []) {
      const text = tidy(seg[2]);
      if (!text) continue;
      const start = Number(seg[0]) || 0;
      const dur = Math.max(200, Number(seg[1]) || 0);
      words.push({ text: text, start: start, end: start + dur });
    }
    return groupCues(expandPhrases(words));
  }

  /** 'exact' when the source already gave one cue per word, 'estimated' otherwise. */
  function timingQuality(segments) {
    if (!segments || !segments.length) return 'none';
    let single = 0;
    for (const seg of segments) {
      const words = tidy(seg[2]).split(' ').filter(Boolean);
      if (words.length <= 2) single++;
    }
    return single / segments.length >= 0.6 ? 'exact' : 'estimated';
  }

  /**
   * Which cue lines are on screen for a given playhead position.
   *
   *  hideUpcoming ON  -> the active line sits at the BOTTOM and earlier lines hold above it until
   *                      enough newer lines have printed to push them out. With 2 lines, line 1
   *                      stays until line 2 has been spoken. Nothing upcoming is printed early.
   *  hideUpcoming OFF -> the active line sits at the TOP with the next lines shown early, dimmed.
   */
  function windowRows(cues, index, lines, hideUpcoming) {
    const rows = [];
    const n = Math.max(1, Math.min(4, Number(lines) || 1));
    if (!cues || index < 0 || index >= cues.length) return rows;
    if (hideUpcoming) {
      for (let k = n - 1; k >= 0; k--) {
        const cue = cues[index - k];
        if (cue) rows.push({ cue: cue, active: k === 0 });
      }
    } else {
      for (let k = 0; k < n; k++) {
        const cue = cues[index + k];
        if (cue) rows.push({ cue: cue, active: k === 0 });
      }
    }
    return rows;
  }

  /** YouTube marks a speaker change with ">>" — never show it. */
  function cleanWord(text) {
    return String(text == null ? '' : text)
      .replace(/^>>+\s*/, '')
      .replace(/\s*>>+$/, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  /** "[laughter]" / "(applause)" -> the inner text, or null when the token is not a tag. */
  function tagOf(text) {
    const m = String(text || '').trim().match(/^[\[(]([^\])]{1,60})[\])]$/);
    return m ? m[1].trim() : null;
  }

  /**
   * Apply the accessibility-captions setting.
   *  showTags false (default) -> sound tags are dropped and mid-line tags stripped out.
   *  showTags true            -> tags survive as their own token, flagged so they can be styled.
   * Speaker-change arrows are removed either way.
   */
  function applyTextOptions(cues, showTags) {
    const out = [];
    for (const cue of cues || []) {
      const words = [];
      for (const w of cue.words || []) {
        let text = cleanWord(w.text);
        if (!text || /^>>+$/.test(text)) continue;
        const tag = tagOf(text);
        // YouTube's censored-word marker is not a caption tag: keep it, or the word silently vanishes
        const censored = /^\[\s*_+\s*\]$/.test(text);
        if (!showTags && !censored) {
          if (tag) continue;
          text = text.replace(/[\[(][^\])]{1,60}[\])]/g, ' ')
            .replace(/^[\[(]+/, '')
            .replace(/[\])]+$/, '')
            .replace(/\s+/g, ' ')
            .trim();
          if (!text) continue;
        }
        // keep the speaker id (and any other passthrough fields) - losing it here was why every
        // word came out in the first speaker's colour
        const out = { text: text, start: w.start, end: w.end, tag: !!tag };
        if (censored) out.censored = true;
        if (w.spk !== undefined) out.spk = w.spk;
        if (w.nsfw) out.nsfw = true;      // a recovered swear must stay coloured after re-wrapping
        words.push(out);
      }
      if (!words.length) continue;
      out.push({
        start: cue.start,
        end: cue.end,
        words: words,
        text: words.map(function (x) { return x.text; }).join(' ')
      });
    }
    return out;
  }

  /** Animations that take real time to move a word into place. */
  const ENTRANCE_ANIMS = { pop: 1, slide: 1, bounce: 1 };

  /**
   * How early a word's visual must be triggered so the animation FINISHES when the word is spoken.
   *
   *  entrance animations (pop / slide / bounce) -> a full animation length, because the word travels
   *  karaoke / typewriter / none                 -> no base lead; a highlight and typing both read
   *                                                as correct when they start on the word
   *
   * On top of that sits the user's trim: a per-animation value plus a global one.
   * Returns milliseconds to add to the playhead (positive = earlier).
   */
  function syncLead(style) {
    const s = style || {};
    const anim = s.animation || 'karaoke';
    const animMs = Math.max(40, Number(s.animMs) || 180);
    const sync = s.sync || {};
    const byAnim = sync.byAnim || {};
    const base = ENTRANCE_ANIMS[anim] ? animMs : 0;
    const trim = (Number(byAnim[anim]) || 0) + (Number(sync.global) || 0);
    const total = base + trim;
    return Math.max(-1500, Math.min(1500, Math.round(total)));
  }

  /** The trim the user dialled in for one animation, without the automatic base. */
  function syncTrim(style) {
    const s = style || {};
    const sync = s.sync || {};
    const byAnim = sync.byAnim || {};
    const anim = s.animation || 'karaoke';
    return Math.round((Number(byAnim[anim]) || 0) + (Number(sync.global) || 0));
  }

  /* ------------------------------------------------------------------ NSFW words */

  /**
   * Words that get their own highlight colour when local (NSFW) captions are on. Matched after
   * stripping punctuation and case, so "Fuck," and "fucking" both hit. Deliberately a plain list:
   * the point is a visual cue, not content moderation.
   */
  const NSFW_WORDS = {
    fuck: 1, fucks: 1, fucked: 1, fucker: 1, fuckers: 1, fucking: 1, fuckin: 1, motherfucker: 1,
    shit: 1, shits: 1, shitty: 1, shitting: 1, bullshit: 1, cunt: 1, cunts: 1, dick: 1, dicks: 1,
    cock: 1, cocks: 1, pussy: 1, pussies: 1, ass: 1, asses: 1, arse: 1, asshole: 1, assholes: 1,
    bastard: 1, bastards: 1, whore: 1, whores: 1, slut: 1, sluts: 1, tits: 1, titties: 1,
    nipple: 1, nipples: 1, boobs: 1, cum: 1, cumming: 1, cummed: 1, jizz: 1, horny: 1,
    blowjob: 1, handjob: 1, dildo: 1, vibrator: 1, orgasm: 1, orgasms: 1, masturbate: 1,
    masturbating: 1, masturbation: 1, porn: 1, porno: 1, pornhub: 1, nude: 1, nudes: 1, naked: 1,
    penis: 1, vagina: 1, anal: 1, sex: 1, sexy: 1, bdsm: 1, fetish: 1, squirt: 1, squirting: 1,
    creampie: 1, threesome: 1, blowjobs: 1, gangbang: 1, nip: 1, nips: 1, knob: 1, wank: 1,
    wanking: 1, twat: 1, prick: 1, bollocks: 1, bugger: 1, damn: 0
  };

  function isNsfwWord(text) {
    const word = String(text == null ? '' : text).toLowerCase().replace(/^[^a-z]+|[^a-z]+$/g, '');
    return !!NSFW_WORDS[word];
  }

  /**
   * What colour the spoken word should be. The NSFW colour only exists while the local-caption
   * (NSFW) switch is on; everything else keeps the normal accent.
   */
  function highlightColour(wordText, style) {
    if (style && style.localCaptions && isNsfwWord(wordText)) {
      return style.nsfwHighlight || '#FF2D2D';
    }
    return '';
  }

  /* --------------------------------------------------- local transcript bookkeeping */

  /**
   * A stable id for the video in the URL, so a transcript can be cached per video and never shown on
   * the next one. YouTube reuses the page for navigation, so the URL is the identity, not the document.
   */
  function videoKeyFor(href) {
    const url = String(href || '');
    let m = url.match(/[?&]v=([\w-]{6,})/);
    if (m) return 'yt:' + m[1];
    m = url.match(/\/shorts\/([\w-]{6,})/);
    if (m) return 'yt:' + m[1];
    m = url.match(/\/embed\/([\w-]{6,})/);
    if (m) return 'yt:' + m[1];
    try {
      const u = new URL(url);
      return 'url:' + u.origin + u.pathname;
    } catch (e) {
      return 'url:unknown';
    }
  }

  function wordKey(w) {
    return Math.round((w && w.start || 0) / 120) + '|' +
      String((w && w.text) || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  }

  /**
   * Merge a fresh batch into an existing transcript, dropping duplicates. Segment boundaries overlap a
   * little and the same phrase can be returned twice, which is what makes words repeat on screen.
   * Returns how many words were actually added.
   */
  function mergeWords(existing, incoming) {
    const target = Array.isArray(existing) ? existing : [];
    const seen = Object.create(null);
    for (const w of target) seen[wordKey(w)] = 1;
    let added = 0;
    for (const raw of incoming || []) {
      const text = String((raw && raw.text) || '').trim();
      if (!text) continue;
      const w = { text: text, start: Math.round(raw.start || 0), end: Math.round(raw.end || 0) };
      const k = wordKey(w);
      if (seen[k]) continue;
      seen[k] = 1;
      target.push(w);
      added++;
    }
    if (added) target.sort(function (a, b) { return a.start - b.start; });
    return added;
  }

  /**
   * Is [startMs, endMs) already transcribed well enough that re-running the engine would only cost
   * time? A span counts as covered when it holds at least one word per 1.5 s and has words near both
   * edges, so a half-filled hole in the middle still gets transcribed.
   */
  function cacheCovers(words, startMs, endMs) {
    const list = words || [];
    const start = Number(startMs) || 0;
    const end = Number(endMs) || 0;
    if (end - start < 400) return false;
    let inSpan = 0;
    let first = null;
    let last = null;
    for (const w of list) {
      if (w.end <= start || w.start >= end) continue;
      inSpan++;
      if (first === null || w.start < first) first = w.start;
      if (last === null || w.end > last) last = w.end;
    }
    if (!inSpan) return false;
    const need = Math.max(1, Math.floor((end - start) / 1500));
    return inSpan >= need && first <= start + 900 && last >= end - 900;
  }

  /** Trim a transcript down to what a browser can afford to keep for one video. */
  function trimWords(words, cap) {
    const arr = Array.isArray(words) ? words : [];
    const limit = cap || 24000;
    return arr.length > limit ? arr.slice(arr.length - limit) : arr;
  }

  /** The word that is being spoken at a media time, or null. Used to resume from the cached transcript. */
  function wordAt(words, ms) {
    const arr = words || [];
    for (let i = arr.length - 1; i >= 0; i--) {
      if (arr[i].start <= ms) return arr[i];
    }
    return null;
  }

  /** The one true word style. The page and the popup both call this. */
  /** '#RRGGBB' (or '#RGB') to {r,g,b}. Anything unparseable falls back to black. */
  function hexToRgb(hex) {
    let s = String(hex || '').trim().replace('#', '');
    if (s.length === 3) s = s[0] + s[0] + s[1] + s[1] + s[2] + s[2];
    if (!/^[0-9a-fA-F]{6}$/.test(s)) return { r: 0, g: 0, b: 0 };
    return { r: parseInt(s.slice(0, 2), 16), g: parseInt(s.slice(2, 4), 16), b: parseInt(s.slice(4, 6), 16) };
  }

  function cssFor(style) {
    const w = Math.max(0, style.outlineWidth || 0);
    const shadowCol = 'rgba(0,0,0,' + (style.shadowIntensity == null ? 0.55 : style.shadowIntensity) + ')';
    // The user's own drop shadow: offsets, blur and opacity are all theirs, and it replaces the soft
    // outline shadow rather than stacking with it.
    // The drop shadow is a filter, not a text-shadow: drop-shadow is built from the glyphs as they are
    // actually painted - the real weight, plus the stroke grown outward by --webkit-text-stroke and the
    // outline copies - so it tracks a 900-weight face and a 5px stroke automatically and cannot end up
    // hidden underneath the letterforms it belongs to.
    let dropShadow = '';
    if (style.shadowOn) {
      const rgb = hexToRgb(style.shadowColor || '#000000');
      const alpha = Math.max(0, Math.min(100, Number(style.shadowOpacity == null ? 55 : style.shadowOpacity))) / 100;
      dropShadow = 'drop-shadow(' + (Number(style.shadowX) || 0) + 'px ' + (Number(style.shadowY) || 0) + 'px ' +
        Math.max(0, Number(style.shadowBlur) || 0) + 'px rgba(' + rgb.r + ',' + rgb.g + ',' + rgb.b + ',' + alpha + '))';
    }
    const parts = [];
    if (w > 0) {
      const steps = w >= 3 ? 8 : 4;
      for (let i = 0; i < steps; i++) {
        const a = (Math.PI * 2 * i) / steps;
        const x = (Math.cos(a) * w).toFixed(2);
        const y = (Math.sin(a) * w).toFixed(2);
        parts.push(x + 'px ' + y + 'px 0 ' + style.outlineColor);
      }
      parts.push('0 0 ' + (w + 2) + 'px ' + style.outlineColor);
    }
    // With a drop shadow on, the soft shadow is not drawn at all: the filter sits behind the glyphs and
    // adding a second blurred copy underneath only muddies the edge.
    if (!dropShadow) parts.push('0 4px 14px ' + shadowCol);
    const bg = style.backgroundColor && style.backgroundColor !== 'transparent'
      ? 'background:' + style.backgroundColor + ';padding:' + (style.padding || 6) + 'px ' + ((style.padding || 6) * 1.6) + 'px;border-radius:' + (style.borderRadius || 4) + 'px;'
      : '';
    return [
      'font-family:"' + style.fontFamily + '",var(--wp-fallback),sans-serif',
      'font-size:' + style.fontSize + 'px',
      'font-weight:' + (style.fontWeight || 700),
      'color:' + style.color,
      'letter-spacing:' + (style.letterSpacing || 0) + 'px',
      'line-height:' + (style.lineHeight || 1.15),
      'text-transform:' + (style.uppercase ? 'uppercase' : 'none'),
      'text-shadow:' + parts.join(','),
      bg
    ].join(';');
  }

  /* ---- cleaning the spoken stream: stutters and verbal tics ---- */

  const FILLERS = new Set(['um', 'umm', 'uh', 'uhh', 'uhm', 'erm', 'er', 'ah', 'ahh', 'eh', 'hmm', 'mm',
    'mmm', 'uhuh', 'mhm', 'hm']);

  /** A cue word's text. Caption cues carry `text`; the splitter's own rows carry `t`. */
  function wordText(w) {
    if (!w) return '';
    if (w.t != null) return String(w.t);
    return String(w.text == null ? '' : w.text);
  }

  /** Letters and digits only, lowercased, for comparing two spoken words. */
  function spokenKey(text) {
    return String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  }

  /**
   * Drop a word that repeats the one before it, and (optionally) the ums and ahs.
   *
   * A stutter shows up as the same word twice in a row - sometimes three or four times - and often split
   * across two caption cues. The repeat is dropped, not the first one, and the kept word takes over the
   * removed word's time so the timing never shifts. A cue left with nothing is removed entirely.
   */
  function cleanCues(cues, opts) {
    const dropStutter = !!(opts && opts.dropStutter);
    const dropFillers = !!(opts && opts.dropFillers);
    if (!dropStutter && !dropFillers) return cues || [];
    const out = [];
    let prevKey = null;
    let prevWord = null;
    for (let i = 0; i < (cues || []).length; i++) {
      const cue = cues[i];
      const words = cue && cue.words;
      if (!words || !words.length) { out.push(cue); continue; }
      const kept = [];
      for (let w = 0; w < words.length; w++) {
        const word = words[w];
        const k = spokenKey(wordText(word));
        if (!k) { kept.push(word); prevWord = word; continue; }
        if (dropFillers && FILLERS.has(k)) continue;
        if (dropStutter && k === prevKey) {
          // The repeat may be the first word of this cue, in which case the word it repeats is the last
          // one of the cue before - so the count and the time go on that word, not on this cue.
          const target = prevWord;
          if (target) {
            target.end = Math.max(target.end || 0, word.end || 0);        // the kept word holds the time
            target.repeats = (target.repeats || 1) + 1;                   // remembered, so it can replay
          }
          continue;
        }
        kept.push(word);
        prevWord = word;
        prevKey = k;
      }
      if (!kept.length) continue;                                        // the whole cue was a stutter
      const row = Object.assign({}, cue);
      row.words = kept;
      row.text = kept.map(wordText).join(' ');
      out.push(row);
    }
    return out.length ? out : cues || [];
  }

  /**
   * Cut cues that are wider than the row into following lines.
   *
   * `measure(text)` returns the painted width of a candidate row and `limit` is the width available.
   * Words that do not fit start a new cue that begins at that word's own caption time, so the overflow
   * appears straight after the line instead of stacking under it, and no type is shrunk to make it fit.
   */
  function splitCuesToWidth(cues, measure, limit) {
    if (!cues || !cues.length || !limit || typeof measure !== 'function') return cues || [];
    const out = [];
    for (let i = 0; i < cues.length; i++) {
      const cue = cues[i];
      const words = cue && cue.words;
      if (!words || words.length < 2) { out.push(cue); continue; }
      let row = [];
      let text = '';
      for (let w = 0; w < words.length; w++) {
        const word = words[w];
        const wt = wordText(word);
        const next = text ? text + ' ' + wt : wt;
        if (row.length && measure(next) > limit) {
          out.push(rowOf(cue, row, text));
          row = [word];
          text = wt;
        } else {
          row.push(word);
          text = next;
        }
      }
      if (row.length) out.push(rowOf(cue, row, text));
    }
    return out.length ? out : cues;
  }

  /** One row of a split cue: the original shape, with its own start, end, text and words. */
  function rowOf(source, words, text) {
    const row = Object.assign({}, source);
    row.text = text;
    row.words = words;
    row.start = words[0].start;
    row.end = words[words.length - 1].end;
    return row;
  }

  /**
   * The overlay stylesheet, shared by the page and the popup preview so the miniature is the real
   * thing rather than a lookalike. `prefix` is the root selector.
   */

  /**
   * The drop shadow as a CSS filter value.
   *
   * A zero-alpha shadow is used for "off" rather than `none`, because it has to survive being combined
   * with the idle line's `saturate()` in a single filter declaration.
   */
  function dropShadowFilter(style) {
    if (!style || !style.shadowOn) return 'drop-shadow(0 0 0 rgba(0,0,0,0))';
    const rgb = hexToRgb(style.shadowColor || '#000000');
    const alpha = Math.max(0, Math.min(100, Number(style.shadowOpacity == null ? 55 : style.shadowOpacity))) / 100;
    return 'drop-shadow(' + (Number(style.shadowX) || 0) + 'px ' + (Number(style.shadowY) || 0) + 'px ' +
      Math.max(0, Number(style.shadowBlur) || 0) + 'px rgba(' + rgb.r + ',' + rgb.g + ',' + rgb.b + ',' + alpha + '))';
  }
  function overlayCss(prefix) {
    const p = prefix;
    return [
      p + '{--wp-fallback:Arial;position:absolute;left:50%;transform:translateX(-50%);width:84%;max-width:1500px;text-align:center;pointer-events:none;z-index:60;opacity:0;transition:opacity 140ms linear;-webkit-font-smoothing:antialiased}',
      p + '.wp-visible{opacity:1}',
      p + ' .wp-block{display:inline-block;max-width:100%}',
      p + ' .wp-line{display:block;max-width:100%;white-space:pre-wrap;overflow-wrap:break-word;margin:0.08em 0;filter:var(--wp-drop,drop-shadow(0 0 0 rgba(0,0,0,0)))}',
      '#wordpunch-chip{position:absolute;top:10px;left:50%;transform:translateX(-50%);padding:5px 11px;border-radius:999px;background:rgba(0,0,0,.72);color:#ffd77a;font:600 12px/1.3 system-ui,sans-serif;letter-spacing:.02em;pointer-events:none;white-space:nowrap}',
      '#wordpunch-chip[hidden]{display:none}',
      p + ' .wp-line.wp-idle{opacity:calc(0.55 * var(--wp-idle, 1));filter:var(--wp-drop,drop-shadow(0 0 0 rgba(0,0,0,0))) saturate(.75)}',
      p + ' .wp-w{display:inline-block;transition:color var(--wp-anim) ease,transform var(--wp-anim) cubic-bezier(.2,.8,.2,1),opacity var(--wp-anim) linear,text-shadow var(--wp-anim) ease;transform-origin:50% 80%}',
      p + ' .wp-tag{font-style:italic;opacity:.82;letter-spacing:.2px}',
      p + ' .wp-mode-karaoke .wp-w{transition-duration:80ms}',
      p + ' .wp-c{display:inline-block;opacity:0}',
      p + ' .wp-c.wp-on{opacity:1}',
      p + ' .wp-c.wp-typing{position:relative}',
      p + ' .wp-c.wp-typing::after{content:"\\258F";position:absolute;left:100%;top:0;color:var(--wp-accent);opacity:.9;animation:wp-blink 900ms steps(2,start) infinite}',
      p + ' .wp-a-pop{animation:wp-pop var(--wp-anim) cubic-bezier(.175,.885,.32,1.275) both}',
      p + ' .wp-a-slide{animation:wp-slide var(--wp-anim) ease-out both}',
      p + ' .wp-a-bounce{animation:wp-bounce var(--wp-anim) cubic-bezier(.2,1.4,.4,1) both}',
      p + ' .wp-cur{color:var(--wp-accent)}',
      p + ' .wp-mode-karaoke .wp-cur{transform:scale(1.09) translateY(-2px)}',
      p + ' .wp-hid{opacity:0}',
      p + ' .wp-caret::after{content:"\\258F";color:var(--wp-accent);opacity:.9;animation:wp-blink 900ms steps(2,start) infinite}',
      '@keyframes wp-blink{50%{opacity:0}}',
      '@keyframes wp-pop{0%{transform:scale(.8);opacity:0}60%{transform:scale(1.07);opacity:1}100%{transform:scale(1);opacity:1}}',
      '@keyframes wp-slide{0%{transform:translateY(26px);opacity:0}100%{transform:translateY(0);opacity:1}}',
      '@keyframes wp-bounce{0%{transform:translateY(30px) scale(.92);opacity:0}55%{transform:translateY(-7px) scale(1.04);opacity:1}100%{transform:translateY(0) scale(1);opacity:1}}',
      '@keyframes wp-fade{0%{opacity:0}100%{opacity:1}}',
      p + ' .wp-in-pop{animation:wp-pop var(--wp-anim) cubic-bezier(.175,.885,.32,1.275) both}',
      p + ' .wp-in-slide{animation:wp-slide var(--wp-anim) ease-out both}',
      p + ' .wp-in-bounce{animation:wp-bounce var(--wp-anim) cubic-bezier(.2,1.4,.4,1) both}',
      p + ' .wp-in-fade{animation:wp-fade var(--wp-anim) linear both}'
    ];
  }

  /**
   * Does this word begin a sentence-like phrase? Leading punctuation is ignored ("Hello, ...And).
   * ALL-CAPS words are shouting, not a new line, so a word only qualifies when it has lowercase
   * letters after the capital: "Hey," and "Texas" do, "THIS" and "OK" do not.
   */
  function startsCapital(word) {
    const text = String((word && word.text) || '');
    const m = text.match(/[A-Za-z]/);
    if (!m) return false;
    if (m[0] !== m[0].toUpperCase()) return false;
    const after = text.slice(text.indexOf(m[0]) + 1);
    return /[a-z]/.test(after);
  }

  /**
   * Split one cue into display lines so every capitalised word begins a new line — the literal rule:
   * no exceptions for runs of capitals, so "Adam Ray" becomes two lines. If that reads too choppy on a
   * name-heavy track, `breakOnCapital` turns the whole rule off in the options.
   */
  function splitCueAtCapitals(cue) {
    const words = (cue && cue.words) || [];
    if (words.length < 2) return [cue];

    const groups = [];
    let cur = [];
    for (let i = 0; i < words.length; i++) {
      if (i > 0 && startsCapital(words[i])) {
        groups.push(cur);
        cur = [];
      }
      cur.push(words[i]);
    }
    if (cur.length) groups.push(cur);
    if (groups.length < 2) return [cue];

    return groups.map(function (g) {
      return {
        start: g[0].start,
        end: g[g.length - 1].end,
        text: g.map(function (w) { return w.text; }).join(' '),
        words: g
      };
    });
  }

  /** Apply the capital rule across a whole track. */
  function splitCuesAtCapitals(cues) {
    const out = [];
    for (const cue of cues || []) {
      for (const part of splitCueAtCapitals(cue)) out.push(part);
    }
    return out;
  }

  class Timeline {
    constructor(cues) {
      this.cues = (cues || []).slice().sort(function (a, b) { return a.start - b.start; });
      this.hint = 0;
    }
    get length() { return this.cues.length; }
    indexAt(t) {
      const cues = this.cues;
      if (!cues.length) return -1;
      let i = this.hint;
      if (i < 0) i = 0;
      if (i >= cues.length) i = cues.length - 1;
      if (t < cues[i].start) {
        while (i > 0 && t < cues[i].start) i--;
      } else {
        while (i < cues.length - 1 && t >= cues[i + 1].start) i++;
      }
      this.hint = i;
      return t >= cues[i].start && t < cues[i].end ? i : -1;
    }
    cueAt(t) {
      const i = this.indexAt(t);
      return i === -1 ? null : this.cues[i];
    }
    /** Index of the word being spoken at t inside a cue, or -1 before the first one. */
    static wordIndexAt(cue, t) {
      if (!cue || !cue.words || !cue.words.length) return -1;
      let idx = -1;
      for (let i = 0; i < cue.words.length; i++) {
        if (t >= cue.words[i].start) idx = i;
        else break;
      }
      return idx;
    }
    static wordLevel(cues) {
      if (!cues || !cues.length) return false;
      let spread = 0;
      for (const c of cues) {
        if (c.words && c.words.length > 1) {
          const d = c.words[c.words.length - 1].start - c.words[0].start;
          if (d > 200) spread++;
        }
      }
      return spread >= Math.max(1, Math.floor(cues.length * 0.3));
    }
  }

  globalThis.WordPunchCaptions = {
    cleanCues: cleanCues,
    wordText: wordText,
    splitCuesToWidth: splitCuesToWidth,
    dropShadowFilter: dropShadowFilter,
    tidy: tidy,
    wordsFromJson3: wordsFromJson3,
    expandPhrases: expandPhrases,
    mergeTagParts: mergeTagParts,
    groupCues: groupCues,
    buildFromJson3: buildFromJson3,
    buildFromSegments: buildFromSegments,
    timingQuality: timingQuality,
    windowRows: windowRows,
    syncLead: syncLead,
    overlayCss: overlayCss,
    cssFor: cssFor,
    isNsfwWord: isNsfwWord,
    videoKeyFor: videoKeyFor,
    mergeWords: mergeWords,
    trimWords: trimWords,
    cacheCovers: cacheCovers,
    wordAt: wordAt,
    highlightColour: highlightColour,
    syllables: syllables,
    wordWeight: wordWeight,
    pauseWeight: pauseWeight,
    splitCueAtCapitals: splitCueAtCapitals,
    splitCuesAtCapitals: splitCuesAtCapitals,
    startsCapital: startsCapital,
    syncTrim: syncTrim,
    ENTRANCE_ANIMS: ENTRANCE_ANIMS,
    cleanWord: cleanWord,
    tagOf: tagOf,
    applyTextOptions: applyTextOptions,
    parseSrv3: parseSrv3,
    readPanelCues: readPanelCues,
    parseTimestamp: parseTimestamp,
    Timeline: Timeline,
    WORDLEVEL: Timeline.wordLevel
  };
})();
