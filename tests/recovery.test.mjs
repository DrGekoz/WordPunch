import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../ext/src/' + name, import.meta.url), 'utf8');

// Dispatches the shipped offscreen listener. Browser decoding and ONNX are external seams; their
// fixture outputs are deliberately not claimed as real audio capture or speech recognition.
function engineFixture({ primary, fallback, audio } = {}) {
  let listener;
  const rmsAudio = audio || new Float32Array(32000).fill(0.05);
  const context = vm.createContext({
    console, Float32Array, Blob, performance, atob, setTimeout: (fn, ms) => setTimeout(fn, ms).unref(), clearTimeout,
    Prefetch: { probe: async () => null },
    env: {},
    fromHub: async () => { if (!primary) throw new Error('no WebGPU'); return primary; },
    pipeline: async () => fallback || (async () => ({ text: '' })),
    OfflineAudioContext: class { async decodeAudioData() { return {
      duration: rmsAudio.length / 16000, numberOfChannels: 1, getChannelData: () => rmsAudio
    }; } },
    chrome: {
      runtime: { sendMessage: async () => {}, onMessage: { addListener(fn) { listener = fn; } } },
      storage: { local: { get(keys, cb) { cb({}); }, set() {} } }
    }
  });
  vm.runInContext(source('offscreen.js').replace(/^import .*;\r?\n/gm, ''), context);
  vm.runInContext(source('hybrid.js'), context);
  const send = (type, extra) => new Promise(resolve => listener({ source: 'wp-content', relayed: true, type, ...extra }, {}, resolve));
  const direct = type => listener({ source: 'wp-content', type }, {}, () => {});
  const blob = (extra = {}) => send('wp:whisper-blob', { b64: 'AA==', startMediaMs: 1000, endMediaMs: 3000,
    wallMs: 2000, bufferOnly: true, ...extra });
  return { send, blob, direct, H: context.WordPunchHybrid };
}

test('recovery never decodes another video’s buffered speech at the same timestamp', async () => {
  const { send, blob } = engineFixture({ primary: {
    async transcribe() { return { words: [{ text: 'previous video', start: 0, end: 0.2 }] }; }
  } });
  await send('wp:whisper-load');
  await blob({ videoKey: 'yt:previous' });
  const result = await send('wp:whisper-window', { startMs: 1000, endMs: 3000, videoKey: 'yt:next' });
  assert.equal(result.words.length, 0);
  assert.equal((await send('wp:whisper-status', { videoKey: 'yt:next' })).heardMs, 0);
});

test('offscreen answers the worker relay, not the original broadcast a second time', () => {
  const { direct } = engineFixture();
  assert.equal(direct('wp:whisper-status'), undefined);
});

test('punctuated markers are joined in both timed and text-only tracks', () => {
  const { H } = engineFixture();
  for (const raw of [{ text: 'the [ __ ], president' }, {
    words: ['the', '[_', '_', '],', 'president'].map((text, i) => ({ text, start: i*200, end: (i+1)*200 }))
  }]) {
    const tokens = H.tokensFromCues([{ start: 0, end: 1400, ...raw }]);
    assert.deepEqual(Array.from(tokens, w => w.text), ['the', '[__],', 'president']);
    assert.equal(H.recoveryWindows(tokens).length, 1);
  }
});

test('a reply with only surrounding speech keeps the marker eligible for a later read', () => {
  const { H } = engineFixture();
  const tokens = H.tokensFromCues([{ start: 0, end: 1400, text: 'the [__] president' }]);
  const [win] = H.recoveryWindows(tokens);
  assert.equal(H.recoverWindow(win, ['well','the','president'].map(text => ({ text }))).length, 0);
  assert.deepEqual(Array.from(H.recoverWindow(win, ['well','the','fucking','president','was'].map(text => ({ text }))), w => w.text), ['fucking']);
});

test('recovery retries a failed Parakeet window using Moonshine text-only output and fills the marker', async () => {
  let attempts = 0;
  const { send, blob, H } = engineFixture({
    primary: { async transcribe() { attempts++; throw new Error('WebGPU storage buffers (25), limit (8)'); } },
    fallback: async () => ({ text: 'the fucking president' })
  });
  assert.equal((await send('wp:whisper-load')).ok, true);
  assert.equal((await blob()).ok, true);
  const raw = [{ start: 1000, end: 3000, words: [
    { text: 'the', start: 1100, end: 1300 }, { text: '[', start: 1500, end: 1600 },
    { text: '__', start: 1600, end: 1700 }, { text: ']', start: 1700, end: 1800 },
    { text: 'president', start: 1900, end: 2300 }
  ] }];
  const tokens = H.tokensFromCues(raw);
  const [window] = H.recoveryWindows(tokens);
  assert.ok(window, 'marker creates an offscreen request');
  const req = { startMs: window.start, endMs: window.end };
  const result = await send('wp:whisper-window', req);
  assert.equal(result.engine, 'moonshine', result.error);
  const cues = H.toCuesByLine(H.applyRecovered(tokens, [window], { [window.tokenIndex]: result.words }));
  assert.equal(cues[0].text, 'the fucking president');
  assert.equal(cues[0].words[1].nsfw, true);
  assert.equal((await send('wp:whisper-window', req)).engine, 'moonshine');
  assert.equal(attempts, 1, 'do not run the rejected WebGPU provider again in this offscreen document');
});

test('a cold buffer-only recorder stores audio without calling speech inference', async () => {
  let inference = 0;
  const { send, blob } = engineFixture({ fallback: async () => { inference++; throw new Error('must not call'); } });
  assert.equal((await blob()).ok, true);
  const status = await send('wp:whisper-status');
  assert.equal(status.ringSegments, 1);
  assert.equal(status.heardMs, 3000);
  assert.equal(inference, 0);
});

test('recovery can hear the second half of a recording made at 2x video speed', async () => {
  const audio = Float32Array.from({ length: 32000 }, (_, i) => i < 16000 ? 0.1 : 0.4);
  const { send, blob } = engineFixture({ audio, primary: {
    async transcribe(pcm) {
      return { words: [{ text: pcm[0] > 0.3 ? 'late' : 'early', start: 0, end: 0.2 }] };
    }
  } });
  await send('wp:whisper-load');
  await blob({ endMediaMs: 5000 });
  const result = await send('wp:whisper-window', { startMs: 3500, endMs: 4500 });
  assert.equal(result.words[0]?.text, 'late', result.error);
  assert.ok(result.words[0].start >= 3500 && result.words[0].end <= 4500);
});
