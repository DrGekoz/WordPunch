/**
 * Audio look-ahead.
 *
 * The caption file says exactly when every censored word will arrive, and the player response carries
 * an audio-only stream with a byte index. Those two facts together let the model hear a word before the
 * video reaches it: read the byte range that covers the marker out of the audio stream, let the browser
 * decode it (Media Source Extensions), play it silently and capture the samples.
 *
 * Every step is allowed to fail. If anything here breaks - missing index, refused range, codec the
 * browser will not decode - probe() resolves null and the caller falls back to the live rolling buffer.
 */

const SAMPLE_RATE = 16000;
const MAX_CACHE_MS = 60000;

let cfg = null;          // {url, mime, init:{start,end}, index:{start,end}}
let index = null;        // {timescale, entries:[{startMs,durMs,byteStart,size}], dataStart}
let queue = Promise.resolve();
let el = null;
let ctx = null;
let srcNode = null;
let proc = null;
let sink = null;
let ms = null;
let sb = null;
let objUrl = null;
let appendedInit = false;
const cache = [];        // [{startMs, pcm}] recently decoded audio, newest last

function parseRange(r) {
  if (!r) return null;
  const a = Number(r.start), b = Number(r.end);
  if (!isFinite(a) || !isFinite(b) || b < a) return null;
  return { start: a, end: b };
}

/** Pick an audio-only format that has both an init range and an index we can read. */
export function setFormats(list, forceUrl) {
  cfg = null;
  index = null;
  cache.length = 0;
  appendedInit = false;
  const audio = (list || []).filter(function (f) {
    return /^audio\//.test(String(f && f.mimeType || ''));
  });
  const usable = audio.filter(function (f) {
    return f && f.url && parseRange(f.initRange) && parseRange(f.indexRange);
  });
  const pick = usable.filter(function (f) { return /mp4/.test(f.mimeType); })[0] || usable[0] || null;
  if (pick) {
    cfg = {
      url: pick.url,
      mime: pick.mimeType,
      init: parseRange(pick.initRange),
      index: parseRange(pick.indexRange)
    };
  } else if (forceUrl) {
    cfg = { url: forceUrl, mime: 'audio/mp4', init: parseRange('0-'), index: parseRange('0-') };
  }
  return !!cfg;
}

export function ready() {
  return !!cfg;
}

async function fetchRange(start, end) {
  const sep = cfg.url.indexOf('?') === -1 ? '?' : '&';
  const res = await fetch(cfg.url + sep + 'range=' + start + '-' + end, { credentials: 'omit' });
  if (!res.ok) throw new Error('range ' + res.status);
  const buf = await res.arrayBuffer();
  return new Uint8Array(buf);
}

/* ---- sidx: the stream's own table of contents (time -> byte) ---- */

function readU32(b, o) { return ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0; }
function readU16(b, o) { return (b[o] << 8) | b[o + 1]; }

function findBox(bytes, type, from) {
  let o = from || 0;
  while (o + 8 <= bytes.length) {
    let size = readU32(bytes, o);
    const kind = String.fromCharCode(bytes[o + 4], bytes[o + 5], bytes[o + 6], bytes[o + 7]);
    let header = 8;
    if (size === 1) {                       // 64-bit size
      const hi = readU32(bytes, o + 8);
      const lo = readU32(bytes, o + 12);
      size = hi * 4294967296 + lo;
      header = 16;
    } else if (size === 0) {
      size = bytes.length - o;
    }
    if (size < header) return null;
    if (kind === type) return { start: o, body: o + header, end: o + size };
    o += size;
  }
  return null;
}

function parseSidx(bytes) {
  const box = findBox(bytes, 'sidx', 0);
  if (!box) return null;
  const b = bytes;
  const version = b[box.body];
  let o = box.body + 4;                     // version + flags
  o += 4;                                    // reference_ID
  const timescale = readU32(b, o); o += 4;
  const firstOffset = version === 0 ? readU32(b, o) : readU32(b, o) * 4294967296 + readU32(b, o + 4);
  o += version === 0 ? 4 : 8;
  o += 2;                                    // reserved
  const count = readU16(b, o); o += 2;
  if (!timescale || !count) return null;
  const entries = [];
  let byte = box.end + firstOffset;
  let ms = 0;
  for (let i = 0; i < count && o + 12 <= box.end; i++) {
    const word = readU32(b, o); o += 4;
    const duration = readU32(b, o); o += 4;
    o += 4;                                   // SAP
    const size = word & 0x7fffffff;
    const durMs = (duration / timescale) * 1000;
    entries.push({ startMs: ms, durMs: durMs, byteStart: byte, size: size });
    byte += size;
    ms += durMs;
  }
  if (!entries.length) return null;
  return { timescale: timescale, entries: entries, dataStart: entries[0].byteStart };
}

async function ensureIndex() {
  if (index) return index;
  const bytes = await fetchRange(cfg.index.start, cfg.index.end - 1);
  index = parseSidx(bytes);
  return index;
}

function bytesFor(fromMs, toMs) {
  const list = index.entries;
  let first = null;
  let last = null;
  for (const e of list) {
    if (e.startMs + e.durMs <= fromMs) continue;
    if (e.startMs >= toMs) break;
    if (!first) first = e;
    last = e;
  }
  if (!first || !last) return null;
  const start = first.byteStart;
  const end = last.byteStart + last.size - 1;
  return { start: start, end: end };
}

