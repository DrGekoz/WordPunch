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

  /** Split phrases that carry several words, spreading the span by character weight. */
  function expandPhrases(words) {
    const out = [];
    for (const w of words) {
      const parts = w.text.split(' ').filter(Boolean);
      if (parts.length <= 1) {
        out.push({ text: w.text, start: w.start, end: Math.max(w.start + MIN_WORD_MS, w.end) });
        continue;
      }
      const total = parts.reduce(function (a, p) { return a + p.length + 1; }, 0);
      const span = Math.max(MIN_WORD_MS * parts.length, w.end - w.start);
      let cursor = w.start;
      for (const p of parts) {
        const d = Math.max(MIN_WORD_MS, Math.round(span * ((p.length + 1) / total)));
        out.push({ text: p, start: Math.round(cursor), end: Math.round(cursor + d) });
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
    tidy: tidy,
    wordsFromJson3: wordsFromJson3,
    expandPhrases: expandPhrases,
    groupCues: groupCues,
    buildFromJson3: buildFromJson3,
    parseSrv3: parseSrv3,
    readPanelCues: readPanelCues,
    parseTimestamp: parseTimestamp,
    Timeline: Timeline,
    WORDLEVEL: Timeline.wordLevel
  };
})();
