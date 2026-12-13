/* WordPunch — popup controller. Read/write style with auto-save, live preview, font search. */
(function () {
  const D = globalThis.WordPunchDefaults;
  const C = globalThis.WordPunchCaptions;
  const F = globalThis.WordPunchFonts;
  const STYLE_KEY = 'wpStyle';
  const FAV_KEY = 'wpFavs';
  const FILTER_KEY = 'wpFilters';

  const WEIGHT_BUCKETS = [
    { id: 'light', label: 'Light', min: 100, max: 300 },
    { id: 'regular', label: 'Regular', min: 400, max: 400 },
    { id: 'medium', label: 'Medium', min: 500, max: 600 },
    { id: 'bold', label: 'Bold', min: 700, max: 900 }
  ];

  const SORTS = [
    { id: 'popular', label: 'Popular' },
    { id: 'az', label: 'A-Z' },
    { id: 'weights', label: 'Most weights' }
  ];

  const state = {
    style: D.withDefaults(null),
    favs: [],
    customPresets: {},
    presetFilter: 'all',
    presetQuery: '',
    fonts: null,
    status: null,
    saveTimer: 0,
    previewTimer: 0,
    previewWord: -1,
    previewStep: 0,
    previewLine: 0,
    filters: { cat: 'all', weights: [], sort: 'popular', favOnly: false },
    fontListFor: '',
    langSignature: ''
  };

  const $ = function (id) { return document.getElementById(id); };
  // the version chip is the fastest way to tell whether a reload actually took
  try {
    const chipNow = document.getElementById('verChip');
    if (chipNow) chipNow.textContent = 'v' + chrome.runtime.getManifest().version;
  } catch (e) { /* the rest of the panel still works */ }

  /* --------------------------------------------------------------- style plumbing */

  const cssFor = C.cssFor;   // identical to the page: no preview-only scaling


  function save(immediate) {
    clearTimeout(state.saveTimer);
    const run = function () {
      const payload = Object.assign({}, state.style, { _updatedAt: Date.now() });
      const obj = {};
      obj[STYLE_KEY] = payload;
      obj[FAV_KEY] = state.favs;
      chrome.storage.local.set(obj, function () {
        chrome.runtime.sendMessage({ type: 'wp:apply', style: payload }, function () {
          void chrome.runtime.lastError;
        });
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
    state.style = Object.assign({}, state.style, patch, { _updatedAt: Date.now() });
    paintVersion();
    renderControls();
    renderPreview();
    save(immediate);
    applyToTabs();   // instant: no storage round-trip, no server poll
  }

  /** Push the current style to every YouTube tab right now. */
  function applyToTabs() {
    chrome.runtime.sendMessage({ type: 'wp:apply', style: state.style }, function () {
      void chrome.runtime.lastError;
    });
  }

  /* ---------------------------------------------------------------- font loading */

  const previewLoaded = new Set();
  const previewPending = {};

  function loadFontForPreview(family, weight) {
    const w = weight || 400;
    const key = family + ':' + w;
    if (previewLoaded.has(key)) return Promise.resolve();
    if (previewPending[key]) return previewPending[key];

    // fonts.js is the page's own loader: it asks the catalogue which weights the family really has,
    // so asking for 900 on a 400-only face cannot 400 the stylesheet (which is what made the preview
    // fall back to Arial while the video rendered the real face).
    previewPending[key] = Promise.race([
      F.ensure(family, w).then(function () { return 'loaded'; }, function () { return 'failed'; }),
      new Promise(function (res) { setTimeout(function () { res('timeout'); }, 3000); })
    ]).then(function (how) {
      previewLoaded.add(key);
      if (how !== 'loaded') console.warn('[WordPunch] preview font', family, w, how);
      return how;
    });
    return previewPending[key];
  }

  /* ----------------------------------------------------------------- controls */

  /** The replay toggle only means anything while stutters are being collapsed. */
  function paintReanimRow(dropStutter) {
    const row = $('reanimRow');
    if (!row) return;
    const on = !!dropStutter;
    row.classList.toggle('sub-off', !on);
    row.title = on ? "Replay the word's animation for each repetition"
      : 'Turn on Drop stuttering first';
    const box = $('reanimStutter');
    if (box) box.disabled = !on;
  }

  function paintContextRow(s) {
    const row = $('contextRow');
    if (!row) return;
    const on = s.recoverSwears !== false;
    row.classList.toggle('sub-off', !on);
    row.title = on
      ? 'Fill an obvious marker from the sentence when the speech model has not answered'
      : 'Turn on Restore censored words first';
    const box = $('recoverFromContext');
    if (box) box.disabled = !on;
  }

  function paintRangeFill(el) {
    if (!el || el.type !== 'range') return;
    const min = Number(el.min || 0);
    const max = Number(el.max || 100);
    const v = Number(el.value || 0);
    const pct = max > min ? ((v - min) / (max - min)) * 100 : 0;
    el.style.setProperty('--fill', Math.max(0, Math.min(100, pct)).toFixed(1) + '%');
  }

  function paintAllRanges() {
    Array.prototype.forEach.call(document.querySelectorAll('input[type="range"]'), paintRangeFill);
  }

  function renderControls() {
    renderControlsInner();
    paintAllRanges();
  }

  function renderControlsInner() {
    paintSync();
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

    $('shadowOn').checked = !!s.shadowOn;
    $('shadowBody').hidden = !s.shadowOn;
    $('shadowX').value = s.shadowX == null ? 0 : s.shadowX;
    $('shadowXVal').textContent = (s.shadowX == null ? 0 : s.shadowX) + 'px';
    $('shadowY').value = s.shadowY == null ? 4 : s.shadowY;
    $('shadowYVal').textContent = (s.shadowY == null ? 4 : s.shadowY) + 'px';
    $('shadowBlur').value = s.shadowBlur == null ? 6 : s.shadowBlur;
    $('shadowBlurVal').textContent = (s.shadowBlur == null ? 6 : s.shadowBlur) + 'px';
    $('shadowOpacity').value = s.shadowOpacity == null ? 55 : s.shadowOpacity;
    $('shadowOpacityVal').textContent = (s.shadowOpacity == null ? 55 : s.shadowOpacity) + '%';
    $('shadowColor').value = toHex(s.shadowColor || '#000000');

    $('color').value = toHex(s.color);
    $('outlineColor').value = toHex(s.outlineColor);
    $('accentColor').value = toHex(s.accentColor);
    $('uppercase').checked = !!s.uppercase;
    $('dropStutter').checked = !!s.dropStutter;
    $('reanimStutter').checked = !!s.reanimStutter;
    paintReanimRow(s.dropStutter);
    $('dropFillers').checked = !!s.dropFillers;
    const chip = $('verChip');
    if (chip) chip.textContent = 'v' + chrome.runtime.getManifest().version;
    $('hideUpcoming').checked = !!s.hideUpcoming;
    $('recoverSwears').checked = s.recoverSwears !== false;
    $('recoverRow').hidden = !s.localCaptions;
    $('recoverFromContext').checked = s.recoverFromContext !== false;
    $('contextRow').hidden = !s.localCaptions;
    paintContextRow(s);
    $('showSoundTags').checked = !!s.showSoundTags;
    $('breakOnCapital').checked = s.breakOnCapital !== false;
    $('localCaptions').checked = !!s.localCaptions;
    $('nsfwHighlight').value = s.nsfwHighlight || '#FF2D2D';
    $('nsfwColourRow').hidden = !s.localCaptions;
    $('localNote').hidden = !s.localCaptions;
    paintDownload(null);
    watchDownloads();
    syncDownloadBar();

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

  /* ---- presets: built-in plus the ones the user saves themselves ---- */

  const CUSTOM_KEY = 'wp:customPresets';

  function loadCustomPresets(cb) {
    chrome.storage.local.get([CUSTOM_KEY], function (data) {
      state.customPresets = (data && data[CUSTOM_KEY]) || {};
      cb && cb();
    });
  }

  function saveCustomPresets(cb) {
    const patch = {};
    patch[CUSTOM_KEY] = state.customPresets;
    chrome.storage.local.set(patch, function () { cb && cb(); });
  }

  function presetMatches(key, p, isCustom) {
    const f = state.presetFilter || 'all';
    if (f === 'builtin' && isCustom) return false;
    if (f === 'yours' && !isCustom) return false;
    const q = (state.presetQuery || '').trim().toLowerCase();
    if (!q) return true;
    const hay = (String(p.label || key) + ' ' + String(p.fontFamily || '')).toLowerCase();
    return hay.indexOf(q) !== -1;
  }

  function applyPreset(key, p) {
    const patch = Object.assign({}, p, { preset: key });
    delete patch.label;
    delete patch.animation;         // animation is chosen separately
    state.style = Object.assign({}, state.style, patch);
    loadFontForPreview(state.style.fontFamily, state.style.fontWeight);
    renderControls();
    renderPreview();
    save(true);
  }

  function makePresetChip(key, p, isCustom) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'preset' + (state.style.preset === key ? ' active' : '') + (isCustom ? ' custom' : '');
    btn.dataset.preset = key;
    btn.title = (p.fontFamily || '') + (isCustom ? ' — saved by you' : '');

    const sample = document.createElement('span');
    sample.className = 'preset-sample';
    sample.textContent = 'Aa';
    sample.style.fontFamily = '"' + (p.fontFamily || 'Montserrat') + '", sans-serif';
    sample.style.fontWeight = String(p.fontWeight || 700);
    sample.style.color = p.accentColor || p.color || '#fff';

    const label = document.createElement('span');
    label.className = 'preset-label';
    label.textContent = p.label || key;

    btn.appendChild(sample);
    btn.appendChild(label);

    btn.addEventListener('click', function () { applyPreset(key, p); });

    if (isCustom) {
      const del = document.createElement('span');
      del.className = 'preset-del';
      del.textContent = '\u00d7';
      del.title = 'Delete this preset';
      del.addEventListener('click', function (e) {
        e.stopPropagation();
        if (!window.confirm('Delete the preset "' + (p.label || key) + '"?')) return;
        delete state.customPresets[key];
        saveCustomPresets(function () { renderPresets(); });
      });
      btn.appendChild(del);
    }
    return btn;
  }

  function renderPresets() {
    const wrap = $('presets');
    if (!wrap) return;
    wrap.textContent = '';
    let shown = 0;
    Object.keys(D.PRESETS).forEach(function (key) {
      const p = D.PRESETS[key];
      if (!presetMatches(key, p, false)) return;
      wrap.appendChild(makePresetChip(key, p, false));
      shown++;
    });
    Object.keys(state.customPresets || {}).forEach(function (key) {
      const p = state.customPresets[key];
      if (!presetMatches(key, p, true)) return;
      wrap.appendChild(makePresetChip(key, p, true));
      shown++;
    });
    $('presetsEmpty').hidden = shown > 0;
  }

  function buildPresets() {
    loadCustomPresets(renderPresets);

    $('presetSearch').addEventListener('input', function () {
      state.presetQuery = $('presetSearch').value;
      renderPresets();
    });

    Array.prototype.forEach.call($('presetFilter').querySelectorAll('.seg-btn'), function (b) {
      b.addEventListener('click', function () {
        state.presetFilter = b.dataset.filter;
        Array.prototype.forEach.call($('presetFilter').querySelectorAll('.seg-btn'), function (x) {
          x.classList.toggle('active', x === b);
        });
        renderPresets();
      });
    });

    $('presetNew').addEventListener('click', function () {
      $('presetNewRow').hidden = !$('presetNewRow').hidden;
      if (!$('presetNewRow').hidden) {
        $('presetName').value = '';
        $('presetName').focus();
      }
    });
    $('presetCancel').addEventListener('click', function () {
      $('presetNewRow').hidden = true;
    });

    function commitPreset() {
      const name = ($('presetName').value || '').trim();
      if (!name) { $('presetName').focus(); return; }
      const key = 'mine-' + Date.now().toString(36);
      const snapshot = Object.assign({}, state.style, { label: name, preset: key });
      delete snapshot.sync;
      delete snapshot.langPref;
      state.customPresets[key] = snapshot;
      state.style.preset = key;
      saveCustomPresets(function () {
        $('presetNewRow').hidden = true;
        renderPresets();
        renderControls();
        save(true);
      });
    }
    $('presetSave').addEventListener('click', commitPreset);
    $('presetName').addEventListener('keydown', function (e) {
      if (e.key === 'Enter') { e.preventDefault(); commitPreset(); }
      if (e.key === 'Escape') { $('presetNewRow').hidden = true; }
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
    const flt = state.filters;
    const buckets = WEIGHT_BUCKETS.filter(function (b) { return flt.weights.indexOf(b.id) !== -1; });

    function weightOk(f) {
      if (!buckets.length) return true;
      const ws = f.w || [];
      return buckets.some(function (b) {
        return ws.some(function (w) { return w >= b.min && w <= b.max; });
      });
    }

    const rows = (state.fonts || [])
      .filter(function (f) {
        if (q && f.f.toLowerCase().indexOf(q) === -1) return false;
        if (flt.cat !== 'all' && f.c !== flt.cat) return false;
        if (flt.favOnly && !favSet.has(f.f)) return false;
        return weightOk(f);
      })
      .sort(function (a, b) {
        const fa = favSet.has(a.f) ? 0 : 1, fb = favSet.has(b.f) ? 0 : 1;
        if (fa !== fb) return fa - fb;
        if (flt.sort === 'az') return a.f.localeCompare(b.f);
        if (flt.sort === 'weights') return (b.w || []).length - (a.w || []).length;
        return a.p - b.p;
      })
      .slice(0, 120);

    list.innerHTML = '';
    if (!rows.length) {
      const empty = document.createElement('div');
      empty.className = 'font-empty';
      empty.textContent = 'No font matches the search and filters';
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

  function saveFilters() {
    const obj = {};
    obj[FILTER_KEY] = state.filters;
    chrome.storage.local.set(obj);
  }

  function activeFilterCount() {
    const f = state.filters;
    return (f.cat !== 'all' ? 1 : 0) + f.weights.length + (f.favOnly ? 1 : 0) + (f.sort !== 'popular' ? 1 : 0);
  }

  function chipEl(label, on, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'chip' + (on ? ' on' : '');
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }

  function paintFilters() {
    const cats = ['all'].concat(
      (state.fonts || []).map(function (f) { return f.c; })
        .filter(function (c, i, a) { return c && a.indexOf(c) === i; })
        .sort()
    );

    const catBox = $('catChips');
    catBox.innerHTML = '';
    cats.forEach(function (c) {
      catBox.appendChild(chipEl(c === 'all' ? 'Any' : c, state.filters.cat === c, function () {
        state.filters.cat = c;
        saveFilters(); paintFilters(); renderFontList();
      }));
    });

    const wBox = $('weightChips');
    wBox.innerHTML = '';
    wBox.appendChild(chipEl('Any', state.filters.weights.length === 0, function () {
      state.filters.weights = [];
      saveFilters(); paintFilters(); renderFontList();
    }));
    WEIGHT_BUCKETS.forEach(function (b) {
      const on = state.filters.weights.indexOf(b.id) !== -1;
      wBox.appendChild(chipEl(b.label, on, function () {
        const i = state.filters.weights.indexOf(b.id);
        if (i === -1) state.filters.weights.push(b.id);
        else state.filters.weights.splice(i, 1);
        saveFilters(); paintFilters(); renderFontList();
      }));
    });
    wBox.appendChild(chipEl('Favourites only', state.filters.favOnly, function () {
      state.filters.favOnly = !state.filters.favOnly;
      saveFilters(); paintFilters(); renderFontList();
    }));

    const sBox = $('sortChips');
    sBox.innerHTML = '';
    SORTS.forEach(function (o) {
      sBox.appendChild(chipEl(o.label, state.filters.sort === o.id, function () {
        state.filters.sort = o.id;
        saveFilters(); paintFilters(); renderFontList();
      }));
    });

    const n = activeFilterCount();
    $('filterCount').textContent = n ? String(n) : '';
    $('filterCount').hidden = !n;
    $('filterSummary').textContent = n ? n + ' filter' + (n === 1 ? '' : 's') + ' active' : 'no filters';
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
  /* ------------------------------------------------------------------- preview */

  /* The preview is a live miniature of the overlay: it asks the content script what it is showing
   * right now and redraws that, so the box always matches the real captions, settings included. */

  /** The service worker owns tab access, so ask it for whatever tab is showing captions. */
  function fetchSnapshot() {
    return new Promise(function (resolve) {
      chrome.runtime.sendMessage({ type: 'wp:snapshot-request' }, function (res) {
        void chrome.runtime.lastError;
        resolve(res && res.ok ? res.snapshot : null);
      });
    });
  }

  function previewMessage(text) {
    const block = $('previewBlock');
    block.innerHTML = '';
    const msg = document.createElement('div');
    msg.className = 'preview-empty';
    msg.textContent = text;
    block.appendChild(msg);
  }

  function ensurePreviewCss() {
    if (document.getElementById('prev-overlay-css')) return;
    const el = document.createElement('style');
    el.id = 'prev-overlay-css';
    el.textContent = C.overlayCss('.prev-root').join('');
    document.head.appendChild(el);
  }

  function drawLive(snap) {
    const box = $('preview');
    if (!box) return;                 // the preview panel no longer exists
    const label = $('previewLabel');

    if (!snap || !snap.ok) {
      box.classList.add('empty');
      label.textContent = 'no video';
      return previewMessage('Open a YouTube video with captions');
    }
    if (!snap.rows || !snap.rows.length) {
      box.classList.add('empty');
      const why = snap.stage === 'loading' ? 'loading captions...'
        : snap.stage === 'master-off' ? 'switched off'
        : snap.stage === 'page-type-off' ? 'off on this page type'
        : 'no captions on this video';
      label.textContent = why;
      return previewMessage(why);
    }

    box.classList.remove('empty');
    label.textContent = snap.track || 'live captions';

    ensurePreviewCss();

    const st = snap.style || state.style;
    const boxW = box.clientWidth || (box.parentElement && box.parentElement.clientWidth) || 320;

    ensurePreviewCss();

    // never draw against a fallback face: wait for the real one (bounded), then draw once
    const fontKey = (st.fontFamily || '') + ':' + (st.fontWeight || 700);
    if (st.fontFamily && !previewLoaded.has(fontKey)) {
      loadFontForPreview(st.fontFamily, st.fontWeight || 700).then(function () { renderPreview(); }, function () {});
      if (!document.querySelector('#previewBlock .wp-line')) previewMessage('loading ' + st.fontFamily + '...');
      return;
    }

    /* Each row is cut to the width of this box, so a long line continues on the next line instead of
       wrapping underneath itself or shrinking. Same splitter the page uses, measured here. */
    function buildBlock(measure, limit) {
      const el = document.createElement('div');
      el.className = 'wp-block';
      const idx = typeof snap.wordIndex === 'number' ? snap.wordIndex : -1;
      snap.rows.forEach(function (row) {
        const pieces = cutWords(row.words, measure, limit);
        let offset = 0;
        pieces.forEach(function (piece) {
          const line = document.createElement('div');
          line.className = 'wp-line' + (row.active ? '' : ' wp-idle');
          line.style.cssText = cssFor(st);
          const base = offset;
          offset += piece.length;
          piece.forEach(function (w, i) {
            const span = document.createElement('span');
            span.className = 'wp-w';
            span.textContent = w;
            if (row.active) {
              if (base + i === idx) span.classList.add('wp-cur');
              else if (base + i > idx && st.hideUpcoming) span.classList.add('wp-hid');
            }
            line.appendChild(span);
            if (i < piece.length - 1) line.appendChild(document.createTextNode(' '));
          });
          el.appendChild(line);
        });
      });
      return el;
    }

    function cutWords(words, measure, limit) {
      if (!limit || words.length < 2) return [words];
      const cue = { words: words.map(function (t) { return { t: t }; }), text: words.join(' ') };
      const rows = C.splitCuesToWidth([cue], measure, limit);
      return rows.map(function (r) { return r.words.map(function (w) { return w.t; }); });
    }

    const block = $('previewBlock');
    block.innerHTML = '';

    // drawn 1:1 at the configured font size — no scaling, so what you measure is what you get
    const root = document.createElement('div');
    root.className = 'prev-root prev-plain';
    root.style.width = (boxW - 4) + 'px';
    root.style.setProperty('--wp-accent', st.accentColor || '#FFD400');
    root.style.setProperty('--wp-anim', (st.animMs || 180) + 'ms');
    root.style.setProperty('--wp-drop', C.dropShadowFilter(st));
    block.appendChild(root);

    // a hidden line in the same style, used to measure how wide each candidate row paints
    const probe = document.createElement('div');
    probe.className = 'wp-line prev-measure';
    probe.setAttribute('aria-hidden', 'true');
    probe.style.cssText = cssFor(st);
    root.appendChild(probe);
    const limit = Math.max(60, boxW - 10);
    const measure = function (text) {
      probe.textContent = text;
      return probe.getBoundingClientRect().width;
    };

    root.appendChild(buildBlock(measure, limit));

    // the box has a fixed height in CSS, so nothing here resizes it
  }

  /** The live preview panel is gone: the caption box and its snapshot loop were removed. */
  function renderPreview() {
    return;
  }

  function startPreviewLoop() {
    if (state.previewTimer) { clearInterval(state.previewTimer); state.previewTimer = null; }
  }

  /* ---------------------------------------------------------------------- sync */

  function syncTotalFor(anim) {
    const sync = state.style.sync || {};
    const byAnim = sync.byAnim || {};
    return (Number(byAnim[anim]) || 0) + (Number(sync.global) || 0);
  }

  /** Store the trim against the animation that is currently selected. */
  function setSyncTrim(ms) {
    const anim = state.style.animation || 'karaoke';
    const clamped = Math.max(-400, Math.min(400, Math.round(ms)));
    const sync = Object.assign({ global: 0, byAnim: {} }, state.style.sync || {});
    sync.byAnim = Object.assign({}, sync.byAnim);
    sync.byAnim[anim] = clamped;
    setStyle({ sync: sync }, true);
    paintSync();
  }

  /** Resync: every animation back to its computed perfect timing (zero trim). */
  function resyncSync() {
    const sync = Object.assign({ global: 0, byAnim: {} }, state.style.sync || {});
    sync.global = 0;
    sync.byAnim = Object.assign({}, sync.byAnim);
    for (const a of ['karaoke', 'typewriter', 'pop', 'slide', 'bounce', 'none']) sync.byAnim[a] = 0;
    setStyle({ sync: sync, animMs: state.style.animMs }, true);
    paintSync();
  }

  function showLocalStatus(text) {
    const el = $('localStatus');
    if (!el) return;
    el.hidden = !text;
    el.textContent = text || '';
  }

  /* ---- speech model download bar ------------------------------------------------ */

  function fmtMb(bytes) {
    return (bytes / 1048576).toFixed(1) + ' MB';
  }

  function paintDownload(state) {
    const wrap = $('dlWrap');
    if (!wrap) return;
    if (!state) { wrap.hidden = true; return; }
    wrap.hidden = false;
    wrap.classList.toggle('done', !!state.done);
    wrap.classList.toggle('err', !!state.error);
    $('dlLabel').textContent = state.error ? 'Model download failed'
      : (state.done ? 'Speech model ready' : (state.label || 'Downloading speech model'));
    $('dlPct').textContent = state.error ? '!' : (state.pct || 0) + '%';
    $('dlFill').style.width = Math.max(0, Math.min(100, state.pct || 0)) + '%';
    $('dlBytes').textContent = state.error ? String(state.error).slice(0, 90)
      : (state.total ? fmtMb(state.loaded || 0) + ' of ' + fmtMb(state.total) + (state.file ? '  ' + state.file : '')
                     : (state.done ? '' : 'starting…'));
  }

  /* ---- which model is actually running ------------------------------------------- */

  const MODEL_LABELS = {
    parakeet: 'Parakeet TDT 0.6B EN',
    moonshine: 'Moonshine tiny (fallback)',
    none: 'No model loaded yet'
  };

  function paintModel(status) {
    const line = $('modelLine');
    if (!line) return;
    const s = status || {};
    const engine = s.engine && MODEL_LABELS[s.engine] ? s.engine : 'none';
    line.hidden = false;

    let state = 'off';
    let detail = 'starts with the first video';
    if (engine === 'parakeet' && s.parakeetReady) {
      state = 'ready';
      detail = (s.backend || 'parakeet/webgpu').indexOf('webgpu') >= 0 ? 'WebGPU · ready' : 'ready';
    } else if (engine === 'moonshine') {
      state = 'fallback';
      detail = 'no WebGPU adapter · streaming';
    } else if (!s.parakeetReady && s.download && !s.download.done) {
      state = 'loading';
      detail = 'downloading ' + (s.download.pct || 0) + '%';
    }
    line.className = 'model-line ' + state;
    $('modelName').textContent = 'Model: ' + MODEL_LABELS[engine] + ' · ' + detail;
  }

  function syncDownloadBar() {
    try {
      chrome.runtime.sendMessage({ source: 'wp-content', type: 'wp:whisper-status' }, function (res) {
        void chrome.runtime.lastError;
        paintModel(res);
        const dl = res && res.download;
        if (!dl) { paintDownload(null); return; }
        if (dl.error) paintDownload({ pct: 0, error: dl.error });
        else if (dl.done || dl.pct >= 100) paintDownload({ pct: 100, done: true, label: 'Speech model ready' });
        else paintDownload(dl);
      });
    } catch (e) { /* ignore */ }
  }

  // read-only handle so the download bar can be exercised without waiting on a 640 MB fetch
  globalThis.__wordpunchPopup = { paintDownload: function (s) { paintDownload(s); } };

  function watchDownloads() {
    chrome.runtime.onMessage.addListener(function (msg) {
      if (!msg || msg.source !== 'wp-offscreen') return;
      if (msg.type === 'wp:whisper-progress' && msg.total) {
        paintDownload({ pct: msg.pct || 0, loaded: msg.loaded, total: msg.total, file: (msg.file || '').split('/').pop() });
      } else if (msg.type === 'wp:whisper-ready') {
        syncDownloadBar();
        paintDownload({ pct: 100, done: true, label: 'Speech model ready' });
        setTimeout(function () { paintDownload(null); }, 2500);
      } else if (msg.type === 'wp:whisper-error') {
        paintDownload({ pct: 0, error: msg.error || 'unknown error' });
      }
    });
  }

  function paintSync() {
    const anim = state.style.animation || 'karaoke';
    const meta = (D.ANIMATIONS || []).filter(function (a) { return a.id === anim; })[0];
    $('syncAnim').textContent = meta ? String(meta.label).split(' (')[0] : anim;
  }

  /* -------------------------------------------------------------------- status */

  function paintStatus(st) {
    // The popup no longer prints video status; the language list still needs the report.
    buildLanguageOptions(st);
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
    document.addEventListener('input', function (e) {
      if (e.target && e.target.type === 'range') paintRangeFill(e.target);
    });
    $('enabled').addEventListener('change', function (e) { setStyle({ enabled: e.target.checked }, true); });
    $('videosOn').addEventListener('change', function (e) { setStyle({ videosOn: e.target.checked }, true); });
    $('shortsOn').addEventListener('change', function (e) { setStyle({ shortsOn: e.target.checked }, true); });
    $('uppercase').addEventListener('change', function (e) { setStyle({ uppercase: e.target.checked }); });
    $('dropStutter').addEventListener('change', function (e) {
      setStyle({ dropStutter: e.target.checked });
      paintReanimRow(e.target.checked);
    });
    $('reanimStutter').addEventListener('change', function (e) { setStyle({ reanimStutter: e.target.checked }); });
    $('dropFillers').addEventListener('change', function (e) { setStyle({ dropFillers: e.target.checked }); });
    $('hideUpcoming').addEventListener('change', function (e) { setStyle({ hideUpcoming: e.target.checked }); });
    $('recoverSwears').addEventListener('change', function (e) {
      setStyle({ recoverSwears: e.target.checked });
      paintContextRow({ recoverSwears: e.target.checked });
    });
    $('recoverFromContext').addEventListener('change', function (e) {
      setStyle({ recoverFromContext: e.target.checked });
    });
    $('showSoundTags').addEventListener('change', function (e) { setStyle({ showSoundTags: e.target.checked }, true); });
    $('breakOnCapital').addEventListener('change', function (e) { setStyle({ breakOnCapital: e.target.checked }, true); });
    $('nsfwHighlight').addEventListener('input', function (e) { setStyle({ nsfwHighlight: e.target.value }); });
    $('localCaptions').addEventListener('change', function (e) {
      $('nsfwColourRow').hidden = !e.target.checked;
      $('localNote').hidden = !e.target.checked;
      setStyle({ localCaptions: e.target.checked }, true);
      showLocalStatus(e.target.checked ? 'Preparing local captions...' : 'Local captions off');
    });
    chrome.runtime.onMessage.addListener(function (msg) {
      if (!msg || msg.source !== 'wp-offscreen') return;
      if (msg.type === 'wp:whisper-progress' && msg.total) {
        showLocalStatus('Downloading model ' + msg.pct + '% (' + Math.round(msg.total / 1048576) + ' MB)');
      } else if (msg.type === 'wp:whisper-ready') {
        syncDownloadBar();
        showLocalStatus('Model ready - listening to the video');
      } else if (msg.type === 'wp:whisper-error') {
        showLocalStatus('Local captions error: ' + String(msg.error).slice(0, 80));
      }
    });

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
      ['linesShown', 'linesShown', Number],
      ['shadowX', 'shadowX', Number],
      ['shadowY', 'shadowY', Number],
      ['shadowBlur', 'shadowBlur', Number],
      ['shadowOpacity', 'shadowOpacity', Number]
    ];
    ranged.forEach(function (pair) {
      $(pair[0]).addEventListener('input', function (e) {
        const patch = {};
        patch[pair[1]] = pair[2](e.target.value);
        setStyle(patch);
      });
    });

    ['color', 'outlineColor', 'accentColor', 'shadowColor'].forEach(function (id) {
      $(id).addEventListener('input', function (e) {
        const patch = {};
        patch[id] = e.target.value;
        setStyle(patch);
      });
    });

    $('shadowOn').addEventListener('change', function () {
      setStyle({ shadowOn: $('shadowOn').checked });
      $('shadowBody').hidden = !$('shadowOn').checked;
    });

    /* The font list is a dropdown: it opens on demand and collapses again, so the panel below it is
       reachable without scrolling through 1,800 names. */
    function paintFontOpen() {
      const body = $('fontBody');
      const open = state.fontOpen;
      body.hidden = !open;
      $('fontHead').setAttribute('aria-expanded', String(open));
      $('fontCaret').innerHTML = open ? '&#9662;' : '&#9656;';
    }
    $('fontHead').addEventListener('click', function () {
      state.fontOpen = !state.fontOpen;
      try { localStorage.setItem('wp.fontOpen', state.fontOpen ? '1' : '0'); } catch (e) { /* ignore */ }
      paintFontOpen();
    });
    $('fontHead').addEventListener('keydown', function (e) {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('fontHead').click(); }
    });
    state.fontOpen = (function () {
      try { return localStorage.getItem('wp.fontOpen') === '1'; } catch (e) { return false; }
    })();
    paintFontOpen();

    $('fontSearch').addEventListener('input', function () { renderFontList(); });

    $('filterToggle').addEventListener('click', function (e) {
      e.stopPropagation();
      const panel = $('filterPanel');
      panel.hidden = !panel.hidden;
      $('filterToggle').setAttribute('aria-expanded', String(!panel.hidden));
    });
    $('filterClear').addEventListener('click', function () {
      state.filters = { cat: 'all', weights: [], sort: 'popular', favOnly: false };
      saveFilters(); paintFilters(); renderFontList();
    });
    document.addEventListener('click', function (e) {
      const panel = $('filterPanel');
      if (panel.hidden) return;
      if (panel.contains(e.target) || $('filterToggle').contains(e.target)) return;
      panel.hidden = true;
      $('filterToggle').setAttribute('aria-expanded', 'false');
    });
    paintFilters();
    $('favToggle').addEventListener('click', function () { toggleFav(state.style.fontFamily); });

    paintVersion();
    paintSync();

    $('resync').addEventListener('click', function () {
      const b = $('resync');
      b.classList.remove('spin');
      void b.offsetWidth;
      b.classList.add('spin');
      resyncSync();
    });

    $('reload').addEventListener('click', function () {
      const btn = $('reload');
      btn.classList.remove('spin');
      void btn.offsetWidth;
      btn.classList.add('spin');
      chrome.tabs.query({ active: true, currentWindow: true }, function (tabs) {
        const tab = tabs && tabs[0];
        if (!tab) return;
        chrome.tabs.sendMessage(tab.id, { type: 'wp:reload' }, function () {
          if (chrome.runtime.lastError) chrome.tabs.reload(tab.id);
          setTimeout(refreshStatus, 900);
        });
      });
    });
  }

  async function boot() {
    buildPresets();
    buildAnimations();
    bind();

    chrome.storage.local.get([STYLE_KEY, FAV_KEY, FILTER_KEY], async function (data) {
      state.style = D.withDefaults(data && data[STYLE_KEY]);
      state.favs = (data && data[FAV_KEY]) || [];
      if (data && data[FILTER_KEY]) {
        state.filters = Object.assign({ cat: 'all', weights: [], sort: 'popular', favOnly: false }, data[FILTER_KEY]);
      }
      await loadFonts().catch(function () { state.fonts = []; });
      paintFilters();   // categories only exist once the catalogue is loaded
      renderControls();
      renderFontList();
      loadFontForPreview(state.style.fontFamily, state.style.fontWeight).then(function () {
        renderPreview();
        startPreviewLoop();
      });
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
