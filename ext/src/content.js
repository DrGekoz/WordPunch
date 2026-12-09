/* WordPunch — content controller and renderer.
 * Auto-loads the video's own caption track, paints word-level animated subtitles, keeps style in
 * sync with storage, and leaves YouTube's native captions alone unless it is actually rendering.
 */
(function () {
  const D = globalThis.WordPunchDefaults;
  const C = globalThis.WordPunchCaptions;
  const F = globalThis.WordPunchFonts;
  const LOG = '[WordPunch]';
  const STYLE_KEY = 'wpStyle';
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

  function cssFor(style) {
    const w = Math.max(0, style.outlineWidth || 0);
    const shadowCol = 'rgba(0,0,0,' + (style.shadowIntensity == null ? 0.55 : style.shadowIntensity) + ')';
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
    parts.push('0 4px 14px ' + shadowCol);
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

  function ensureCss() {
    let el = document.getElementById('wordpunch-style');
    if (el) return el;
    el = document.createElement('style');
    el.id = 'wordpunch-style';
    el.textContent = [
      ':root{}',
      '#wordpunch-root{--wp-anim:' + state.style.animMs + 'ms;--wp-accent:' + state.style.accentColor + ';--wp-fallback:Arial;',
      'position:absolute;left:50%;transform:translateX(-50%);width:84%;max-width:1500px;text-align:center;',
      'pointer-events:none;z-index:60;opacity:0;transition:opacity 140ms linear;-webkit-font-smoothing:antialiased;}',
      '#wordpunch-root.wp-visible{opacity:1}',
      '#wordpunch-root .wp-block{display:inline-block;max-width:100%}',
      '#wordpunch-root .wp-line{display:block;max-width:100%;white-space:pre-wrap;overflow-wrap:break-word;margin:0.08em 0}',
      '#wordpunch-root .wp-line.wp-idle{opacity:calc(0.55 * var(--wp-idle, 1));filter:saturate(.75)}',
      '#wordpunch-root .wp-w{display:inline-block;transition:color var(--wp-anim) ease,transform var(--wp-anim) cubic-bezier(.2,.8,.2,1),opacity var(--wp-anim) linear,text-shadow var(--wp-anim) ease;transform-origin:50% 80%}',
      '#wordpunch-root .wp-tag{font-style:italic;opacity:.82;letter-spacing:.2px}',
      '#wordpunch-root .wp-mode-karaoke .wp-w{transition-duration:80ms}',
      '#wordpunch-root .wp-c{display:inline-block;opacity:0}',
      '#wordpunch-root .wp-c.wp-on{opacity:1}',
      '#wordpunch-root .wp-typing::after{content:"\\258F";color:var(--wp-accent);opacity:.9;animation:wp-blink 900ms steps(2,start) infinite}',
      '#wordpunch-root .wp-a-pop{animation:wp-pop var(--wp-anim) cubic-bezier(.175,.885,.32,1.275) both}',
      '#wordpunch-root .wp-a-slide{animation:wp-slide var(--wp-anim) ease-out both}',
      '#wordpunch-root .wp-a-bounce{animation:wp-bounce var(--wp-anim) cubic-bezier(.2,1.4,.4,1) both}',
      '#wordpunch-root .wp-cur{color:var(--wp-accent)}',
      '#wordpunch-root .wp-mode-karaoke .wp-cur{transform:scale(1.09) translateY(-2px)}',
      '#wordpunch-root .wp-hid{opacity:0}',
      '#wordpunch-root .wp-caret::after{content:"\\258F";color:var(--wp-accent);opacity:.9;animation:wp-blink 900ms steps(2,start) infinite}',
      '@keyframes wp-blink{50%{opacity:0}}',
      '@keyframes wp-pop{0%{transform:scale(.8);opacity:0}60%{transform:scale(1.07);opacity:1}100%{transform:scale(1);opacity:1}}',
      '@keyframes wp-slide{0%{transform:translateY(26px);opacity:0}100%{transform:translateY(0);opacity:1}}',
      '@keyframes wp-bounce{0%{transform:translateY(30px) scale(.92);opacity:0}55%{transform:translateY(-7px) scale(1.04);opacity:1}100%{transform:translateY(0) scale(1);opacity:1}}',
      '@keyframes wp-fade{0%{opacity:0}100%{opacity:1}}',
      '#wordpunch-root .wp-in-pop{animation:wp-pop var(--wp-anim) cubic-bezier(.175,.885,.32,1.275) both}',
      '#wordpunch-root .wp-in-slide{animation:wp-slide var(--wp-anim) ease-out both}',
      '#wordpunch-root .wp-in-bounce{animation:wp-bounce var(--wp-anim) cubic-bezier(.2,1.4,.4,1) both}',
      '#wordpunch-root .wp-in-fade{animation:wp-fade var(--wp-anim) linear both}',
      '#wordpunch-native-hide .ytp-caption-window-container{display:none !important}'
    ].join('');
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

  function buildLine(cue, isActive, anim) {
    const line = document.createElement('div');
    line.className = 'wp-line wp-mode-' + (anim || 'karaoke') + (isActive ? '' : ' wp-idle');
    line.style.cssText = cssFor(state.style);

    const hide = isActive && !!state.style.hideUpcoming;
    const els = [];
    const charSets = [];
    cue.words.forEach(function (w, i) {
      const span = document.createElement('span');
      span.className = 'wp-w' + (w.tag ? ' wp-tag' : '');
      const chars = [];
      if (isActive && anim === 'typewriter') {
        // one span per letter so the word can be typed out at its own pace
        for (const ch of Array.from(w.text)) {
          const c = document.createElement('span');
          c.className = 'wp-c';
          c.textContent = ch;
          span.appendChild(c);
          chars.push(c);
        }
      } else {
        span.textContent = w.text;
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
    for (const row of rows) {
      const built = buildLine(row.cue, row.active, anim);
      if (row.active) { activeEls = built.els; activeLine = built.line; activeChars = built.chars; }
      block.appendChild(built.line);
    }

    root.appendChild(block);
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
      state.wordEls.forEach(function (el, i) { el.classList.toggle('wp-typing', i === idx); });
      return;
    }

    if (anim === 'karaoke' || anim === 'none') return;

    const cls = WORD_ANIM[anim];
    if (cls && wordChanged && idx >= 0 && state.wordEls[idx]) {
      for (let i = 0; i < state.wordEls.length; i++) {
        if (i !== idx) state.wordEls[i].classList.remove('wp-a-pop', 'wp-a-slide', 'wp-a-bounce');
      }
      const el = state.wordEls[idx];
      el.classList.remove('wp-a-pop', 'wp-a-slide', 'wp-a-bounce');
      void el.offsetWidth;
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
      if (wordNow < before) renderCue(idx);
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

  async function fetchTrackCues(track) {
    const base = String(track.baseUrl || '').replace(/([?&])fmt=[^&]*/g, '$1').replace(/[?&]$/, '');
    const url = base + (base.indexOf('?') === -1 ? '?' : '&') + 'fmt=json3';
    const res = await fetch(url, { credentials: 'include' });
    if (res.ok) {
      const text = await res.text();
      if (text && text.trim()[0] === '{') {
        try {
          const cues = C.buildFromJson3(JSON.parse(text));
          if (cues.length) return cues;
        } catch (e) { /* fall through to srv3 */ }
      }
      const alt = await fetch(String(track.baseUrl).replace(/([?&])fmt=[^&]*/g, '$1') + '&fmt=srv3', { credentials: 'include' });
      if (alt.ok) {
        const cues = C.parseSrv3(await alt.text());
        if (cues.length) return cues;
      }
    }
    throw new Error('track fetch failed');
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

  function findVideo() {
    const v = document.querySelector('video.html5-main-video') ||
      document.querySelector('#movie_player video') ||
      document.querySelector('#shorts-player video') ||
      document.querySelector('video');
    return v || null;
  }

  /** Rebuild the drawn cues from the raw ones using the current text settings. */
  function applyTextOptions() {
    let cues = C.applyTextOptions(state.rawCues || [], !!state.style.showSoundTags);
    if (state.style.breakOnCapital) cues = C.splitCuesAtCapitals(cues);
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
    if (!shouldRun()) { deactivate('off'); return; }
    const video = findVideo();
    if (!video) { state.stage = 'no-video'; return; }
    state.video = video;
    const vid = state.kind === 'shorts' ? (location.pathname.split('/')[2] || '') : videoIdFromUrl();
    if (state.active && state.timeline && state.videoId === vid && state.timeline.length) {
      if (!state.raf) tick();
      return;
    }
    state.videoId = vid;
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
      return;
    }
    state.rawCues = result.cues;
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
    chrome.storage.local.get([STYLE_KEY], function (data) {
      state.style = D.withDefaults(data && data[STYLE_KEY]);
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
  function applyStyleNow(next) {
    const prev = state.style;
    state.style = next || state.style;
    if (prev.fontFamily !== state.style.fontFamily || prev.fontWeight !== state.style.fontWeight) ensureFont();
    if ((prev.showSoundTags !== state.style.showSoundTags ||
         prev.breakOnCapital !== state.style.breakOnCapital) && state.rawCues.length) applyTextOptions();
    if (state.root) applyRootStyle();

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
    rebuildNow();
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
    if (shouldRun() && (!state.active || !state.timeline) && state.stage !== 'loading') {
      if (!state.video || !document.contains(state.video)) sync('watchdog');
    }
  }, 1200);

  chrome.storage.onChanged.addListener(onStorageChanged);
  startStylePolling();

  chrome.runtime.sendMessage({ type: 'wp:pull-style' }, function (res) {
    void chrome.runtime.lastError;
    void res;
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
    sync('boot');
  });

  console.log(LOG + ' content script ready');

  /* Debug handle for automated verification (read-only use). */
  globalThis.__wordpunchDebug = {
    state: state,
    sync: sync,
    reload: function () { deactivate('debug'); return sync('debug'); }
  };
})();
