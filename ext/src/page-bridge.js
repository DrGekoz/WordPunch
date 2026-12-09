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
        if (String(self.__wordpunchUrl || '').indexOf('/youtubei/v1/player') !== -1) {
          self.addEventListener('load', function () {
            try { remember(JSON.parse(self.responseText), 'xhr'); } catch (e) {}
          });
        }
      } catch (e) {}
      return send.apply(this, arguments);
    };
  } catch (e) {}

  /* ---- answer requests ---- */
  document.addEventListener('wordpunch:request-tracks', function () {
    let detail;
    try { detail = JSON.stringify(payload()); } catch (e) { detail = 'null'; }
    document.dispatchEvent(new CustomEvent('wordpunch:tracks', { detail: detail }));
  });
})();
