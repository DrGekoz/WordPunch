/* WordPunch — local captions.
 *
 * Runs Whisper (whisper-base.en, quantised, ~75 MB) inside an offscreen document using the vendored
 * transformers.js bundle. The model is fetched once from HuggingFace and cached by the browser, so
 * after the first download it works offline. Nothing about the audio or the text leaves the machine.
 *
 * The content script captures the video element's own audio track and streams 16 kHz mono PCM here;
 * this file transcribes it in windows and returns word-level timestamps.
 */
import { pipeline, env } from '../vendor/transformers.min.js';

const MODEL = 'Xenova/whisper-base.en';
const WINDOW_SECONDS = 6;   // short windows keep the captions close to the playhead
const SAMPLE_RATE = 16000;

env.allowLocalModels = false;
env.useBrowserCache = true;

// The runtime ships with the extension: an extension page is not allowed to pull a script or a wasm
// module off a CDN, which is exactly what made the first attempt fail with "no available backend".
if (env.backends && env.backends.onnx && env.backends.onnx.wasm) {
  env.backends.onnx.wasm.wasmPaths = chrome.runtime.getURL('vendor/ort/');
  env.backends.onnx.wasm.numThreads = 1;   // no cross-origin isolation in an offscreen document
  env.backends.onnx.wasm.proxy = false;
}

let asrPromise = null;
let buffer = new Float32Array(0);
let bufferStartMs = 0;
let busy = false;
let heardMs = 0;
let lastRms = 0;
let batches = 0;

function post(msg) {
  chrome.runtime.sendMessage(Object.assign({ source: 'wp-offscreen' }, msg)).catch(function () {});
}

async function getPipeline() {
  if (!asrPromise) {
    asrPromise = pipeline('automatic-speech-recognition', MODEL, {
      dtype: 'q8',
      progress_callback: function (p) {
        if (p && p.status === 'progress' && p.total) {
          post({ type: 'wp:whisper-progress', file: p.file, loaded: p.loaded, total: p.total,
                 pct: Math.round((p.loaded / p.total) * 100) });
        } else if (p && p.status === 'done') {
          post({ type: 'wp:whisper-progress', file: p.file, pct: 100 });
        }
      }
    }).then(function (pipe) {
      post({ type: 'wp:whisper-ready' });
      return pipe;
    }).catch(function (err) {
      asrPromise = null;
      post({ type: 'wp:whisper-error', error: String(err && err.message || err) });
      throw err;
    });
  }
  return asrPromise;
}

function appendPcm(samples) {
  const merged = new Float32Array(buffer.length + samples.length);
  merged.set(buffer, 0);
  merged.set(samples, buffer.length);
  buffer = merged;
}

async function transcribeWindow(pipe, pcm, offsetMs) {
  // whisper-base.en is English-only: passing language/task makes onnxruntime-whisper throw
  const out = await pipe(pcm, {
    chunk_length_s: 30,
    stride_length_s: 5,
    return_timestamps: 'word'
  });
  const chunks = (out && out.chunks) || [];
  const words = [];
  for (const ch of chunks) {
    const text = String(ch.text || '').trim();
    if (!text) continue;
    const ts = ch.timestamp || [];
    const start = typeof ts[0] === 'number' ? ts[0] : null;
    const end = typeof ts[1] === 'number' ? ts[1] : null;
    if (start == null) continue;
    words.push({
      text: text,
      start: Math.round(offsetMs + start * 1000),
      end: Math.round(offsetMs + (end == null ? start + 0.24 : end) * 1000)
    });
  }
  return words;
}

async function pump() {
  if (busy) return;
  const need = WINDOW_SECONDS * SAMPLE_RATE;
  if (buffer.length < need) return;
  busy = true;
  try {
    const pipe = await getPipeline();
    const slice = buffer.subarray(0, need);
    const offset = bufferStartMs;
    buffer = buffer.slice(need);
    bufferStartMs += WINDOW_SECONDS * 1000;
    const words = await transcribeWindow(pipe, slice, offset);
    if (words.length) post({ type: 'wp:whisper-words', words: words, offsetMs: offset });
    heardMs = offset + WINDOW_SECONDS * 1000;
    post({ type: 'wp:whisper-progress', heardMs: heardMs, bufferedMs: Math.round(buffer.length / SAMPLE_RATE * 1000) });
  } catch (e) {
    post({ type: 'wp:whisper-error', error: String(e && e.message || e) });
  } finally {
    busy = false;
    if (buffer.length >= need) setTimeout(pump, 0);
  }
}

