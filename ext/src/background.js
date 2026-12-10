/* WordPunch — service worker. Mirrors the style between chrome.storage and the local server. */
const SERVER = 'http://127.0.0.1:8799';
const KEY = 'wpStyle';

async function postStyle(style) {
  try {
    await fetch(SERVER + '/style', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ style: style, updatedAt: style && style._updatedAt ? style._updatedAt : Date.now() })
    });
    return true;
  } catch (e) {
    return false;
  }
}

async function pullStyle() {
  try {
    const res = await fetch(SERVER + '/style', { cache: 'no-store' });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || !data.style) return null;
    const local = await chrome.storage.local.get([KEY]);
    const localAt = (local && local[KEY] && local[KEY]._updatedAt) || 0;
    const remoteAt = data.updatedAt || 0;
    if (remoteAt > localAt) {
      const merged = Object.assign({}, data.style, { _updatedAt: remoteAt });
      const obj = {};
      obj[KEY] = merged;
      await chrome.storage.local.set(obj);
      return merged;
    }
    return (local && local[KEY]) || null;
  } catch (e) {
    return null;
  }
}

let whisperTabId = null;

chrome.runtime.onMessage.addListener(function (msg, sender, respond) {
  if (msg && msg.source === 'wp-offscreen') {
    // progress/errors to the popup, words to the tab that is being transcribed
    if (msg.type === 'wp:whisper-words' || msg.type === 'wp:whisper-progress' || msg.type === 'wp:whisper-ready') {
      const to = whisperTabId;
      if (to != null) {
        chrome.tabs.sendMessage(to, msg, function () { void chrome.runtime.lastError; });
      }
      if (msg.type === 'wp:whisper-words') return false;
    }
    if (msg.type !== 'wp:whisper-words') {
      chrome.runtime.sendMessage(msg, function () { void chrome.runtime.lastError; });
    }
    return false;
  }

  if (!msg) return;
  /* ---- local captions: the offscreen document runs Whisper, the tab that asked gets the words ---- */

  async function ensureOffscreen() {
    const existing = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT']
    }).catch(function () { return []; });
    if (existing && existing.length) return true;
    try {
      await chrome.offscreen.createDocument({
        url: 'offscreen.html',
        reasons: ['WORKERS'],
        justification: 'Transcribe video audio locally with Whisper to generate captions.'
      });
      return true;
    } catch (e) {
      return String(e && e.message || '').indexOf('single offscreen') !== -1;
    }
  }

  if (msg.type === 'wp:ensure-offscreen') {
    ensureOffscreen().then(function (ok) { respond({ ok: !!ok }); });
    return true;
  }

  if (msg.source === 'wp-content' && !msg.relayed &&
      (msg.type === 'wp:prefetch-set' || (msg.type && msg.type.indexOf('wp:whisper-') === 0))) {
    if (sender && sender.tab) whisperTabId = sender.tab.id;
    ensureOffscreen().then(async function (ok) {
      if (!ok) return respond({ ok: false });
      try {
        // flag it, or this same listener picks the forwarded copy up and relays it forever
        const res = await chrome.runtime.sendMessage(Object.assign({}, msg, { relayed: true }));
        respond(res || { ok: true });
      } catch (e) {
        respond({ ok: false, error: String(e && e.message || e) });
      }
    });
    return true;
  }

  if (msg.type === 'wp:snapshot-request') {
    chrome.tabs.query({ url: 'https://www.youtube.com/*' }, function (tabs) {
      const list = (tabs || []).filter(function (t) { return !t.discarded; });
      let i = 0;
      let firstAny = null;
      function next() {
        if (i >= list.length) return respond({ ok: true, snapshot: firstAny });
        const tab = list[i++];
        chrome.tabs.sendMessage(tab.id, { type: 'wp:snapshot' }, function (res) {
          if (chrome.runtime.lastError || !res || !res.ok) return next();
          if (res.rows && res.rows.length) return respond({ ok: true, snapshot: res });
          if (!firstAny) firstAny = res;   // remember a tab that answered but has nothing on screen
          next();
        });
      }
      next();
    });
    return true;
  }
  if (msg.type === 'wp:apply') {
    chrome.tabs.query({ url: 'https://www.youtube.com/*' }, function (tabs) {
      for (const tab of tabs || []) {
        chrome.tabs.sendMessage(tab.id, { type: 'wp:apply', style: msg.style }, function () {
          void chrome.runtime.lastError;
        });
      }
      respond({ ok: true, tabs: (tabs || []).length });
    });
    return true;
  }
  if (msg.type === 'wp:sync-style') {
    postStyle(msg.style).then(function (ok) { respond({ ok: ok }); });
    return true;
  }
  if (msg.type === 'wp:pull-style') {
    pullStyle().then(function (style) { respond({ style: style }); });
    return true;
  }
  if (msg.type === 'wp:server-status') {
    fetch(SERVER + '/status', { cache: 'no-store' })
      .then(function (r) { return r.json(); })
      .then(function (j) { respond({ ok: true, status: j }); })
      .catch(function () { respond({ ok: false }); });
    return true;
  }
  return false;
});

chrome.runtime.onInstalled.addListener(function () { pullStyle(); });
chrome.runtime.onStartup.addListener(function () { pullStyle(); });
