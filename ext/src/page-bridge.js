/* WordPunch — page-world bridge.
 * Runs in the MAIN world so it can read YouTube's own player response, which the isolated
 * content-script world cannot see. It captures the response from ytInitialPlayerResponse and
 * from every /youtubei/v1/player fetch or XHR, then answers a request event with just the
 * caption-track metadata the content script needs.
 */
(function () {
  if (window.__wordpunchBridge) return;
  window.__wordpunchBridge = true;

  const MAX_AGE_MS = 10 * 60 * 1000;
  let latest = null;

  function remember(pr, via) {
    try {
      if (!pr || typeof pr !== 'object') return;
      const details = pr.videoDetails || {};
      const videoId = details.videoId;
      if (!videoId) return;
      latest = { pr: pr, videoId: videoId, via: via, ts: Date.now() };
    } catch (e) { /* ignore */ }
  }

  function current() {
    if (window.ytInitialPlayerResponse) {
      const pr = window.ytInitialPlayerResponse;
      const id = pr && pr.videoDetails && pr.videoDetails.videoId;
      if (id && (!latest || latest.videoId !== id)) remember(pr, 'initial');
    }
    return latest;
  }

  function payload() {
    const l = current();
    if (!l) return null;
    if (Date.now() - l.ts > MAX_AGE_MS) return null;
    const pr = l.pr;
    const renderer = (pr.captions && pr.captions.playerCaptionsTracklistRenderer) || {};
    const tracks = (renderer.captionTracks || []).map(function (t) {
      return {
        baseUrl: t.baseUrl,
        languageCode: t.languageCode,
        kind: t.kind || '',
        vssId: t.vssId || '',
        name: (t.name && (t.name.simpleText || (t.name.runs || []).map(function (r) { return r.text; }).join(''))) || ''
      };
    });
    return {
      videoId: l.videoId,
      via: l.via,
      title: (pr.videoDetails && pr.videoDetails.title) || '',
      lengthSeconds: Number((pr.videoDetails && pr.videoDetails.lengthSeconds) || 0),
      isLive: !!(pr.videoDetails && pr.videoDetails.isLiveContent),
      playability: (pr.playabilityStatus && pr.playabilityStatus.status) || '',
      audioTracks: (renderer.audioTracks || []).length,
      tracks: tracks
    };
  }

  /* ---- capture: fetch ---- */
  const nativeFetch = window.fetch;
  if (typeof nativeFetch === 'function') {
    window.fetch = function () {
      const args = arguments;
      const result = nativeFetch.apply(this, args);
      try {
        const url = typeof args[0] === 'string' ? args[0] : (args[0] && args[0].url) || '';
        if (url.indexOf('/youtubei/v1/player') !== -1) {
          result.then(function (res) {
            try {
              res.clone().json().then(function (j) { remember(j, 'fetch'); }).catch(function () {});
            } catch (e) {}
          }).catch(function () {});
        } else if (url.indexOf('/youtubei/v1/get_transcript') !== -1) {
          result.then(function (res) {
            try {
              res.clone().text().then(function (t) { noteTranscriptText(t); }).catch(function () {});
            } catch (e) {}
          }).catch(function () {});
        } else if (url.indexOf('/api/timedtext') !== -1) {
          result.then(function (res) {
            try {
              res.clone().text().then(function (t) { noteTimedText(t); }).catch(function () {});
            } catch (e) {}
          }).catch(function () {});
        }
      } catch (e) {}
      return result;
    };
  }

  /* ---- capture: XHR ---- */
  try {
    const open = XMLHttpRequest.prototype.open;
    const send = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function (method, url) {
      try { this.__wordpunchUrl = url; } catch (e) {}
      return open.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function () {
      const self = this;
      try {
        const u = String(self.__wordpunchUrl || '');
        if (u.indexOf('/youtubei/v1/player') !== -1) {
          self.addEventListener('load', function () {
            try { remember(JSON.parse(self.responseText), 'xhr'); } catch (e) {}
          });
        } else if (u.indexOf('/youtubei/v1/get_transcript') !== -1) {
          self.addEventListener('load', function () {
            try { noteTranscriptText(self.responseText); } catch (e) {}
          });
        } else if (u.indexOf('/api/timedtext') !== -1) {
          self.addEventListener('load', function () {
            try { noteTimedText(self.responseText); } catch (e) {}
          });
        }
      } catch (e) {}
      return send.apply(this, arguments);
    };
  } catch (e) {}

  /* ---- transcript ---- *
   * A forged /youtubei/v1/get_transcript POST is refused with 400 "Precondition check failed",
   * and the old timedtext endpoint answers 200 with an empty body. So we let YouTube make its own
   * request: open the transcript panel, capture the response through the fetch/XHR hooks above,
   * and parse that. YouTube's request carries whatever token it wants; we never fake one.
   */

  let capture = null; // {videoId, ts, cues}
  let weOpenedPanel = false;
  let ttCapture = null; // {videoId, ts, text} — the player's own caption track, millisecond timing

  function noteTimedText(text) {
    if (!text || text.trim().length < 40) return;
    ttCapture = { videoId: currentVideoId(), ts: Date.now(), text: text };
  }

  function currentVideoId() {
    try {
      const q = new URLSearchParams(location.search).get('v');
      if (q) return q;
      const m = location.pathname.match(/\/shorts\/([A-Za-z0-9_-]{6,})/);
      if (m) return m[1];
    } catch (e) { /* ignore */ }
    const l = current();
    return (l && l.videoId) || '';
  }

  function collectCues(root, out) {
    if (!root || typeof root !== 'object') return;
    if (Array.isArray(root)) {
      for (const item of root) collectCues(item, out);
      return;
    }
    if (root.transcriptCueRenderer) {
      const r = root.transcriptCueRenderer;
      const cue = r.cue || {};
      const text = cue.simpleText || (cue.runs || []).map(function (x) { return x.text; }).join('');
      const start = Number(r.startOffsetMs || 0);
      const dur = Number(r.durationMs || 0);
      if (text && text.trim()) out.push([start, dur, text.trim()]);
    }
    for (const key in root) collectCues(root[key], out);
  }

  function noteTranscriptText(text) {
    try {
      const cues = [];
      collectCues(JSON.parse(text), cues);
      if (cues.length) {
        capture = { videoId: currentVideoId(), ts: Date.now(), cues: cues };
      }
    } catch (e) { /* not JSON we care about */ }
  }

  function transcriptButton() {
    return document.querySelector('ytd-video-description-transcript-section-renderer button') ||
      document.querySelector('button[aria-label*="ranscript" i]');
  }

  function closePanel() {
    const btn = document.querySelector('ytd-engagement-panel-title-header-renderer #visibility-button button') ||
      document.querySelector('ytd-engagement-panel-title-header-renderer button[aria-label*="lose" i]');
    if (btn) {
      try { btn.click(); } catch (e) { /* ignore */ }
    }
  }

  async function openTranscript() {
    let btn = transcriptButton();
    if (!btn) {
      const expand = document.querySelector('ytd-watch-metadata #expand') ||
        document.querySelector('#description-inline-expander #expand') ||
        document.querySelector('tp-yt-paper-button#expand');
      if (expand) {
        try { expand.click(); } catch (e) { /* ignore */ }
        await new Promise(function (r) { setTimeout(r, 700); });
      }
      btn = transcriptButton();
    }
    if (!btn) return false;
    weOpenedPanel = true;
    try { btn.click(); } catch (e) { return false; }
    return true;
  }

  async function getTranscript() {
    const id = currentVideoId();
    if (capture && capture.videoId === id && Date.now() - capture.ts < 300000) {
      return { cues: capture.cues, cached: true };
    }
    if (!(await openTranscript())) return null;
    const deadline = Date.now() + 9000;
    while (Date.now() < deadline) {
      if (capture && capture.videoId === id) {
        if (weOpenedPanel) {
          weOpenedPanel = false;
          setTimeout(closePanel, 400);
        }
        return { cues: capture.cues, cached: false };
      }
      await new Promise(function (r) { setTimeout(r, 250); });
    }
    return null;
  }

  /* ---- answer requests ---- */
  document.addEventListener('wordpunch:request-tracks', function () {
    let detail;
    try { detail = JSON.stringify(payload()); } catch (e) { detail = 'null'; }
    document.dispatchEvent(new CustomEvent('wordpunch:tracks', { detail: detail }));
  });

  /* The audio-only streams, so WordPunch can listen ahead of playback instead of waiting for the
     audio to arrive. Only the fields needed to fetch byte ranges are passed across. */
  document.addEventListener('wordpunch:request-audio', function () {
    let detail = 'null';
    try {
      const l = current();
      const pr = l && l.pr;
      const formats = (pr && pr.streamingData && pr.streamingData.adaptiveFormats) || [];
      const audio = formats.filter(function (f) {
        return f && /^audio\//.test(String(f.mimeType || ''));
      }).map(function (f) {
        return {
          itag: f.itag,
          mimeType: f.mimeType,
          bitrate: f.bitrate,
          url: f.url || '',
          initRange: (f.initRange && f.initRange.start != null) ? (f.initRange.start + '-' + f.initRange.end) : '',
          indexRange: (f.indexRange && f.indexRange.start != null) ? (f.indexRange.start + '-' + f.indexRange.end) : ''
        };
      });
      detail = JSON.stringify({ videoId: l ? l.videoId : '', formats: audio });
    } catch (e) { /* leave it null */ }
    document.dispatchEvent(new CustomEvent('wordpunch:audio', { detail: detail }));
  });

  document.addEventListener('wordpunch:request-timedtext', function () {
    const id = currentVideoId();
    let detail = 'null';
    if (ttCapture && ttCapture.videoId === id) {
      try {
        detail = JSON.stringify({ text: ttCapture.text, ageMs: Date.now() - ttCapture.ts });
      } catch (e) { detail = 'null'; }
    }
    document.dispatchEvent(new CustomEvent('wordpunch:timedtext', { detail: detail }));
  });

  document.addEventListener('wordpunch:request-transcript', function () {
    getTranscript().then(function (result) {
      let detail = 'null';
      try { detail = JSON.stringify(result); } catch (e) { /* ignore */ }
      document.dispatchEvent(new CustomEvent('wordpunch:transcript', { detail: detail }));
    }).catch(function () {
      document.dispatchEvent(new CustomEvent('wordpunch:transcript', { detail: 'null' }));
    });
  });
})();