/* ---- decode: Media Source Extensions into a silent element ---- */

async function ensureSink() {
  if (el && el.isConnected) return true;
  el = document.createElement('audio');
  el.preload = 'auto';
  el.crossOrigin = 'anonymous';
  document.body.appendChild(el);
  ctx = new AudioContext({ sampleRate: SAMPLE_RATE });
  srcNode = ctx.createMediaElementSource(el);
  proc = ctx.createScriptProcessor(4096, 1, 1);
  sink = ctx.createGain();
  sink.gain.value = 0;                       // the audio is captured, never heard
  srcNode.connect(proc);
  proc.connect(sink);
  sink.connect(ctx.destination);
  proc.onaudioprocess = function (e) {
    if (!recording) return;
    const block = e.inputBuffer.getChannelData(0);
    captured.push({ tMs: Math.round((el.currentTime * 1000) - (block.length / SAMPLE_RATE) * 1000), pcm: new Float32Array(block) });
  };
  return true;
}

let recording = false;
const captured = [];

async function loadBytes(fromMs, toMs) {
  const span = bytesFor(fromMs, toMs);
  if (!span) throw new Error('no index entry for ' + fromMs);
  await ensureSink();
  if (!ms) {
    ms = new MediaSource();
    objUrl = URL.createObjectURL(ms);
    el.src = objUrl;
    await new Promise(function (r) { ms.addEventListener('sourceopen', r, { once: true }); });
    sb = ms.addSourceBuffer(cfg.mime);
    appendedInit = false;
  }
  const parts = [];
  if (!appendedInit) {
    parts.push(await fetchRange(cfg.init.start, cfg.init.end - 1));
    appendedInit = true;
  }
  parts.push(await fetchRange(span.start, span.end));
  for (const p of parts) await appendBuffer(p);
}

function appendBuffer(bytes) {
  return new Promise(function (resolve, reject) {
    if (!sb || sb.updating) { setTimeout(function () { appendBuffer(bytes).then(resolve, reject); }, 30); return; }
    try { sb.timestampOffset = 0; sb.appendBuffer(bytes); } catch (e) { return reject(e); }
    const done = function () { sb.removeEventListener('updateend', done); resolve(); };
    const bad = function (e) { sb.removeEventListener('error', bad); reject(e); };
    sb.addEventListener('updateend', done);
    sb.addEventListener('error', bad);
  });
}

/**
 * Decode [fromMs, toMs] out of the audio stream and hand back mono 16 kHz float samples.
 * Resolves null when the look-ahead cannot be served; the caller then uses the live buffer.
 */
export function probe(fromMs, toMs) {
  const run = function () { return probeInner(fromMs, toMs); };
  const p = queue.then(run, run);
  queue = p.then(function () {}, function () {});
  return p;
}

async function probeInner(fromMs, toMs) {
  if (!cfg) return null;
  try {
    const cached = cache.filter(function (c) { return c.startMs <= fromMs && c.startMs + (c.pcm.length / SAMPLE_RATE) * 1000 >= toMs; });
    if (cached.length) {
      const c = cached[cached.length - 1];
      const off = Math.round(((fromMs - c.startMs) / 1000) * SAMPLE_RATE);
      const len = Math.round(((toMs - fromMs) / 1000) * SAMPLE_RATE);
      return c.pcm.slice(off, off + len);
    }

    await ensureIndex();
    await loadBytes(Math.max(0, fromMs - 250), toMs + 250);
    if (ctx && ctx.state === 'suspended') await ctx.resume();

    captured.length = 0;
    recording = true;
    el.currentTime = Math.max(0, fromMs - 150) / 1000;
    try { await el.play(); } catch (e) { /* autoplay may refuse; the capture just stays empty */ }

    const want = toMs - fromMs + 300;
    const started = Date.now();
    while (Date.now() - started < Math.min(6000, Math.max(1200, want * 1.6))) {
      await new Promise(function (r) { setTimeout(r, 60); });
      const have = captured.reduce(function (n, b) { return n + b.pcm.length; }, 0);
      if ((have / SAMPLE_RATE) * 1000 >= want) break;
    }
    recording = false;
    try { el.pause(); } catch (e) {}

    if (!captured.length) return null;
    const all = [];
    for (const b of captured) all.push(b);
    all.sort(function (a, b) { return a.tMs - b.tMs; });
    let baseMs = all[0].tMs;
    const total = all.reduce(function (n, b) { return n + b.pcm.length; }, 0);
    const out = new Float32Array(total);
    let o = 0;
    for (const b of all) { out.set(b.pcm, o); o += b.pcm.length; }

    // keep the whole decoded stretch for the next marker in the same area
    cache.push({ startMs: baseMs, pcm: out });
    while (cache.length > 3) cache.shift();
    void MAX_CACHE_MS;

    const off = Math.round(((fromMs - baseMs) / 1000) * SAMPLE_RATE);
    const len = Math.round(((toMs - fromMs) / 1000) * SAMPLE_RATE);
    if (off < 0 || off >= out.length) return null;
    const slice = out.slice(off, Math.min(out.length, off + len));
    return slice.length > SAMPLE_RATE * 0.2 ? slice : null;
  } catch (e) {
    return null;                             // fall back to the live buffer
  }
}

export const Prefetch = { setFormats, ready, probe };
