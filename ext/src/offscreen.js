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
const ring = [];              // [{startMs, pcm}] oldest first, contiguous where possible   // {pct, loaded, total, file, error} for the settings-panel progress bar

function post(msg) {
  chrome.runtime.sendMessage(Object.assign({ source: 'wp-offscreen' }, msg)).catch(function () {});
}

function loadParakeet() {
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
function rememberAudio(startMs, pcm) {
  if (!pcm || !pcm.length) return;
  ring.push({ startMs: Math.round(startMs), pcm: pcm });
  let total = 0;
  for (const seg of ring) total += (seg.pcm.length / SAMPLE_RATE) * 1000;
  while (ring.length > 1 && total > RING_MS) {
    total -= (ring[0].pcm.length / SAMPLE_RATE) * 1000;
    ring.shift();
  }
}

/** The recorded audio covering [startMs, endMs), or null when it is no longer buffered. */
function sliceAudio(startMs, endMs) {
  const from = Math.round(startMs);
  const to = Math.round(endMs);
  if (to <= from) return null;
  const parts = [];
  let written = 0;
  const want = Math.ceil(((to - from) / 1000) * SAMPLE_RATE);
  const out = new Float32Array(want);
  for (const seg of ring) {
    const segStart = seg.startMs;
    const segEnd = seg.startMs + (seg.pcm.length / SAMPLE_RATE) * 1000;
    if (segEnd <= from || segStart >= to) continue;
    const a = Math.max(from, segStart);
    const b = Math.min(to, segEnd);
    const i0 = Math.round(((a - segStart) / 1000) * SAMPLE_RATE);
    const i1 = Math.round(((b - segStart) / 1000) * SAMPLE_RATE);
    const chunk = seg.pcm.subarray(Math.max(0, i0), Math.min(seg.pcm.length, i1));
    const at = Math.round(((a - from) / 1000) * SAMPLE_RATE);
    out.set(chunk, Math.min(at, out.length - chunk.length > 0 ? at : Math.max(0, out.length - chunk.length)));
    written += chunk.length;
  }
  if (!written) return null;
  parts.push(written);
  return { pcm: out, coveredMs: Math.round((written / SAMPLE_RATE) * 1000) };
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
    const spanSec = span > 0 ? span / 1000 : 0;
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


/** Transcribe one stretch of already-recorded audio, for censored-word recovery. */
/**
 * Transcribe a buffer with whichever engine is loaded.
 *
 * Parakeet exposes .transcribe(pcm, rate, opts); Moonshine is a callable pipeline. Calling .transcribe
 * on the Moonshine fallback threw a TypeError, which surfaced as "no words" and made the tab give up on
 * that marker - so both shapes go through here.
 */
async function transcribePcm(pcm, sampleRate, opts) {
  const useParakeet = !!parakeetModel;
  const engine = parakeetModel || moonshinePipe;
  if (!engine) throw new Error('engine not loaded');
  if (useParakeet) return engine.transcribe(pcm, sampleRate, opts || { returnTimestamps: true });
  const out = await engine(pcm, { chunk_length_s: 20, stride_length_s: 3, return_timestamps: 'word' });
  return { chunks: (out && out.chunks) || [] };
}

async function handleWindow(msg) {
  let startMs = Math.round(msg.startMs || 0);
  let endMs = Math.round(msg.endMs || 0);
  // clamp to what is actually buffered: a window that starts a little early should still be usable
  if (ring.length) {
    const first = ring[0].startMs;
    const lastSeg = ring[ring.length - 1];
    const last = lastSeg.startMs + (lastSeg.pcm.length / SAMPLE_RATE) * 1000;
    startMs = Math.max(startMs, Math.round(first) + 20);
    endMs = Math.min(endMs, Math.round(last) - 20);
    if (endMs - startMs < 250) {
      throw new Error('window ' + Math.round(msg.startMs || 0) + '-' + Math.round(msg.endMs || 0) +
                      ' is outside the audio buffer (have ' + Math.round(first) + '-' + Math.round(last) + ')');
    }
  }
  // Look-ahead first: the audio for a marker can be decoded from the stream before playback reaches
  // it, which is the difference between hearing the swear and hearing it too late to help.
  let ahead = null;
  try {
    ahead = await Promise.race([
      Prefetch.probe(startMs, endMs),
      new Promise(function (r) { setTimeout(function () { r(null); }, 2500); })
    ]);
  } catch (e) { ahead = null; }
  if (ahead && ahead.length) {
    try {
      const resAhead = await runExclusive(function () {
        return transcribePcm(ahead, SAMPLE_RATE, { returnTimestamps: true });
      });
      const wordsAhead = normWords((resAhead && (resAhead.words || resAhead.chunks)) || [], startMs,
        endMs - startMs, endMs - startMs);
      if (wordsAhead.length) {
        return { words: wordsAhead, source: 'ahead', engine: (parakeetModel ? 'parakeet' : 'moonshine') };
      }
    } catch (e) { /* fall through to the buffer */ }
  }

  const slice = sliceAudio(startMs, endMs);
  if (!slice) {
    return { words: [], error: 'outside the audio buffer', retryable: true };
  }
  // The good model may still be loading when the first censored word arrives. Wait for it briefly -
  // Moonshine tiny is a stopgap and does not reliably catch a single short swear in 1.5 s of audio.
  if (!parakeetModel && parakeetPromise) {
    await Promise.race([
      parakeetPromise.catch(function () { return null; }),
      new Promise(function (r) { setTimeout(r, 8000); })
    ]);
  }
  if (!parakeetModel && !parakeetPromise) {
    try { await loadParakeet(); } catch (e) { /* fall through to whatever else is loaded */ }
  }
  let res = null;
  try {
    res = await runExclusive(function () {
      return transcribePcm(slice.pcm, SAMPLE_RATE, { returnTimestamps: true });
    });
  } catch (e) {
    return { words: [], error: 'engine: ' + String((e && e.message) || e), retryable: true };
  }
  const words = normWords((res && (res.words || res.chunks)) || [], startMs,
    slice.coveredMs || (endMs - startMs), endMs - startMs);
  return {
    startMs: startMs,
    endMs: endMs,
    coveredMs: slice.coveredMs,
    words: words,
    text: (res && res.utterance_text) || ''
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

  let words = [];
  const t1 = performance.now();

  if (parakeetModel) {
    // Streaming first: it carries decoder state between segments so words split across a segment
    // boundary are still joined. transcribe() takes over if the streaming helper returns nothing,
    // and either way there is a single-cue fallback so text is never dropped.
    let got = null;
    // Transcribe each segment on its own. The streaming helper hands back a cumulative transcript
    // (chunkWords vs words) and, fed 2 s of audio, it splits words at the chunk edges; transcribing
    // the segment directly keeps one word list per segment and no risk of re-emitting old text.
    if (!got || !got.length) {
      rememberAudio(startMediaMs, pcm);
      if (!msg.bufferOnly) {
        const res = await runExclusive(function () {
          return parakeetModel.transcribe(pcm, SAMPLE_RATE, { returnTimestamps: true });
        });
        got = normWords(res && res.words, startMediaMs, spanMediaMs, wallMs);
        if (!got.length && res && res.utterance_text) {
          got = [{ text: String(res.utterance_text).trim(), start: startMediaMs, end: startMediaMs + spanMediaMs }];
        }
      }
      // bufferOnly: the caption track is supplying the words, so this audio is kept only so a censored
      // word can be listened to again. Nothing is transcribed here, which is the whole GPU saving.
    }
    words = got;
    engineName = 'parakeet';
    backendName = 'parakeet/webgpu';
  } else {
    // Parakeet is still downloading: Moonshine keeps the words coming in the meantime.
    const pipe = moonshinePipe || await loadMoonshine();
    rememberAudio(startMediaMs, pcm);         // without this an early censored word has no audio to revisit
    const out = await pipe(pcm, { chunk_length_s: 20, stride_length_s: 3, return_timestamps: 'word' });
    words = normWords(out && out.chunks, startMediaMs, spanMediaMs, wallMs);
    engineName = 'moonshine';
    backendName = 'moonshine-tiny';
  }

  const costMs = Math.round(performance.now() - t1);
  heardMs = offsetMs + durMs;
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
   then actually recoverable instead of waiting for a cold start.

   This MUST NOT run before the message listener below, and it MUST tolerate `chrome.storage` being
   absent: in some builds (Opera GX among them) the offscreen document is handed a reduced `chrome`
   object - runtime and little else - so an unguarded `chrome.storage.local` here threw at load, and
   everything after it, including the listener registration, never ran. The document then existed and
   answered nothing: no transcription, no recovery, and a popup stuck on "No model loaded". A cold
   start is an acceptable price for never losing the listener; losing settings is not. */
function warmIfPreviouslyDownloaded() {
  try {
    if (typeof chrome === 'undefined' || !chrome.storage || !chrome.storage.local) return;
    chrome.storage.local.get(['wp:modelWarm'], function (got) {
      if (got && got['wp:modelWarm']) {
        loadParakeet().catch(function () { /* surfaced through wp:whisper-error */ });
      }
    });
  } catch (e) { /* no storage here: the first video will load the engine instead */ }
}

chrome.runtime.onMessage.addListener(function (msg, sender, respond) {
  if (!msg || msg.source !== 'wp-content') return;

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
    respond({
      engine: engineName || 'none',
      download: download,
      parakeetReady: !!parakeetModel,
      moonshineReady: !!moonshinePipe,
      busy: busy,
      batches: batches,
      ringMs: Math.round(ring.reduce((a, seg) => a + (seg.pcm.length / SAMPLE_RATE) * 1000, 0)),
      ringSegments: ring.length,
      rms: Math.round(lastRms * 10000) / 10000,
      heardMs: heardMs
    });
    return true;
  }

  if (msg.type === 'wp:prefetch-set') {
    let ok = false;
    try { ok = Prefetch.setFormats((msg.formats || []), msg.url || ''); } catch (e) { ok = false; }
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
    if (busy) { respond({ ok: false, busy: true }); return true; }
    busy = true;
    handleBlob(msg).then(function () { busy = false; respond({ ok: true }); },
      function (e) {
        busy = false;
        post({ type: 'wp:whisper-error', error: String(e && e.message || e) });
        respond({ ok: false });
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

// Only once the listener above is registered, and only if this document can reach storage at all.
warmIfPreviouslyDownloaded();
