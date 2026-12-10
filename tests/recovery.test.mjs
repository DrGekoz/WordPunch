import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import vm from 'node:vm';

const source = name => readFileSync(new URL('../ext/src/' + name, import.meta.url), 'utf8');

// Dispatches the shipped offscreen listener. Browser decoding and ONNX are external seams; their
// fixture outputs are deliberately not claimed as real audio capture or speech recognition.
function engineFixture({ primary, fallback, audio, probe = async () => null } = {}) {
  let listener;
  const rmsAudio = audio || new Float32Array(32000).fill(0.05);
  const context = vm.createContext({
    console, Float32Array, Blob, performance, atob, setTimeout: (fn, ms) => setTimeout(fn, ms).unref(), clearTimeout,
    Prefetch: { setFormats: formats => !!formats.length, probe },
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

test('offscreen uses a prefetched window 60 seconds in the future without recorded audio', async () => {
  const range = [];
  const {send} = engineFixture({
    async probe(start,end) { range.push([start,end]); return new Float32Array(32000).fill(0.12); },
    primary: { async transcribe(pcm) {
      assert.equal(pcm.length,32000);
      return {words:[{text:'shit',start:0.5,end:1}]};
    } }
  });
  const videoKey='yt:future';
  await send('wp:whisper-load');
  assert.equal((await send('wp:prefetch-set',{videoKey,formats:[{}]})).ok,true);
  assert.equal((await send('wp:whisper-status',{videoKey})).ringSegments,0);
  const reply=await send('wp:whisper-window',{videoKey,startMs:64500,endMs:66500});
  assert.deepEqual(range,[[64500,66500]]);
  assert.equal(reply.source,'ahead');
  assert.equal(reply.words[0].start,65000);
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

test('word order survives early and late ASR clocks, with or without caption wrapping', () => {
  const context = vm.createContext({});
  vm.runInContext(source('captions.js'), context);
  vm.runInContext(source('hybrid.js'), context);
  const C = context.WordPunchCaptions;
  const H = context.WordPunchHybrid;
  const tokens = H.tokensFromCues([{ start: 1000, end: 1900, words: [
    { text: 'Well,', start: 1000, end: 1250 },
    { text: '[__]', start: 1350, end: 1600 },
    { text: 'well.', start: 1600, end: 1900 }
  ] }]);
  const windows = H.recoveryWindows(tokens);
  const expected = ['Well,', 'fucking', 'well.'];
  for (const reportedStart of [800, 1740]) {
    const recovered = H.applyRecovered(tokens, windows, { 1: [
      { text: 'Well,', start: 1000, end: 1250 },
      { text: 'fucking', start: reportedStart, end: reportedStart + 350 },
      { text: 'well.', start: 1600, end: 1900 }
    ] });
    const cues = H.toCuesByLine(recovered);
    const rows = C.splitCuesToWidth(cues, text => text.length, 8);
    const timeline = new C.Timeline(rows);
    const clock = [1010, 1400, 1700];
    assert.deepEqual(clock.map(t => timeline.cueAt(t)?.text), expected, 'wrapped ASR start ' + reportedStart);
    assert.deepEqual(clock.map(t => cues[0].words[C.Timeline.wordIndexAt(cues[0], t)]?.text), expected, 'one row');
    assert.deepEqual(Array.from(recovered, w => [w.start, w.end]), [[1000, 1250], [1350, 1600], [1600, 1900]]);
    assert.equal(recovered[1].nsfw, true);
  }
});

test('multiple recovered words stay in spoken order inside the original mask span', () => {
  const { H } = engineFixture();
  const tokens = H.tokensFromCues([{ start: 1000, end: 2000, words: [
    { text: 'that', start: 1000, end: 1200 }, { text: '[__]', start: 1200, end: 1600 },
    { text: 'thing', start: 1600, end: 2000 }
  ] }]);
  const words = H.applyRecovered(tokens, H.recoveryWindows(tokens), { 1: [
    { text: 'that' }, { text: 'fucking', start: 1720, end: 1840 },
    { text: 'stupid', start: 1400, end: 1500 }, { text: 'thing' }
  ] });
  assert.deepEqual(Array.from(words, w => [w.text, w.start, w.end]), [
    ['that', 1000, 1200], ['fucking', 1200, 1400], ['stupid', 1400, 1600], ['thing', 1600, 2000]
  ]);
});

// Run the real content recovery pass with a deterministic player clock and captured ASR replies.
async function recoveryPass(words, replies, { changeSessionAt = -1, track, prefetch = false, passes = 1 } = {}) {
  const calls = [];
  const context = vm.createContext({ console, setTimeout: (fn, ms) => setTimeout(fn, ms).unref(), clearTimeout,
    document: { querySelectorAll: () => [{ currentTime: 5 }] },
    chrome: { runtime: { sendMessage(msg, cb) {
      if (msg.type === 'wp:whisper-status') return cb({ ringSegments: 1, heardMs: 5000, engine: 'moonshine' });
      assert.equal(msg.type, 'wp:whisper-window');
      calls.push([msg.startMs, msg.endMs]);
      if (calls.length === changeSessionAt) context.fixture.LOCAL.session++;
      const reply = replies[calls.length-1];
      cb(typeof reply === 'string' ? { engine: 'moonshine', words: reply.split(/\s+/).map(text => ({ text })) } : reply);
    } } }
  });
  for (const name of ['defaults.js', 'captions.js', 'hybrid.js']) vm.runInContext(source(name), context);
  const code = source('content.js');
  const cutoff = code.indexOf('  chrome.runtime.onMessage.addListener(');
  assert.ok(cutoff > 0);
  vm.runInContext(code.slice(0,cutoff) + `
    renderHybrid = function () {};
    startPrefetch = function () {};
    breadcrumb = function () {};
    globalThis.fixture = { LOCAL, HYBRID, hybridPass };
  })();`,context);
  const { LOCAL, HYBRID, hybridPass } = context.fixture;
  LOCAL.warmSent=true;
  LOCAL.videoKey=HYBRID.forKey='yt:captionFixture';
  if (prefetch) LOCAL.prefetchReady=LOCAL.videoKey;
  HYBRID.cues=track || [{start:1000,end:2500,words:words.map((text,i) => ({text,start:1000+i*200,end:1200+i*200}))}];
  for (let i=0; i<passes; i++) {
    HYBRID.lastRun=0;
    await hybridPass();
  }
  return {calls, text:LOCAL.hybridCues[0].text, heard: HYBRID.okCount || 0};
}

test('prefetch queues markers in playback order through the inclusive 60-second boundary', async () => {
  const marker=(t,lead,tail)=>({start:t-200,end:t+600,words:[
    {text:lead,start:t-200,end:t}, {text:'[__]',start:t,end:t+200}, {text:tail,start:t+200,end:t+600}
  ]});
  const track=[marker(2000,'old','echo'),marker(12000,'first','alpha'),marker(65000,'second','beta'),marker(65001,'third','gamma')];
  const {calls,heard}=await recoveryPass([],['first fuck alpha','second shit beta','old bastard echo'],{track,prefetch:true,passes:3});
  assert.deepEqual(calls.map(([start])=>start),[11350,64350,1350]);
  assert.equal(heard,3);
  const past=await recoveryPass([],['old bastard echo'],{track,passes:2});
  assert.deepEqual(past.calls.map(([start])=>start),[1350], 'future audio is never queued without prefetch');
});

test('one ASR reply for a mask run spanning lines preserves each source slot and timeline order', () => {
  const {H}=engineFixture();
  const tokens=H.tokensFromCues([
    {start:1000,end:1400,words:[{text:'well',start:1000,end:1200},{text:'[__]',start:1200,end:1400}]},
    {start:1500,end:2000,words:[{text:'[__]',start:1500,end:1700},{text:'okay',start:1700,end:2000}]}
  ]);
  const windows=H.recoveryWindows(tokens);
  assert.equal(windows.length,1);
  const cues=H.toCuesByLine(H.applyRecovered(tokens,windows,{1:{replacement:[{text:'fucking'},{text:'hell'}]}}));
  assert.deepEqual(Array.from(cues,c=>[c.text,c.start,c.end]),[['well fucking',1000,1400],['hell okay',1500,2000]]);
  const context=vm.createContext({});
  vm.runInContext(source('captions.js'),context);
  const timeline=new context.WordPunchCaptions.Timeline(cues);
  assert.equal(timeline.cueAt(1550).text,'hell okay');
});

test('WordPunch retries captured Moonshine anchor mismatch before replacing a marker', async () => {
  const result=await recoveryPass(['He','called','it','[__]','and','left.'],
    ['He quoted bullshit.', 'He caught it bullshit and said, Kant.']);
  assert.equal(result.text,'He called it bullshit and left.');
  assert.equal(result.heard,1);
  assert.equal(result.calls.length,2);
  assert.ok(result.calls[1][1] > result.calls[0][1]);
});

test('WordPunch does not insert a duplicated ASR anchor or request unnecessary audio', async () => {
  const result=await recoveryPass(['She','said','[__]','then','closed','the','door.'], ['She said fuck, then then.']);
  assert.equal(result.text,'She said fuck, then closed the door.');
  assert.equal(result.calls.length,1);
});

test('WordPunch retries plausible mishearing and leaves conflicting guesses masked', async () => {
  const track=['and','said','[__]','under','his','breath.'];
  const corrected=await recoveryPass(track,['And said Kant under his breath.', 'They said cunt under his breath.']);
  assert.equal(corrected.text,'and said cunt under his breath.');
  assert.equal(corrected.calls.length,2);
  const conflicted=await recoveryPass(track,['And said Kant under his breath.', "They said can't under his breath."]);
  assert.equal(conflicted.text,'and said [__] under his breath.');
  assert.equal(conflicted.heard,0);
});

test('WordPunch accepts novel masked words only when two anchored windows agree', async () => {
  const result=await recoveryPass(['I','said','[__]','twice.'],['I said numpty twice.', 'Yesterday I said Numpty twice.']);
  assert.equal(result.text,'I said Numpty twice.');
  assert.equal(result.calls.length,2);
});

test('WordPunch abandons a widened reply from a previous session without painting it', async () => {
  const result=await recoveryPass(['I','said','[__]','twice.'],['I said what.', 'I said fuck twice.'],{changeSessionAt:2});
  assert.equal(result.text,'I said [__] twice.');
  assert.equal(result.heard,0);
  assert.equal(result.calls.length,2);
});

test('WordPunch leaves a multi-word mask intact when only part of it is confirmed', async () => {
  const result=await recoveryPass(['I','said','[__]','[__]','twice.'],['I said fuck twice.', 'I said fuck twice.']);
  assert.equal(result.text,'I said [__] [__] twice.');
  assert.equal(result.heard,0);
});

test('widening cannot corroborate unknown text if the buffer returned the same slice', async () => {
  const reply={startMs:500,endMs:2000,words:['I','said','numpty','twice.'].map(text=>({text}))};
  const result=await recoveryPass(['I','said','[__]','twice.'],[reply,reply]);
  assert.equal(result.text,'I said [__] twice.');
  assert.equal(result.heard,0);
  assert.equal(result.calls.length,2);
});
