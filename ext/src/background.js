/* WordPunch — service worker.
 *
 * Two jobs:
 *   1. mirror the style between chrome.storage and the local server (WordPunch's own);
 *   2. host the censored-word engine's offscreen document (ported from Uncensored, MIT) and relay its
 *      Whisper requests.
 *
 * The relay is JSON-only on this browser build: `chrome.runtime.sendMessage` has no structured-clone
 * serialisation below Chrome 148, so audio arrives here already base64-encoded and is passed straight
 * through — the offscreen document decodes it before handing it to the worker's transfer list.
 */
const SERVER = 'http://127.0.0.1:8799';
const KEY = 'wpStyle';
const ENGINE_PAGE = 'nsfw/src/offscreen.html';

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

/* ---------------------------------------------------------------- censored-word engine host */

let offscreenReady = null;
let offscreenClosing = null;
const activeTabs = new Set();
let speedUpdates = Promise.resolve();

function senderTabId(sender) {
  return sender && sender.tab && sender.tab.id;
}

function ensureEngine() {
  if (offscreenClosing) return offscreenClosing.then(ensureEngine);
  if (offscreenReady) return offscreenReady;

  const url = chrome.runtime.getURL(ENGINE_PAGE);
  offscreenReady = chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] })
    .then(function createIfMissing(contexts) {
      if (contexts && contexts.length) return true;
      return chrome.offscreen.createDocument({
        url: ENGINE_PAGE,
        reasons: ['WORKERS'],
        justification: 'Run the local Whisper model that restores censored caption words.'
      }).then(function created() { return true; });
    })
    .catch(function resetEngine(error) {
      offscreenReady = null;
      throw error;
    });
  return offscreenReady;
}

function postEngine(kind, data) {
  return ensureEngine().then(function ready() {
    return chrome.runtime.sendMessage({ uncensoredOffscreen: true, kind: kind, data: data })
      .catch(function resetAfterDeliveryFailure(error) {
        offscreenReady = null;
        throw error;
      });
  });
}

function closeIdleEngine() {
  if (activeTabs.size || offscreenClosing) return;
  offscreenReady = null;
  const url = chrome.runtime.getURL(ENGINE_PAGE);
  offscreenClosing = chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] })
    .then(function closeExisting(contexts) {
      if (!contexts || !contexts.length) return;
      return chrome.runtime.sendMessage({ uncensoredOffscreen: true, kind: 'shutdown' })
        .catch(function ignoreShutdownError() {})
        .then(function closeDocument() { return chrome.offscreen.closeDocument(); });
    })
    .catch(function ignoreCloseError() {})
    .finally(function closed() { offscreenClosing = null; });
}

/** Serialised across tabs; content applies the recommendation at video start. */
function recordWhisperSpeed(data) {
  const storage = chrome.storage && chrome.storage.local;
  if (!storage || !data || !Number.isFinite(data.seconds) || data.seconds <= 0 ||
      !Number.isInteger(data.slots) || data.slots < 1) return Promise.resolve();

  // The budget is 0.74 s per window plus 0.64 s per blank (the reference's DEVELOPMENT.md).
  const sample = data.seconds / (0.74 + 0.64 * data.slots);
  const update = speedUpdates
    .then(function readSpeeds() { return storage.get({ whisperSpeed: [] }); })
    .then(function storeSpeed(values) {
      const speeds = values.whisperSpeed.concat(sample).slice(-15);
      const median = speeds.slice().sort(function ascending(a, b) { return a - b; })[Math.floor(speeds.length / 2)];
      return storage.set({
        whisperSpeed: speeds,
        autoMode: speeds.length >= 5 && median <= 1 ? 'whisper-first' : 'rules-first'
      });
    });
  speedUpdates = update.catch(function keepQueueAlive() {});
  return update;
}

/** The text model is a binary asset; send it base64 for the same serialisation reason as the audio. */
async function loadTextModel() {
  const res = await fetch(chrome.runtime.getURL('nsfw/src/models/text-model.bin'));
  if (!res.ok) throw new Error('HTTP ' + res.status);
  const bytes = new Uint8Array(await res.arrayBuffer());
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

chrome.runtime.onMessage.addListener(function (msg, sender, respond) {
  /* ---- WordPunch's own: offscreen notifications and style plumbing ---- */
  if (msg && msg.source === 'wp-offscreen') {
    chrome.runtime.sendMessage(msg, function () { void chrome.runtime.lastError; });
    return false;
  }

  if (!msg) return;

  /* ---- censored-word engine ---- */
  if (msg.uncensoredIdle) {
    activeTabs.delete(senderTabId(sender));
    closeIdleEngine();
    respond({ ok: true });
    return false;
  }

  if (msg.uncensoredActive) {
    const tabId = senderTabId(sender);
    if (typeof tabId === 'number') activeTabs.add(tabId);
    respond({ ok: true });
    return false;
  }

  if (msg.uncensoredWhisper) {
    if (msg.type === 'recordSpeed') {
      recordWhisperSpeed(msg.data).then(
        function recorded() { respond({ ok: true }); },
        function failed(error) { respond({ error: error && (error.message || String(error)) }); }
      );
      return true;
    }
    if (msg.type === 'loadTextModel') {
      loadTextModel().then(
        function loaded(buffer) { respond({ ok: true, base64: buffer }); },
        function failed(error) { respond({ error: error && (error.message || String(error)) }); }
      );
      return true;
    }
    const tabId = senderTabId(sender);
    if (typeof tabId === 'number') activeTabs.add(tabId);

    postEngine('whisper', { type: msg.type, data: msg.data }).then(
      function relayed(result) { respond(result); },
      function failed(error) { respond({ error: error && (error.message || String(error)) }); }
    );
    return true;
  }

  /* ---- style ---- */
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
          if (!firstAny) firstAny = res;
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

chrome.tabs.onRemoved.addListener(function (tabId) {
  activeTabs.delete(tabId);
  closeIdleEngine();
});

chrome.runtime.onInstalled.addListener(function () { pullStyle(); });
chrome.runtime.onStartup.addListener(function () { pullStyle(); });
