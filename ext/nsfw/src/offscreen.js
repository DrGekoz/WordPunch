(function runOffscreenHost(root) {
  "use strict";

  var runtime = root.browser || root.chrome;
  var worker = null;
  var pending = new Map();
  var nextId = 1;

  function stopWorker(error) {
    if (worker) worker.terminate();
    worker = null;
    pending.forEach(function fail(request) {
      clearTimeout(request.timer);
      request.reject(new Error(error || "Whisper worker failed"));
    });
    pending.clear();
  }

  function getWorker() {
    var created;

    if (worker) return worker;

    worker = new Worker(runtime.runtime.getURL("src/whisper-module-worker.js"), { type: "module" });
    created = worker;
    created.onmessage = function workerMessage(event) {
      var message = event.data || {};
      var request = pending.get(message.id);
      if (!request) return;
      clearTimeout(request.timer);
      pending.delete(message.id);
      if (message.ok === false) {
        request.reject(new Error(message.error || "Whisper worker failed"));
      } else {
        request.resolve(message.decision || message);
      }
    };
    created.onerror = function workerError(event) {
      if (worker === created) stopWorker(event && event.message);
    };
    return created;
  }

  /**
   * WordPunch port addition: rebuild the audio buffer from base64.
   *
   * The page -> service worker -> offscreen hops are JSON-only on this browser build, so the samples
   * arrive as a string. The hop below (offscreen -> worker) is a real structured clone, so it gets a
   * genuine ArrayBuffer and a transfer list.
   */
  function decodeSamples(audio) {
    if (!audio || typeof audio !== "string") return null;
    var binary = root.atob(audio);
    var bytes = new Uint8Array(binary.length);
    for (var i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes.buffer;
  }

  function request(message, transfer, timeoutMs) {
    var id = nextId;
    nextId += 1;
    return new Promise(function waitForWorker(resolve, reject) {
      var timer = setTimeout(function timedOut() {
        stopWorker("Whisper worker timed out");
      }, timeoutMs);
      pending.set(id, { resolve: resolve, reject: reject, timer: timer });
      try {
        getWorker().postMessage(Object.assign({ id: id }, message), transfer || []);
      } catch (error) {
        stopWorker(error && (error.message || String(error)));
      }
    });
  }

  runtime.runtime.onMessage.addListener(function offscreenMessage(message, sender, sendResponse) {
    if (!message || !message.uncensoredOffscreen) return;

    if (message.kind === "shutdown") {
      stopWorker("Extension host stopped");
      sendResponse({ ok: true });
      return;
    }
    if (message.kind !== "whisper") return;

    var data = message.data || {};
    var payload = Object.assign({ type: data.type }, data.data || {});
    var buffer = payload.audioEncoding === "float32-base64" ? decodeSamples(payload.audio) : null;
    if (buffer) {
      payload.audio = buffer;
      delete payload.audioEncoding;
    }
    request(payload,
      buffer ? [buffer] : [],
      data.type === "preload" ? 30000 : 60000
    ).then(sendResponse, function failed(error) {
      sendResponse({ error: error && (error.message || String(error)) });
    });
    return true;
  });
})(globalThis);
