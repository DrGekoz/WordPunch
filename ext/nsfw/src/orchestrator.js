/**
 * Censored-word engine — orchestrator.
 *
 * A WordPunch port of Uncensored (github.com/La5u/Uncensored-Youtube, MIT — see THIRD_PARTY_LICENSES).
 * Everything that decides WHICH word filled a slot is the reference's own code, vendored unchanged in
 * this folder: page-hook (caption + SABR audio capture), timedtext (slot discovery), rules (measured
 * deterministic fills), text-model (language priors), audio-capture (slot windows, Whisper calls,
 * fusion), whisper-local (closed-set scoring) and acoustic-head.
 *
 * Two adaptations only, both about plumbing rather than method:
 *   1. the reference injects its page scripts with <script> tags; WordPunch declares them in the
 *      manifest instead, so this file does none of that.
 *   2. the reference is switched by its own popup modes; WordPunch's "Restore censored words" switch
 *      drives the same MODE_SETTINGS table (on = rules-first, off = off).
 *
 * WordPunch's renderer hears every accepted word on the `uncensoredWhisperResolution` window message,
 * which the reference already posts for its own caption patching.
 */
(function runWordPunchNsfwEngine() {
  'use strict';

  var root = globalThis;
  var runtime = root.browser || root.chrome;
  var sabrDecoder = root.UncensoredSabrParser && root.UncensoredSabrParser.createStreamDecoder();

  // Popup modes, exactly as the reference defines them: [rulesEnabled, whisperEnabled, whisperFirst].
  var MODE_SETTINGS = {
    off: [false, false, false],
    rules: [true, false, false],
    'rules-first': [true, true, false],
    'whisper-first': [true, true, true],
    whisper: [false, true, false]
  };

  var settings = {
    rulesEnabled: true,
    whisperEnabled: true,
    whisperFirst: false,
    acousticHead: true
  };
  var storedMode = { mode: null };
  var autoMode = 'rules-first';
  var audioEnabled = null;
  var hasCensoredSlots = null;
  var rawTrack = null;
  var activeVideoId = currentVideoId();

  if (!runtime || !runtime.runtime) return;

  /** WordPunch's switch: on means the reference's "rules-first" — deterministic fills, then Whisper. */
  function setEnabled(on) {
    storedMode.enabled = on !== false;
    applyMode(storedMode);
    updateAudioNeeded(analyzeTrack(), true);
  }

  function debugLog(message, detail) {
    try {
      if (root.localStorage && root.localStorage.getItem('uncensoredDebug') === '1') {
        console.debug('[nsfw] ' + message + (detail ? ' ' + JSON.stringify(detail) : ''));
      }
    } catch (error) { /* ignore */ }
  }

  function dispatchSettings(data) {
    var detail = Object.assign({}, settings, {
      audioEnabled: audioEnabled,
      textModel: Boolean(root.UncensoredTextModel),
      videoId: activeVideoId
    });

    root.dispatchEvent(new CustomEvent('uncensored-settings', { detail: JSON.stringify(detail) }));

    if (root.UncensoredAudioInference && root.UncensoredAudioInference.setOptions) {
      root.UncensoredAudioInference.setOptions(detail, data, data && rawTrack && rawTrack.trackId);
    }
  }

  function currentVideoId() {
    try {
      var url = new URL(root.location.href);
      var pathMatch = url.pathname.match(/^\/(?:live|shorts)\/([^/]+)/);
      if (url.pathname === '/watch') {
        var videoId = url.searchParams.get('v');
        if (videoId) return videoId;
      }
      return pathMatch ? pathMatch[1] : '';
    } catch (error) {
      return '';
    }
  }

  function syncVideo(videoId) {
    videoId = videoId || currentVideoId();
    if (videoId === activeVideoId) return false;
    activeVideoId = videoId;
    rawTrack = null;
    applyMode(storedMode);
    audioEnabled = null;
    hasCensoredSlots = null;
    if (sabrDecoder) sabrDecoder.reset();
    updateAudioNeeded();
    return true;
  }

  function updateAudioNeeded(data, forceSettings) {
    var enabled = settings.whisperEnabled && Boolean(activeVideoId) && hasCensoredSlots !== false;

    if (audioEnabled === enabled) {
      if (forceSettings) dispatchSettings(data);
      else if (data) root.UncensoredAudioInference.rememberTimedTextData(data, rawTrack.trackId, activeVideoId);
      return;
    }
    audioEnabled = enabled;
    if (!enabled && sabrDecoder) sabrDecoder.reset();
    dispatchSettings(data);
    setExtensionHostActive(enabled);
  }

  function setExtensionHostActive(active) {
    try {
      var sent = runtime.runtime.sendMessage(active ? { uncensoredActive: true } : { uncensoredIdle: true });
      if (sent && sent.catch) sent.catch(function ignoreHostStateError() {});
    } catch (error) { /* ignore */ }
  }

  function acknowledgeSabrMessage(message) {
    root.postMessage({ uncensoredSabrAck: true, messageId: message.messageId }, '*');
  }

  function localArrayBuffer(buffer) {
    if (Object.prototype.toString.call(buffer) !== '[object ArrayBuffer]') return null;
    return root.structuredClone ? root.structuredClone(buffer) : buffer.slice(0);
  }

  function decodeSabrMessage(message) {
    if (!sabrDecoder) return [];
    if (message.buffer) {
      message = Object.assign({}, message, { buffer: localArrayBuffer(message.buffer) });
      if (!message.buffer) return [];
    }
    return sabrDecoder.push(message);
  }

  function loadSettings() {
    if (!runtime.storage || !runtime.storage.local) return Promise.resolve();
    return runtime.storage.local.get({
      nsfwEnabled: true,
      mode: null,
      rulesEnabled: true,
      whisperEnabled: true,
      acousticHead: true,
      autoMode: autoMode
    }).then(function loaded(values) {
      storedMode = values;
      storedMode.enabled = values.nsfwEnabled !== false;
      autoMode = values.autoMode;
      applyMode(values);
      settings.acousticHead = values.acousticHead !== false;
    }, function keepDefaults() {});
  }

  function applyMode(values) {
    var chosen = MODE_SETTINGS[values.mode] || values.mode === 'auto';
    var mode = values.enabled === false || values.mode === 'off' ||
        !chosen && values.rulesEnabled === false && values.whisperEnabled === false ? 'off'
      : chosen ? values.mode
        : values.rulesEnabled === false ? 'whisper' : values.whisperEnabled === false ? 'rules' : 'auto';

    if (mode === 'auto') mode = MODE_SETTINGS[autoMode] ? autoMode : 'rules-first';

    settings.rulesEnabled = MODE_SETTINGS[mode][0];
    settings.whisperEnabled = MODE_SETTINGS[mode][1];
    settings.whisperFirst = MODE_SETTINGS[mode][2];
  }

  function watchSettings() {
    if (!runtime.storage || !runtime.storage.onChanged) return;
    runtime.storage.onChanged.addListener(function onSettingsChanged(changes, areaName) {
      if (areaName !== 'local') return;
      if (changes.autoMode) autoMode = changes.autoMode.newValue;
      if (!changes.nsfwEnabled && !changes.mode && !changes.acousticHead) return;

      if (changes.nsfwEnabled || changes.mode) {
        if (changes.nsfwEnabled) storedMode.enabled = changes.nsfwEnabled.newValue;
        if (changes.mode) storedMode.mode = changes.mode.newValue;
        applyMode(storedMode);
      }
      if (changes.acousticHead) settings.acousticHead = changes.acousticHead.newValue !== false;
      updateAudioNeeded(analyzeTrack(), true);
    });
  }

  watchSettings();

  function analyzeTrack() {
    var timedText = root.UncensoredTimedText;
    var audioInference = root.UncensoredAudioInference;

    if (!rawTrack || rawTrack.rulesEnabled === settings.rulesEnabled ||
        !settings.rulesEnabled && !settings.whisperEnabled ||
        !audioInference || !timedText || !timedText.collectTimedTextData) return;

    var data = timedText.collectTimedTextData(rawTrack.body, settings.rulesEnabled);
    rawTrack.rulesEnabled = settings.rulesEnabled;
    if (!data.parsed) return;
    data.captionRevision = rawTrack.captionRevision;
    debugLog('captions analyzed', { trackId: rawTrack.trackId, count: data.tokens.length });
    hasCensoredSlots = data.tokens.length > 0;
    return data;
  }

  root.addEventListener('uncensored-timedtext', function rememberTimedText(event) {
    var detail = event && event.detail;
    var track = { body: detail, trackId: '' };

    try {
      detail = JSON.parse(detail);
      if (detail.videoId && detail.videoId !== currentVideoId()) return;
      syncVideo(detail.videoId || currentVideoId());
      track = { body: detail.body, trackId: detail.trackId || '', captionRevision: detail.captionRevision };
    } catch (error) { /* the body may already be a plain object */ }

    if (typeof track.body !== 'string') return;
    rawTrack = track;
    var data = analyzeTrack();
    if (data) updateAudioNeeded(data);
  });

  root.addEventListener('uncensored-no-captions', function stopNoCaptionAudio(event) {
    var detail;
    try {
      detail = JSON.parse(event && event.detail);
    } catch (error) {
      return;
    }
    if (!detail || detail.videoId !== currentVideoId()) return;
    syncVideo(detail.videoId);
    hasCensoredSlots = false;
    updateAudioNeeded();
  });

  root.addEventListener('message', function relaySabrAudio(event) {
    var message = event && event.data;

    if (event.source !== root || !message || message.uncensoredSabrAudio !== true) return;

    if (message.videoId !== currentVideoId()) {
      acknowledgeSabrMessage(message);
      return;
    }
    if (!settings.whisperEnabled || audioEnabled !== true) {
      acknowledgeSabrMessage(message);
      return;
    }

    acknowledgeSabrMessage(message);
    try {
      var segments = decodeSabrMessage(message);
      var audioInference = root.UncensoredAudioInference;
      if (audioInference && audioInference.setSabrAudioData) {
        Promise.all(segments.map(function decodeSegment(segment) {
          return audioInference.setSabrAudioData(Object.assign({}, segment, { videoId: message.videoId }));
        })).catch(function decodeFailed() {});
      }
    } catch (error) {
      debugLog('audio stream parse failed', { error: error && (error.message || String(error)) });
    }
  });

  root.addEventListener('yt-navigate-finish', function finishNavigation() {
    syncVideo(currentVideoId());
  });

  root.addEventListener('pagehide', function releaseExtensionHost() {
    setExtensionHostActive(false);
  });

  loadSettings().then(function settingsLoaded() {
    updateAudioNeeded(analyzeTrack(), true);
  });

  root.WordPunchNsfwEngine = {
    setEnabled: setEnabled,
    settings: settings,
    videoId: function () { return activeVideoId; },
    censored: function () { return hasCensoredSlots; },
    audioOn: function () { return audioEnabled; }
  };
})();
