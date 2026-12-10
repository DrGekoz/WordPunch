
const out = document.getElementById('out');
const log = (s) => { out.textContent += '\n' + s; console.log('[probe] ' + s); };

const BASE = 'https://huggingface.co/smcleod/multitalker-parakeet-streaming-0.6b-v1-onnx-int8/resolve/main/';
const QS = new URLSearchParams(location.search);
const FP32 = QS.get('enc') === 'fp32';
const FRAMES = Number(QS.get('frames') || 112);   // 112 frames = 560 ms of audio
const ENC = BASE + (FP32 ? 'encoder.onnx' : 'encoder.int8.onnx');
const ENC_DATA = BASE + 'encoder.onnx.data';
const DEC = BASE + 'decoder_joint.int8.onnx';

function bytes(n) { return (n / 1048576).toFixed(1) + ' MB'; }

function idb() {
  return new Promise((res, rej) => {
    const req = indexedDB.open('probe-mt', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('files');
    req.onsuccess = () => res(req.result);
    req.onerror = () => rej(req.error);
  });
}

async function idbGet(key) {
  const db = await idb();
  return new Promise((res) => {
    const tx = db.transaction('files', 'readonly').objectStore('files').get(key);
    tx.onsuccess = () => res(tx.result || null);
    tx.onerror = () => res(null);
  });
}

async function idbPut(key, value) {
  const db = await idb();
  return new Promise((res) => {
    const tx = db.transaction('files', 'readwrite').objectStore('files').put(value, key);
    tx.onsuccess = () => res(true);
    tx.onerror = () => res(false);
  });
}

async function cached(url, label) {
  const hit = await idbGet(label);
  if (hit && hit.byteLength) {
    log(label + ' from local cache ' + bytes(hit.byteLength));
    return new Uint8Array(hit);
  }
  const buf = await fetchWithProgress(url, label);
  await idbPut(label, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  return buf;
}

async function fetchWithProgress(url, label) {
  const t0 = performance.now();
  const res = await fetch(url);
  if (!res.ok) throw new Error(label + ' HTTP ' + res.status);
  const total = Number(res.headers.get('content-length') || 0);
  const reader = res.body.getReader();
  const chunks = [];
  let got = 0, last = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    got += value.length;
    const now = performance.now();
    if (now - last > 1500) {
      last = now;
      log(label + ' ' + bytes(got) + (total ? ' / ' + bytes(total) : '') + '  ' + Math.round(got / total * 100) + '%');
    }
  }
  const buf = new Uint8Array(got);
  let off = 0;
  for (const c of chunks) { buf.set(c, off); off += c.length; }
  log(label + ' downloaded ' + bytes(got) + ' in ' + ((performance.now() - t0) / 1000).toFixed(1) + 's');
  return buf;
}

(async () => {
  try {
    log('webgpu=' + !!navigator.gpu + ' crossOriginIsolated=' + self.crossOriginIsolated);
    const ort = await import('./vendor/ort124/ort.all.min.mjs');
    ort.env.wasm.wasmPaths = chrome.runtime.getURL('vendor/ort124/');
    ort.env.wasm.numThreads = 1;
    log('ort ' + ort.env.versions?.web || 'loaded');

    const decBuf = await cached(DEC, 'decoder-' + (new URLSearchParams(location.search).get('enc') === 'fp32' ? 'fp32' : 'int8'));
    const encBuf = await cached(ENC, 'encoder-' + (FP32 ? 'fp32' : 'int8'));
    // the fp32 graph keeps its 2.3 GB of weights in a sibling file that ORT needs handed to it
    const encData = FP32 ? await cached(ENC_DATA, 'encoder-data-fp32') : null;

    const t1 = performance.now();
    let sessions = {};
    for (const device of ['webgpu', 'wasm']) {
      try {
        const dec = await ort.InferenceSession.create(decBuf, { executionProviders: [device] });
        sessions.dec = dec; sessions.dev = device;
        log('decoder session OK on ' + device + ' in ' + ((performance.now() - t1) / 1000).toFixed(1) + 's');
        log('decoder inputs: ' + dec.inputNames.join(', '));
        log('decoder outputs: ' + dec.outputNames.join(', '));
        break;
      } catch (e) {
        log('decoder on ' + device + ' failed: ' + (e.message || e));
      }
    }

    const t2 = performance.now();
    for (const device of ['webgpu', 'wasm']) {
      try {
        const opts = { executionProviders: [device] };
        if (encData) {
          opts.externalData = [{
            path: 'encoder.onnx.data',
            data: encData.buffer.slice(encData.byteOffset, encData.byteOffset + encData.byteLength)
          }];
        }
        const enc = await ort.InferenceSession.create(encBuf, opts);
        log('encoder session OK on ' + device + ' in ' + ((performance.now() - t2) / 1000).toFixed(1) + 's');
        log('encoder inputs: ' + enc.inputNames.join(', '));
        log('encoder outputs: ' + enc.outputNames.join(', '));
        // one forward with zeros where the shapes are knowable; shape mismatches are reported, not fatal
        try {
          const feeds = {};
          for (const name of enc.inputNames) {
            if (/cache_last_channel$/.test(name)) feeds[name] = new ort.Tensor('float32', new Float32Array(24 * 70 * 1024).fill(0), [1, 24, 70, 1024]);
            else if (/cache_last_time$/.test(name)) feeds[name] = new ort.Tensor('float32', new Float32Array(24 * 1024 * 8).fill(0), [1, 24, 1024, 8]);
            else if (/cache_last_channel_len$/.test(name)) feeds[name] = new ort.Tensor('int64', BigInt64Array.from([0n]), [1]);
            else if (/length/.test(name)) feeds[name] = new ort.Tensor('int64', BigInt64Array.from([BigInt(FRAMES)]), [1]);
            else if (/spk_targets$/.test(name)) feeds[name] = new ort.Tensor('float32', new Float32Array(1).fill(0), [1, 1]);
            else if (/bg_spk_targets$/.test(name)) feeds[name] = new ort.Tensor('float32', new Float32Array(1).fill(0), [1, 1]);
            else feeds[name] = new ort.Tensor('float32', new Float32Array(1 * 128 * FRAMES).fill(0), [1, 128, FRAMES]);
          }
          // steady-state timing: the first pass pays for shader compilation, the rest is what matters
          const times = [];
          let res = null;
          for (let i = 0; i < 7; i++) {
            const t3 = performance.now();
            res = await enc.run(feeds);
            const dt = performance.now() - t3;
            times.push(Math.round(dt));
            // chain the streaming caches forward exactly as the real runner would
            if (res.cache_last_channel_next) feeds.cache_last_channel = res.cache_last_channel_next;
            if (res.cache_last_time_next) feeds.cache_last_time = res.cache_last_time_next;
            if (res.cache_last_channel_len_next) feeds.cache_last_channel_len = res.cache_last_channel_len_next;
          }
          log('encoder forward times (ms): ' + times.join(', '));
          const steady = times.slice(2).reduce((a, b) => a + b, 0) / Math.max(1, times.length - 2);
          const audioMs = FRAMES * 10;
          log('steady state ' + steady.toFixed(0) + 'ms per ' + audioMs + 'ms chunk = ' + (audioMs / steady).toFixed(2) + 'x realtime');
          log('outputs: ' + Object.keys(res).map(k => k + ' ' + JSON.stringify(res[k].dims)).join(' | '));
        } catch (e) {
          log('encoder forward failed: ' + (e.message || e));
        }
        break;
      } catch (e) {
        log('encoder on ' + device + ' failed: ' + (e.message || e));
      }
    }
    log('probe finished');
  } catch (e) {
    log('PROBE ERROR ' + (e && e.message || e));
  }
})();
