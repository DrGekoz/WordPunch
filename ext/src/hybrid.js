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
    return /^\[\s*_+\s*\][.,!?;:…]*$/.test(String(text || '').trim());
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

  /** YouTube may split an underscore mask across words, including the bracket or punctuation. */
  function joinMarkerWords(words) {
    const out = [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i];
      const head = /^\[(_*)$/.exec(w.text.trim());
      if (head) {
        let body = head[1];
        for (let j = i + 1; j < words.length; j++) {
          const part = words[j].text.trim();
          const tail = /^(_*)\]([.,!?;:…]*)$/.exec(part);
          if (tail && (body || tail[1])) {
            out.push(Object.assign({}, w, { text: '[' + body + tail[1] + ']' + tail[2], end: words[j].end }));
            i = j;
            break;
          }
          if (!/^_+$/.test(part)) break;
          body += part;
        }
        if (words[i] !== w) continue;
      }
      out.push(w);
    }
    return out;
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
      const joined = joinMarkerWords(words.map(function (w) { return { text: w, start: start, end: end }; }));
      for (const w of joined) {
        if (isNoise(w.text)) continue;
        tokens.push({ text: w.text, start: start, end: end, marker: !!w.marker || isMarker(w.text), cueStart: start, cueEnd: end });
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
        const joined = joinMarkerWords(words.map(function (w) {
          return { text: String(w.text), start: Number(w.start) || cueStart, end: Number(w.end) || 0 };
        }));
        for (const w of joined) {
          if (isNoise(w.text)) continue;
          tokens.push({
            text: String(w.text),
            start: Math.round(Number(w.start) || cueStart),
            end: Math.round(Number(w.end) || (Number(w.start) || cueStart) + 120),
            marker: !!w.marker || isMarker(w.text),
            cueId: cueId,
            cueStart: cueStart,
            cueEnd: cueEnd
          });
        }
        return;
      }
      const parts = String(cue.text || '').replace(/\s+/g, ' ').trim().split(' ').filter(Boolean);
      const live = joinMarkerWords(parts.map(text => ({ text: text })))
        .map(w => w.text).filter(t => !isNoise(t));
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
   * Put recovered words back into the transcript.
   *
   * The anchor words are listening points only: they are removed from the recovered text at the edges
   * (matched by text, and by being outside the marker span) so nothing is duplicated, and everything
   * that remains between them takes the marker's place and is flagged as a swear.
   */
  function recoverWindow(win, heardWords) {
    const before = key(win && win.before);
    const after = key(win && win.after);
    const isSpeech = w => !isMarker(w.text) && !!key(w.text);
    const words = (heardWords || []);
    const keys = words.map(w => key(w.text));
    if (before && after) {
      const a = keys.indexOf(before);
      const b = keys.lastIndexOf(after);
      if (a >= 0 && b > a) return words.slice(a + 1, b).filter(isSpeech);
      if (a >= 0 && a === b) return [];
    }
    const first = before ? keys.indexOf(before) : -1;
    const last = after ? keys.lastIndexOf(after) : -1;
    if (first >= 0 || last >= 0) {
      const from = first >= 0 ? first + 1 : 0;
      const to = last >= 0 ? last : words.length;
      // If only one of two anchors was heard, use the candidate nearest that anchor; the
      // remainder could be outside the hole. A pure anchor-only reply is never a recovery.
      const middle = words.slice(from, to).filter(w => isSpeech(w) && key(w.text) !== before && key(w.text) !== after);
      if (before && after) return first >= 0 ? middle.slice(0, 1) : middle.slice(-1);
      return middle;
    }
    // When both surrounding tokens were garbled, use the middle of a context-bearing run.
    if ((before || after) && words.length >= 3) return words.slice(1, -1).filter(isSpeech);
    return words.filter(isSpeech);
  }

  // Extract only an unambiguous span bounded by every available caption anchor. In a
  // longer reading, a distant repeat of an anchor must not pull extra speech into the slot.
  function anchoredRecovery(win, heardWords) {
    const before = key(win.before);
    const after = key(win.after);
    if (!before && !after) return [];
    const words = (heardWords || []).filter(w => !isMarker(w.text) && key(w.text));
    const keys = words.map(w => key(w.text));
    const candidates = new Map();
    function add(from, to) {
      if (to - from < (win.markerCount || 1)) return;
      candidates.set(keys.slice(from, to).join(' '), words.slice(from, to));
    }
    if (before && after) {
      let left = -1;
      for (let i = 0; i < keys.length; i++) {
        if (keys[i] === after && left >= 0) {
          add(left + 1, i);
          left = -1;
        }
        if (keys[i] === before) left = i;
      }
    } else if (before) {
      const i = keys.lastIndexOf(before);
      if (i >= 0) add(i + 1, keys.length);
    } else {
      const i = keys.indexOf(after);
      if (i >= 0) add(0, i);
    }
    return candidates.size === 1 ? candidates.values().next().value : [];
  }

  function confirmRecovery(win, reply, previous, isKnownWord) {
    if (!reply || reply.error) return [];
    const candidate = anchoredRecovery(win, reply.words);
    if (!candidate.length) return [];
    if (candidate.every(w => isKnownWord(w.text))) return candidate;
    // A mask is not limited to the highlight vocabulary. For other words, ask for a wider
    // reading rather than silently accepting an adjacent word or an acoustic substitution.
    if (!previous || !win.before || !win.after) return [];
    if ([reply.startMs, reply.endMs, previous.startMs, previous.endMs].every(Number.isFinite) &&
        reply.startMs === previous.startMs && reply.endMs === previous.endMs) return [];
    const first = anchoredRecovery(win, previous.words);
    return first.length === candidate.length && first.every((w, i) => key(w.text) === key(candidate[i].text)) ? candidate : [];
  }

  function applyRecovered(tokens, windows, heard) {
    // Live recovery stores the validated replacement, not the surrounding ASR transcript.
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
      const reply = heard && heard[i];
      const inner = Array.isArray(reply) ? recoverWindow(win, reply) : (reply && reply.replacement) || [];

      const acrossLines = tokens[lastMarker].cueId !== t.cueId;
      if (!inner.length || (acrossLines && inner.length < lastMarker - i + 1)) {
        // nothing recovered: keep the marker so the transcript is honest about the gap
        for (let j = i; j <= lastMarker; j++) out.push(tokens[j]);
        continue;
      }
      // Recognition supplies text, not display timing. A padded audio window can report a word
      // before or after its caption slot, which reorders wrapped rows or skips the word entirely.
      // One ASR request can cover adjacent masks on different lines; that doesn't make
      // them one display slot. Fit each line's share inside its own original mask span.
      let offset = 0;
      for (let first = i; first <= lastMarker;) {
        const slot = tokens[first];
        let last = first;
        while (last < lastMarker && tokens[last + 1].cueId === slot.cueId) last++;
        const count = last === lastMarker ? inner.length - offset : last - first + 1;
        const end = tokens[last].end;
        const step = (end - slot.start) / count;
        for (let j = 0; j < count; j++) {
          out.push(Object.assign({}, slot, {
            text: inner[offset++].text,
            start: slot.start + step * j,
            end: j + 1 === count ? end : slot.start + step * (j + 1),
            marker: false,
            nsfw: true,
            recovered: true
          }));
        }
        first = last + 1;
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

  const api = {
    isMarker: isMarker,
    isNoise: isNoise,
    tokenize: tokenize,
    tokensFromCues: tokensFromCues,
    toCuesByLine: toCuesByLine,
    alignTokens: alignTokens,
    interpolate: interpolate,
    recoveryWindows: recoveryWindows,
    recoverWindow: recoverWindow,
    confirmRecovery: confirmRecovery,
    applyRecovered: applyRecovered,
    toCues: toCues,
    norm: norm
  };

  root.WordPunchHybrid = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
