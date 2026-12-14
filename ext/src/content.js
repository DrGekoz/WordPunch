/* WordPunch — content controller and renderer.
 * Auto-loads the video's own caption track, paints word-level animated subtitles, keeps style in
 * sync with storage, and leaves YouTube's native captions alone unless it is actually rendering.
 */
(function () {
  const D = globalThis.WordPunchDefaults;
  const C = globalThis.WordPunchCaptions;
  const F = globalThis.WordPunchFonts;
  const H = globalThis.WordPunchHybrid;
  const LOG = '[WordPunch]';
  const STYLE_KEY = 'wpStyle';
  const NO_CAPS_KEY = 'wpNoCaptions';
  const NO_CAPS_TTL_MS = 30 * 24 * 60 * 60 * 1000;
  const LOAD_DEADLINE_MS = 45000;

  const state = {
    style: D.withDefaults(null),
    timeline: null,
    cues: [],
    wordLevel: false,
    stage: 'idle',
    active: false,
    video: null,
    videoId: '',
    kind: null,
    root: null,
    block: null,
    line: null,
    wordEls: [],
    charSets: [],
    trackSource: '',
    noCaptions: {},   // videoId -> when we found none, so one dead video never keeps retrying
    cueIndex: -1,
    wordIndex: -2,
    raf: 0,
    loadToken: 0,
    fontReady: false,
    trackLabel: '',
    quality: '',
    rawCues: [],
    availableTracks: [],
    cuesLoadedAt: 0
  };

  const sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };

  function pageKind() {
    const p = location.pathname;
    if (p.indexOf('/shorts/') === 0) return 'shorts';
    if (p === '/watch') return 'watch';
    return null;
  }

  function videoIdFromUrl() {
    try { return new URLSearchParams(location.search).get('v') || ''; } catch (e) { return ''; }
  }

  function shouldRun() {
    if (!state.style.enabled) return false;
    const kind = pageKind();
    if (!kind) return false;
    if (kind === 'watch') return !!state.style.videosOn;
    if (kind === 'shorts') return !!state.style.shortsOn;
    return false;
  }

  /* ------------------------------------------------------------------ overlay */

  const cssFor = C.cssFor;


  function ensureCss() {
    let el = document.getElementById('wordpunch-style');
    if (el) return el;
    el = document.createElement('style');
    el.id = 'wordpunch-style';
    el.textContent = C.overlayCss('#wordpunch-root').concat([
      '#wordpunch-root{--wp-anim:' + (state.style.animMs || 180) + 'ms;--wp-accent:' + (state.style.accentColor || '#FFD400') + '}',
      '#wordpunch-native-hide .ytp-caption-window-container{display:none !important}'
    ]).join('');
    (document.head || document.documentElement).appendChild(el);
    return el;
  }

  function ensureOverlay() {
    ensureCss();
    if (state.root && document.contains(state.root)) {
      if (state.root.parentElement !== playerHost()) {
        const host = playerHost();
        if (host) host.appendChild(state.root);
      }
      return state.root;
    }
    const host = playerHost();
    if (!host) return null;
    const root = document.createElement('div');
    root.id = 'wordpunch-root';
    root.setAttribute('aria-hidden', 'true');
    host.appendChild(root);
    state.root = root;
    return root;
  }

  function playerHost() {
    const movie = document.querySelector('#movie_player');
    if (movie) return movie;
    const shorts = document.querySelector('#shorts-player .html5-video-player') || document.querySelector('#shorts-player');
    if (shorts) return shorts;
    const generic = document.querySelector('.html5-video-player');
    if (generic) return generic;
    if (state.video && state.video.parentElement) return state.video.parentElement;
    return null;
  }

  function applyRootStyle() {
    if (!state.root) return;
    const s = state.style;
    state.root.style.bottom = (s.positionBottom == null ? 12 : s.positionBottom) + '%';
    state.root.style.setProperty('--wp-anim', (s.animMs || 180) + 'ms');
    state.root.style.setProperty('--wp-accent', s.accentColor || '#FFD400');
    state.root.style.setProperty('--wp-fallback', 'Arial');
    // a filter, so the shadow is cast from the glyphs as painted - weight and stroke included
    state.root.style.setProperty('--wp-drop', C.dropShadowFilter(s));
  }

  function clearCue() {
    if (state.block && state.block.parentElement) state.block.parentElement.removeChild(state.block);
    state.block = null;
    state.line = null;
    state.wordEls = [];
    state.cueIndex = -1;
    state.wordIndex = -2;
    if (state.root) state.root.classList.remove('wp-visible');
  }

  /**
   * Which words get the NSFW colour.
   *
   * Not "the words we restored": YouTube's automatic track only masks some swears - it will print
   * "shit" and "bullshit" in plain sight while masking "fuck" - so a swear that was never censored
   * would come out white. The vocabulary is the engine's own list plus the spellings that turn up in
   * real captions ("fuckin", "fucken"), so the colour follows the word, not the repair.
   */
  const SWEAR_STEMS = ['fuck', 'motherfuck', 'shit', 'bullshit', 'bitch', 'cunt', 'asshole',
    'arsehole', 'dickhead', 'twat', 'whore', 'wanker', 'bollock', 'cocksucker', 'clusterfuck'];
  const SWEAR_WORDS = ['shit', 'shits', 'shitty', 'crap', 'ass', 'arse', 'asshole', 'assholes',
    'bastard', 'bastards', 'prick', 'dick', 'dicks', 'pussy', 'slut', 'sluts', 'cock', 'cocks',
    'cum', 'bugger', 'bellend', 'retard', 'retarded', 'moron', 'wank', 'wankers', 'arsewipe'];
  let swearSet = null;

  function swearVocabulary() {
    if (swearSet) return swearSet;
    swearSet = new Set(SWEAR_WORDS);
    const allowed = (globalThis.UncensoredRules && globalThis.UncensoredRules.ALLOWED_WORDS) || [];
    for (const word of allowed) {
      const key = String(word || '').toLowerCase().replace(/[^a-z]/g, '');
      if (key) swearSet.add(key);
    }
    return swearSet;
  }

  /** Is this word a censored slot? Brackets, underscores, optional spaces inside. No regex escapes. */
  function isMarkerText(text) {
    const t = String(text || '').trim();
    if (t.length < 3 || t[0] !== '[' || t[t.length - 1] !== ']') return false;
    const inner = t.slice(1, -1).trim();
    return inner.length > 0 && /^_+$/.test(inner);
  }

  /** The engine's word for the marker at `startMs`, or null. 3 s is the widest a slot can drift. */
  function wordNear(startMs) {
    if (!NSFW.resolved.size) return null;
    let best = null;
    let bestGap = 3000;
    NSFW.resolved.forEach(function (word, when) {
      const gap = Math.abs(when - startMs);
      if (gap < bestGap) { bestGap = gap; best = word; }
    });
    return best;
  }

  function isSwearWord(text) {
    const key = String(text || '').toLowerCase().replace(/[^a-z]/g, '');
    if (!key) return false;
    if (swearVocabulary().has(key)) return true;
    for (const stem of SWEAR_STEMS) if (key.indexOf(stem) === 0) return true;
    return false;
  }

  function buildLine(cue, isActive, anim) {
    const line = document.createElement('div');
    line.className = 'wp-line wp-mode-' + (anim || 'karaoke') + (isActive ? '' : ' wp-idle');
    line.style.cssText = cssFor(state.style);

    const hide = isActive && !!state.style.hideUpcoming;
    const els = [];
    const charSets = [];
    cue.words.forEach(function (w, i) {
      const span = document.createElement('span');
      // A censored slot is filled here, at paint time, so it does not matter which of the caption paths
      // built this cue: the engine's answers are keyed by the second a word was spoken, and the marker
      // sitting at that second is the one that gets the word.
      // Detect the slot from the text as well as the flag: the caption-path cues carry [_] without
      // hybrid.js having stamped `marker` on them, and those are exactly the ones on screen.
      const isMark = !!w.marker || isMarkerText(w.text);
      const filled = isMark ? wordNear(w.start) : null;
      const text = filled || w.text;
      const hot = !!filled || w.nsfw || isSwearWord(text);
      span.className = 'wp-w' + (w.tag ? ' wp-tag' : '') + (hot ? ' wp-nsfw' : '');
      if (hot) span.style.color = state.style.nsfwHighlight || '#FF2D2D';
      const chars = [];
      if (isActive && anim === 'typewriter') {
        // one span per letter so the word can be typed out at its own pace
        for (const ch of Array.from(text)) {
          const c = document.createElement('span');
          c.className = 'wp-c';
          c.textContent = ch;
          span.appendChild(c);
          chars.push(c);
        }
      } else {
        span.textContent = text;
      }
      if (hide && i > 0) span.classList.add('wp-hid');
      if (isActive && anim === 'typewriter' && i === 0) span.classList.add('wp-typing');
      els.push(span);
      charSets.push(chars);
      line.appendChild(span);
      if (i < cue.words.length - 1) line.appendChild(document.createTextNode(' '));
    });

    return { line: line, els: els, chars: charSets };
  }

  /**
   * Keep one caption line to one visual row.
   *
   * The line is laid out with wrapping on, so a long cue silently becomes two rows and "Lines shown: 1"
   * then shows two. Shrink the type until the row fits instead of letting it wrap: every word stays
   * readable, one cue occupies one row, and the number of lines on screen means what it says.
   */
  function fitLineToRow(line) {
    // Only a single word that is wider than the row is shrunk - the one case cutting cannot help.
    // Multi-word lines are cut into a following line by splitCuesToRows() instead.
    const words = (line.textContent || '').trim().split(/\s+/);
    if (words.length > 1) return;
    let size = parseFloat(getComputedStyle(line).fontSize) || 0;
    if (!size) return;
    const base = size;
    for (let step = 0; step < 14; step++) {
      const height = line.getBoundingClientRect().height;
      const lh = parseFloat(getComputedStyle(line).lineHeight) || size * 1.2;
      if (height <= lh * 1.25) return;                 // one row
      if (size <= base * 0.55) return;                 // small enough already
      size = Math.max(base * 0.55, size * 0.94);
      line.style.fontSize = size + 'px';
    }
  }

  /** Paint the active cue plus, depending on the mode, earlier held lines or dimmed upcoming ones. */
  function renderCue(index) {
    const root = ensureOverlay();
    if (!root || !state.timeline) return;
    applyRootStyle();
    if (state.block && state.block.parentElement) state.block.parentElement.removeChild(state.block);

    const anim = state.style.animation;
    const lines = Math.max(1, Math.min(4, Number(state.style.linesShown) || 1));
    const rows = C.windowRows(state.timeline.cues, index, lines, !!state.style.hideUpcoming);
    const block = document.createElement('div');
    block.className = 'wp-block';

    let activeEls = null;
    let activeLine = null;
    let activeChars = [];
    const builtRows = [];
    for (const row of rows) {
      const built = buildLine(row.cue, row.active, anim);
      if (row.active) { activeEls = built.els; activeLine = built.line; activeChars = built.chars; }
      builtRows.push(built.line);
      block.appendChild(built.line);
    }

    root.appendChild(block);
    // Claim the block immediately. The repair paths below return early, and when state.block was only
    // assigned at the end those early returns left the block in the DOM with nobody owning it - so the
    // next cue stacked on top and the previous caption stayed on screen underneath the new one.
    if (state.block && state.block !== block && state.block.parentElement) {
      state.block.parentElement.removeChild(state.block);
    }
    state.block = block;
    // last resort: a lone word wider than the row still has to fit
    for (const line of builtRows) fitLineToRow(line);

    /* If a row still overflows its box, the measurement was optimistic: cut the rows a little tighter
       and paint once more, so the overflow becomes the next line in time instead of wrapping under. */
    const over = builtRows.some(function (l) { return rowsIn(l) > 1; });
    if (over && !state._repairing) {
      if ((state._limitBias || 1) > 0.62) {
        state._repairing = true;
        state._limitBias = Math.max(0.60, (state._limitBias || 1) * 0.94);
        // The flag has to come back down even if the re-cut throws, or every later paint takes the
        // repair branch and the overlay stops tracking the style for the rest of the session.
        try { applyTextOptions(); } finally { state._repairing = false; }
        return;
      }
      // Measurement cannot do better than this (an unloaded font, a very wide word): cut the cue itself
      // so one line means one line, and the rest plays as the following line at its own time.
      if (!state._forcesplit) {
        state._forcesplit = true;
        try { forceSplitCue(state.cueIndex, builtRows[0]); } finally { state._forcesplit = false; }
        return;
      }
    }
    root.classList.add('wp-visible');
    state.block = block;
    state.line = activeLine;
    state.wordEls = activeEls || [];
    state.charSets = activeChars;
    state.wordIndex = -2;
  }

  const WORD_ANIM = { pop: 'wp-a-pop', slide: 'wp-a-slide', bounce: 'wp-a-bounce' };

  function paintWords(cue, t) {
    const anim = state.style.animation || 'karaoke';
    const hide = !!state.style.hideUpcoming;
    const idx = C.Timeline.wordIndexAt(cue, t);
    const wordChanged = idx !== state.wordIndex;
    if (wordChanged) state.wordIndex = idx;

    for (let i = 0; i < state.wordEls.length; i++) {
      const el = state.wordEls[i];
      if (i <= idx) el.classList.remove('wp-hid');
      else if (hide) el.classList.add('wp-hid');
      // every style highlights the current word with the accent colour; the motion comes on top
      el.classList.toggle('wp-cur', i === idx);
      // The censored-word colour outranks the karaoke accent: a restored swear has to stay red on
      // every frame, not just the frame it was painted on - this loop rewrites colour each tick, so
      // without this a red word flashed back to white immediately.
      const swear = el.classList.contains('wp-nsfw');
      if (i === idx) {
        const nsfwColour = swear ? (state.style.nsfwHighlight || '#FF2D2D') : C.highlightColour(el.textContent, state.style);
        if (nsfwColour) el.style.color = nsfwColour;
        else if (el.style.color) el.style.color = '';
      } else {
        if (swear) el.style.color = state.style.nsfwHighlight || '#FF2D2D';
        else if (el.style.color) el.style.color = '';
        if (el.style.animationIterationCount) el.style.animationIterationCount = '';   // reset the replay count
      }
    }

    if (anim === 'typewriter' && idx >= 0) {
      const w = cue.words[idx];
      const chars = state.charSets[idx] || [];
      const span = Math.max(1, (w.end - w.start) || 1);
      const frac = Math.min(1, Math.max(0, (t - w.start) / span));
      const shown = chars.length ? Math.max(1, Math.ceil(frac * chars.length)) : 0;
      for (let c = 0; c < chars.length; c++) chars[c].classList.toggle('wp-on', c < shown);
      for (let i = 0; i < idx; i++) {
        const prev = state.charSets[i] || [];
        for (const c of prev) c.classList.add('wp-on');
      }
      for (let i = idx + 1; i < state.wordEls.length; i++) {
        const nxt = state.charSets[i] || [];
        for (const c of nxt) c.classList.remove('wp-on');
      }
      state.wordEls.forEach(function (el, i) {
        if (i === idx) { if (!el.classList.contains('wp-typing')) el.classList.add('wp-typing'); }
        else if (el.classList.contains('wp-typing')) el.classList.remove('wp-typing');
      });
      return;
    }

    if (anim === 'karaoke' || anim === 'none') {
      // karaoke highlights without keyframes, so a replayed stutter pulses instead
      if (state.style.reanimStutter && idx >= 0 && state.wordEls[idx]) {
        const w = cue.words[idx];
        if (w && w.repeats > 1) {
          const el = state.wordEls[idx];
          el.style.animationIterationCount = String(w.repeats);
          el.classList.remove('wp-a-pop');
          void el.offsetWidth;
          el.classList.add('wp-a-pop');
        }
      }
      return;
    }

    const cls = WORD_ANIM[anim];
    if (cls && wordChanged && idx >= 0 && state.wordEls[idx]) {
      for (let i = 0; i < state.wordEls.length; i++) {
        if (i !== idx) state.wordEls[i].classList.remove('wp-a-pop', 'wp-a-slide', 'wp-a-bounce');
      }
      const el = state.wordEls[idx];
      el.classList.remove('wp-a-pop', 'wp-a-slide', 'wp-a-bounce');
      void el.offsetWidth;
      // A collapsed stutter still happened out loud: replay the motion once for each repetition, so the
      // single word animates again the second and third time it was said.
      const reps = (cue.words[idx] && cue.words[idx].repeats) || 1;
      const replay = state.style.reanimStutter && reps > 1;
      el.style.animationIterationCount = replay ? String(reps) : '';
      el.classList.add(cls);
    }
  }

  function tick() {
    state.raf = requestAnimationFrame(tick);
    if (!state.active || !state.video || !state.timeline) return;
    const t = state.video.currentTime * 1000;
    // pull the cue switch forward by half the lead so its first word is not clipped
    const cueLead = Math.max(0, Math.min(600, Math.round(C.syncLead(state.style) * 0.5)));
    const idx = state.timeline.indexAt(t + cueLead);
    if (idx === -1) {
      if (state.cueIndex !== -1) clearCue();
      return;
    }
    if (idx !== state.cueIndex) {
      state.cueIndex = idx;
      renderCue(idx);
    }
    const cue = state.timeline.cues[idx];
    if (cue) {
      // Trigger word visuals early enough that the animation FINISHES on the spoken word.
      // Entrance animations lead by their own duration; karaoke/typewriter lead by 0. The user's
      // per-animation trim and global trim are added on top by C.syncLead().
      const lead = C.syncLead(state.style);
      const tLead = t + lead;
      const before = state.wordIndex;
      const wordNow = C.Timeline.wordIndexAt(cue, tLead);
      if (wordNow >= 0 && wordNow < before) renderCue(idx);
      paintWords(cue, tLead);
    }
  }

  /* ------------------------------------------------------------ native captions */

  function hideNative(hide) {
    const html = document.documentElement;
    if (hide) html.id = html.id === 'wordpunch-native-hide' ? html.id : 'wordpunch-native-hide';
    else if (html.id === 'wordpunch-native-hide') html.removeAttribute('id');
  }

  /* ------------------------------------------------------------- caption source */

  /** The audio-only stream URLs, so the engine can listen ahead of the playhead. */
  function requestAudioInfo() {
    return new Promise(function (resolve) {
      let settled = false;
      const onMsg = function (e) {
        if (settled) return;
        settled = true;
        document.removeEventListener('wordpunch:audio', onMsg);
        try { resolve(JSON.parse(e.detail)); } catch (err) { resolve(null); }
      };
      document.addEventListener('wordpunch:audio', onMsg);
      document.dispatchEvent(new Event('wordpunch:request-audio'));
      setTimeout(function () {
        if (settled) return;
        settled = true;
        document.removeEventListener('wordpunch:audio', onMsg);
        resolve(null);
      }, 1500);
    });
  }

  /** Hand the audio streams to the engine once per video, so censored words can be read ahead. */
  function startPrefetch() {
    if (LOCAL.prefetchFor === LOCAL.videoKey) return;
    LOCAL.prefetchFor = LOCAL.videoKey;
    requestAudioInfo().then(function (info) {
      const formats = (info && info.formats) || [];
      if (!formats.length) { HYBRID.note += ' no-audio'; return; }
      chrome.runtime.sendMessage({ source: 'wp-content', type: 'wp:prefetch-set', formats: formats }, function (res) {
        void chrome.runtime.lastError;
        HYBRID.note += (res && res.ok) ? ' ahead-on' : ' ahead-off';
      });
    });
  }

  function requestTracks() {
    return new Promise(function (resolve) {
      let settled = false;
      const onMsg = function (e) {
        if (settled) return;
        settled = true;
        document.removeEventListener('wordpunch:tracks', onMsg);
        try { resolve(JSON.parse(e.detail)); } catch (err) { resolve(null); }
      };
      document.addEventListener('wordpunch:tracks', onMsg);
      document.dispatchEvent(new Event('wordpunch:request-tracks'));
      setTimeout(function () {
        if (settled) return;
        settled = true;
        document.removeEventListener('wordpunch:tracks', onMsg);
        resolve(null);
      }, 1500);
    });
  }

  /**
   * Turn YouTube's own captions off while WordPunch is drawing them.
   *
   * The stylesheet already hides the native caption window, but leaving the track enabled keeps the
   * player fetching and rendering it underneath us, and it reappears the moment WordPunch stops. This
   * presses the player's own control so the track is genuinely off rather than merely invisible.
   */
  function nativeCaptionsOn() {
    const btn = document.querySelector('.ytp-subtitles-button');
    return !!(btn && btn.getAttribute('aria-pressed') === 'true');
  }


  /**
   * Keep YouTube's own caption box out of the way while WordPunch draws.
   *
   * Clicking the CC button alone loses the race: the player re-enables captions on its own (a new
   * track, a seek, a settings sync), and then two renderers are visible at once. A stylesheet is the
   * guarantee, and it hides the box without touching the caption data - the engine's DOM patcher and
   * WordPunch's own track fetch both still read it.
   */
  const NATIVE_HIDE_ID = 'wp-native-captions-off';
  function setNativeHidden(hidden) {
    const existing = document.getElementById(NATIVE_HIDE_ID);
    if (hidden && !existing) {
      const style = document.createElement('style');
      style.id = NATIVE_HIDE_ID;
      style.textContent = '.ytp-caption-window-container{display:none!important}';
      (document.head || document.documentElement).appendChild(style);
    } else if (!hidden && existing) {
      existing.remove();
    }
  }

  function setNativeCaptionsOff() {
    setNativeHidden(true);
    if (!nativeCaptionsOn()) return false;
    const btn = document.querySelector('.ytp-subtitles-button');
    btn.click();
    LOCAL.nativeOffAt = Date.now();
    return true;
  }

  /** The timedtext body the player itself fetched. That request carries the token we cannot mint. */
  function requestTimedtext() {
    return new Promise(function (resolve) {
      let settled = false;
      const onMsg = function (e) {
        if (settled) return;
        settled = true;
        document.removeEventListener('wordpunch:timedtext', onMsg);
        try {
          const payload = JSON.parse(e.detail);
          resolve(payload && payload.text ? payload.text : null);
        } catch (err) { resolve(null); }
      };
      document.addEventListener('wordpunch:timedtext', onMsg);
      document.dispatchEvent(new Event('wordpunch:request-timedtext'));
      setTimeout(function () {
        if (settled) return;
        settled = true;
        document.removeEventListener('wordpunch:timedtext', onMsg);
        resolve(null);
      }, 2500);
    });
  }

  /** Nudge the player to fetch its caption track so the bridge can capture the response. */
  async function nudgeNativeCaptions() {
    const btn = document.querySelector('.ytp-subtitles-button');
    if (!btn) return false;
    const on = btn.getAttribute('aria-pressed') === 'true';
    if (!on) {
      btn.click();
      await new Promise(function (r) { setTimeout(r, 1200); });
    }
    return true;
  }

  function extractJsonArray(html, key) {
    const at = html.indexOf('"' + key + '":');
    if (at === -1) return null;
    const start = html.indexOf('[', at);
    if (start === -1) return null;
    let depth = 0, inStr = false, esc = false;
    for (let i = start; i < html.length; i++) {
      const ch = html[i];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
        continue;
      }
      if (ch === '"') { inStr = true; continue; }
      if (ch === '[') depth++;
      else if (ch === ']') {
        depth--;
        if (depth === 0) {
          try { return JSON.parse(html.slice(start, i + 1)); } catch (e) { return null; }
        }
      }
    }
    return null;
  }

  async function tracksFromPageHtml() {
    try {
      const res = await fetch(location.href, { credentials: 'include' });
      const html = await res.text();
      const tracks = extractJsonArray(html, 'captionTracks');
      return Array.isArray(tracks) ? tracks : [];
    } catch (e) {
      return [];
    }
  }

  function pickTrack(tracks, pref) {
    if (!tracks || !tracks.length) return null;
    const isEn = function (t) { return /^en(-|$)/i.test(t.languageCode || ''); };
    const manual = tracks.filter(function (t) { return (t.kind || '') !== 'asr'; });
    if (pref && pref !== 'auto' && pref !== 'first') {
      const wanted = String(pref).toLowerCase();
      const matchManual = manual.filter(function (t) { return String(t.languageCode || '').toLowerCase() === wanted; })[0];
      if (matchManual) return matchManual;
      const matchAny = tracks.filter(function (t) { return String(t.languageCode || '').toLowerCase() === wanted; })[0];
      if (matchAny) return matchAny;
    }
    if (pref === 'first') return tracks[0];
    const manualEn = manual.filter(isEn)[0];
    if (manualEn) return manualEn;
    if (manual.length) return manual[0];
    const asrEn = tracks.filter(function (t) { return (t.kind || '') === 'asr' && isEn(t); })[0];
    return asrEn || tracks[0];
  }

  /** How much of the timing is genuinely per-word rather than interpolated across a phrase. */
  function timingScore(cues) {
    let words = 0;
    let distinct = 0;
    for (const cue of cues || []) {
      const seen = {};
      for (const w of cue.words) {
        words++;
        seen[w.start] = 1;
      }
      distinct += Object.keys(seen).length;
    }
    return words ? distinct / words : 0;
  }

  /**
   * json3 gives phrase-level events with the words inside them un-timed; srv3 carries a <s t="...">
   * offset per word. Ask for both and keep whichever actually knows where the words are, so a track
   * that can be exact is not spread out by estimation.
   */
  async function fetchTrackCues(track) {
    const base = String(track.baseUrl || '').replace(/([?&])fmt=[^&]*/g, '$1').replace(/[?&]$/, '');
    const sep = base.indexOf('?') === -1 ? '?' : '&';
    const grab = async function (fmt) {
      try {
        const res = await fetch(base + sep + 'fmt=' + fmt, { credentials: 'include' });
        if (!res.ok) return null;
        return await res.text();
      } catch (e) {
        return null;
      }
    };

    const candidates = [];
    const json3 = await grab('json3');
    if (json3 && json3.trim()[0] === '{') {
      // the censored-word engine reads the same track; keep the raw body so it can be handed over
      HYBRID.json3Body = json3;
      HYBRID.json3Video = videoKey();
      try {
        const cues = C.buildFromJson3(JSON.parse(json3));
        if (cues.length) candidates.push({ name: 'json3', cues: cues, score: timingScore(cues) });
      } catch (e) { /* ignore */ }
    }
    const srv3 = await grab('srv3');
    if (srv3 && srv3.indexOf('<') !== -1) {
      try {
        const cues = C.parseSrv3(srv3);
        if (cues.length) candidates.push({ name: 'srv3', cues: cues, score: timingScore(cues) });
      } catch (e) { /* ignore */ }
    }

    if (!candidates.length) throw new Error('track fetch failed');
    candidates.sort(function (a, b) {
      // json3 wins ties and more: it is the format the censored-word engine reads, so the words on
      // screen and the words the engine fills come from one track, with one set of times, and a [_]
      // slot survives parsing instead of being flattened away by the XML parser.
      if (a.name !== b.name) return a.name === 'json3' ? -1 : 1;
      return b.score - a.score;
    });
    const best = candidates[0];
    state.trackSource = best.name + (best.score >= 0.99 ? ' (per-word)' : ' (estimated)');
    console.log(LOG + ' timing from ' + best.name + ', word-level score ' + best.score.toFixed(2));
    return best.cues;
  }

  function requestTranscript() {
    return new Promise(function (resolve) {
      let settled = false;
      const onMsg = function (e) {
        if (settled) return;
        settled = true;
        document.removeEventListener('wordpunch:transcript', onMsg);
        try { resolve(JSON.parse(e.detail)); } catch (err) { resolve(null); }
      };
      document.addEventListener('wordpunch:transcript', onMsg);
      document.dispatchEvent(new Event('wordpunch:request-transcript'));
      setTimeout(function () {
        if (settled) return;
        settled = true;
        document.removeEventListener('wordpunch:transcript', onMsg);
        resolve(null);
      }, 14000);
    });
  }

  function requestTimedTextCapture() {
    return new Promise(function (resolve) {
      let settled = false;
      const onMsg = function (e) {
        if (settled) return;
        settled = true;
        document.removeEventListener('wordpunch:timedtext', onMsg);
        try { resolve(JSON.parse(e.detail)); } catch (err) { resolve(null); }
      };
      document.addEventListener('wordpunch:timedtext', onMsg);
      document.dispatchEvent(new Event('wordpunch:request-timedtext'));
      setTimeout(function () {
        if (settled) return;
        settled = true;
        document.removeEventListener('wordpunch:timedtext', onMsg);
        resolve(null);
      }, 900);
    });
  }

  function parseCapturedTrack(text) {
    const body = String(text || '').trim();
    if (!body) return [];
    if (body[0] === '{') {
      try { return C.buildFromJson3(JSON.parse(body)); } catch (e) { return []; }
    }
    try { return C.parseSrv3(body); } catch (e) { return []; }
  }

  /**
   * The player's own caption track carries millisecond offsets. Switching captions on makes
   * YouTube request it with its own token, our page-bridge captures that response, and we parse
   * it. Captions are switched back off if we were the ones to switch them on.
   */
  async function cuesFromCaptions(token) {
    const btn = document.querySelector('.ytp-subtitles-button');
    const wasOn = btn ? btn.getAttribute('aria-pressed') === 'true' : false;
    let turnedOn = false;
    if (btn && !wasOn) {
      try { btn.click(); turnedOn = true; } catch (e) { /* ignore */ }
    }
    let cues = [];
    for (let i = 0; i < 18; i++) {
      if (token !== state.loadToken) break;
      const cap = await requestTimedTextCapture();
      if (cap && cap.text) {
        cues = parseCapturedTrack(cap.text);
        if (cues.length) break;
      }
      await sleep(380);
    }
    if (turnedOn && btn) {
      try { btn.click(); } catch (e) { /* ignore */ }
    }
    return cues;
  }

  async function loadCues(token) {
    const deadline = Date.now() + LOAD_DEADLINE_MS;
    let attempt = 0;
    let stage = 'starting';
    let trackLabel = '';
    const langPref = state.style.langPref;
    const wantsSpecific = !!langPref && langPref !== 'auto' && langPref !== 'first';

    while (Date.now() < deadline) {
      if (token !== state.loadToken) return { cues: [], stage: 'cancelled' };
      attempt++;

      /* 1. Player captions: exact millisecond timings, word-level on auto-generated tracks. */
      if (!wantsSpecific || attempt >= 2) {
        const capCues = await cuesFromCaptions(token);
        if (capCues.length) {
          return { cues: capCues, stage: 'captions', track: 'player captions', quality: 'exact' };
        }
        stage = 'captions-empty';
      }

      /* 2. Caption tracks fetched directly (blocked on most videos now, kept as a fallback). */
      let tracks = [];
      const info = await requestTracks();
      if (info && info.tracks && info.tracks.length) tracks = info.tracks;
      else if (attempt >= 2) tracks = await tracksFromPageHtml();

      if (tracks.length) {
        state.availableTracks = tracks.map(function (t) {
          const nm = (t.name && (t.name.simpleText || (t.name.runs || []).map(function (r) { return r.text; }).join(''))) || '';
          return { code: t.languageCode || '', name: nm, kind: t.kind || '' };
        });
        const track = pickTrack(tracks, langPref);
        trackLabel = (track.languageCode || '?') + ((track.kind || '') === 'asr' ? ' (auto)' : '');
        try {
          const cues = await fetchTrackCues(track);
          if (cues.length) {
            return { cues: cues, stage: 'timedtext', track: trackLabel, quality: 'exact' };
          }
        } catch (e) {
          stage = 'track-fetch-failed';
        }
      } else {
        stage = info ? 'no-caption-tracks' : 'bridge-silent';
      }

      /* 3. The transcript panel YouTube has already rendered into the page (second resolution). */
      const panel = C.readPanelCues();
      if (panel.length) return { cues: panel, stage: 'panel', track: 'panel', quality: 'estimated' };

      /* 4. Ask the bridge to open the transcript panel and hand back its response. */
      const tr = await requestTranscript();
      if (tr && tr.cues && tr.cues.length) {
        const cues = C.buildFromSegments(tr.cues);
        if (cues.length) {
          return { cues: cues, stage: 'transcript', track: 'transcript', quality: C.timingQuality(tr.cues) };
        }
      }

      await sleep(Math.min(2500, 400 * attempt));
    }
    return { cues: [], stage: stage, track: trackLabel };
  }

  /* ------------------------------------------------------------------ lifecycle */

  /* ---------------------------------------------------------------- local captions (Whisper) */

  const LOCAL = { on: false, stream: null, ctx: null, proc: null, gain: null, words: [],
                  videoKey: '', session: 0, saveTimer: null };

  /** A stable identity for the video on screen, so one video's transcript can never bleed into the next. */
  function videoKey() {
    return C.videoKeyFor(location.href);
  }

  const CACHE_PREFIX = 'wpCache:';

  function loadCache(key) {
    return new Promise(function (resolve) {
      if (!key) return resolve([]);
      try {
        chrome.storage.local.get([CACHE_PREFIX + key], function (data) {
          void chrome.runtime.lastError;
          const hit = data && data[CACHE_PREFIX + key];
          resolve(hit && Array.isArray(hit.words) ? hit.words : []);
        });
      } catch (e) {
        resolve([]);
      }
    });
  }

  /** Write the transcript back, debounced: a long video transcribes hundreds of segments. */
  function saveCache() {
    if (!LOCAL.videoKey) return;
    if (LOCAL.saveTimer) clearTimeout(LOCAL.saveTimer);
    LOCAL.saveTimer = setTimeout(function () {
      LOCAL.saveTimer = null;
      const words = C.trimWords(LOCAL.words, 24000);
      const payload = {};
      payload[CACHE_PREFIX + LOCAL.videoKey] = { words: words, updated: Date.now() };
      try {
        chrome.storage.local.set(payload, function () { void chrome.runtime.lastError; });
      } catch (e) { /* ignore */ }
    }, 1200);
  }

  /**
   * There is no second transcript any more.
   *
   * The local Parakeet/Moonshine pipeline used to build WordPunch's own word stream when "Local
   * captions" was on. It has been replaced by the censored-word engine, which does not produce a
   * transcript at all - it decorates YouTube's track, so it needs that track on screen to have
   * anything to decorate. Keeping this false means the caption path always runs; the old switch no
   * longer has a pipeline to choose between.
   */
  function localWanted() {
    return false;
  }

  /**
   * Switching video on YouTube does not reload the page, so the old transcript has to be torn down
   * explicitly - otherwise the next video shows the previous one's captions until the extension is
   * toggled off and on again.
   */
  function resetForNewVideo() {
    const next = videoKey();
    if (next === LOCAL.videoKey) return;
    const wasLocal = LOCAL.on;
    stopLocal();
    LOCAL.words = [];
    LOCAL.hybridTokens = null;
    LOCAL.hybridCues = null;
    LOCAL.hybridSig = '';
    LOCAL.hybridKey = '';
    HYBRID.cues = null;
    HYBRID.forKey = null;
    HYBRID.heard = {};
    HYBRID.missed = {};
    HYBRID.tries = {};
    LOCAL.videoKey = next;
    LOCAL.session += 1;
    state.rawCues = [];
    state.active = false;
    state.stage = 'idle';
    localChip('');
    try {
      const root = document.getElementById('wordpunch-root');
      if (root) root.remove();
    } catch (e) { /* ignore */ }
    chrome.runtime.sendMessage({ source: 'wp-content', type: 'wp:whisper-reset' }, function () { void chrome.runtime.lastError; });
    if (localWanted()) primeFromCache(next);
    if (wasLocal || localWanted()) {
      setTimeout(function () {
        if (state.video && localWanted()) startLocal(state.video);
      }, 600);
    }
  }

  function watchVideoIdentity() {
    if (LOCAL.watcher) clearInterval(LOCAL.watcher);
    LOCAL.watcher = setInterval(resetForNewVideo, 1000);
  }

  function stopLocal() {
    LOCAL.on = false;
    if (LOCAL.poll) { clearInterval(LOCAL.poll); LOCAL.poll = null; }
    if (LOCAL.segTimer) { clearTimeout(LOCAL.segTimer); LOCAL.segTimer = null; }
    if (LOCAL.rec) {
      try { LOCAL.rec.onstop = null; LOCAL.rec.stop(); } catch (e) { /* ignore */ }
      LOCAL.rec = null;
    }
    if (state.video && LOCAL.onPlay) {
      try {
        state.video.removeEventListener('play', LOCAL.onPlay);
        state.video.removeEventListener('pause', LOCAL.onPause);
        state.video.removeEventListener('ratechange', LOCAL.onRate);
        state.video.removeEventListener('seeked', LOCAL.onSeeked);
      } catch (e) { /* ignore */ }
    }
    try { if (LOCAL.proc) LOCAL.proc.disconnect(); } catch (e) { /* ignore */ }
    try { if (LOCAL.gain) LOCAL.gain.disconnect(); } catch (e) { /* ignore */ }
    try { if (LOCAL.ctx) LOCAL.ctx.close(); } catch (e) { /* ignore */ }
    if (LOCAL.stream) {
      try { LOCAL.stream.getTracks().forEach(function (t) { t.stop(); }); } catch (e) { /* ignore */ }
    }
    LOCAL.stream = LOCAL.ctx = LOCAL.proc = LOCAL.gain = null;
  }

  function localChip(text) {
    let chip = document.getElementById('wordpunch-chip');
    if (!chip) {
      const root = document.getElementById('wordpunch-root');
      if (!root) return;
      chip = document.createElement('div');
      chip.id = 'wordpunch-chip';
      root.appendChild(chip);
    }
    chip.hidden = !text;
    chip.textContent = text || '';
  }

  function breadcrumb() {
    try {
      const d = document.documentElement.dataset;
      d.wpStage = state.stage || '';
      d.wpActive = String(!!state.active);
            const shown = (state.rawCues || []).reduce(function (n, cue) { return n + (cue.words ? cue.words.length : 0); }, 0);
      d.wpWords = String(shown || (LOCAL.words || []).length);
      d.wpLocalWords = String((LOCAL.words || []).length);
      d.wpCues = String((state.rawCues || []).length);
      const cues = state.rawCues || [];
      d.wpCueStart = cues.length ? String(cues[cues.length - 1].start) : '';
      d.wpRate = String((state.video && state.video.playbackRate) || 1);
      d.wpSkipped = String(LOCAL.skipped || 0);
      // everything about censored-word recovery in one attribute, so the panel (or anyone reading the
      // page) can say exactly which link is failing instead of guessing
      d.wpRecovery = JSON.stringify({
        note: String(HYBRID.note || '').slice(0, 180),
        heard: Object.keys(HYBRID.heard || {}).length,
        ok: HYBRID.okCount || 0,
        lastErr: HYBRID.lastWinError || '',
        audio: LOCAL.on ? 'on' : 'off',
        bufferOnly: (function () { try { return captionsDriving(); } catch (e) { return 'err'; } })(),
        // the ported engine: how many words it has accepted, the last one, and whether it is listening
        engine: {
          words: NSFW.applied || 0,
          last: NSFW.lastWord || '',
          markers: (LOCAL.hybridCues || []).reduce(function (n, cue) {
            return n + (cue.words || []).filter(function (w) { return w.marker; }).length;
          }, 0),
          listening: !!(globalThis.WordPunchNsfwEngine && globalThis.WordPunchNsfwEngine.audioOn()),
          censored: !!(globalThis.WordPunchNsfwEngine && globalThis.WordPunchNsfwEngine.censored())
        },
        markers: state.cues ? state.cues.reduce(function (n, q) {
          return n + (q.words ? q.words.filter(function (w) { return w.marker; }).length : 0);
        }, 0) : 0
      });
      d.wpNsfw = String((LOCAL.hybridTokens || []).filter(function (t) { return t.nsfw; }).length);
      d.wpHybrid = HYBRID.note || '';
      try {
        const vids = Array.prototype.slice.call(document.querySelectorAll('video'));
        d.wpVT = String(state.video ? Math.round(state.video.currentTime * 10) / 10 : -1) + '/' +
          vids.map(function (v) { return Math.round(v.currentTime * 10) / 10 + (v.paused ? 'p' : '') + (v.duration ? 'd' : '0'); }).join(',');
      } catch (e) { /* ignore */ }
      try {
        const marks = (LOCAL.hybridCues || []).filter(function (q) {
          return (q.words || []).some(function (w) { return /^\s*\[_+\]\s*$/.test(w.text || '') || (w.text || '').indexOf('_') >= 0 && (w.text || '').indexOf('[') === 0; });
        });
        const t = (state.video ? state.video.currentTime : 0) * 1000;
        const ahead = marks.filter(function (q) { return q.start >= t; });
        d.wpMarkTotal = String(marks.length);
        d.wpMarkNext = String(ahead.length ? Math.round(ahead[0].start / 1000) : -1);
      } catch (e) { /* ignore */ }
      d.wpTrack = state.trackLabel || '';
    } catch (e) { /* ignore */ }
  }

  /* ------------------------------------------------ censored-word recovery (hybrid) */

  /**
   * How long to wait before trying a page again, by why it stopped.
   *
   * Only the states where there is genuinely nothing to do are final. "no-video" is not one of them:
   * on a normal page load this runs before YouTube has built its player, and treating that as final is
   * exactly why a page used to sit there with no captions until it was reloaded.
   */
  const RETRY_MS = {
    'off': 0, 'master-off': 0, 'page-type-off': 0,
    'no-video': 1200,
    'no-captions': 12000,
    'no-caption-tracks': 20000
  };

  function retryDelayFor(stage) {
    return Object.prototype.hasOwnProperty.call(RETRY_MS, stage) ? RETRY_MS[stage] : 3000;
  }

  const HYBRID = { cues: null, forKey: null, heard: {}, missed: {}, tries: {}, busy: false, busySince: 0, lastRun: 0, note: '', lastWinError: '', stats: {} };

  /**
   * The censored-word engine's answers.
   *
   * The engine (a port of Uncensored) decides WHICH word fills a [_] slot and posts each accepted word
   * with the second it was spoken. Store them by that second, then rewrite the marker sitting there so
   * the renderer colours it like any other swear.
   */
  const NSFW = { resolved: new Map(), applied: 0, lastWord: '', timer: 0 };

  /** Give each marker the word the engine heard at that moment. Idempotent, so it can be re-run. */
  function mergeResolutions(tokens) {
    if (!NSFW.resolved.size || !tokens || !tokens.length) return tokens;
    const times = Array.from(NSFW.resolved.keys()).sort(function (a, b) { return a - b; });
    const taken = new Set();
    for (const t of tokens) {
      if (!t.marker) continue;
      let best = -1;
      let bestGap = 3000;              // a marker never borrows a word from more than 3 s away
      for (let i = 0; i < times.length; i++) {
        if (taken.has(times[i])) continue;
        const gap = Math.abs(times[i] - t.start);
        if (gap < bestGap) { bestGap = gap; best = i; }
      }
      if (best < 0) continue;
      const when = times[best];
      const word = NSFW.resolved.get(when);
      taken.add(when);
      t.text = word;
      t.marker = false;
      t.nsfw = true;
      t.recovered = true;
      t.source = 'engine';
    }
    return tokens;
  }

  /**
   * The fallback for a censored word the engine could not load.
   *
   * Runs only on the markers the censored-word engine has NOT answered, and only while both switches in
   * the panel are on: *Restore censored words* and *Context fill when the model is silent*. The evidence
   * table decides whether the sentence is specific enough ("what the [_]" is, "purple monkey [_] dance"
   * is not), so nothing is invented from a weak context. Audio still outranks it — every repaint rebuilds
   * the tokens from the raw track and applies the engine's answers first.
   */
  function contextFill(tokens) {
    if (!state.style) return tokens;
    if (state.style.recoverSwears === false || state.style.recoverFromContext === false) return tokens;
    const E = globalThis.WordPunchEvidence;
    if (!E || !H || typeof H.fillUnansweredFromContext !== 'function') return tokens;
    try {
      return H.fillUnansweredFromContext(tokens, { enabled: true, evidence: E, stats: HYBRID.contextStats });
    } catch (e) {
      // a fill that fails leaves the marker on screen, exactly as if it had never been tried
      return tokens;
    }
  }

  // One message per accepted word, straight from the engine's caption patcher.
  window.addEventListener('message', function (event) {
    const message = event && event.data;
    if (!message || !message.uncensoredWhisperResolution) return;
    let detail;
    try {
      detail = JSON.parse(message.uncensoredWhisperResolution);
    } catch (e) {
      return;
    }
    if (!detail || !detail.word) return;
    const seconds = Number(detail.timeSeconds);
    if (!isFinite(seconds) || seconds <= 0) return;
    const key = Math.round(seconds * 1000);   // milliseconds, so it lines up with token.start
    if (NSFW.resolved.get(key) === detail.word) return;
    NSFW.resolved.set(key, detail.word);
    NSFW.lastWord = detail.word;
    NSFW.applied = NSFW.applied + 1;
    HYBRID.note = (HYBRID.note || '') + ' engine:' + detail.word;
    clearTimeout(NSFW.timer);
    NSFW.timer = setTimeout(function () {
      try { repaintWithResolutions(); } catch (e) { /* the next pass picks it up */ }
    }, 120);
  });

  /** Resolve with a fallback if the promise has not settled in time. A missing bridge reply must not latch. */
  function withTimeout(promise, ms, fallback) {
    return Promise.race([
      Promise.resolve(promise).catch(function () { return fallback; }),
      new Promise(function (resolve) { setTimeout(function () { resolve(fallback); }, ms); })
    ]);
  }

  /** How far the recorder has actually captured, in media time: only that audio can be re-listened to. */
  /**
   * How far through the video we are, in media time.
   *
   * Reads every <video> on the page rather than one remembered element: YouTube can leave an idle node
   * behind, and filtering on duration or paused state can exclude the one that is actually playing. The
   * furthest position wins, which is also what the viewer hears.
   */
  function livePlayMs() {
    let best = 0;
    const vids = document.querySelectorAll('video');
    for (let i = 0; i < vids.length; i++) {
      const t = vids[i].currentTime;
      if (t > best) best = t;
    }
    return Math.round(best * 1000);
  }

  /**
   * The element actually playing.
   *
   * YouTube swaps its <video> node on navigation and sometimes leaves an idle/preload one behind, so a
   * reference captured once can sit frozen at a few seconds while the page plays on. Everything that
   * asks "where are we?" has to look at the live element, not a remembered one.
   */
  function syncVideo() {
    const cands = Array.prototype.slice.call(document.querySelectorAll('video'))
      .filter(function (v) { return v && v.duration > 0 && !v.ended; });
    if (!cands.length) return state.video;
    const playing = cands.filter(function (v) { return !v.paused; });
    const pool = playing.length ? playing : cands;
    const pick = pool.reduce(function (a, b) { return (b.currentTime > a.currentTime ? b : a); }, pool[0]);
    if (pick && pick !== state.video) state.video = pick;
    return state.video;
  }

  function heardMsNewest() {
    const v = syncVideo();
    return Math.max(0, Math.round((v ? v.currentTime : 0) * 1000) - 200);
  }

  /** The YouTube caption track, fetched once per video: its text is the readable base transcript. */
  async function hybridCues() {
    if (HYBRID.cues && HYBRID.forKey === LOCAL.videoKey) return HYBRID.cues;
    // the page bridge answers with the player payload, whose caption list is on .tracks
    const info = await withTimeout(requestTracks(), 1500, null);
    let tracks = (info && Array.isArray(info.tracks)) ? info.tracks : (Array.isArray(info) ? info : null);
    HYBRID.note = 'bridge:' + (tracks ? tracks.length : 'null');
    if (!tracks || !tracks.length) {
      tracks = await withTimeout(tracksFromPageHtml(), 2500, null);
      HYBRID.note += ' html:' + (tracks ? tracks.length : 'null');
    }
    const track = pickTrack(tracks, 'asr') || pickTrack(tracks, 'first');
    if (!track) { HYBRID.note += ' no-track'; return null; }
    let cues = null;
    cues = await withTimeout(fetchTrackCues(track), 3000, null);
    if (!cues || !cues.length) HYBRID.note += ' fetch-nil';
    if (!cues || !cues.length) {
      // YouTube refuses the direct timedtext request without a proof-of-origin token the player gets
      // itself, so use the response the player fetched (the bridge captures it).
      let body = await withTimeout(requestTimedtext(), 2500, null);
      if (!body) {
        await withTimeout(nudgeNativeCaptions(), 2500, false);
        body = await withTimeout(requestTimedtext(), 2500, null);
      }
      if (body) {
        if (body.trim()[0] === '{') {
          HYBRID.json3Body = body;
          HYBRID.json3Video = videoKey();
        }
        cues = body.trim()[0] === '{' ? C.buildFromJson3(JSON.parse(body)) : C.parseSrv3(body);
        HYBRID.note += ' captured:' + (cues ? cues.length : 0);
      }
    }
    if (!cues || !cues.length) { HYBRID.note += ' cues:0'; setNativeCaptionsOff(); return null; }
    HYBRID.cues = cues;
    HYBRID.forKey = LOCAL.videoKey;
    HYBRID.heard = {};
    HYBRID.missed = {};
    HYBRID.tries = {};
    return cues;
  }

  /**
   * Listen again where YouTube censored a word, then show the YouTube text timed by the local model.
   * Cheap when no markers are present: one track fetch and an alignment, no audio round trips.
   */
  async function hybridPass() {
    if (H == null) { HYBRID.note = 'no-module'; return; }
    // a pass that never finished (a bridge reply that never came back) must not block every later
    // pass: age it out instead of trusting the flag forever
    if (HYBRID.busy) {
      if (Date.now() - HYBRID.busySince < 8000) return;
      HYBRID.busy = false;
      HYBRID.note = (HYBRID.note || '') + ' stale-pass';
    }
    if (!state.style) return;
    if (!state.video && !livePlayMs()) return;
    if (HYBRID.lastRun && Date.now() - HYBRID.lastRun < 1500) return;
    HYBRID.lastRun = Date.now();
    HYBRID.busy = true;
    HYBRID.busySince = Date.now();
    try {
      const cues = await hybridCues();
      if (!cues) {
        // No captions: hand the display back to the model transcript. The hybrid cues must go too,
        // otherwise captionsDriving() keeps the engine in buffer-only mode and nothing is transcribed.
        state.captionLines = false;
        LOCAL.hybridCues = null;
        LOCAL.hybridKey = '';
        LOCAL.hybridSig = '';
        HYBRID.note = 'no-cues (' + HYBRID.note + ')';
        rebuildFromLocalWords();
        return;
      }
      // The caption timing goes on screen first; the censored-word engine's answers are applied on top
      // as they arrive (audio-capture.js posts them, and they are cached in NSFW.resolved).
      HYBRID.note = 'cues:' + cues.length;
      feedEngine();
      const toks = contextFill(mergeResolutions(H.tokensFromCues(cues)));
      LOCAL.hybridCues = H.toCuesByLine(toks);
      LOCAL.hybridKey = LOCAL.videoKey;
      renderHybrid();
    } catch (e) {
      HYBRID.note = 'err:' + String((e && e.message) || e).slice(0, 60);
    } finally {
      HYBRID.busy = false;
    }
  }

  /** Re-apply the engine's answers to the cues already on screen, without re-fetching the track. */
  function repaintWithResolutions() {
    if (!HYBRID.cues || HYBRID.forKey !== LOCAL.videoKey) return;
    if (!state.style) return;
    const toks = contextFill(mergeResolutions(H.tokensFromCues(HYBRID.cues)));
    LOCAL.hybridCues = H.toCuesByLine(toks);
    LOCAL.hybridKey = LOCAL.videoKey;
    renderHybrid();
  }

  /** Show the YouTube-timed transcript, which is the caption timing plus any recovered words. */
  function renderHybrid() {
    if (!LOCAL.hybridCues || !LOCAL.hybridCues.length || LOCAL.hybridKey !== LOCAL.videoKey) return false;
    // Do not rebuild when nothing changed. Rebuilding clears and re-renders the cue, which restarts the
    // current word's animation - during silence that looked like the previous word animating twice.
    let words = 0;
    let swears = 0;
    for (const cue of LOCAL.hybridCues) {
      words += cue.words ? cue.words.length : 0;
      if (cue.words) for (const w of cue.words) if (w.nsfw) swears++;
    }
    const sig = LOCAL.hybridCues.length + ':' + words + ':' + swears + ':' +
      LOCAL.hybridCues[0].start + ':' + LOCAL.hybridCues[LOCAL.hybridCues.length - 1].end;
    if (sig === LOCAL.hybridSig) return true;
    LOCAL.hybridSig = sig;
    state.rawCues = LOCAL.hybridCues;
    state.captionLines = true;      // these line breaks are YouTube's, keep them
    applyTextOptions();
    // WordPunch is drawing the captions, so the player's own track is turned off rather than left
    // running invisibly underneath
    setNativeCaptionsOff();
    state.trackLabel = 'youtube captions';
    state.quality = 'exact';
    state.stage = 'ready';
    state.active = true;
    if (!state.raf) tick();
    breadcrumb();
    return true;
  }

  function rebuildFromLocalWords() {
    breadcrumb();
    // once the caption track is in play it owns the timing, so the model transcript must not replace it
    if (renderHybrid()) return;
    // WordPunch is showing its own transcript here too, so the native track is not needed
    setNativeCaptionsOff();
    if (!LOCAL.words.length) return;
    const source = LOCAL.words;
    state.captionLines = false;
    const cues = C.groupCues(source.slice().sort(function (a, b) { return a.start - b.start; }));
    if (!cues.length) return;
    state.rawCues = cues;
    applyTextOptions();
    state.trackLabel = 'local captions';
    state.quality = 'exact';
    state.stage = 'ready';
    state.active = true;
    if (!state.raf) tick();
    localChip('');
    breadcrumb();   // after the cues exist, so the debug breadcrumb reports the new counts
  }

  /**
   * Put the cached transcript on screen straight away. This deliberately does not need the audio tap:
   * a returning viewer (or a jump into the middle of a long video) should see the right words before
   * any capture starts, and on a cold page load captureStream often has no audio track yet.
   */
  function primeFromCache(key) {
    return loadCache(key).then(function (cached) {
      if (!cached.length) return 0;
      if (videoKey() !== key) return 0;          // navigated away while the read was in flight
      const added = C.mergeWords(LOCAL.words, cached);
      if (!added && state.rawCues && state.rawCues.length) return 0;
      rebuildFromLocalWords();
      localChip('Local captions \u00b7 ' + LOCAL.words.length + ' words cached');
      setTimeout(function () { localChip(''); }, 2500);
      return added;
    });
  }

  async function startLocal(video) {
    if (LOCAL.on) return;
    if (!LOCAL.words.length) {
      LOCAL.videoKey = LOCAL.videoKey || videoKey();
      primeFromCache(LOCAL.videoKey);
    }
    const stream = typeof video.captureStream === 'function' ? video.captureStream()
      : (typeof video.mozCaptureStream === 'function' ? video.mozCaptureStream() : null);
    if (!stream || !stream.getAudioTracks().length) {
      state.stage = 'local-no-audio';
      return;
    }
    LOCAL.on = true;
    LOCAL.stream = stream;
    LOCAL.videoKey = videoKey();
    LOCAL.session += 1;
    state.localForVideo = true;

    // Record the element's own audio track in short, self-contained segments. A single recorder with
    // timeslice gives fragments that only the first of which carries the container header, and
    // decodeAudioData rejects those ("Unable to decode audio data"); one recorder per segment is
    // always decodable.
    LOCAL.segmentMs = 2000;
    const mime = MediaRecorder.isTypeSupported('audio/webm;codecs=opus') ? 'audio/webm;codecs=opus' : 'audio/webm';

    /**
   * Is the caption track driving what is on screen?
   *
   * When it is, the engine only has to keep the audio (so a censored word can be listened to again) and
   * does not need to transcribe - which is the whole GPU saving of the hybrid mode.
   */

  function captionsDriving() {
    return !!(LOCAL.hybridCues && LOCAL.hybridKey === LOCAL.videoKey && state.captionLines && state.cues &&
      state.cues.length);
  }

  function sendBlob(blob, anchor) {
      blob.arrayBuffer().then(function (buf) {
        const bytes = new Uint8Array(buf);
        let bin = '';
        const CHUNK = 0x8000;
        for (let i = 0; i < bytes.length; i += CHUNK) {
          bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CHUNK));
        }
        let bufferOnly = true;                    // keep the audio even if the mode cannot be worked out
        try { bufferOnly = captionsDriving(); } catch (e) { bufferOnly = true; }
        chrome.runtime.sendMessage({
          source: 'wp-content',
          type: 'wp:whisper-blob',
          b64: btoa(bin),
          // The media clock is the truth: the words this segment contains span exactly
          // startMediaMs -> endMediaMs of the video, whatever the playback rate did in between.
          startMediaMs: anchor.startMediaMs,
          endMediaMs: anchor.endMediaMs,
          bufferOnly: bufferOnly,
          rate: anchor.rate,
          wallMs: anchor.wallMs
        }, function () { void chrome.runtime.lastError; });
      }).catch(function () { /* ignore */ });
    }

    function recordSegment() {
      if (!LOCAL.on || !LOCAL.stream) return;
      const video = state.video;
      if (!video || video.paused) { LOCAL.wantSeg = true; return; }
      LOCAL.wantSeg = false;
      const rec = new MediaRecorder(new MediaStream(LOCAL.stream.getAudioTracks()), { mimeType: mime, audioBitsPerSecond: 32000 });
      const anchor = {
        startMediaMs: Math.round((video.currentTime || 0) * 1000),
        startWallMs: performance.now(),
        rate: video.playbackRate || 1,
        endMediaMs: null,
        wallMs: 0
      };
      LOCAL.rec = rec;
      LOCAL.anchor = anchor;
      rec.ondataavailable = function (e) {
        if (!e.data || !e.data.size) return;
        // close the segment on the media clock too, so a rate change mid-segment is still correct
        anchor.endMediaMs = Math.round((video.currentTime || 0) * 1000);
        anchor.wallMs = Math.round(performance.now() - anchor.startWallMs);
        if (anchor.endMediaMs <= anchor.startMediaMs) return;   // seeked backwards: drop it
        // already transcribed this stretch? then the cached words are the answer and the engine is
        // left alone - this is what stops a re-watched part being retranscribed and re-worded
        if (C.cacheCovers(LOCAL.words, anchor.startMediaMs, anchor.endMediaMs)) {
          LOCAL.skipped = (LOCAL.skipped || 0) + 1;
          breadcrumb();
          return;
        }
        sendBlob(e.data, anchor);
      };
      rec.onstop = function () { if (LOCAL.on) recordSegment(); };
      try { rec.start(); } catch (e) { return; }
      // Short segments keep the newest words close to the playhead: latency is roughly one segment
      // plus inference, and inference runs 3-5x faster than the audio it is given.
      LOCAL.segTimer = setTimeout(function () {
        try { if (rec.state === 'recording') rec.stop(); } catch (e) { /* ignore */ }
      }, LOCAL.segmentMs);
    }
    LOCAL.recordSegment = recordSegment;
    recordSegment();

    // follow the player: no point transcribing a paused video
    LOCAL.onPlay = function () { if (LOCAL.wantSeg && LOCAL.on) recordSegment(); };
    LOCAL.onPause = function () { LOCAL.wantSeg = true; };

    // A seek or a rate change invalidates anything already in flight: restart the segment cleanly and
    // tell the engine to drop its decoder state, so no word lands on a timestamp that no longer exists.
    LOCAL.reanchor = function (why) {
      if (!LOCAL.on) return;
      // keep the transcript: it is this video's cache, and throwing it away on every seek both loses
      // the words already earned and makes the engine re-transcribe stretches it already knows
      if (LOCAL.rec) {
        try { LOCAL.rec.onstop = null; LOCAL.rec.stop(); } catch (e) { /* ignore */ }
        LOCAL.rec = null;
      }
      if (LOCAL.segTimer) { clearTimeout(LOCAL.segTimer); LOCAL.segTimer = null; }
      chrome.runtime.sendMessage({ source: 'wp-content', type: 'wp:whisper-reset' }, function () { void chrome.runtime.lastError; });
      if (why !== 'ratechange') rebuildFromLocalWords();
      recordSegment();
    };
    LOCAL.onRate = function () { LOCAL.reanchor('ratechange'); };
    LOCAL.onSeeked = function () { LOCAL.reanchor('seeked'); };
    video.addEventListener('play', LOCAL.onPlay);
    video.addEventListener('pause', LOCAL.onPause);
    video.addEventListener('ratechange', LOCAL.onRate);
    video.addEventListener('seeked', LOCAL.onSeeked);

    // Pull the transcript instead of waiting for a push: extensions only receive pushed messages in
    // the tab they were resolved for, which is fragile across background restarts. Polling is simple
    // and always lands in the tab that is actually playing.
    if (LOCAL.poll) clearInterval(LOCAL.poll);
    LOCAL.poll = setInterval(function () {
      if (!LOCAL.on) return;
      chrome.runtime.sendMessage({ source: 'wp-content', type: 'wp:whisper-drain', session: LOCAL.session }, function (res) {
        void chrome.runtime.lastError;
        // a response from a previous video (or a previous session of this one) is never rendered
        if (!res || res.session !== LOCAL.session) return;
        if (!res.words || !res.words.length) return;
        if (C.mergeWords(LOCAL.words, res.words)) {
          rebuildFromLocalWords();
          saveCache();
          // then fold in the YouTube text and listen back for any censored words
          hybridPass();
        }
      });
    }, 300);

    state.stage = 'local-loading';
    chrome.runtime.sendMessage({ source: 'wp-content', type: 'wp:whisper-load' }, function (res) {
      void chrome.runtime.lastError;
      if (res && res.ok) state.stage = 'local-listening';
    });
  }

  function rememberNoCaptions(videoId, none) {
    if (!videoId) return;
    if (none) state.noCaptions[videoId] = Date.now();
    else delete state.noCaptions[videoId];
    const now = Date.now();
    for (const id of Object.keys(state.noCaptions)) {
      if (now - state.noCaptions[id] > NO_CAPS_TTL_MS) delete state.noCaptions[id];
    }
    const obj = {};
    obj[NO_CAPS_KEY] = state.noCaptions;
    chrome.storage.local.set(obj);
  }

  function knownNoCaptions(videoId) {
    if (!videoId) return false;
    const at = state.noCaptions[videoId];
    if (!at) return false;
    if (Date.now() - at > NO_CAPS_TTL_MS) { delete state.noCaptions[videoId]; return false; }
    return true;
  }

  function findVideo() {
    const v = document.querySelector('video.html5-main-video') ||
      document.querySelector('#movie_player video') ||
      document.querySelector('#shorts-player video') ||
      document.querySelector('video');
    return v || null;
  }

  /** Rebuild the drawn cues from the raw ones using the current text settings. */
  /**
   * Width measuring, for cutting a line rather than squashing it.
   *
   * The probe is a real .wp-line with the live inline style, laid out off-screen with no wrapping, so
   * what it measures is exactly what the overlay will paint - font, weight, letter-spacing, uppercase.
   */
  /**
   * What decides how wide a line paints.
   *
   * Changing the face, size, weight, tracking or case changes every row's width, so the rows have to be
   * cut again - otherwise the old cuts are kept and the overflow wraps underneath the line again.
   */
  /** How many rows a painted line actually occupies. */
  function rowsIn(line) {
    let lh = parseFloat(getComputedStyle(line).lineHeight);
    if (!lh || isNaN(lh)) {
      const fs = parseFloat(getComputedStyle(line).fontSize) || 16;
      lh = fs * 1.2;
    }
    return Math.max(1, Math.round(line.getBoundingClientRect().height / lh));
  }

  /**
   * Cut a cue at paint time, where the real layout is known.
   *
   * Everything before this is measured off-screen and can be optimistic - a webfont that has not loaded
   * yet, a wide glyph. Here the actual line tells us how many rows it needs, so the cue is trimmed to the
   * words that fit and the remainder becomes the next cue, starting at its own word's time.
   */
  function forceSplitCue(idx, line) {
    const cue = state.cues && state.cues[idx];
    if (!cue || !cue.words || cue.words.length < 2 || !line) return;
    const keep = [];
    let off = [];
    const words = cue.words.slice();
    // Measure on a hidden copy of the line: writing into the live one left the typing caret painted at
    // the old position, so a second bar appeared further up the screen.
    const probe = line.cloneNode(false);
    probe.style.position = 'absolute';
    probe.style.visibility = 'hidden';
    probe.style.left = '-99999px';
    probe.style.top = '0';
    probe.style.pointerEvents = 'none';
    line.parentNode.appendChild(probe);
    try {
    // from the longest prefix down, take the first that paints as one row
    for (let n = words.length - 1; n >= 1; n--) {
      probe.textContent = '';
      for (let i = 0; i < n; i++) {
        probe.appendChild(document.createTextNode((i ? ' ' : '') + C.wordText(words[i])));
      }
      if (rowsIn(probe) === 1) {
        for (let i = 0; i < n; i++) keep.push(words[i]);
        for (let i = n; i < words.length; i++) off.push(words[i]);
        break;
      }
    }
    } finally { probe.remove(); }
    if (!keep.length || !off.length) return;
    const first = Object.assign({}, cue);
    first.words = keep;
    first.text = keep.map(C.wordText).join(' ');
    first.end = keep[keep.length - 1].end;
    const rest = Object.assign({}, cue);
    rest.words = off;
    rest.text = off.map(C.wordText).join(' ');
    rest.start = off[0].start;
    rest.end = cue.end;
    state.cues.splice(idx, 1, first, rest);
    state.timeline = new C.Timeline(state.cues);
    state.wordLevel = C.Timeline.wordLevel(state.cues);
    state.cueIndex = -1;
    state.wordIndex = -2;
    clearCue();
    renderCue(idx);
  }

  function widthSig() {
    const st = state.style;
    return [st.fontFamily, st.fontSize, st.fontWeight, st.letterSpacing || 0, st.uppercase ? 1 : 0,
      st.padding || 0].join('|');
  }

  function rowProbe() {
    if (!state.root) return null;
    let p = state._probe;
    const css = cssFor(state.style) +
      ';position:absolute;left:-99999px;top:0;visibility:hidden;white-space:nowrap;max-width:none;width:auto';
    if (!p || !document.contains(p)) {
      p = document.createElement('div');
      p.className = 'wp-line';
      p.setAttribute('aria-hidden', 'true');
      state.root.appendChild(p);
      state._probe = p;
    }
    p.style.cssText = css;
    return p;
  }

  function measureTextWidth(text) {
    const p = rowProbe();
    if (!p) return 0;
    p.textContent = text;
    return p.getBoundingClientRect().width;
  }

  /** The width a line may occupy before it has to be cut. */
  function rowLimit() {
    if (!state.root) return 0;
    const st = state.style;
    const boxed = st.backgroundColor && st.backgroundColor !== 'transparent';
    const pad = boxed ? (st.padding || 6) * 3.2 : 2;
    return Math.max(60, (state.root.clientWidth - pad) * (state._limitBias || 1));
  }

  /**
   * Cut cues that are too wide into a second line that follows on afterwards.
   *
   * A long cue used to be shrunk to fit, which looked nothing like the size you asked for. Now the
   * words that do not fit become the next line, carrying their own caption times, so the extra words
   * appear straight after - never stacked underneath the line you are reading.
   */
  function measureCached(text) {
    const st = state.style;
    const sig = (st.fontFamily || '') + '|' + st.fontSize + '|' + st.fontWeight + '|' + (st.letterSpacing || 0) +
      '|' + (st.uppercase ? 1 : 0) + '|' + (state.root ? state.root.clientWidth : 0);
    if (!state._measure || state._measure.sig !== sig) state._measure = { sig: sig, map: new Map() };
    const hit = state._measure.map.get(text);
    if (hit != null) return hit;
    const width = measureTextWidth(text);
    state._measure.map.set(text, width);
    return width;
  }

  /** Cut over-long cues into a following line rather than shrinking the type to fit. */
  function splitCuesToRows(cues) {
    const limit = rowLimit();
    if (!limit || !cues || !cues.length) return cues;
    return C.splitCuesToWidth(cues, measureCached, limit);
  }

  function applyTextOptions() {
    let cues = C.applyTextOptions(state.rawCues || [], !!state.style.showSoundTags);
    // YouTube already breaks its captions into lines. Splitting those again at capitals leaves the
    // first word stranded on its own line and pushes the rest onto the next one.
    if (state.style.breakOnCapital && !state.captionLines) cues = C.splitCuesAtCapitals(cues);
    // drop stutters and verbal tics before anything is measured or timed
    cues = C.cleanCues(cues, { dropStutter: state.style.dropStutter, dropFillers: state.style.dropFillers });
    // cut over-long cues into a following line instead of shrinking the type
    if (state.root) cues = splitCuesToRows(cues);
    state._widthSig = widthSig();
    state._limitBias = state._limitBias || 1;
    state.cues = cues;
    state.timeline = cues.length ? new C.Timeline(cues) : null;
    state.wordLevel = C.Timeline.wordLevel(cues);
    state.cueIndex = -1;
    state.wordIndex = -2;
    clearCue();
    if (state.timeline && state.video) {
      const idx = state.timeline.indexAt(state.video.currentTime * 1000);
      if (idx !== -1) {
        state.cueIndex = idx;
        renderCue(idx);
      }
    }
  }

  async function activate() {
    console.log('[WordPunch] activate: kind=' + pageKind() + ' shouldRun=' + shouldRun() + ' href=' + location.pathname);
    if (!shouldRun()) { deactivate('off'); return; }
    const video = findVideo();
    console.log('[WordPunch] activate: video=' + (video ? video.tagName + ' dur=' + video.duration : 'none') + ' localWanted=' + localWanted());
    if (!video) { state.stage = 'no-video'; return; }
    state.video = video;
    const vid = state.kind === 'shorts' ? (location.pathname.split('/')[2] || '') : videoIdFromUrl();
    if (state.active && state.timeline && state.videoId === vid && state.timeline.length) {
      if (!state.raf) tick();
      return;
    }
    state.videoId = vid;
    if (!state.forceLoad && knownNoCaptions(vid)) {
      // this video had no captions last time: leave it alone, but say why instead of showing nothing
      state.stage = 'no-captions';
      state.active = false;
      hideNative(false);
      return;
    }
    if (localWanted()) {
      stopLocal();
      // show whatever is already cached for this video before the tap has produced anything
      LOCAL.videoKey = LOCAL.videoKey || videoKey();
      if (!LOCAL.words.length) primeFromCache(LOCAL.videoKey);
      startLocal(video);
      state.videoId = vid;
      state.active = true;
      state.stage = 'local-loading';
      return;
    }
    state.loadToken++;
    const token = state.loadToken;
    state.stage = 'loading';
    state.timeline = null;
    state.cues = [];
    clearCue();
    hideNative(false);

    const result = await loadCues(token);
    if (token !== state.loadToken) return;
    if (!result.cues.length) {
      state.stage = result.stage || 'no-captions';
      state.active = false;
      hideNative(false);
      // Only remember a verdict that means "this video has no caption tracks". A silent bridge or a
      // failed fetch is a transient problem and must not bury the video for a month.
      const definitive = result.stage === 'no-caption-tracks' || result.stage === 'no-captions';
      if (definitive) rememberNoCaptions(vid, true);
      return;
    }
    rememberNoCaptions(vid, false);
    state.rawCues = result.cues;
    state.forceLoad = false;
    applyTextOptions();
    state.trackLabel = result.track || '';
    state.quality = result.quality || 'estimated';
    state.stage = 'ready';
    state.active = true;
    state.cuesLoadedAt = Date.now();
    hideNative(true);
    if (!state.raf) tick();
    console.log(LOG + ' loaded ' + result.cues.length + ' cues (' + result.stage + ', ' + state.trackLabel + ', word-level=' + state.wordLevel + ')');
  }

  function deactivate(reason) {
    // hand the caption box back when WordPunch stops drawing, or the viewer is left with no captions
    setNativeHidden(false);
    if (LOCAL.on) {
      chrome.runtime.sendMessage({ source: 'wp-content', type: 'wp:whisper-flush' }, function () {
        void chrome.runtime.lastError;
      });
      stopLocal();
    }
    state.loadToken++;
    state.active = false;
    state.timeline = null;
    state.cues = [];
    state.stage = reason || 'off';
    clearCue();
    hideNative(false);
  }

  async function sync(reason) {
    const kind = pageKind();
    state.kind = kind;
    if (!shouldRun()) { deactivate(state.style.enabled ? 'page-type-off' : 'master-off'); return; }
    if (!state.video || !document.contains(state.video)) state.video = findVideo();
    await activate();
    void reason;
  }

  /* ---------------------------------------------------------------- style + net */

  function readStyle(cb) {
    chrome.storage.local.get([STYLE_KEY, NO_CAPS_KEY], function (data) {
      state.style = D.withDefaults(data && data[STYLE_KEY]);
      state.noCaptions = (data && data[NO_CAPS_KEY]) || {};
      syncEngineSwitch();   // the switch is a stored setting, so it applies before the first cue
      cb && cb();
    });
  }

  async function ensureFont() {
    const family = state.style.fontFamily || 'Montserrat';
    try {
      const res = await F.ensure(family, state.style.fontWeight || 700);
      state.fontReady = res.via === 'fontface' || res.via === 'link';
      if (state.fontReady && state.active) {
        state.cueIndex = -1;
        state.wordIndex = -2;
      }
      console.log(LOG + ' font ' + family + ' via ' + res.via);
    } catch (e) {
      state.fontReady = false;
      console.warn(LOG + ' font failed', e);
    }
    if (state.root) applyRootStyle();
  }

  function pushStyleToServer(style) {
    try {
      chrome.runtime.sendMessage({ type: 'wp:sync-style', style: style }, function () {
        void chrome.runtime.lastError;
      });
    } catch (e) { /* service worker asleep is fine */ }
  }

  /** Everything the popup needs to draw a true miniature of what is on screen right now. */
  function buildSnapshot() {
    const s = state;
    const out = {
      ok: true,
      active: !!s.active,
      stage: s.stage,
      track: s.trackLabel || '',
      wordIndex: s.wordIndex,
      videoWidth: s.video ? Math.round(s.video.clientWidth) : 0,
      videoHeight: s.video ? Math.round(s.video.clientHeight) : 0,
      naturalWidth: s.video ? (s.video.videoWidth || 0) : 0,
      naturalHeight: s.video ? (s.video.videoHeight || 0) : 0,
      time: s.video ? Math.round(s.video.currentTime * 1000) : 0,
      style: s.style,
      rows: []
    };
    if (!s.timeline || s.cueIndex < 0) return out;
    const lines = Math.max(1, Math.min(4, Number(s.style.linesShown) || 1));
    const rows = C.windowRows(s.timeline.cues, s.cueIndex, lines, !!s.style.hideUpcoming);
    out.rows = rows.map(function (r) {
      return {
        active: r.active,
        words: r.cue.words.map(function (w) { return w.text; })
      };
    });
    return out;
  }

  function toggleMaster() {
    const next = !state.style.enabled;
    state.style.enabled = next;
    const payload = Object.assign({}, state.style, { _updatedAt: Date.now() });
    const obj = {};
    obj[STYLE_KEY] = payload;
    chrome.storage.local.set(obj, function () { pushStyleToServer(payload); });
  }

  /** Any look/text change rebuilds the live cue so the change shows immediately. */
  function rebuildNow() {
    if (!state.active || !state.timeline || !state.video) return;
    state.cueIndex = -1;
    state.wordIndex = -2;
    const idx = state.timeline.indexAt(state.video.currentTime * 1000);
    if (idx !== -1) {
      state.cueIndex = idx;
      renderCue(idx);
    } else {
      clearCue();
    }
  }

  /** Apply a style object to the running page, right now. */
  /** Re-cut the rows once the face has actually loaded: an unloaded font measures short. */
  function whenFontReady() {
    const st = state.style;
    if (!st || !document.fonts || !document.fonts.load) return;
    const spec = (Number(st.fontWeight) || 400) + ' ' + (Number(st.fontSize) || 32) + 'px "' +
      (st.fontFamily || 'Montserrat') + '"';
    let p = null;
    try { p = document.fonts.load(spec); } catch (e) { return; }
    if (!p || !p.then) return;
    p.then(function () {
      if (!state.rawCues.length) return;
      state._limitBias = 1;
      state._measure = null;
      applyTextOptions();
    }).catch(function () { /* the face is missing; the fallback metrics already applied */ });
  }

  /** The engine's own persisted switch, mirrored from WordPunch's. */
  const ENGINE_SWITCH = { key: 'nsfwEnabled', last: null };

  /**
   * The censored-word engine follows WordPunch's own switch.
   *
   * The engine is the ported Uncensored pipeline; "on" is its rules-first mode (measured deterministic
   * fills, then Whisper for anything it cannot prove), "off" stops it entirely.
   *
   * The answer is also written to the engine's own persisted key, because the engine reads that key on
   * load and watches it afterwards: a switch that only lived in WordPunch's style came back on after a
   * page reload.
   */
  function syncEngineSwitch() {
    const engine = globalThis.WordPunchNsfwEngine;
    if (!engine || !state.style) return;
    const on = state.style.recoverSwears !== false;
    try {
      engine.setEnabled(on);
    } catch (e) { /* the engine retries on its own settings event */ }
    if (ENGINE_SWITCH.last === on) return;
    ENGINE_SWITCH.last = on;
    try {
      const obj = {};
      obj[ENGINE_SWITCH.key] = on;
      chrome.storage.local.set(obj);
    } catch (e) { /* storage is optional here; the engine still has the live answer */ }
  }

  /**
   * Hand the engine the caption track WordPunch already fetched.
   *
   * The engine listens for YouTube's own timedtext request, but that only fires when the player asks
   * for json3 itself (it may reuse a cached track, or ask for srv3). Since WordPunch has the same json3
   * body in hand, it dispatches the event the engine already expects - one source of truth, no second
   * fetch, and no dependence on the player's fetch timing.
   */
  function feedEngine() {
    const body = HYBRID.json3Body;
    if (!body || HYBRID.fedBody === body) return;
    HYBRID.fedBody = body;
    try {
      window.dispatchEvent(new CustomEvent('uncensored-timedtext', {
        detail: JSON.stringify({
          body: body,
          trackId: 'wordpunch',
          // read the id from the page, not from LOCAL: this can run before the load path has recorded it
          videoId: videoKey(),
          captionRevision: 1
        })
      }));
    } catch (e) { /* the engine keeps its own retry */ }
  }

  function applyStyleNow(next) {
    const prev = state.style;
    state.style = next || state.style;
    // Each step is guarded on its own. The panel sends a whole style object, so one step throwing used to
    // stop every step after it: the overlay kept painting the previous look no matter what was moved
    // next, which reads as "the controls stopped working". A failing step is skipped, the rest still run.
    try { syncEngineSwitch(); } catch (e) { /* the engine retries on its own settings event */ }
    try {
      if (prev.fontFamily !== state.style.fontFamily || prev.fontWeight !== state.style.fontWeight) ensureFont();
      if (prev.fontFamily !== state.style.fontFamily || prev.fontSize !== state.style.fontSize ||
          prev.fontWeight !== state.style.fontWeight || prev.letterSpacing !== state.style.letterSpacing ||
          prev.uppercase !== state.style.uppercase || prev.padding !== state.style.padding) {
        whenFontReady();
        state._limitBias = 1;                       // a new width deserves a fresh measurement
      }
      if ((prev.showSoundTags !== state.style.showSoundTags ||
           prev.breakOnCapital !== state.style.breakOnCapital ||
           prev.dropStutter !== state.style.dropStutter ||
           prev.dropFillers !== state.style.dropFillers ||
           widthSig() !== state._widthSig) && state.rawCues.length) applyTextOptions();
      if (state.root) applyRootStyle();
    } catch (e) {
      state._repairing = false;
      state._forcesplit = false;
      state._limitBias = 1;
    }

    // The master switch (and the per-page switches) live here: off must tear the overlay down,
    // on must build it again. Without this the toggle only repainted the cue it was already showing.
    if (!shouldRun()) {
      deactivate(state.style.enabled ? 'page-type-off' : 'master-off');
      return;
    }
    if (!state.active) {
      sync('style-on');
      return;
    }
    try { rebuildNow(); } catch (e) {
      state._repairing = false;
      state._forcesplit = false;
    }
  }

  function onStorageChanged(changes, area) {
    if (area !== 'local' || !changes[STYLE_KEY]) return;
    const incoming = D.withDefaults(changes[STYLE_KEY].newValue);
    const cur = state.style._updatedAt || 0;
    const next = incoming._updatedAt || 0;
    if (next && cur && next <= cur) return;   // stale echo; we already show something newer
    applyStyleNow(incoming);
  }

  /* The editor page (127.0.0.1:8799) cannot message the extension, so the page itself watches the
   * server for newer styles. 800ms while visible: fast enough to feel instant, cheap enough to leave
   * running on every video tab. */
  const SERVER = 'http://127.0.0.1:8799';
  let stylePoll = 0;

  async function pollServerStyle() {
    // Never gate this on document.hidden: the editor is usually edited while the video tab is behind
    // the popup or another window, and the whole point is that the change still lands.
    if (!pageKind()) return;
    try {
      const res = await fetch(SERVER + '/style?t=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (!data || !data.style || !data.updatedAt) return;
      const cur = state.style._updatedAt || 0;
      if (data.updatedAt <= cur) return;
      const merged = D.withDefaults(Object.assign({}, data.style, { _updatedAt: data.updatedAt }));
      applyStyleNow(merged);
      const obj = {};
      obj[STYLE_KEY] = merged;
      chrome.storage.local.set(obj);   // keep the popup in step; the echo is ignored above
    } catch (e) { /* server offline is normal */ }
  }

  function startStylePolling() {
    if (stylePoll) return;
    stylePoll = setInterval(pollServerStyle, 400);
  }

  /* ------------------------------------------------------------------- messaging */

  chrome.runtime.onMessage.addListener(function (msg, sender, respond) {
    if (!msg) return;
    if (msg.type && msg.type.indexOf('wp:whisper') === 0) {
      try {
        document.documentElement.dataset.wpMsg = msg.type + ':' + ((msg.words || []).length);
        breadcrumb();
      } catch (e) { /* ignore */ }
    }
    if (msg.type === 'wp:status') {
      respond({
        kind: pageKind(),
        stage: state.stage,
        cues: state.cues.length,
        wordLevel: state.wordLevel,
        active: state.active,
        track: state.trackLabel,
        quality: state.quality,
        tracks: state.availableTracks || [],
        langPref: state.style.langPref,
        fontReady: state.fontReady,
        videoId: state.videoId,
        title: (document.querySelector('h1.ytd-watch-metadata yt-formatted-string') || {}).textContent || document.title
      });
      return true;
    }
    if (msg.type === 'wp:whisper-progress') {
      if (msg.pct != null) localChip('Local captions \u00b7 downloading model ' + msg.pct + '%');
      else if (msg.costMs) localChip('Local captions \u00b7 ' + (msg.backend || '') + ' \u00b7 ' + msg.costMs + ' ms');
      else if (msg.heardMs != null && !state.rawCues.length) localChip('Local captions \u00b7 transcribing\u2026');
      respond({ ok: true });
      return true;
    }
    if (msg.type === 'wp:whisper-ready') {
      localChip('Local captions \u00b7 ' + (msg.backend || 'ready'));
      setTimeout(function () { if (!state.rawCues.length) localChip('Local captions \u00b7 listening\u2026'); }, 1500);
      respond({ ok: true });
      return true;
    }
    if (msg.type === 'wp:whisper-words' && msg.words) {
      LOCAL.words = LOCAL.words.concat(msg.words);
      rebuildFromLocalWords();
      respond({ ok: true });
      return true;
    }
    if (msg.type === 'wp:snapshot') {
      respond(buildSnapshot());
      return true;
    }
    if (msg.type === 'wp:apply' && msg.style) {
      const cur = state.style._updatedAt || 0;
      const next = msg.style._updatedAt || 0;
      if (!next || next >= cur) applyStyleNow(D.withDefaults(msg.style));
      respond({ ok: true });
      return true;
    }
    if (msg.type === 'wp:reload') {
      state.forceLoad = true;
      rememberNoCaptions(state.videoId, false);
      deactivate('reloading');
      sync('popup-reload').then(function () {
        respond({ ok: true, cues: state.cues.length, stage: state.stage });
      });
      return true;
    }
    if (msg.type === 'wp:toggle') {
      toggleMaster();
      respond({ ok: true, enabled: state.style.enabled });
      return true;
    }
    return false;
  });

  /* ------------------------------------------------------------------------ boot */

  document.addEventListener('keydown', function (e) {
    if (!e.altKey || e.ctrlKey || e.metaKey) return;
    if (String(e.key).toLowerCase() !== 's') return;
    e.preventDefault();
    e.stopPropagation();
    toggleMaster();
  }, true);

  document.addEventListener('yt-navigate-finish', function () { setTimeout(function () { sync('navigate'); }, 120); });
  window.addEventListener('popstate', function () { setTimeout(function () { sync('popstate'); }, 120); });

  let lastHref = location.href;
  setInterval(function () {
    if (location.href !== lastHref) {
      lastHref = location.href;
      sync('href');
    }
    if (state.active) { syncVideo(); }
    if (state.active && LOCAL.on) hybridPass();
    const delay = retryDelayFor(state.stage);
    const idle = state.stage !== 'loading' && state.stage !== 'local-loading';
    if (shouldRun() && (!state.active || !state.timeline) && delay > 0 && idle &&
        Date.now() - (LOCAL.lastSyncAt || 0) > delay) {
      LOCAL.lastSyncAt = Date.now();
      Promise.resolve(sync('watchdog')).catch(function (e) {
        console.error('[WordPunch] watchdog sync failed:', (e && (e.stack || e.message)) || e);
      });
    }
  }, 1200);

  chrome.storage.onChanged.addListener(onStorageChanged);
  startStylePolling();

  chrome.runtime.sendMessage({ type: 'wp:pull-style' }, function (res) {
    void chrome.runtime.lastError;
    void res;
    // The first activation can be decided before this reply lands, in which case nothing ever started
    // and the page looked dead until it was reloaded. Ask once the style is actually here.
    setTimeout(function () { sync('boot'); }, 60);
  });

  /* Pick up style edits made in the localhost editor without waiting for a reload. */
  setInterval(function () {
    if (document.hidden) return;
    try {
      chrome.runtime.sendMessage({ type: 'wp:pull-style' }, function () {
        void chrome.runtime.lastError;
      });
    } catch (e) { /* worker asleep, next tick retries */ }
  }, 12000);

  readStyle(function () {
    ensureCss();
    ensureFont();
    // never let a rejected sync vanish silently - it used to stop captions with no trace
    Promise.resolve(sync('boot')).catch(function (e) {
      console.error('[WordPunch] sync failed:', (e && (e.stack || e.message)) || e);
    });
  });

  console.log(LOG + ' content script ready');
  watchVideoIdentity();

  /* Debug handle for automated verification (read-only use). */
  // lets a page-level test push a speaker-tagged transcript through the same renderer the engine feeds
  // lets a harness read back exactly what was transcribed, with timings
  // harness hook: the cues actually on screen, so line handling can be inspected offline
  document.addEventListener('wordpunch-dump-cues', function () {
    try {
      document.dispatchEvent(new CustomEvent('wordpunch-cues', {
        detail: JSON.stringify((state.rawCues || []).slice(0, 200))
      }));
    } catch (e) { /* ignore */ }
  });

  document.addEventListener('wordpunch-dump-words', function () {
    document.dispatchEvent(new CustomEvent('wordpunch-words', { detail: JSON.stringify(LOCAL.words || []) }));
  });

  document.addEventListener('wordpunch-set-words', function (e) {
    try {
      const list = JSON.parse((e && e.detail) || '');
      LOCAL.words = list;
      rebuildFromLocalWords();
      // paint it straight away instead of waiting for the playhead to move
      const v = state.video;
      if (v && state.timeline && state.timeline.cues.length) {
        const at = v.currentTime * 1000;
        const idx = state.timeline.cues.findIndex(function (cue) { return at >= cue.start && at <= cue.end; });
        renderCue(idx >= 0 ? idx : 0);
      }
    } catch (err) { /* ignore */ }
  });

  globalThis.__wordpunchDebug = {
    state: state,
    // what the censored-word engine has accepted so far: time (0.1 s buckets) -> word
    nsfw: NSFW,
    nsfwCues: function () { return LOCAL.hybridCues; },
    // test hook: feed a transcript (with speaker ids) straight into the renderer
    setWords: function (list) {
      LOCAL.words = (list || []).slice();
      rebuildFromLocalWords();
      return LOCAL.words.length;
    },
    sync: sync,
    reload: function () { deactivate('debug'); return sync('debug'); }
  };
})();
