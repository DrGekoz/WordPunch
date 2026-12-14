/**
 * Censored-word recovery for YouTube auto-captions.
 *
 * YouTube's automatic track is the readable transcript - it has punctuation and it gets most words
 * right - but it replaces every swear with a marker like [_], and it collapses a run of swears into
 * that single marker. The local model hears the words correctly and knows when they were said, so the
 * two are combined:
 *
 *   1. take the YouTube cues as the text,
 *   2. take the local transcript as the clock,
 *   3. for every marker, listen again between the word before it and the word after it, and put the
 *      real words back.
 *
 * Everything here is pure so it can be tested without a browser, a model or a video.
 */
(function (root) {
  'use strict';

  /** A marker is YouTube's stand-in for a swear: [_], [__], [___] ... */
  function isMarker(text) {
    // YouTube writes these as [_], [__] and sometimes with non-breaking spaces: [\u00a0__\u00a0]
    return /^\[\s*_+\s*\]$/.test(String(text || '').trim());
  }

  /** Strip caption furniture that is not speech: [Music], [Applause], (laughs), speaker labels. */
  function isNoise(text) {
    const t = String(text || '').trim();
    if (!t) return true;
    if (isMarker(t)) return false;
    if (/^\[[^\]]*\]$/.test(t) || /^\([^)]*\)$/.test(t)) return true;
    if (/^>>/.test(t) || /^-[-\s]*$/.test(t)) return true;
    return false;
  }

  /**
   * Loose comparison key for a word.
   *
   * The model writes its own punctuation and casing ("Night." vs "night", "f**k" vs "[__]"), so anchors
   * are compared on letters and digits only. Without this an anchor never matched and the recovered
   * word was thrown away even though the model had heard it perfectly.
   */
  function key(text) {
    return String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  }

  /**
   * Flatten cues into tokens. Each cue's words share the cue's time span, so a token starts out with
   * the cue's start and end; alignment replaces those with real word times where the local model heard
   * something.
   */
  function tokenize(cues) {
    const tokens = [];
    for (const cue of cues || []) {
      const start = Math.max(0, Number(cue.start) || 0);
      const end = Math.max(start + 1, Number(cue.end) || start + 1);
      const words = String(cue.text || '')
        .replace(/\s+/g, ' ')
        .trim()
        .split(' ')
        .filter(function (w) { return w.length; });
      for (const w of words) {
        if (isNoise(w)) continue;
        tokens.push({ text: w, start: start, end: end, marker: isMarker(w), cueStart: start, cueEnd: end });
      }
    }
    return tokens;
  }

  /**
   * Tokens taken straight from the cues, using YouTube's own word times.
   *
   * This is the clock for the displayed transcript: the local model no longer times anything, which
   * removes the drift that came from mapping model output onto segments. A cue that arrives without
   * per-word timings has its words spread evenly across the cue's own span.
   */
  function tokensFromCues(cues) {
    const tokens = [];
    (cues || []).forEach(function (cue, cueId) {
      const cueStart = Math.max(0, Number(cue.start) || 0);
      const cueEnd = Math.max(cueStart + 1, Number(cue.end) || cueStart + 1);
      const words = (cue.words && cue.words.length) ? cue.words : null;
      if (words) {
        for (const w of words) {
          if (isNoise(w.text)) continue;
          tokens.push({
            text: String(w.text),
            start: Math.round(Number(w.start) || cueStart),
            end: Math.round(Number(w.end) || (Number(w.start) || cueStart) + 120),
            marker: isMarker(w.text),
            cueId: cueId,
            cueStart: cueStart,
            cueEnd: cueEnd
          });
        }
        return;
      }
      const parts = String(cue.text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
      const live = parts.filter(function (t) { return !isNoise(t); });
      const step = (cueEnd - cueStart) / Math.max(1, live.length);
      live.forEach(function (t, i) {
        tokens.push({
          text: t,
          start: Math.round(cueStart + i * step),
          end: Math.round(cueStart + (i + 1) * step),
          marker: isMarker(t),
          cueId: cueId,
          cueStart: cueStart,
          cueEnd: cueEnd
        });
      });
    });
    return tokens;
  }

  /** Rebuild cues on the original YouTube line breaks rather than inventing new ones. */
  function toCuesByLine(tokens) {
    const cues = [];
    let current = null;
    for (const t of tokens) {
      if (!current || current.cueId !== t.cueId) {
        if (current) cues.push(current);
        current = { cueId: t.cueId, start: t.cueStart != null ? t.cueStart : t.start,
                    end: t.cueEnd != null ? t.cueEnd : t.end, words: [] };
      }
      current.words.push(t);
      if (t.end > current.end) current.end = t.end;
    }
    if (current) cues.push(current);
    return cues.map(function (c) {
      return {
        start: c.start,
        end: c.end,
        text: c.words.map(function (w) { return w.text; }).join(' '),
        words: c.words.map(function (w) {
          const o = { text: w.text, start: w.start, end: w.end };
          if (w.nsfw) o.nsfw = true;
          return o;
        })
      };
    });
  }

  function norm(text) {
    return String(text || '').toLowerCase().replace(/[^a-z0-9']/g, '');
  }

  /**
   * Give each YouTube token a real time by aligning it against the local transcript.
   *
   * The local words are the clock. Tokens that match a local word take that word's times; markers and
   * anything the local model missed are interpolated between their aligned neighbours, which is exactly
   * what the marker recovery needs to know where to listen.
   */
  function alignTokens(tokens, localWords) {
    const local = (localWords || []).filter(function (w) { return w && w.text; });
    const localKeys = local.map(function (w) { return norm(w.text); });

    let i = 0; // index into tokens
    let j = 0; // index into local words
    const aligned = tokens.map(function (t) { return { text: t.text, marker: t.marker, start: null, end: null, cueStart: t.cueStart, cueEnd: t.cueEnd }; });

    while (i < aligned.length && j < local.length) {
      const t = aligned[i];
      if (t.marker) { i++; continue; }
      const want = norm(t.text);
      if (want && want === localKeys[j]) {
        t.start = Math.round(local[j].start);
        t.end = Math.round(local[j].end || local[j].start + 120);
        i++; j++;
        continue;
      }
      // look ahead a little: ASR drops or repeats words, so a strict cursor desynchronises fast
      let found = -1;
      for (let k = 1; k <= 6 && j + k < localKeys.length; k++) {
        if (localKeys[j + k] === want) { found = j + k; break; }
      }
      if (found >= 0) {
        j = found;
        continue;
      }
      let skipToken = -1;
      for (let k = 1; k <= 4 && i + k < aligned.length; k++) {
        if (!aligned[i + k].marker && norm(aligned[i + k].text) === localKeys[j]) { skipToken = i + k; break; }
      }
      if (skipToken >= 0) { i = skipToken; continue; }
      i++;
      j++;
    }

    interpolate(aligned);
    return aligned;
  }

  /** Fill the gaps: anything without a time borrows the space between its aligned neighbours. */
  function interpolate(tokens) {
    let prev = null;
    for (let i = 0; i < tokens.length; i++) {
      const t = tokens[i];
      if (t.start !== null) { prev = t; continue; }
      let nextIdx = -1;
      for (let k = i + 1; k < tokens.length; k++) {
        if (tokens[k].start !== null) { nextIdx = k; break; }
      }
      const from = prev ? prev.end : t.cueStart;
      const to = nextIdx >= 0 ? tokens[nextIdx].start : Math.max(from + 200, t.cueEnd);
      // count the run of unknowns so they share the gap evenly
      let run = 1;
      for (let k = i + 1; k < tokens.length && tokens[k].start === null; k++) run++;
      const step = Math.max(60, (to - from) / (run + 1));
      const pos = from + step * (1 + (i - (prev ? tokens.indexOf(prev) + 1 : 0)));
      t.start = Math.round(Math.min(to - 40, pos));
      t.end = Math.round(Math.max(t.start + 60, t.start + step - 20));
    }
    return tokens;
  }

  /**
   * Work out where to listen again for each censored marker.
   *
   * The window is bounded by the words either side of the marker - not a fixed duration - so a run of
   * swears that YouTube collapsed into one marker is covered in full. A little padding is added on each
   * side so the model hears the anchor words themselves and can be matched against them.
   */
  function recoveryWindows(tokens, opts) {
    const padMs = (opts && opts.padMs) || 150;
    const maxMs = (opts && opts.maxMs) || 6000;
    // A window narrower than this gives the model too little context to recognise the word, so widen
    // it symmetrically around the marker.
    const minMs = (opts && opts.minMs) || 1200;
    const windows = [];
    let i = 0;
    while (i < tokens.length) {
      if (!tokens[i].marker) { i++; continue; }
      let firstMarker = i;
      let lastMarker = i;
      while (lastMarker + 1 < tokens.length && tokens[lastMarker + 1].marker) lastMarker++;
      const before = firstMarker > 0 ? tokens[firstMarker - 1] : null;
      let after = lastMarker + 1 < tokens.length ? tokens[lastMarker + 1] : null;

      let startMs = Math.max(0, (before ? before.end : tokens[firstMarker].start) - padMs);
      let endMs = (after ? after.start : tokens[lastMarker].end) + padMs;
      if (endMs - startMs < minMs) {
        const mid = (startMs + endMs) / 2;
        startMs = Math.max(0, mid - minMs / 2);
        endMs = mid + minMs / 2;
      }
      let capped = false;
      if (endMs - startMs > maxMs) {
        endMs = startMs + maxMs;
        capped = true;
      }
      windows.push({
        tokenIndex: firstMarker,
        markerCount: lastMarker - firstMarker + 1,
        start: Math.round(startMs),
        end: Math.round(endMs),
        before: before ? before.text : null,
        after: after ? after.text : null,
        capped: capped
      });
      i = lastMarker + 1;
    }
    return windows;
  }

  /**
   * Words either side of a marker run, for context evidence.
   *
   * Three is enough for every literal pattern in the prior table and keeps a marker near the start of
   * a sentence from reaching back into an unrelated clause.
   */
  function contextBefore(tokens, index, limit) {
    const out = [];
    for (let i = index - 1; i >= 0 && out.length < limit; i--) {
      if (tokens[i].marker || isNoise(tokens[i].text)) continue;
      out.unshift(tokens[i].text);
    }
    return out;
  }

  function contextAfter(tokens, index, limit) {
    const out = [];
    for (let i = index + 1; i < tokens.length && out.length < limit; i++) {
      if (tokens[i].marker || isNoise(tokens[i].text)) continue;
      out.push(tokens[i].text);
    }
    return out;
  }

  /** Spread words that arrived without their own times across the span of the marker they replace. */
  function timed(words, from, to) {
    const span = Math.max(60, to - from);
    const step = span / Math.max(1, words.length);
    return words.map(function (w, i) {
      if (w && typeof w === 'object' && w.text) return w;
      return { text: String(w), start: Math.round(from + i * step), end: Math.round(from + (i + 1) * step) };
    });
  }

  /**
   * Put recovered words back into the transcript.
   *
   * The anchor words are listening points only: they are removed from the recovered text at the edges
   * (matched by text, and by being outside the marker span) so nothing is duplicated, and everything
   * that remains between them takes the marker's place and is flagged as a swear.
   *
   * `opts` is optional and absent means the 1.7.10 behaviour exactly. `opts.evidence` puts every
   * recovery through the evidence gate in evidence.js (physics, near-miss correction, and - with
   * `opts.fillFromContext` - a provisional fill from a strong prior); `opts.stats` collects counts.
   */
  function applyRecovered(tokens, windows, heard, opts) {
    // heard: { [tokenIndex]: [{text, start, end}] }
    const evidence = (opts && opts.evidence) || null;
    const fillFromContext = !!(opts && opts.fillFromContext);
    const stats = (opts && opts.stats) || null;
    const out = [];
    let skipUntil = -1;
    for (let i = 0; i < tokens.length; i++) {
      if (i <= skipUntil) continue;
      const t = tokens[i];
      if (!t.marker) { out.push(t); continue; }

      let lastMarker = i;
      while (lastMarker + 1 < tokens.length && tokens[lastMarker + 1].marker) lastMarker++;
      skipUntil = lastMarker;

      const win = (windows || []).find(function (w) { return w.tokenIndex === i; });
      const heardWords = (heard && heard[i]) || [];
      const before = win && win.before ? key(win.before) : '';
      const after = win && win.after ? key(win.after) : '';

      const inner = [];
      let sawBefore = !before;
      let sawAfter = !after;
      for (let h = 0; h < heardWords.length; h++) {
        const w = heardWords[h];
        const k = key(w.text);
        if (!k) continue;
        // Only the ends of the heard run are anchors; the same word in the middle is real speech.
        if (before && k === before && h === 0) { sawBefore = true; continue; }
        if (after && k === after && h === heardWords.length - 1) { sawAfter = true; continue; }
        if (isMarker(w.text)) continue;                                          // it still only heard a hole
        inner.push(w);
      }
      // When an anchor did not appear by text - the model can drop, merge or garble it - fall back to the
      // shape of the window instead: the first and last words it heard are the two known words either
      // side, and whatever sits between them is the word that was censored.
      if ((!sawBefore || !sawAfter) && heardWords.length >= 3) {
        inner.length = 0;
        for (let h = 1; h < heardWords.length - 1; h++) {
          if (!isMarker(heardWords[h].text)) inner.push(heardWords[h]);
        }
      }

      let recovered = inner;
      let source = 'audio';
      if (evidence) {
        const verdict = evidence.arbitrate({
          audioWords: inner,
          rawWords: heardWords,
          beforeWords: contextBefore(tokens, i, 3),
          afterWords: contextAfter(tokens, lastMarker, 3),
          windowMs: win ? Math.max(0, win.end - win.start) : 0,
          fillFromContext: fillFromContext
        });
        recovered = verdict.words || [];
        source = verdict.source || 'none';
        if (stats) {
          if (source === 'prior') stats.ruleFilled = (stats.ruleFilled || 0) + 1;
          else if (source === 'audio+prior') stats.corrected = (stats.corrected || 0) + 1;
          else if (source === 'audio') stats.filled = (stats.filled || 0) + 1;
          else if (inner.length) stats.rejected = (stats.rejected || 0) + 1;
        }
      }

      if (!recovered.length) {
        // nothing recovered: keep the marker so the transcript is honest about the gap
        out.push(t);
        continue;
      }
      const from = Number(t.start) || 0;
      const to = Math.max(from + 60, Number(tokens[lastMarker].end) || from + 240);
      for (const w of timed(recovered, from, to)) {
        const ws = w.start == null ? from : Number(w.start);
        const we = w.end == null ? to : Number(w.end);
        const token = {
          text: w.text,
          start: Math.round(isFinite(ws) ? ws : from),
          end: Math.round(isFinite(we) ? we : to),
          marker: false,
          nsfw: true,
          recovered: true,
          cueId: t.cueId,
          cueStart: t.cueStart,
          cueEnd: t.cueEnd
        };
        // only the gated path carries evidence provenance; the 1.7.10 shape has no such field
        if (evidence) token.source = source;
        out.push(token);
      }
    }
    return out;
  }

  /** Group tokens back into caption lines, keeping the times of the first and last word in each. */
  function toCues(tokens, maxGapMs) {
    const gap = maxGapMs || 700;
    const cues = [];
    let current = null;
    for (const t of tokens) {
      if (!current || t.start - current.end > gap || current.words.length >= 9) {
        if (current) cues.push(current);
        current = { start: t.start, end: t.end, words: [] };
      }
      current.words.push(t);
      current.end = Math.max(current.end, t.end);
    }
    if (current) cues.push(current);
    return cues.map(function (c) {
      return {
        start: c.start,
        end: c.end,
        text: c.words.map(function (w) { return w.text; }).join(' '),
        words: c.words.map(function (w) {
          const o = { text: w.text, start: w.start, end: w.end };
          if (w.nsfw) o.nsfw = true;
          return o;
        })
      };
    });
  }

  /**
   * Fill the markers the engine never answered from the caption's own sentence.
   *
   * This is the fallback, not the first answer: it runs on the tokens that are still `[_]` after the
   * censored-word engine has had its say, and the evidence table decides whether the sentence is
   * specific enough to fill at all (a strong prior with real support behind it, never a guess).
   *
   * Audio always outranks it, because the caller rebuilds the tokens from the raw track on every
   * repaint and re-applies the engine's answers first: a word the engine hears later replaces whatever
   * this filled in, and the fill simply never runs for a marker that has been answered.
   *
   * `opts.enabled` is the panel's switch. Without it, nothing is filled.
   */
  function fillUnansweredFromContext(tokens, opts) {
    if (!opts || !opts.enabled) return tokens;
    const evidence = opts.evidence || null;
    if (!evidence || typeof evidence.arbitrate !== 'function') return tokens;
    if (!tokens || !tokens.length) return tokens;
    let hasMarker = false;
    for (const t of tokens) { if (t && t.marker) { hasMarker = true; break; } }
    if (!hasMarker) return tokens;
    return applyRecovered(tokens, recoveryWindows(tokens), {}, {
      evidence: evidence,
      fillFromContext: true,
      stats: opts.stats || null
    });
  }

  const api = {
    isMarker: isMarker,
    isNoise: isNoise,
    tokenize: tokenize,
    tokensFromCues: tokensFromCues,
    toCuesByLine: toCuesByLine,
    alignTokens: alignTokens,
    interpolate: interpolate,
    recoveryWindows: recoveryWindows,
    applyRecovered: applyRecovered,
    fillUnansweredFromContext: fillUnansweredFromContext,
    toCues: toCues,
    norm: norm
  };

  root.WordPunchHybrid = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
