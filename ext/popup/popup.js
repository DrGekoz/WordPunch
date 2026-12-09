/* WordPunch — popup controller. Read/write style with auto-save, live preview, font search. */
(function () {
  const D = globalThis.WordPunchDefaults;
  const STYLE_KEY = 'wpStyle';
  const FAV_KEY = 'wpFavs';

  const state = {
    style: D.withDefaults(null),
    favs: [],
    fonts: null,
    status: null,
    saveTimer: 0,
    previewTimer: 0,
    previewWord: -1,
    previewStep: 0,
    previewLine: 0,
    fontListFor: '',
    langSignature: ''
  };

  const $ = function (id) { return document.getElementById(id); };

  /* --------------------------------------------------------------- style plumbing */

  function cssFor(s) {
    const w = Math.max(0, s.outlineWidth || 0);
    const shadowCol = 'rgba(0,0,0,' + (s.shadowIntensity == null ? 0.55 : s.shadowIntensity) + ')';
    const parts = [];
    if (w > 0) {
      const steps = w >= 3 ? 8 : 4;
      for (let i = 0; i < steps; i++) {
        const a = (Math.PI * 2 * i) / steps;
        parts.push((Math.cos(a) * w).toFixed(2) + 'px ' + (Math.sin(a) * w).toFixed(2) + 'px 0 ' + s.outlineColor);
      }
    }
    parts.push('0 4px 14px ' + shadowCol);
    return [
      'font-family:"' + s.fontFamily + '",sans-serif',
      'font-size:' + Math.round((s.fontSize || 52) * 0.42) + 'px',
      'font-weight:' + (s.fontWeight || 700),
      'color:' + s.color,
      'letter-spacing:' + (s.letterSpacing || 0) + 'px',
      'line-height:' + (s.lineHeight || 1.15),
      'text-transform:' + (s.uppercase ? 'uppercase' : 'none'),
      'text-shadow:' + parts.join(',')
    ].join(';');
  }

  function save(immediate) {
    clearTimeout(state.saveTimer);
    const run = function () {
      const payload = Object.assign({}, state.style, { _updatedAt: Date.now() });
      const obj = {};
      obj[STYLE_KEY] = payload;
      obj[FAV_KEY] = state.favs;
      chrome.storage.local.set(obj, function () {
        chrome.runtime.sendMessage({ type: 'wp:sync-style', style: payload }, function () {
          void chrome.runtime.lastError;
          const el = $('saveState');
          el.textContent = 'Saved · ' + new Date().toLocaleTimeString();
        });
      });
    };
    if (immediate) run();
    else state.saveTimer = setTimeout(run, 220);
    $('saveState').textContent = 'Saving…';
  }

  function paintVersion() {
    const tag = $('verTag');
    try { tag.textContent = 'v' + chrome.runtime.getManifest().version; } catch (e) { /* ignore */ }
  }

  function setStyle(patch, immediate) {
    state.style = Object.assign({}, state.style, patch);
    paintVersion();
  renderControls();
    renderPreview();
    save(immediate);
  }

  /* ---------------------------------------------------------------- font loading */

  const previewLoaded = new Set();

  function loadFontForPreview(family, weight) {
    const key = family + ':' + weight;
    if (previewLoaded.has(key)) return Promise.resolve();
    const url = 'https://fonts.googleapis.com/css2?family=' +
      encodeURIComponent(family).replace(/%20/g, '+') + ':wght@' + (weight || 400) + '&display=swap';
    return new Promise(function (resolve) {
      const link = document.createElement('link');
      link.rel = 'stylesheet';
      link.href = url;
      link.onload = function () {
        document.fonts.load((weight || 400) + ' 40px "' + family + '"').then(function () {
          previewLoaded.add(key);
          resolve();
        }, resolve);
      };
      link.onerror = resolve;
      document.head.appendChild(link);
    });
  }

  /* ----------------------------------------------------------------- controls */

  function renderControls() {
    const s = state.style;
    $('enabled').checked = !!s.enabled;
    $('videosOn').checked = !!s.videosOn;
    $('shortsOn').checked = !!s.shortsOn;
    $('fontCurrent').textContent = s.fontFamily;
    $('fontSearch').value = $('fontSearch').value || '';
    $('favToggle').textContent = state.favs.indexOf(s.fontFamily) !== -1 ? '★' : '☆';
    $('favToggle').classList.toggle('on', state.favs.indexOf(s.fontFamily) !== -1);
    $('animation').value = s.animation;

    $('fontSize').value = s.fontSize;
    $('fontSizeVal').textContent = s.fontSize + 'px';
    $('fontWeight').value = s.fontWeight;
    $('fontWeightVal').textContent = s.fontWeight;
    $('outlineWidth').value = s.outlineWidth;
    $('outlineWidthVal').textContent = s.outlineWidth + 'px';
    $('positionBottom').value = s.positionBottom;
    $('positionBottomVal').textContent = s.positionBottom + '%';
    $('animMs').value = s.animMs;
    $('animMsVal').textContent = s.animMs + 'ms';
    $('linesShown').value = s.linesShown;
    $('linesShownVal').textContent = s.linesShown;

    $('color').value = toHex(s.color);
    $('outlineColor').value = toHex(s.outlineColor);
    $('accentColor').value = toHex(s.accentColor);
    $('uppercase').checked = !!s.uppercase;
    $('hideUpcoming').checked = !!s.hideUpcoming;
    $('showSoundTags').checked = !!s.showSoundTags;

    document.querySelectorAll('.preset').forEach(function (el) {
      el.classList.toggle('active', el.dataset.preset === s.preset);
    });
    document.documentElement.style.setProperty('--preview-bottom', s.positionBottom + '%');
  }

  function toHex(c) {
    if (!c) return '#ffffff';
    if (c[0] === '#') return c.length === 4
      ? '#' + c[1] + c[1] + c[2] + c[2] + c[3] + c[3]
      : c.slice(0, 7);
    return '#ffffff';
  }

  function buildPresets() {
    const wrap = $('presets');
    Object.keys(D.PRESETS).forEach(function (key) {
      const p = D.PRESETS[key];
      const btn = document.createElement('button');
      btn.className = 'preset';
      btn.dataset.preset = key;
      btn.textContent = p.label;
      btn.addEventListener('click', function () {
        const patch = Object.assign({}, p, { preset: key });
        delete patch.label;
        delete patch.animation;   // animation is chosen separately
        state.style = Object.assign({}, state.style, patch);
        loadFontForPreview(state.style.fontFamily, state.style.fontWeight);
        renderControls();
        renderPreview();
        save(true);
      });
      wrap.appendChild(btn);
    });
  }

  function buildAnimations() {
    const sel = $('animation');
    D.ANIMATIONS.forEach(function (a) {
      const opt = document.createElement('option');
      opt.value = a.id;
      opt.textContent = a.label;
      sel.appendChild(opt);
    });
  }

  /* ------------------------------------------------------------------ font list */

  async function loadFonts() {
    if (state.fonts) return state.fonts;
    const res = await fetch(chrome.runtime.getURL('data/google-fonts.json'));
    state.fonts = await res.json();
    return state.fonts;
  }

  function renderFontList() {
    const list = $('fontList');
    const q = $('fontSearch').value.trim().toLowerCase();
    const favSet = new Set(state.favs);
    const rows = (state.fonts || [])
      .filter(function (f) { return !q || f.f.toLowerCase().indexOf(q) !== -1; })
      .sort(function (a, b) {
        const fa = favSet.has(a.f) ? 0 : 1, fb = favSet.has(b.f) ? 0 : 1;
        if (fa !== fb) return fa - fb;
        return a.p - b.p;
      })
      .slice(0, 80);

    list.innerHTML = '';
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'font-empty';
      empty.textContent = 'No font matches "' + q + '"';
      list.appendChild(empty);
      return;
    }
    rows.forEach(function (f) {
      const row = document.createElement('div');
      row.className = 'font-item' + (f.f === state.style.fontFamily ? ' active' : '');
      const name = document.createElement('span');
      name.textContent = (favSet.has(f.f) ? '★ ' : '') + f.f;
      const cat = document.createElement('span');
      cat.className = 'cat';
      cat.textContent = f.c;
      row.appendChild(name);
      row.appendChild(cat);
      row.addEventListener('click', function () {
        state.style = Object.assign({}, state.style, { fontFamily: f.f, preset: 'custom' });
        loadFontForPreview(f.f, state.style.fontWeight).then(renderPreview);
        renderControls();
        renderFontList();
        renderPreview();
        save(true);
      });
      row.addEventListener('dblclick', function () { toggleFav(f.f); });
      list.appendChild(row);
    });
  }

  function toggleFav(family) {
    const i = state.favs.indexOf(family);
    if (i === -1) state.favs.push(family);
    else state.favs.splice(i, 1);
    renderFontList();
    renderControls();
    save(true);
  }

  /* ------------------------------------------------------------------- preview */

  const SAMPLE_LINES = [
    ['THIS', 'IS', 'WHAT', 'YOUR', 'SUBTITLES', 'LOOK', 'LIKE'],
    ['THE', 'WORDS', 'PUNCH', 'IN', 'ON', 'THE', 'BEAT'],
    ['EVERY', 'CUE', 'LANDS', 'ON', 'TIME'],
    ['STYLE', 'SAVED', 'TO', 'LOOPBACK'],
    ['[LAUGHTER]', 'THAT', 'WAS', 'TOO', 'GOOD']
  ];

  const TAG_RE = /^[\[(][^\])]{1,60}[\])]$/;

  const SAMPLE_CUES = SAMPLE_LINES.map(function (ws) {
    return { text: ws.join(' '), words: ws.map(function (t) { return { text: t, start: 0, end: 0 }; }) };
  });

  /** Mirror the real viewer: tags only survive when Accessibility captions is on. */
  function previewCues() {
    const showTags = !!state.style.showSoundTags;
    return SAMPLE_CUES.map(function (cue) {
      const words = cue.words.filter(function (w) { return showTags || !TAG_RE.test(w.text); });
      return { words: words, text: words.map(function (w) { return w.text; }).join(' ') };
    });
  }

  const WORDWISE = { karaoke: 1 };

  function animClassFor(anim) {
    if (anim === 'pop') return 'in-pop';
    if (anim === 'slide') return 'in-slide';
    if (anim === 'bounce') return 'in-bounce';
    if (anim === 'none') return '';
    return 'in-fade';
  }

  /** Draw one preview frame using the same rules the real overlay uses. */
  function drawPreview(step) {
    const block = $('previewBlock');
    const lines = Math.max(1, Math.min(4, Number(state.style.linesShown) || 1));
    const anim = state.style.animation;
    const hide = !!state.style.hideUpcoming;
    const reveal = hide || anim === 'typewriter';
    const view = previewCues();
    const cursor = state.previewLine % view.length;
    const rows = globalThis.WordPunchCaptions.windowRows(view, cursor, lines, hide);
    const activeRow = rows.filter(function (r) { return r.active; })[0];
    const activeLen = activeRow ? activeRow.cue.words.length : 1;
    const idx = reveal ? Math.min(step, activeLen - 1) : activeLen - 1;
    const wordAnim = anim === 'pop' ? ' a-pop' : anim === 'slide' ? ' a-slide' : anim === 'bounce' ? ' a-bounce' : '';

    block.innerHTML = '';
    rows.forEach(function (row) {
      const line = document.createElement('div');
      line.className = 'wp-line' + (row.active ? '' : ' idle');
      line.style.cssText = cssFor(state.style);
      line.style.setProperty('--wp-anim', (state.style.animMs || 180) + 'ms');
      line.style.setProperty('--wp-accent', state.style.accentColor);
      row.cue.words.forEach(function (w, i) {
        const span = document.createElement('span');
        let name = 'wp-w';
        if (row.active) {
          if (reveal && i > idx) name += ' hid';
          if (i === idx && anim === 'karaoke') name += ' cur';
          if (i === idx && anim === 'typewriter') name += ' caret';
          if (i === idx && wordAnim) name += wordAnim;
          if (anim === 'typewriter') {
            for (const ch of Array.from(w.text)) {
              const c = document.createElement('span');
              c.className = 'wp-c' + (i < idx || (i === idx && step > 0) ? ' on' : '');
              c.textContent = ch;
              span.appendChild(c);
            }
          } else {
            span.textContent = w.text;
          }
        } else {
          span.textContent = w.text;
        }
        line.appendChild(span);
        if (i < row.cue.words.length - 1) line.appendChild(document.createTextNode(' '));
      });
      block.appendChild(line);
    });
  }

  function renderPreview() {
    clearInterval(state.previewTimer);
    state.previewStep = 0;
    drawPreview(0);
    const anim = state.style.animation;
    const wordwise = anim !== 'none' || !!state.style.hideUpcoming;
    const view = previewCues();
    const len = Math.max(1, view[state.previewLine % view.length].words.length);
    if (anim === 'none' && !state.style.hideUpcoming) return;
    const tick = Math.max(140, (state.style.animMs || 180) * 2.2);
    state.previewTimer = setInterval(function () {
      state.previewStep++;
      if (wordwise && state.previewStep >= len) {
        state.previewStep = 0;
        state.previewLine++;
        drawPreview(0);
        return;
      }
      if (!wordwise) {
        state.previewLine++;
        drawPreview(0);
        return;
      }
      drawPreview(state.previewStep);
    }, tick);
  }

  /* -------------------------------------------------------------------- status */

  function paintStatus(st) {
    buildLanguageOptions(st);
    const dot = $('dot');
    const text = $('statusText');
    const meta = $('statusMeta');
    dot.className = 'dot';
    if (!state.style.enabled) {
      dot.classList.add('off');
      text.textContent = 'Off';
      meta.textContent = 'Master switch is off · Alt+S turns it back on';
      return;
    }
    if (!st) {
      meta.textContent = 'Open a YouTube video to see live status';
      text.textContent = 'No active video';
      return;
    }
    if (st.kind === null) {
      text.textContent = 'Not a video page';
      meta.textContent = 'WordPunch runs on videos and Shorts';
      return;
    }
    if (st.stage === 'loading') {
      dot.classList.add('loading');
      text.textContent = 'Loading subtitles…';
      meta.textContent = (st.kind === 'shorts' ? 'Shorts' : 'Video') + ' · reading caption track';
      return;
    }
    if (st.cues > 0) {
      dot.classList.add('live');
      text.textContent = (st.wordLevel ? 'Word-level' : 'Cue-level') + ' · ' + st.cues + ' cues';
      meta.textContent = (st.kind === 'shorts' ? 'Shorts' : 'Video') +
        (st.track ? ' · ' + st.track : '') +
        (st.fontReady ? ' · font ready' : ' · font loading');
      return;
    }
    dot.classList.add('off');
    text.textContent = st.stage === 'no-caption-tracks' || st.stage === 'no-captions'
      ? 'No captions on this video'
      : 'Idle (' + st.stage + ')';
    meta.textContent = st.stage === 'no-caption-tracks'
      ? 'YouTube served no caption track — native subtitles left alone'
      : (st.kind === 'watch' && !state.style.videosOn ? 'Videos toggle is off' :
        st.kind === 'shorts' && !state.style.shortsOn ? 'Shorts toggle is off' : '');
  }

  function buildLanguageOptions(st) {
    const sel = $('langPref');
    const cur = state.style.langPref || 'auto';
    const opts = [
      { v: 'auto', t: 'Auto (English first)' },
      { v: 'first', t: 'First available' }
    ];
    ((st && st.tracks) || []).forEach(function (t) {
      if (!t.code) return;
      if (opts.some(function (o) { return o.v === t.code; })) return;
      opts.push({ v: t.code, t: (t.name || t.code) + (t.kind === 'asr' ? ' (auto)' : '') });
    });
    if (cur !== 'auto' && cur !== 'first' && !opts.some(function (o) { return o.v === cur; })) {
      opts.push({ v: cur, t: cur });
    }
    const signature = opts.map(function (o) { return o.v; }).join('|');
    if (signature !== state.langSignature) {
      state.langSignature = signature;
      sel.innerHTML = '';
      opts.forEach(function (o) {
        const el = document.createElement('option');
        el.value = o.v;
        el.textContent = o.t;
        sel.appendChild(el);
      });
    }
    sel.value = cur;
    const found = opts.filter(function (o) { return o.v === cur; })[0];
    $('langCurrent').textContent = found ? found.t : cur;
  }

  function refreshStatus() {
    chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
      const tab = tabs && tabs[0];
      if (!tab || !tab.url || tab.url.indexOf('youtube.com') === -1) {
        paintStatus(null);
        return;
      }
      chrome.tabs.sendMessage(tab.id, { type: 'wp:status' }, function (st) {
        void chrome.runtime.lastError;
        paintStatus(st || null);
      });
    });
  }

  /* -------------------------------------------------------------------- wiring */

  function bind() {
    $('enabled').addEventListener('change', function (e) { setStyle({ enabled: e.target.checked }, true); });
    $('videosOn').addEventListener('change', function (e) { setStyle({ videosOn: e.target.checked }, true); });
    $('shortsOn').addEventListener('change', function (e) { setStyle({ shortsOn: e.target.checked }, true); });
    $('uppercase').addEventListener('change', function (e) { setStyle({ uppercase: e.target.checked }); });
    $('hideUpcoming').addEventListener('change', function (e) { setStyle({ hideUpcoming: e.target.checked }); });
    $('showSoundTags').addEventListener('change', function (e) { setStyle({ showSoundTags: e.target.checked }, true); });

    $('animation').addEventListener('change', function (e) { setStyle({ animation: e.target.value }); });

    $('langPref').addEventListener('change', function (e) {
      setStyle({ langPref: e.target.value }, true);
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        const tab = tabs && tabs[0];
        if (!tab) return;
        chrome.tabs.sendMessage(tab.id, { type: 'wp:reload' }, function () {
          void chrome.runtime.lastError;
          setTimeout(refreshStatus, 1400);
        });
      });
    });

    const ranged = [
      ['fontSize', 'fontSize', Number],
      ['fontWeight', 'fontWeight', Number],
      ['outlineWidth', 'outlineWidth', Number],
      ['positionBottom', 'positionBottom', Number],
      ['animMs', 'animMs', Number],
      ['linesShown', 'linesShown', Number]
    ];
    ranged.forEach(function (pair) {
      $(pair[0]).addEventListener('input', function (e) {
        const patch = {};
        patch[pair[1]] = pair[2](e.target.value);
        setStyle(patch);
      });
    });

    ['color', 'outlineColor', 'accentColor'].forEach(function (id) {
      $(id).addEventListener('input', function (e) {
        const patch = {};
        patch[id] = e.target.value;
        setStyle(patch);
      });
    });

    $('fontSearch').addEventListener('input', function () { renderFontList(); });
    $('favToggle').addEventListener('click', function () { toggleFav(state.style.fontFamily); });

    $('reload').addEventListener('click', function () {
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        const tab = tabs && tabs[0];
        if (!tab) return;
        $('statusText').textContent = 'Reloading…';
        chrome.tabs.sendMessage(tab.id, { type: 'wp:reload' }, function () {
          void chrome.runtime.lastError;
          setTimeout(refreshStatus, 900);
        });
      });
    });
  }

  async function boot() {
    buildPresets();
    buildAnimations();
    bind();

    chrome.storage.local.get([STYLE_KEY, FAV_KEY], async function (data) {
      state.style = D.withDefaults(data && data[STYLE_KEY]);
      state.favs = (data && data[FAV_KEY]) || [];
      await loadFonts().catch(function () { state.fonts = []; });
      renderControls();
      renderFontList();
      loadFontForPreview(state.style.fontFamily, state.style.fontWeight).then(renderPreview);
      renderPreview();
      refreshStatus();
      setInterval(refreshStatus, 1200);
    });

    chrome.runtime.sendMessage({ type: 'wp:pull-style' }, function (res) {
      void chrome.runtime.lastError;
      if (res && res.style) {
        state.style = D.withDefaults(res.style);
        renderControls();
        renderPreview();
      }
    });
  }

  window.addEventListener('unload', function () { clearInterval(state.previewTimer); });
  boot();
})();
