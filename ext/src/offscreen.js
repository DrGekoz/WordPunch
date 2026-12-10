/* WordPunch — local captions.
 *
 * Two engines, both entirely on this machine:
 *
 *  1. Parakeet TDT 0.6B (English), streaming, WebGPU encoder + WASM decoder, via the vendored
 *     parakeet.js. ~640 MB of ONNX, downloaded once into IndexedDB and reused offline afterwards.
 *     This is the engine that keeps up with the playhead.
 *  2. Moonshine tiny, streaming, ~27 MB, via the transformers.js bundle that was already vendored.
 *     It answers while Parakeet is still downloading, and stays as the fallback when there is no
 *     WebGPU adapter.
 *
 * The content script taps the video element's audio track, records short self-contained segments and
 * sends them here; this file decodes them to 16 kHz mono and returns word-level timestamps.
 */
import { Prefetch } from './prefetch.js';
import { fromHub } from '../vendor/parakeet/src/index.js';
import { pipeline, env } from '../vendor/transformers.min.js';

const PARAKEET_KEY = 'parakeet-tdt-0.6b-v2';   // English-only 0.6B ("unified EN" family)
const MOONSHINE_MODEL = 'onnx-community/moonshine-tiny-ONNX';
const SAMPLE_RATE = 16000;

env.allowLocalModels = false;
env.useBrowserCache = true;
if (env.backends && env.backends.onnx && env.backends.onnx.wasm) {
  env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL('vendor/ort/');
  env.backends.onnx.wasm.numThreads = 1;
  env.backends.onnx.wasm.proxy = false;
}

let parakeetPromise = null;
let parakeetModel = null;
let streamer = null;
let moonshinePromise = null;
let moonshinePipe = null;
let parakeetFailure = null;
let busy = false;
let lastRms = 0;
let batches = 0;
let heardMs = 0;
let engineName = '';
const pending = [];   // words waiting for the tab to collect them
let backendName = '';
let download = null;
// parakeet's streamer returns the WHOLE transcript each time, with absolute times inside the stream
let streamSeen = 0;            // how many of those words have already been emitted
let streamMediaStart = null;   // media time where the current stream began
// recent audio, kept so a stretch can be listened to again (censored-word recovery needs a window)
const RING_MS = 180000;
const ring = [];              // [{videoKey, startMs, endMs, pcm}], oldest captured first
let prefetchKey = null;

function post(msg) {
  chrome.runtime.sendMessage(Object.assign({ source: 'wp-offscreen' }, msg)).catch(function () {});
}

function loadParakeet() {
  if (parakeetFailure) return Promise.reject(parakeetFailure);
  if (parakeetPromise) return parakeetPromise;
  parakeetPromise = fromHub(PARAKEET_KEY, {
    backend: 'webgpu',
    encoderQuant: 'int8',
    decoderQuant: 'int8',
    preprocessorBackend: 'js',
    progress: function (p) {
      if (p && p.total) {
        download = {
          pct: Math.round((p.loaded / p.total) * 100),
          loaded: p.loaded,
          total: p.total,
          file: p.file,
          error: null
        };
        post({
          type: 'wp:whisper-progress',
          file: p.file,
          loaded: p.loaded,
          total: p.total,
          pct: download.pct
        });
      }
    }
  }).then(function (model) {
    parakeetModel = model;
    try {
      streamer = model.createStreamingTranscriber();
    } catch (e) {
      streamer = null;
    }
    engineName = 'parakeet';
    backendName = 'parakeet/webgpu';
    download = { pct: 100, done: true, error: null };
    try { chrome.storage.local.set({ 'wp:modelWarm': Date.now() }); } catch (e) { /* not fatal */ }
    post({ type: 'wp:whisper-ready', backend: 'parakeet 0.6B (webgpu)' });
    return model;
  }).catch(function (err) {
    parakeetPromise = null;
    download = { pct: 0, error: String(err && err.message || err) };
    post({ type: 'wp:whisper-error', error: 'parakeet: ' + String(err && err.message || err) });
    throw err;
  });
  return parakeetPromise;
}