/** Flush whatever is left (used when the video ends or the tab closes). */
async function flush() {
  if (busy || buffer.length < SAMPLE_RATE * 1.5) return;
  busy = true;
  try {
    const pipe = await getPipeline();
    const slice = buffer;
    const offset = bufferStartMs;
    buffer = new Float32Array(0);
    bufferStartMs += Math.round(slice.length / SAMPLE_RATE * 1000);
    const words = await transcribeWindow(pipe, slice, offset);
    if (words.length) post({ type: 'wp:whisper-words', words: words, offsetMs: offset });
  } catch (e) {
    post({ type: 'wp:whisper-error', error: String(e && e.message || e) });
  } finally {
    busy = false;
  }
}


/** Decode one recorded WebM/Opus chunk to 16 kHz mono and transcribe it. */
async function handleBlob(msg) {
  const bin = atob(msg.b64 || '');
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const blob = new Blob([bytes], { type: 'audio/webm' });

  // OfflineAudioContext is not subject to autoplay policy, which is what kept a plain AudioContext
  // suspended (and silent) in a background tab.
  const probe = new OfflineAudioContext(1, 1, SAMPLE_RATE);
  const decoded = await probe.decodeAudioData(await blob.arrayBuffer());
  const durMs = Math.round(decoded.duration * 1000);
  const offsetMs = Math.max(0, (msg.atMs || durMs) - durMs);

  // average the channels down to mono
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

  let sum = 0;
  for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
  lastRms = Math.sqrt(sum / Math.max(1, pcm.length));
  batches++;
  post({ type: 'wp:whisper-progress', rms: Math.round(lastRms * 10000) / 10000, chunkMs: durMs });

  if (lastRms < 0.0008) return;          // silence: nothing to transcribe

  const pipe = await getPipeline();
  const words = await transcribeWindow(pipe, pcm, offsetMs);
  heardMs = offsetMs + durMs;
  if (words.length) post({ type: 'wp:whisper-words', words: words, offsetMs: offsetMs });
  post({ type: 'wp:whisper-progress', heardMs: heardMs });
}

chrome.runtime.onMessage.addListener(function (msg, sender, respond) {
  if (!msg || msg.source !== 'wp-content') return;

  if (msg.type === 'wp:whisper-status') {
    respond({
      ready: !!asrPromise,
      busy: busy,
      bufferedMs: Math.round(buffer.length / SAMPLE_RATE * 1000),
      heardMs: heardMs,
      batches: batches,
      rms: Math.round(lastRms * 10000) / 10000
    });
    return true;
  }

  if (msg.type === 'wp:whisper-load') {
    getPipeline().then(function () { respond({ ok: true }); }, function (e) { respond({ ok: false, error: String(e) }); });
    return true;
  }

  if (msg.type === 'wp:whisper-blob') {
    handleBlob(msg).then(function () { respond({ ok: true }); }, function (e) {
      post({ type: 'wp:whisper-error', error: String(e && e.message || e) });
      respond({ ok: false });
    });
    return true;
  }

  if (msg.type === 'wp:whisper-audio') {
    const pcm = new Float32Array(msg.pcm);
    let sum = 0;
    for (let i = 0; i < pcm.length; i++) sum += pcm[i] * pcm[i];
    lastRms = Math.sqrt(sum / Math.max(1, pcm.length));
    batches++;
    appendPcm(pcm);
    pump();
    respond({ ok: true });
    return true;
  }

  if (msg.type === 'wp:whisper-flush') {
    flush().then(function () { respond({ ok: true }); });
    return true;
  }

  if (msg.type === 'wp:whisper-reset') {
    buffer = new Float32Array(0);
    bufferStartMs = 0;
    heardMs = 0;
    respond({ ok: true });
    return true;
  }
});