function loadMoonshine() {
  if (moonshinePromise) return moonshinePromise;
  moonshinePromise = pipeline('automatic-speech-recognition', MOONSHINE_MODEL, {
    dtype: 'q8',
    device: 'wasm',
    progress_callback: function (p) {
      if (p && p.status === 'progress' && p.total) {
        post({ type: 'wp:whisper-progress', file: p.file, pct: Math.round((p.loaded / p.total) * 100) });
      }
    }
  }).then(function (pipe) {
    moonshinePipe = pipe;
    if (!parakeetModel) {
      engineName = 'moonshine';
      backendName = 'moonshine';
      post({ type: 'wp:whisper-ready', backend: 'moonshine tiny (fallback)' });
    }
    return pipe;
  }).catch(function (err) {
    moonshinePromise = null;
    post({ type: 'wp:whisper-error', error: 'moonshine: ' + String(err && err.message || err) });
    throw err;
  });
  return moonshinePromise;
}

/** Decode one recorded WebM/Opus chunk to 16 kHz mono. */
async function decodeChunk(b64) {
  const bin = atob(b64 || '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: 'audio/webm' });
  // OfflineAudioContext is not subject to autoplay policy, which keeps a background tab working.
  const probe = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const decoded = await probe.decodeAudioData(await blob.arrayBuffer());
  const durMs = Math.round(decoded.duration * 1000);
  let pcm;
  if (decoded.numberOfChannels === 1) {
    pcm = decoded.getChannelData(0).slice(0);
  } else {
    const n = decoded.length;
    pcm = new Float32Array(n);
    for (let c = 0; c < decoded.numberOfChannels; c++) {
      const ch = decoded.getChannelData(c);
      for (let i = 0; i < n; i++) pcm[i] += ch[i];
    }
    for (let i = 0; i < n; i++) pcm[i] /= decoded.numberOfChannels;
  }
  return { pcm: pcm, durMs: durMs };
}


// One ONNX session, two possible callers (live segments and recovery windows). Run them one at a time.
let engineQueue = Promise.resolve();
function runExclusive(task) {
  const run = engineQueue.then(task, task);
  engineQueue = run.then(function () {}, function () {});
  return run;
}

/** Remember a segment's audio so an arbitrary window can be re-transcribed later. */
function rememberAudio(startMs, endMs, pcm, videoKey) {
  if (!pcm || !pcm.length || endMs <= startMs) return;
  ring.push({ videoKey: videoKey, startMs: startMs, endMs: endMs, pcm: pcm });
  let total = 0;
  for (const seg of ring) total += (seg.pcm.length / SAMPLE_RATE) * 1000;
  while (ring.length > 1 && total > RING_MS) {
    total -= (ring[0].pcm.length / SAMPLE_RATE) * 1000;
    ring.shift();
  }
}

/** Slice in media time, but send PCM at its captured speech speed. */
function sliceAudio(from, to, videoKey) {
  if (to <= from || to - from > 15000) return null;
  const parts = ring.filter(function (seg) { return seg.videoKey === videoKey && seg.endMs > from && seg.startMs < to; });
  if (!parts.length) return null;
  const startMs = Math.max(from, Math.min(...parts.map(seg => seg.startMs)));
  const endMs = Math.min(to, Math.max(...parts.map(seg => seg.endMs)));
  // Use the newest segment's playback rate. Rate changes inside this window are mapped to the
  // same output clock, so a seek, gap or 2x recording cannot shift speech to an unrelated word.
  const latest = parts[parts.length - 1];
  const samplesPerMs = latest.pcm.length / (latest.endMs - latest.startMs);
  const pcm = new Float32Array(Math.round((endMs - startMs) * samplesPerMs));
  const present = new Uint8Array(pcm.length);
  let written = 0;
  for (const seg of parts) {
    const fromSample = Math.max(0, Math.round((seg.startMs - startMs) * samplesPerMs));
    const toSample = Math.min(pcm.length, Math.round((seg.endMs - startMs) * samplesPerMs));
    const ratio = seg.pcm.length / (seg.endMs - seg.startMs);
    for (let i = fromSample; i < toSample; i++) {
      const src = Math.min(seg.pcm.length - 1, Math.max(0, Math.floor((startMs - seg.startMs + i / samplesPerMs) * ratio)));
      pcm[i] = seg.pcm[src];
      if (!present[i]) { present[i] = 1; written++; }
    }
  }
  const coveredMs = Math.round(written / samplesPerMs);
  return coveredMs >= 250 ? { pcm: pcm, startMs: startMs, endMs: endMs, coveredMs: coveredMs } : null;
}

/** Both engines report words as {text, timestamp:[startS, endS]}; make them cue-shaped. */
/**
 * Place the engine's words on the video's media timeline.
 *
 * The engine reports seconds measured in the recorded audio. That audio covers exactly
 * startMediaMs -> endMediaMs of the video, which is NOT the same span as the audio's own length
 * whenever the playback rate is not 1 (2x playback records twice as much video per second of audio).
 * Mapping through the segment's media span therefore accounts for the start point inside the video,
 * the amount of video the segment actually covered, and the playback speed - including a speed change
 * during the segment, because the span is read from the media clock at both ends.
 */
function normWords(words, startMediaMs, spanMediaMs, windowMs) {
  const out = [];
  const span = spanMediaMs > 0 ? spanMediaMs : windowMs;
  const scale = windowMs > 0 ? span / windowMs : 1;
  // Engines do not agree on units: transformers.js gives seconds, another build gives milliseconds, and
  // a run with no timestamps at all gives none. Detect the mismatch from the raw values rather than
  // trusting one convention, or every word lands pinned to the end of the window and nothing matches.
  let unit = 1;                       // seconds -> ms
  {
    const raw = [];
    for (const w of words || []) {
      const ts = w && (w.timestamp || w.timestamps || []);
      const v = typeof ts[0] === 'number' ? ts[0] : (typeof w.start_time === 'number' ? w.start_time : (typeof w.start === 'number' ? w.start : null));
      if (typeof v === 'number') raw.push(v);
    }
    const spanSec = windowMs > 0 ? windowMs / 1000 : span / 1000;
    const peak = raw.length ? Math.max.apply(null, raw) : 0;
    if (spanSec && peak > spanSec * 1.8) unit = 0.001;    // they were milliseconds
  }
  for (const w of words || []) {
    const text = String((w && w.text) || '').trim();
    if (!text) continue;
    const ts = w.timestamp || w.timestamps || [];
    let start = typeof ts[0] === 'number' ? ts[0] : null;
    let end = typeof ts[1] === 'number' ? ts[1] : null;
    // parakeet.js reports seconds as start_time/end_time; transformers.js uses timestamp: [s, e]
    if (start == null && typeof w.start_time === 'number') start = w.start_time;
    if (end == null && typeof w.end_time === 'number') end = w.end_time;
    if (start == null && typeof w.start === 'number') start = w.start;
    if (end == null && typeof w.end === 'number') end = w.end;
    if (start == null) {
      out.push({ text: text, start: null, end: null });      // placed below, evenly
      continue;
    }
    // Clamp into the segment's own window. An engine can emit a timestamp slightly past the audio it
    // was given, and once that is scaled by the playback rate it lands minutes into the future - which
    // is exactly what a cue racing ahead of the playhead looks like.
    const maxMs = startMediaMs + span;
    let sMs = Math.round(startMediaMs + start * 1000 * unit * scale);
    let eMs = Math.round(startMediaMs + (end == null ? start + (0.24 * unit) : end) * 1000 * unit * scale);
    if (sMs > maxMs) sMs = maxMs;
    if (eMs > maxMs) eMs = maxMs;
    if (sMs < startMediaMs) sMs = startMediaMs;
    if (eMs <= sMs) eMs = sMs + 80;
    if (eMs > maxMs) eMs = maxMs;
    out.push({ text: text, start: sMs, end: eMs });
  }
  if (out.length && out.some(function (w) { return w.start == null; })) {
    const step = span > 0 ? span / out.length : 250;
    for (let i = 0; i < out.length; i++) {
      if (out[i].start != null) continue;
      out[i].start = Math.round(startMediaMs + i * step);
      out[i].end = Math.round(startMediaMs + (i + 1) * step);
    }
  }
  return out;
}


/** Run one speech job. Moonshine tiny returns only {text}, not timestamp chunks. */
async function transcribePcm(pcm) {
  if (parakeetModel && !parakeetFailure) {
    try {
      const result = await parakeetModel.transcribe(pcm, SAMPLE_RATE, { returnTimestamps: true });
      const words = (result && result.words) || [];
      const text = String((result && result.utterance_text) || '').trim();
      if (words.length || text) {
        return { engine: 'parakeet', text: text, words: words.length ? words : [{ text: text }] };
      }
    } catch (err) {
      const error = String(err && err.message || err);
      if (/webgpu|storage buffers?|shader|device (?:lost|destroyed)/i.test(error)) {
        // Session construction can succeed while the first real GPU dispatch fails. Retire that
        // session for this document, rather than selecting the broken engine for every window.
        parakeetFailure = err;
        engineName = 'moonshine';
        backendName = 'moonshine/wasm';
        post({ type: 'wp:whisper-error', error: 'parakeet/webgpu: ' + error });
      }
    }
  }
  const pipe = moonshinePipe || await loadMoonshine();
  // The vendored pipeline caps generation by whole seconds; a partial slice under a second
  // would otherwise get zero tokens. Text-only words are placed inside the decoded window.
  const maxTokens = Math.max(8, Math.ceil(pcm.length / SAMPLE_RATE) * 6);
  const out = await pipe(pcm, { max_new_tokens: maxTokens });
  const text = String((out && out.text) || '').trim();
  return { engine: 'moonshine', text: text, words: text.split(/\s+/).filter(Boolean).map(function (word) {
    return { text: word };
  }) };
}

async function handleWindow(msg) {
  const startMs = Math.round(msg.startMs || 0);
  const endMs = Math.round(msg.endMs || 0);
  // Look-ahead first: the audio for a marker can be decoded from the stream before playback reaches
  // it, which is the difference between hearing the swear and hearing it too late to help.
  let ahead = null;
  try {
    if (prefetchKey === msg.videoKey) ahead = await Promise.race([
      Prefetch.probe(startMs, endMs),
      new Promise(function (r) { setTimeout(function () { r(null); }, 2500); })
    ]);
  } catch (e) { ahead = null; }
  if (ahead && ahead.length && prefetchKey === msg.videoKey) {
    try {
      const resAhead = await runExclusive(function () {
        return transcribePcm(ahead);
      });
      const wordsAhead = normWords(resAhead.words, startMs,
        endMs - startMs, endMs - startMs);
      if (wordsAhead.length) {
        return { words: wordsAhead, source: 'ahead', engine: resAhead.engine, startMs: startMs, endMs: endMs };
      }
    } catch (e) { /* fall through to the buffer */ }
  }

  const slice = sliceAudio(startMs, endMs, msg.videoKey);
  if (!slice) {
    return { words: [], error: 'outside the audio buffer', retryable: true };
  }
  // Both engines are warmed by whisper-load; do not hold the recording or block a recovery reply
  // waiting for a cold WebGPU download when the WASM fallback can answer.
  let res = null;
  try {
    res = await runExclusive(function () {
      return transcribePcm(slice.pcm);
    });
  } catch (e) {
    return { words: [], error: 'engine: ' + String((e && e.message) || e), retryable: true };
  }
  const words = normWords(res.words, slice.startMs, slice.endMs - slice.startMs,
    slice.pcm.length * 1000 / SAMPLE_RATE);
  return {
    startMs: slice.startMs,
    endMs: slice.endMs,
    coveredMs: slice.coveredMs,
    words: words,
    engine: res.engine,
    text: res.text
  };
}

async function handleBlob(msg) {
  const { pcm, durMs } = await decodeChunk(msg.b64);
  const startMediaMs = Math.max(0, typeof msg.startMediaMs === 'number' ? msg.startMediaMs : heardMs);
  let spanMediaMs = typeof msg.endMediaMs === 'number' ? msg.endMediaMs - startMediaMs : durMs;
  if (!(spanMediaMs > 0)) spanMediaMs = durMs;
  const offsetMs = startMediaMs;

  let sum = 0;
  for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
  lastRms = Math.sqrt(sum / Math.max(1, pcm.length));
  batches++;
  if (lastRms < 0.0008) return;            // silence: nothing to transcribe

  // A background tab can throttle the audio tap, which produces a segment whose audio is much
  // shorter than the wall time it covered. There is no way to know which part of that window the
  // audio belonged to, so those segments are dropped rather than mapped onto the wrong video time.
  const wallMs = typeof msg.wallMs === 'number' && msg.wallMs > 0 ? msg.wallMs : durMs;
  if (Math.abs(durMs - wallMs) > Math.max(400, wallMs * 0.25)) {
    post({ type: 'wp:whisper-progress', dropped: 'short-audio', audioMs: durMs, wallMs: wallMs });
    return;
  }

  // Hybrid capture is a recording path, not an inference job. Keep the audio even when both
  // engines are still loading or another job is using the inference queue.
  rememberAudio(startMediaMs, startMediaMs + spanMediaMs, pcm, msg.videoKey);
  heardMs = startMediaMs + spanMediaMs;
  if (msg.bufferOnly) return;

  const t1 = performance.now();
  const result = await runExclusive(function () { return transcribePcm(pcm); });
  const words = normWords(result.words, startMediaMs, spanMediaMs, durMs);
  engineName = result.engine;
  backendName = result.engine === 'parakeet' ? 'parakeet/webgpu' : 'moonshine/wasm';

  const costMs = Math.round(performance.now() - t1);
  if (words.length) {
    for (const w of words) pending.push(w);
    if (pending.length > 4000) pending.splice(0, pending.length - 4000);
    post({ type: 'wp:whisper-words', words: words, offsetMs: offsetMs, engine: engineName });
  }
  post({
    type: 'wp:whisper-progress',
    wordCount: words.length,
    audioMs: durMs,
    wallMs: typeof msg.wallMs === 'number' ? msg.wallMs : null,
    spanMs: Math.round(spanMediaMs),
    sample: words.slice(0, 6).map(function (w) { return w.text; }).join(' ').slice(0, 90),
    heardMs: heardMs,
    costMs: costMs,
    engine: engineName,
    backend: backendName,
    realtimeFactor: durMs ? Math.round((durMs / Math.max(1, costMs)) * 100) / 100 : 0
  });
}

/* Warm the engine as soon as this document exists, if it has been used before.

   The weights live in the browser cache after the first download, so starting early costs a few seconds
   of setup rather than a download - and a censored word that arrives in the first minute of a page is
   then actually recoverable instead of waiting for a cold start. */
chrome.storage.local.get(['wp:modelWarm'], function (got) {
  if (got && got['wp:modelWarm']) {
    loadParakeet().catch(function () { /* surfaced through wp:whisper-error */ });
  }
});

chrome.runtime.onMessage.addListener(function (msg, sender, respond) {
  // runtime messages can reach both the worker and this already-open document. Only the
  // worker's relay should start an offscreen job, otherwise requests race and run twice.
  if (!msg || msg.source !== 'wp-content' || !msg.relayed) return;

  if (msg.type === 'wp:whisper-window') {
    // the tab waits for this one: recovery needs the words before it can finish the transcript
    handleWindow(msg).then(
      function (out) { respond(out); },
      function (err) { respond({ words: [], error: String(err && err.message || err) }); }
    );
    return true;
  }

  if (msg.type === 'wp:whisper-drain') {
    // the tab asks for what has been transcribed since it last asked; the push path is unreliable
    const out = pending.slice();
    pending.length = 0;
    respond({ ok: true, words: out, session: msg.session, engine: engineName, backend: backendName, heardMs: heardMs });
    return true;
  }

  if (msg.type === 'wp:whisper-status') {
    const samples = msg.videoKey ? ring.filter(seg => seg.videoKey === msg.videoKey) : ring;
    respond({
      engine: engineName || 'none',
      download: download,
      parakeetReady: !!parakeetModel && !parakeetFailure,
      parakeetError: parakeetFailure ? String(parakeetFailure.message || parakeetFailure) : '',
      moonshineReady: !!moonshinePipe,
      busy: busy,
      batches: batches,
      ringMs: Math.round(samples.reduce((a, seg) => a + (seg.pcm.length / SAMPLE_RATE) * 1000, 0)),
      ringSegments: samples.length,
      rms: Math.round(lastRms * 10000) / 10000,
      heardMs: msg.videoKey ? (samples.length ? samples[samples.length - 1].endMs : 0) : heardMs
    });
    return true;
  }

  if (msg.type === 'wp:prefetch-set') {
    let ok = false;
    try { ok = Prefetch.setFormats((msg.formats || []), msg.url || ''); } catch (e) { ok = false; }
    prefetchKey = ok ? msg.videoKey : null;
    respond({ ok: !!ok });
    return true;
  }

  if (msg.type === 'wp:whisper-load') {
    // Answer when the engine that does the real work is ready, not when the stopgap is: the panel then
    // names the model that will actually recover censored words.
    const para = loadParakeet().then(function () { return { ok: true, engine: 'parakeet' }; },
      function () { return { ok: !!moonshinePipe, engine: engineName || 'moonshine' }; });
    loadMoonshine().catch(function () { /* only a fallback */ });
    Promise.race([para, new Promise(function (r) {
      setTimeout(function () { r({ ok: true, engine: engineName || 'loading' }); }, 25000);
    })]).then(function (res) { respond(res); });
    return true;
  }

  if (msg.type === 'wp:whisper-blob') {
    if (busy && !msg.bufferOnly) { respond({ ok: false, busy: true }); return true; }
    if (!msg.bufferOnly) busy = true;
    handleBlob(msg).then(function () {
      if (!msg.bufferOnly) busy = false;
      respond({ ok: true });
    }, function (e) {
      if (!msg.bufferOnly) busy = false;
      const error = String(e && e.message || e);
      post({ type: 'wp:whisper-error', error: error });
      respond({ ok: false, error: error });
    });
    return true;
  }

  if (msg.type === 'wp:whisper-flush') {
    if (streamer) { try { streamer.finalize(); } catch (e) { /* ignore */ } }
    respond({ ok: true });
    return true;
  }

  if (msg.type === 'wp:whisper-reset') {
    if (streamer) { try { streamer.reset(); } catch (e) { /* ignore */ } }
    pending.length = 0;
    heardMs = 0;
    streamSeen = 0;
    streamMediaStart = null;
    // keep `ring`: its entries carry absolute media times, so entries from before a seek are still
    // correctly placed and the recovery window can still be answered.
    respond({ ok: true });
    return true;
  }
});
