/* WordPunch unit tests — pure caption/font logic, no browser needed.
 * Run: node tests/run_tests.mjs
 */
import fs from 'node:fs';
import vm from 'node:vm';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ext = path.resolve(here, '..', 'ext');

function load(rel) {
  const src = fs.readFileSync(path.join(ext, rel), 'utf8');
  vm.runInThisContext(src, { filename: rel });
}

load('src/captions.js');
load('src/fonts.js');
load('src/defaults.js');
load('src/evidence.js');
load('src/hybrid.js');

const C = globalThis.WordPunchCaptions;
const F = globalThis.WordPunchFonts;
const D = globalThis.WordPunchDefaults;
const E = globalThis.WordPunchEvidence;
const H = globalThis.WordPunchHybrid;

let pass = 0;
let fail = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    pass++;
    console.log('  ok   ' + name);
  } catch (err) {
    fail++;
    failures.push(name + ' :: ' + err.message);
    console.log('  FAIL ' + name + ' :: ' + err.message);
  }
}

function eq(actual, expected, label) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error((label || 'value') + ' expected ' + e + ' got ' + a);
}
function ok(cond, label) {
  if (!cond) throw new Error(label || 'expected truthy');
}

/* ------------------------------------------------------------------ json3 */

const bytes = (s) => s;

const json3 = {
  events: [
    { tStartMs: 1000, dDurationMs: 1200, segs: [
      { utf8: 'Hello', tOffsetMs: 0 },
      { utf8: ' there', tOffsetMs: 300 },
      { utf8: ' mate.', tOffsetMs: 700 }
    ] },
    { tStartMs: 2400, dDurationMs: 900, segs: [
      { utf8: 'How', tOffsetMs: 0 },
      { utf8: ' are', tOffsetMs: 250 },
      { utf8: ' you', tOffsetMs: 500 }
    ] },
    { tStartMs: 6000, dDurationMs: 800, segs: [{ utf8: 'Later on' }] }
  ]
};

check('json3 keeps per-word offsets', () => {
  const words = C.wordsFromJson3(json3);
  eq(words.length, 7, 'word count');
  eq(words[0].start, 1000, 'first word start');
  eq(words[2].start, 1700, 'third word start');
  eq(words[6].text, 'Later on', 'phrase preserved');
});

check('phrase expansion splits by character weight and stays ordered', () => {
  const words = C.expandPhrases(C.wordsFromJson3(json3));
  eq(words.length, 8, 'split count');
  eq(words[6].text, 'Later', 'first half of phrase');
  eq(words[7].text, 'on', 'second half of phrase');
  for (let i = 0; i < words.length - 1; i++) {
    ok(words[i].end <= words[i + 1].start + 1, 'word ' + i + ' overlaps next');
    ok(words[i].end > words[i].start, 'word ' + i + ' has zero duration');
  }
});

check('word spans are non-zero for every word', () => {
  const words = C.expandPhrases(C.wordsFromJson3(json3));
  words.forEach((w) => ok(w.end > w.start, 'zero span for ' + w.text));
});

/* ------------------------------------------------------------------ cues */

check('grouping breaks on a sentence and on a long gap', () => {
  const cues = C.buildFromJson3(json3);
  eq(cues.length, 3, 'cue count');
  eq(cues[0].text, 'Hello there mate.', 'first cue text');
  eq(cues[0].start, 1000, 'first cue start');
  eq(cues[1].text, 'How are you', 'second cue text');
  eq(cues[2].text, 'Later on', 'third cue text');
});

check('cue word count never exceeds the cap', () => {
  const events = [];
  for (let i = 0; i < 40; i++) {
    events.push({ tStartMs: i * 300, dDurationMs: 280, segs: [{ utf8: ' w' + i, tOffsetMs: 0 }] });
  }
  const cues = C.buildFromJson3({ events });
  cues.forEach((c) => ok(c.words.length <= 9, 'cue has ' + c.words.length + ' words'));
  ok(cues.length >= 5, 'expected several cues, got ' + cues.length);
});

check('empty transcript produces no cues', () => {
  eq(C.buildFromJson3({ events: [] }), []);
  eq(C.buildFromJson3(null), []);
});

/* --------------------------------------------------------------- timeline */

check('timeline finds the cue under the playhead', () => {
  const cues = C.buildFromJson3(json3);
  const tl = new C.Timeline(cues);
  eq(tl.indexAt(1000), 0, 'start of cue 1');
  eq(tl.indexAt(1500), 0, 'middle of cue 1');
  eq(tl.indexAt(2500), 1, 'cue 2');
  eq(tl.indexAt(4200), -1, 'gap between cues');
  eq(tl.indexAt(6200), 2, 'cue 3');
  eq(tl.indexAt(900), -1, 'before the first cue');
});

check('timeline seeks backwards without losing sync', () => {
  const cues = C.buildFromJson3(json3);
  const tl = new C.Timeline(cues);
  eq(tl.indexAt(6200), 2, 'forward');
  eq(tl.indexAt(1200), 0, 'backward');
  eq(tl.indexAt(6200), 2, 'forward again');
});

check('word index tracks the spoken word', () => {
  const cues = C.buildFromJson3(json3);
  const cue = cues[0];
  eq(C.Timeline.wordIndexAt(cue, 900), -1, 'before start');
  eq(C.Timeline.wordIndexAt(cue, cue.words[0].start), 0, 'first word');
  eq(C.Timeline.wordIndexAt(cue, cue.words[2].start + 5), 2, 'third word');
});

check('word-level detection flags a real asr track', () => {
  ok(C.Timeline.wordLevel(C.buildFromJson3(json3)), 'expected word-level');
  const flat = [{ start: 0, end: 1000, words: [{ text: 'a b c', start: 0, end: 1000 }] }];
  ok(!C.Timeline.wordLevel(flat), 'single-blob cue is not word-level');
});

/* -------------------------------------------------------- panel timestamps */

check('panel timestamps parse hours/minutes/seconds', () => {
  eq(C.parseTimestamp('0:05'), 5000, '0:05');
  eq(C.parseTimestamp('1:02'), 62000, '1:02');
  eq(C.parseTimestamp('1:02:03'), 3723000, '1:02:03');
  eq(C.parseTimestamp(''), 0, 'empty');
});

/* -------------------------------------------------------------- font CSS */

check('font css keeps the latin face and reads its weight', () => {
  const css = [
    "@font-face { font-family: 'Montserrat'; font-style: normal; font-weight: 400;",
    "  src: url(https://fonts.gstatic.com/s/montserrat/v1/cyrillic.woff2) format('woff2');",
    '  unicode-range: U+0400-045F, U+0490-0491; }',
    "@font-face { font-family: 'Montserrat'; font-style: normal; font-weight: 900;",
    "  src: url(https://fonts.gstatic.com/s/montserrat/v1/latin.woff2) format('woff2');",
    '  unicode-range: U+0000-00FF, U+0131, U+2000-206F; }'
  ].join('\n');
  const faces = F.parseCss(css);
  eq(faces.length, 1, 'latin faces only');
  eq(faces[0].weight, '900', 'weight');
  ok(faces[0].url.includes('latin.woff2'), 'url');
});

check('font css url encodes the family and weights', () => {
  const url = F.cssUrl('Bebas Neue', [400, 700]);
  ok(url.includes('Bebas+Neue'), 'family encoded: ' + url);
  ok(url.includes('wght@400;700'), 'weights sorted: ' + url);
});

check('unavailable weights fall back to the nearest the family has', () => {
  const known = [{ f: 'Bebas Neue', c: 'Display', w: [400], p: 1 }];
  eq(F.weightsForFamily('Bebas Neue', [900], known), [400], 'nearest weight');
  eq(F.weightsForFamily('Bebas Neue', [400, 700], known), [400], 'keeps available weight');
  eq(F.weightsForFamily('Unknown Family', [900], known), [900], 'unknown family untouched');
});

/* ------------------------------------------------------- line window rules */

check('hide-upcoming holds earlier lines and never prints ahead', () => {
  const cues = C.buildFromJson3(json3);
  const rows = C.windowRows(cues, 1, 2, true);
  eq(rows.length, 2, 'two rows held');
  eq(rows[0].active, false, 'older line is not active');
  eq(rows[0].cue.text, cues[0].text, 'line 1 held');
  eq(rows[1].active, true, 'newest line is active');
  eq(rows[1].cue.text, cues[1].text, 'line 2 is the active one');
});

check('hide-upcoming with one line shows only the active cue', () => {
  const cues = C.buildFromJson3(json3);
  const rows = C.windowRows(cues, 1, 1, true);
  eq(rows.length, 1, 'single row');
  eq(rows[0].active, true, 'active');
  eq(rows[0].cue.text, cues[1].text, 'active cue');
});

check('hide-upcoming at the first cue has nothing to hold', () => {
  const cues = C.buildFromJson3(json3);
  const rows = C.windowRows(cues, 0, 3, true);
  eq(rows.length, 1, 'only the first cue exists');
  eq(rows[0].active, true, 'and it is active');
});

check('hide-upcoming never shows a future cue', () => {
  const cues = C.buildFromJson3(json3);
  const rows = C.windowRows(cues, 1, 3, true);
  const texts = rows.map(function (r) { return r.cue.text; });
  eq(texts.indexOf(cues[2].text), -1, 'third cue must not appear early');
});

check('upcoming-on shows the active line first, then the next ones', () => {
  const cues = C.buildFromJson3(json3);
  const rows = C.windowRows(cues, 0, 2, false);
  eq(rows.length, 2, 'two rows');
  eq(rows[0].active, true, 'active first');
  eq(rows[0].cue.text, cues[0].text, 'active cue first');
  eq(rows[1].active, false, 'next cue is preview');
  eq(rows[1].cue.text, cues[1].text, 'next cue second');
});

check('line count is clamped and out-of-range indexes return nothing', () => {
  const cues = C.buildFromJson3(json3);
  eq(C.windowRows(cues, 0, 99, false).length, Math.min(4, cues.length), 'clamped to 4');
  eq(C.windowRows(cues, 0, 0, false).length, 1, 'zero becomes one');
  eq(C.windowRows(cues, -1, 2, true).length, 0, 'negative index');
  eq(C.windowRows(cues, 99, 2, true).length, 0, 'past the end');
  eq(C.windowRows(null, 0, 2, true).length, 0, 'no cues');
});

/* ---------------------------------------------------- text hygiene / tags */

check('speaker arrows are stripped from every word', () => {
  eq(C.cleanWord('>> hello'), 'hello', 'leading arrows');
  eq(C.cleanWord('>>'), '', 'arrows only');
  eq(C.cleanWord('bye >>'), 'bye', 'trailing arrows');
  eq(C.cleanWord('>>>'), '', 'triple arrows');
  ok(C.cleanWord('a >> b') === 'a >> b', 'mid-line arrows inside a phrase are left for the filter');
});

check('tags are recognised in square and round brackets', () => {
  eq(C.tagOf('[laughter]'), 'laughter', 'square');
  eq(C.tagOf('(applause)'), 'applause', 'round');
  eq(C.tagOf('hello'), null, 'not a tag');
  eq(C.tagOf('[unclosed'), null, 'unclosed');
});

check('arrows never reach a rendered cue', () => {
  const cues = C.groupCues(C.expandPhrases([
    { text: '>>', start: 0, end: 300 },
    { text: 'hello there', start: 300, end: 1200 }
  ]));
  const clean = C.applyTextOptions(cues, false);
  const text = clean.map(function (c) { return c.text; }).join(' ');
  eq(text.indexOf('>>'), -1, 'no arrows in ' + JSON.stringify(text));
});

check('tags are hidden by default and kept when accessibility captions is on', () => {
  const cues = C.groupCues(C.expandPhrases([
    { text: '[laughter]', start: 0, end: 400 },
    { text: 'that was funny', start: 400, end: 2000 }
  ]));
  const off = C.applyTextOptions(cues, false);
  const offText = off.map(function (c) { return c.text; }).join(' ');
  eq(offText.indexOf('laughter'), -1, 'tag hidden: ' + offText);

  const on = C.applyTextOptions(cues, true);
  const onWords = on[0].words;
  eq(onWords[0].text, '[laughter]', 'tag kept');
  eq(onWords[0].tag, true, 'tag flagged for styling');
  eq(on[0].text, '[laughter] that was funny', 'spacing around the tag');
});

check('multi-word tags stay one token', () => {
  const parts = C.mergeTagParts(['[sighs', 'heavily]', 'and', 'leaves']);
  eq(parts, ['[sighs heavily]', 'and', 'leaves'], 'merged');
});

check('empty cues disappear once their text is filtered out', () => {
  const cues = [{ start: 0, end: 500, words: [{ text: '[music]', start: 0, end: 500 }], text: '[music]' }];
  eq(C.applyTextOptions(cues, false).length, 0, 'tag-only cue dropped');
  eq(C.applyTextOptions(cues, true).length, 1, 'kept when tags are on');
});

check('a stray bracket cannot swallow the rest of the line', () => {
  const words = ['so', 'I', '(inaudible', 'then', 'he', 'left', 'the', 'room', 'and', 'never', 'came', 'back'];
  const parts = C.mergeTagParts(words);
  const flat = parts.join(' ');
  eq(flat, 'so I (inaudible then he left the room and never came back', 'nothing dropped');
  eq(parts[2], '(inaudible then he', 'buffer released after three words');
});

check('a real multi-word tag still merges', () => {
  const parts = C.mergeTagParts(['[sighs', 'heavily]', 'then', 'speaks']);
  eq(parts[0], '[sighs heavily]', 'merged');
  eq(parts.length, 3, 'three tokens');
});

check('speech is never dropped when tags are off', () => {
  const words = ['so', 'I', '(inaudible', 'then', 'he', 'left', 'the', 'room'];
  const cues = C.groupCues(C.expandPhrases(words.map(function (w, i) {
    return { text: w, start: i * 300, end: (i + 1) * 300 };
  })));
  const out = C.applyTextOptions(cues, false);
  const spoken = out.map(function (c) { return c.text; }).join(' ');
  for (const w of ['so', 'I', 'then', 'he', 'left', 'the', 'room']) {
    ok(spoken.indexOf(w) !== -1, 'kept ' + w + ' in ' + JSON.stringify(spoken));
  }
});

/* --------------------------------------------------- capital letters force a new line */

function words(list, step = 300) {
  return list.map(function (w, i) {
    return { text: w, start: i * step, end: (i + 1) * step };
  });
}

check('a capitalised word starts a new line', () => {
  const cue = { start: 0, end: 2100, text: 'is the best Adam Ray This character ever.',
                words: words(['is', 'the', 'best', 'Adam', 'Ray', 'This', 'character', 'ever.']) };
  const parts = C.splitCueAtCapitals(cue);
  eq(parts.length, 4, 'four lines: every capital starts one');
  eq(parts[0].text, 'is the best', 'first');
  eq(parts[1].text, 'Adam', 'name');
  eq(parts[2].text, 'Ray', 'name');
  eq(parts[3].text, 'This character ever.', 'last');
});

check('split lines keep their own word timings', () => {
  const cue = { start: 0, end: 1200, text: 'and then Bob spoke',
                words: words(['and', 'then', 'Bob', 'spoke']) };
  const parts = C.splitCueAtCapitals(cue);
  eq(parts.length, 2, 'two lines');
  eq(parts[0].end, 600, 'first line ends with its last word');
  eq(parts[1].start, 600, 'second line starts with its first word');
  eq(parts[1].words.length, 2, 'words carried over');
});

check('a cue with no capitals is untouched', () => {
  const cue = { start: 0, end: 900, text: 'we went home quietly',
                words: words(['we', 'went', 'home', 'quietly']) };
  const parts = C.splitCueAtCapitals(cue);
  eq(parts.length, 1, 'one line');
  eq(parts[0].text, 'we went home quietly', 'text kept');
});

check('leading punctuation still counts as a capital', () => {
  eq(C.startsCapital({ text: '"Hello' }), true, 'quoted');
  eq(C.startsCapital({ text: '...And' }), true, 'ellipsis');
  eq(C.startsCapital({ text: 'don\'t' }), false, 'lowercase');
  eq(C.startsCapital({ text: '42' }), false, 'digits');
  eq(C.startsCapital({ text: 'OK' }), false, 'acronyms are shouted, not a new line');
  eq(C.startsCapital({ text: 'THIS' }), false, 'all caps is not a sentence start');
});

check('a whole track can be split in one pass', () => {
  const cues = [
    { start: 0, end: 600, text: 'one two', words: words(['one', 'two']) },
    { start: 600, end: 1500, text: 'then Sarah left', words: words(['then', 'Sarah', 'left']) }
  ];
  const out = C.splitCuesAtCapitals(cues);
  eq(out.length, 3, 'three lines total');
  eq(out.map(c => c.text).join(' | '), 'one two | then | Sarah left', 'order preserved');
});

/* ------------------------------------------------------------- defaults/on-by-default */

check('the master switch ships on', () => {
  eq(D.DEFAULTS.enabled, true, 'DEFAULTS.enabled');
  eq(D.withDefaults(null).enabled, true, 'empty storage');
  eq(D.withDefaults({}).enabled, true, 'blank object');
});

check('an explicit opt-out is respected', () => {
  eq(D.withDefaults({ enabled: false }).enabled, false, 'user turned it off');
});

check('both page types start enabled', () => {
  eq(D.DEFAULTS.videosOn, true, 'videos');
  eq(D.DEFAULTS.shortsOn, true, 'shorts');
});

check('a partial stored style inherits the on defaults', () => {
  const s = D.withDefaults({ fontFamily: 'Roboto Mono' });
  eq(s.enabled, true, 'still enabled');
  eq(s.videosOn, true, 'videos still enabled');
  eq(s.fontFamily, 'Roboto Mono', 'stored value kept');
});

/* ------------------------------------------------------- shared word styling */

check('cssFor renders the configured size verbatim (no preview scaling)', () => {
  const css = C.cssFor({ fontSize: 54, fontFamily: 'Delicious Handrawn', color: '#fff', fontWeight: 900 });
  ok(css.indexOf('font-size:54px') !== -1, 'size is passed through unchanged');
  ok(css.indexOf('22px') === -1 && css.indexOf('23px') === -1, 'no 0.42-style multiplier remains');
  ok(css.indexOf('Delicious Handrawn') !== -1, 'family is passed through');
});

check('cssFor carries the background box when one is set', () => {
  const css = C.cssFor({ fontSize: 40, fontFamily: 'Montserrat', color: '#fff',
                         backgroundColor: 'rgba(0,0,0,.6)', padding: 8, borderRadius: 6 });
  ok(css.indexOf('background:rgba(0,0,0,.6)') !== -1, 'background kept');
  ok(css.indexOf('padding:8px 12.8px') !== -1, 'padding scaled like the page');
});

/* --------------------------------------------------------------- sync / lead */

check('entrance animations lead by their own duration so they land on the word', () => {
  eq(C.syncLead({ animation: 'pop', animMs: 180 }), 180, 'pop');
  eq(C.syncLead({ animation: 'slide', animMs: 200 }), 200, 'slide');
  eq(C.syncLead({ animation: 'bounce', animMs: 120 }), 120, 'bounce');
});

check('karaoke, typewriter and none lead by zero', () => {
  eq(C.syncLead({ animation: 'karaoke', animMs: 180 }), 0, 'karaoke');
  eq(C.syncLead({ animation: 'typewriter', animMs: 180 }), 0, 'typewriter');
  eq(C.syncLead({ animation: 'none', animMs: 180 }), 0, 'none');
});

check('the user trim is added per animation', () => {
  const style = { animation: 'pop', animMs: 180, sync: { global: 0, byAnim: { pop: 40, karaoke: 90 } } };
  eq(C.syncLead(style), 220, 'pop base + trim');
  eq(C.syncTrim(style), 40, 'trim excludes the base');
  const kara = { animation: 'karaoke', animMs: 180, sync: { global: 0, byAnim: { karaoke: 90 } } };
  eq(C.syncLead(kara), 90, 'karaoke trim only');
});

check('a global trim shifts every animation', () => {
  const style = { animation: 'karaoke', animMs: 180, sync: { global: 60, byAnim: {} } };
  eq(C.syncLead(style), 60, 'global only');
  const pop = { animation: 'pop', animMs: 100, sync: { global: -30, byAnim: { pop: 10 } } };
  eq(C.syncLead(pop), 80, 'base + per-anim + global');
});

check('lead is clamped and survives a missing sync object', () => {
  eq(C.syncLead({ animation: 'pop', animMs: 180 }), 180, 'no sync object');
  eq(C.syncLead({ animation: 'pop', animMs: 180, sync: { byAnim: { pop: 9000 } } }), 1500, 'upper clamp');
  eq(C.syncLead({ animation: 'karaoke', sync: { byAnim: { karaoke: -9000 } } }), -1500, 'lower clamp');
  eq(C.syncLead({}), 0, 'empty style');
});

check('a resync (zeroed trims) reproduces the computed default', () => {
  const zero = { animation: 'bounce', animMs: 240, sync: { global: 0, byAnim: { bounce: 0 } } };
  eq(C.syncLead(zero), 240, 'bounce leads by its duration');
  eq(C.syncTrim(zero), 0, 'and carries no trim');
});

/* ------------------------------------------------------------------ report */

(() => {
  console.log('');
  /* ---- local transcript caching, dedupe and per-video identity ---- */

  check('video key comes from the watch query', () => {
    eq(C.videoKeyFor('https://www.youtube.com/watch?v=pPGXbaNqU4I&t=90s'), 'yt:pPGXbaNqU4I');
  });

  check('video key comes from shorts and embeds', () => {
    eq(C.videoKeyFor('https://www.youtube.com/shorts/abc123XYZ_-'), 'yt:abc123XYZ_-');
    eq(C.videoKeyFor('https://www.youtube.com/embed/abc123XYZ_-'), 'yt:abc123XYZ_-');
  });

  check('different videos never share a key', () => {
    ok(C.videoKeyFor('https://www.youtube.com/watch?v=aaaaaaaaaaa') !==
       C.videoKeyFor('https://www.youtube.com/watch?v=bbbbbbbbbbb'), 'two videos collided');
  });

  check('a non-youtube page still gets a stable key', () => {
    eq(C.videoKeyFor('https://example.com/clip'), 'url:https://example.com/clip');
  });

  check('merging the same words twice adds nothing', () => {
    const words = [{ text: 'hello', start: 1000, end: 1300 }];
    eq(C.mergeWords(words, [{ text: 'hello', start: 1010, end: 1300 }]), 0);
    eq(words.length, 1);
  });

  check('overlapping segments do not repeat words on screen', () => {
    const a = [{ text: 'the', start: 0, end: 200 }, { text: 'big', start: 200, end: 500 }];
    const b = [{ text: 'big', start: 210, end: 500 }, { text: 'sea', start: 500, end: 800 }];
    eq(C.mergeWords(a, b), 1);
    eq(a.map((w) => w.text).join(' '), 'the big sea');
  });

  check('punctuation and case do not defeat the dedupe', () => {
    const words = [{ text: 'Big,', start: 500, end: 700 }];
    eq(C.mergeWords(words, [{ text: 'big', start: 505, end: 700 }]), 0);
  });

  check('merging keeps the transcript in time order', () => {
    const words = [{ text: 'later', start: 900, end: 1000 }];
    C.mergeWords(words, [{ text: 'earlier', start: 100, end: 200 }]);
    eq(words[0].text, 'earlier');
  });

  check('trim keeps the newest words', () => {
    const words = [];
    for (let i = 0; i < 10; i++) words.push({ text: 'w' + i, start: i * 100, end: i * 100 + 80 });
    const trimmed = C.trimWords(words, 3);
    eq(trimmed.length, 3);
    eq(trimmed[2].text, 'w9');
  });

  check('cached transcript answers what is being spoken', () => {
    const words = [{ text: 'one', start: 0, end: 400 }, { text: 'two', start: 400, end: 800 }];
    eq(C.wordAt(words, 500).text, 'two');
    eq(C.wordAt(words, -10), null);
  });

  /* ---- cache coverage: what is already transcribed ---- */

  check('a well-filled span counts as covered', () => {
    const words = [];
    for (let i = 0; i < 4; i++) words.push({ text: 'w', start: i * 1500, end: i * 1500 + 900 });
    ok(C.cacheCovers(words, 0, 6000), 'should be covered');
  });

  check('an empty span is never covered', () => {
    ok(!C.cacheCovers([], 0, 6000), 'empty transcript');
    ok(!C.cacheCovers([{ text: 'a', start: 0, end: 400 }], 20000, 26000), 'no words in span');
  });

  check('a hole at the edge means it still needs transcribing', () => {
    const words = [{ text: 'a', start: 0, end: 400 }, { text: 'b', start: 1500, end: 1900 }];
    ok(!C.cacheCovers(words, 0, 6000), 'nothing near the end');
  });

  check('sparse words do not count as covered', () => {
    const words = [{ text: 'a', start: 0, end: 300 }, { text: 'b', start: 5900, end: 6100 }];
    ok(!C.cacheCovers(words, 0, 6000), 'two words across six seconds is not a transcript');
  });

  /* ---- censored-word recovery ---- */

  check('markers are recognised, caption noise is not a word', () => {
    ok(H.isMarker('[_]'), '[_] is a marker');
    ok(H.isMarker('[___]'), '[___] is a marker');
    ok(!H.isMarker('hello'), 'a word is not a marker');
    ok(H.isNoise('[Music]'), '[Music] is noise');
    ok(H.isNoise('(laughs)'), '(laughs) is noise');
    ok(!H.isNoise('[_]'), 'a marker must survive the noise filter');
  });

  check('tokens keep markers and drop noise', () => {
    const toks = H.tokenize([{ start: 0, end: 2000, text: 'well [_] that [Music] was fun' }]);
    eq(toks.length, 5);
    eq(toks[1].text, '[_]');
    ok(toks[1].marker, 'second token is a marker');
    eq(toks[2].text, 'that');
    eq(toks[4].text, 'fun');
  });

  check('local words give each token its time', () => {
    const toks = H.tokenize([{ start: 0, end: 900, text: 'the big [_] lie' }]);
    const local = [
      { text: 'the', start: 100, end: 200 },
      { text: 'big', start: 300, end: 500 },
      { text: 'lie', start: 800, end: 950 }
    ];
    const aligned = H.alignTokens(toks, local);
    eq(aligned[0].start, 100);
    eq(aligned[1].start, 300);
    eq(aligned[3].start, 800);
    // the marker is interpolated between "big" and "lie"
    ok(aligned[2].start >= 500 && aligned[2].start <= 800, 'marker time falls between its neighbours');
  });

  check('recovery window spans the words either side', () => {
    const aligned = [
      { text: 'that', start: 1000, end: 1200, marker: false },
      { text: '[_]', start: 1250, end: 1400, marker: true },
      { text: 'awful', start: 1450, end: 1700, marker: false }
    ];
    const w = H.recoveryWindows(aligned, { padMs: 100 });
    eq(w.length, 1);
    // the window covers both anchors and is widened to the minimum the model needs for context
    ok(w[0].start <= 1100, 'covers the word before');
    ok(w[0].end >= 1550, 'covers the word after');
    ok(w[0].end - w[0].start >= 1200, 'wide enough to be recognised');
    eq(w[0].before, 'that');
    eq(w[0].after, 'awful');

    const tight = H.recoveryWindows([
      { text: 'so', start: 1000, end: 1100, marker: false },
      { text: '[_]', start: 1120, end: 1180, marker: true },
      { text: 'then', start: 1200, end: 1300, marker: false }
    ], { padMs: 20 });
    ok(tight[0].end - tight[0].start >= 1200, 'a tight pair of anchors is still widened');
  });

  check('consecutive markers become one window', () => {
    const aligned = [
      { text: 'so', start: 0, end: 200, marker: false },
      { text: '[_]', start: 200, end: 300, marker: true },
      { text: '[_]', start: 300, end: 400, marker: true },
      { text: 'then', start: 600, end: 800, marker: false }
    ];
    const w = H.recoveryWindows(aligned, { padMs: 0 });
    eq(w.length, 1);
    eq(w[0].markerCount, 2);
  });

  check('a huge gap is capped so the model is not asked for a minute of audio', () => {
    const aligned = [
      { text: 'so', start: 0, end: 200, marker: false },
      { text: '[_]', start: 200, end: 300, marker: true },
      { text: 'then', start: 9000, end: 9200, marker: false }
    ];
    const w = H.recoveryWindows(aligned, { padMs: 0, maxMs: 4000 });
    ok(w[0].capped, 'window was capped');
    eq(w[0].end - w[0].start, 4000);
  });

  check('recovered swears replace the marker and are flagged', () => {
    const toks = [
      { text: 'that', start: 1000, end: 1200, marker: false },
      { text: '[_]', start: 1250, end: 1400, marker: true, cueStart: 0, cueEnd: 2000 },
      { text: 'awful', start: 1450, end: 1700, marker: false }
    ];
    const windows = H.recoveryWindows(toks, { padMs: 100 });
    const heard = { 1: [
      { text: 'that', start: 1010, end: 1190 },
      { text: 'fucking', start: 1260, end: 1420 },
      { text: 'awful', start: 1460, end: 1690 }
    ] };
    const out = H.applyRecovered(toks, windows, heard);
    eq(out.length, 3, 'anchors stay, marker replaced by one swear');
    eq(out[1].text, 'fucking');
    ok(out[1].nsfw, 'swear is flagged');
    ok(!out[0].nsfw && !out[2].nsfw, 'anchor words are not flagged as swears');
  });

  check('a run of swears is fully recovered', () => {
    const toks = [
      { text: 'you', start: 0, end: 200, marker: false },
      { text: '[_]', start: 200, end: 300, marker: true },
      { text: 'idiot', start: 900, end: 1100, marker: false }
    ];
    const windows = H.recoveryWindows(toks, { padMs: 50 });
    const heard = { 1: [
      { text: 'you', start: 0, end: 200 },
      { text: 'fucking', start: 240, end: 480 },
      { text: 'stupid', start: 500, end: 760 },
      { text: 'idiot', start: 900, end: 1100 }
    ] };
    const out = H.applyRecovered(toks, windows, heard);
    const swears = out.filter(function (t) { return t.nsfw; }).map(function (t) { return t.text; });
    eq(swears.join(' '), 'fucking stupid');
  });

  check('nothing recovered leaves the marker in place', () => {
    const toks = [{ text: 'so', start: 0, end: 100, marker: false },
                  { text: '[_]', start: 100, end: 200, marker: true, cueStart: 0, cueEnd: 300 },
                  { text: 'then', start: 300, end: 400, marker: false }];
    const out = H.applyRecovered(toks, H.recoveryWindows(toks, {}), {});
    eq(out[1].text, '[_]');
  });

  check('rebuilt cues carry the swear flag to the renderer', () => {
    const toks = [
      { text: 'that', start: 1000, end: 1200, marker: false },
      { text: 'fucking', start: 1250, end: 1400, marker: false, nsfw: true },
      { text: 'awful', start: 1450, end: 1700, marker: false }
    ];
    const cues = H.toCues(toks, 700);
    eq(cues.length, 1);
    ok(cues[0].words[1].nsfw, 'the swear keeps its flag');
    ok(!cues[0].words[0].nsfw, 'the anchor does not');
  });

  check('a recovered swear keeps its flag through re-wrapping', () => {
    const cues = [{ start: 0, end: 900, text: 'that fucking mess', level: 1, words: [
      { text: 'that', start: 0, end: 200 },
      { text: 'fucking', start: 200, end: 500, nsfw: true },
      { text: 'mess', start: 500, end: 900 }
    ] }];
    const out = C.applyTextOptions(cues, false);
    ok(out[0].words[1].nsfw, 'swear flag survived');
    ok(!out[0].words[0].nsfw, 'anchor word not flagged');
  });

  /* ---- caption-timed tokens: the clock is YouTube's, not the model's ---- */

  check('tokens take their times from the caption words', () => {
    const cues = [{ start: 1000, end: 3000, text: 'the big lie', words: [
      { text: 'the', start: 1000, end: 1200 },
      { text: 'big', start: 1200, end: 1800 },
      { text: 'lie', start: 2400, end: 2900 }
    ] }];
    const toks = H.tokensFromCues(cues);
    eq(toks.length, 3);
    eq(toks[0].start, 1000);
    eq(toks[1].end, 1800);
    eq(toks[2].start, 2400);
    eq(toks[0].cueId, 0);
  });

  check('a cue without word times spreads its words across its own span', () => {
    const cues = [{ start: 0, end: 4000, text: 'one two three four' }];
    const toks = H.tokensFromCues(cues);
    eq(toks.length, 4);
    eq(toks[0].start, 0);
    eq(toks[1].start, 1000);
    eq(toks[3].start, 3000);
    eq(toks[3].end, 4000);
  });

  check('markers keep their place in the caption timing', () => {
    const cues = [{ start: 0, end: 3000, text: 'that [_] awful', words: [
      { text: 'that', start: 0, end: 400 },
      { text: '[_]', start: 500, end: 900 },
      { text: 'awful', start: 1500, end: 2000 }
    ] }];
    const toks = H.tokensFromCues(cues);
    ok(toks[1].marker, 'marker survives');
    eq(toks[1].start, 500);
    const w = H.recoveryWindows(toks, { padMs: 100 });
    eq(w.length, 1);
    eq(w[0].start, 300);    // the anchor word ends at 400, minus the 100 ms pad
    ok(w[0].end >= 1500);
  });

  check('rebuilt lines keep YouTube line breaks and their times', () => {
    const cues = [
      { start: 0, end: 2000, text: 'a b', words: [{ text: 'a', start: 0, end: 800 }, { text: 'b', start: 900, end: 1900 }] },
      { start: 5000, end: 7000, text: 'c d', words: [{ text: 'c', start: 5000, end: 5600 }, { text: 'd', start: 6000, end: 6900 }] }
    ];
    const toks = H.tokensFromCues(cues);
    const out = H.toCuesByLine(toks);
    eq(out.length, 2, 'same number of lines as the captions');
    eq(out[0].start, 0);
    eq(out[1].start, 5000);
    eq(out[1].words[0].text, 'c');
  });

  check('a recovered swear keeps its caption line and neighbours', () => {
    const cues = [{ start: 0, end: 3000, text: 'that [_] awful', words: [
      { text: 'that', start: 0, end: 400 },
      { text: '[_]', start: 500, end: 900 },
      { text: 'awful', start: 1500, end: 2000 }
    ] }];
    const toks = H.tokensFromCues(cues);
    const wins = H.recoveryWindows(toks, { padMs: 100 });
    const heard = { 1: [{ text: 'fucking', start: 620, end: 1400 }] };
    const out = H.toCuesByLine(H.applyRecovered(toks, wins, heard));
    eq(out.length, 1);
    eq(out[0].words.map(function (w) { return w.text; }).join(' '), 'that fucking awful');
    ok(out[0].words[1].nsfw, 'the swear is flagged');
    eq(out[0].words[0].start, 0, 'the anchor keeps its caption time');
  });

})();

check('the drop shadow is a filter built from the painted glyphs', () => {
  eq(C.dropShadowFilter({ shadowOn: true, shadowX: -3, shadowY: 7, shadowBlur: 12, shadowOpacity: 40,
    shadowColor: '#102030' }), 'drop-shadow(-3px 7px 12px rgba(16,32,48,0.4))', 'offsets and opacity as set');
});

check('a light face and a heavy stroked face give the same filter', () => {
  // drop-shadow is cast from the glyphs as painted, so weight and stroke are handled by the browser -
  // the same numbers produce the same filter, and the rendering differs on its own
  const base = { shadowOn: true, shadowX: 4, shadowY: 4, shadowBlur: 8, shadowOpacity: 50, shadowColor: '#000000' };
  const light = C.dropShadowFilter(Object.assign({}, base, { fontWeight: 300, outlineWidth: 0 }));
  const heavy = C.dropShadowFilter(Object.assign({}, base, { fontWeight: 900, outlineWidth: 5 }));
  eq(heavy, light, 'no arithmetic guessing at weight or stroke');
});

check('a shadow that is off casts nothing but stays a combinable filter', () => {
  const off = C.dropShadowFilter({ shadowOn: false, shadowX: 5, shadowY: 5, shadowBlur: 5, shadowOpacity: 90 });
  ok(/^drop-shadow\(/.test(off), 'still a filter, so saturate() can follow it');
  ok(off.indexOf('rgba(0,0,0,0)') !== -1, 'fully transparent');
});

check('cssFor keeps the drop shadow out of the text-shadow stack', () => {
  const css = C.cssFor({ fontSize: 52, fontFamily: 'Montserrat', fontWeight: 900, outlineWidth: 0,
    shadowOn: true, shadowX: 9, shadowY: 9, shadowBlur: 9, shadowOpacity: 99, shadowColor: '#FF0000' });
  ok(css.indexOf('9px 9px 9px') === -1, 'the filter carries it');
  ok(css.indexOf('0 4px 14px') === -1, 'and no soft shadow is stacked underneath');
});

check('the soft shadow is untouched while the drop shadow is off', () => {
  const css = C.cssFor({ fontSize: 52, fontFamily: 'Montserrat', fontWeight: 900, outlineWidth: 0,
    shadowOn: false, shadowX: 9, shadowY: 9, shadowBlur: 9, shadowOpacity: 99 });
  ok(css.indexOf('9px 9px 9px') === -1, 'the user offsets are not used');
  ok(css.indexOf('0 4px 14px') !== -1, 'the default soft shadow is');
});

check('a malformed shadow colour falls back to black instead of breaking the filter', () => {
  eq(C.dropShadowFilter({ shadowOn: true, shadowX: 1, shadowY: 2, shadowBlur: 3, shadowOpacity: 50,
    shadowColor: 'not-a-colour' }), 'drop-shadow(1px 2px 3px rgba(0,0,0,0.5))', 'black is used');
});

check('the stylesheet applies the filter per line and keeps idle dimming', () => {
  const css = C.overlayCss('.x').join('');
  ok(css.indexOf('--wp-drop,drop-shadow') !== -1, 'a no-op default so it can combine with saturate()');
  ok(css.indexOf('saturate(.75)') !== -1, 'idle lines still dim');
});

/* ---------------------------------------------------------------- presets */

check('there are plenty of presets and each one is complete', () => {
  const keys = Object.keys(D.PRESETS);
  ok(keys.length >= 24, 'at least 24 presets (' + keys.length + ')');
  for (const k of keys) {
    const p = D.PRESETS[k];
    ok(!!p.label, k + ' has a label');
    ok(!!p.fontFamily, k + ' names a font');
    ok(Number(p.fontSize) > 0, k + ' has a size');
  }
});

check('preset labels are unique, so the panel never shows two the same', () => {
  const seen = new Set();
  for (const k of Object.keys(D.PRESETS)) {
    const label = D.PRESETS[k].label.toLowerCase();
    ok(!seen.has(label), 'duplicate label: ' + label);
    seen.add(label);
  }
});

check('a preset can carry its own drop shadow', () => {
  const withShadow = Object.keys(D.PRESETS).filter(k => D.PRESETS[k].shadowOn === true);
  ok(withShadow.length >= 3, 'several presets define a shadow');
});

check('a preset that sets a background also sets padding and radius', () => {
  for (const k of Object.keys(D.PRESETS)) {
    const p = D.PRESETS[k];
    if (!p.backgroundColor || p.backgroundColor === 'transparent') continue;
    ok(p.padding > 0, k + ' needs padding');
    ok(p.borderRadius >= 0, k + ' needs a radius');
  }
});

/* -------------------------------------------------- cutting a line, not shrinking it */

check('an over-long cue is cut into a following line, keeping the caption times', () => {
  const cue = { start: 0, end: 3000, text: 'one two three four five six', words: [
    { t: 'one', start: 0, end: 500 }, { t: 'two', start: 500, end: 1000 },
    { t: 'three', start: 1000, end: 1500 }, { t: 'four', start: 1500, end: 2000 },
    { t: 'five', start: 2000, end: 2500 }, { t: 'six', start: 2500, end: 3000 }
  ] };
  // "one two three" fits in 200px, "four" does not
  const measure = function (text) { return text.split(' ').length * 70; };
  const rows = C.splitCuesToWidth([cue], measure, 200);
  eq(rows.length, 3, 'three rows of two words each');
  eq(rows[0].text, 'one two', 'first row keeps what fits');
  eq(rows[0].start, 0);
  eq(rows[0].end, 1000, 'first row ends where its last word ends');
  eq(rows[1].text, 'three four', 'the rest follows on as its own line');
  eq(rows[1].start, 1000, 'the following line starts at its own word');
  eq(rows[2].text, 'five six', 'and continues');
  eq(rows[2].end, 3000, 'the last row ends at the original end');
});

check('a cue that already fits is left exactly as it was', () => {
  const cue = { start: 0, end: 1000, text: 'short line', words: [
    { t: 'short', start: 0, end: 500 }, { t: 'line', start: 500, end: 1000 } ] };
  const rows = C.splitCuesToWidth([cue], function () { return 50; }, 500);
  eq(rows.length, 1);
  eq(rows[0], cue, 'the same object, untouched');
});

check('cut rows keep every word, in order, with no duplicates', () => {
  const words = [];
  for (let i = 0; i < 12; i++) words.push({ t: 'w' + i, start: i * 100, end: i * 100 + 100 });
  const cue = { start: 0, end: 1200, text: words.map(w => w.t).join(' '), words: words };
  const rows = C.splitCuesToWidth([cue], function (text) { return text.split(' ').length * 60; }, 180);
  const flat = rows.reduce(function (acc, r) { return acc.concat(r.words.map(w => w.t)); }, []);
  eq(flat.length, 12, 'all words survive');
  eq(flat.join(','), words.map(w => w.t).join(','), 'in the original order');
});

check('a single word wider than the row is left alone so it can be shrunk instead', () => {
  const cue = { start: 0, end: 300, text: 'supercalifragilistic', words: [
    { t: 'supercalifragilistic', start: 0, end: 300 } ] };
  const rows = C.splitCuesToWidth([cue], function () { return 9000; }, 200);
  eq(rows.length, 1, 'nothing to cut');
});

/* ------------------------------------------------ swear recovery, the matching step */

function markerTokens() {
  return [
    { text: 'so', start: 0, end: 400, marker: false, cueId: 0 },
    { text: '[ __ ]', start: 400, end: 900, marker: true, cueId: 0 },
    { text: 'then', start: 900, end: 1400, marker: false, cueId: 0 }
  ];
}

function winFor() {
  return [{ tokenIndex: 1, before: 'so', after: 'then', start: 400, end: 900 }];
}

check('a recovered word replaces the marker and is flagged', () => {
  const heard = { 1: [
    { text: 'so', start: 100, end: 380 },
    { text: 'fucking', start: 420, end: 820 },
    { text: 'then', start: 940, end: 1200 }
  ] };
  const out = H.applyRecovered(markerTokens(), winFor(), heard);
  eq(out.length, 3, 'the marker is gone, one word in its place');
  eq(out[1].text, 'fucking');
  eq(out[1].nsfw, true, 'flagged for the red highlight');
  eq(out[1].marker, false);
});

check('anchors are matched even when the model punctuates or capitalises them', () => {
  const heard = { 1: [
    { text: 'So,', start: 100, end: 380 },
    { text: 'fuck.', start: 420, end: 820 },
    { text: 'Then', start: 940, end: 1200 }
  ] };
  const out = H.applyRecovered(markerTokens(), winFor(), heard);
  eq(out.length, 3, 'still exactly one word recovered');
  eq(out[1].text, 'fuck.', 'the model punctuation is kept');
});

check('if the anchors are missing the middle of the heard run is used', () => {
  const heard = { 1: [
    { text: 'unclear', start: 100, end: 380 },
    { text: 'bloody', start: 420, end: 820 },
    { text: 'mumble', start: 940, end: 1200 }
  ] };
  const out = H.applyRecovered(markerTokens(), winFor(), heard);
  eq(out.length, 3, 'one word in place of the marker');
  eq(out[1].text, 'bloody', 'taken from between the two known ends');
});

check('a model that only hears another hole leaves the marker alone', () => {
  const heard = { 1: [
    { text: 'so', start: 100, end: 380 },
    { text: '[_]', start: 420, end: 820 },
    { text: 'then', start: 940, end: 1200 }
  ] };
  const out = H.applyRecovered(markerTokens(), winFor(), heard);
  eq(out[1].marker, true, 'the transcript stays honest about the gap');
  eq(out[1].text, '[ __ ]');
});

/* ------------------------------------------------ dropping stutters and waffle */

function cueOf(words) {
  return { start: 0, end: words.length * 200, words: words.map(function (w, i) {
    return { t: w, start: i * 200, end: i * 200 + 200 };
  }) };
}

check('a word repeated in a row is shown once, and keeps the time', () => {
  const cues = [cueOf(['I', 'I', 'I', 'said'])];
  const out = C.cleanCues(cues, { dropStutter: true });
  eq(out[0].text, 'I said', 'one I');
  eq(out[0].words[0].end, 600, 'the kept word holds the whole repeat');
});

check('a stutter split across two cues is still collapsed', () => {
  const cues = [cueOf(['and', 'then', 'the']), cueOf(['the', 'end'])];
  const out = C.cleanCues(cues, { dropStutter: true });
  eq(out.length, 2, 'both cues survive');
  eq(out[1].text, 'end', 'the repeated "the" at the start of the second cue is dropped');
});

check('a repeated word that is not a stutter is left alone when the toggle is off', () => {
  const cues = [cueOf(['I', 'I', 'said'])];
  eq(C.cleanCues(cues, {}), cues, 'untouched');
});

check('ums and ahs are removed, and a cue made only of them disappears', () => {
  const cues = [cueOf(['um', 'so', 'uh', 'yeah']), cueOf(['uh', 'ah'])];
  const out = C.cleanCues(cues, { dropFillers: true });
  eq(out.length, 1, 'the all-filler cue is gone');
  eq(out[0].text, 'so yeah');
});

check('filler removal does not eat real words that merely start with a filler', () => {
  const cues = [cueOf(['umbrella', 'uh', 'hammer', 'ahoy'])];
  const out = C.cleanCues(cues, { dropFillers: true });
  eq(out[0].text, 'umbrella hammer ahoy');
});

check('both toggles together keep the caption honest', () => {
  const cues = [cueOf(['uh', 'the', 'the', 'cat'])];
  const out = C.cleanCues(cues, { dropStutter: true, dropFillers: true });
  eq(out[0].text, 'the cat');
  eq(out[0].words[0].start, 200, 'the kept word keeps its own start');
});

check('a collapsed stutter remembers how many times it was said', () => {
  const cues = [{ start: 0, end: 600, words: [
    { t: 'no', start: 0, end: 200 }, { t: 'no', start: 200, end: 400 }, { t: 'no', start: 400, end: 600 } ] }];
  const out = C.cleanCues(cues, { dropStutter: true });
  eq(out[0].words.length, 1, 'shown once');
  eq(out[0].words[0].repeats, 3, 'but remembered three times, so the animation can replay');
});

check('a repetition across cues counts towards the same word', () => {
  const cues = [
    { start: 0, end: 400, words: [{ t: 'stop', start: 0, end: 400 }] },
    { start: 400, end: 800, words: [{ t: 'stop', start: 400, end: 800 }] }
  ];
  const out = C.cleanCues(cues, { dropStutter: true });
  eq(out.length, 1, 'the empty second cue is gone');
  eq(out[0].words[0].repeats, 2, 'the kept word knows it was said twice');
  eq(out[0].words[0].end, 800, 'and holds both times');
});

check('a word said once has no repeat count to replay', () => {
  const cues = [{ start: 0, end: 200, words: [{ t: 'hello', start: 0, end: 200 }] }];
  const out = C.cleanCues(cues, { dropStutter: true });
  eq(out[0].words[0].repeats, undefined, 'nothing to replay');
});

check('stutters are dropped from real caption cues, whose words carry text not t', () => {
  // the shape toCuesByLine actually produces - this is the shape that printed "and and and"
  const cues = [{ start: 0, end: 900, text: 'and and and then', words: [
    { text: 'and', start: 0, end: 300 }, { text: 'and', start: 300, end: 600 },
    { text: 'and', start: 600, end: 900 }, { text: 'then', start: 900, end: 1200 } ] }];
  const out = C.cleanCues(cues, { dropStutter: true });
  eq(out[0].text, 'and then', 'shown once');
  eq(out[0].words[0].repeats, 3, 'and the replay count knows it was said three times');
});

check('real caption cues keep their words when nothing is toggled', () => {
  const cues = [{ start: 0, end: 300, text: 'hey', words: [{ text: 'hey', start: 0, end: 300 }] }];
  eq(C.cleanCues(cues, {}), cues);
});

check('line cutting measures real caption words, not undefined', () => {
  const cue = { start: 0, end: 900, text: 'one two three four', words: [
    { text: 'one', start: 0, end: 200 }, { text: 'two', start: 200, end: 400 },
    { text: 'three', start: 400, end: 700 }, { text: 'four', start: 700, end: 900 } ] };
  const rows = C.splitCuesToWidth([cue], function (text) { return text.split(' ').length * 100; }, 250);
  eq(rows.length, 2, 'cut in two');
  eq(rows[0].text, 'one two', 'text built from the real words');
  eq(rows[1].text, 'three four');
  ok(rows[0].text.indexOf('undefined') === -1, 'no undefined leaked into the caption');
});

/* ------------------------------------------------ evidence gate for swear recovery */

check('the prior table answers the obvious sentences', () => {
  const what = E.prior(['what', 'the'], []);
  eq(what && what.word, 'fuck', 'what the [__]');
  eq(what.source, 'what the [__]', 'and reports the pattern it used');
  ok(what.probability >= 0.9 && what.support >= 10, 'with its measured confidence');
  eq(E.prior(['an'], []) && E.prior(['an'], []).word, 'asshole', 'an [__]');
  eq(E.prior(['all'], ['up']) && E.prior(['all'], ['up']).word, 'fucked', 'all [__] up');
});

check('the longest context wins, and unknown context says nothing', () => {
  // "get the [__] " and "what the [__]" both end in "the", so the two-word context must win
  eq(E.prior(['get', 'the'], []) && E.prior(['get', 'the'], []).word, 'fuck', 'get the [__]');
  eq(E.prior(['purple', 'monkey'], []), null, 'no pattern, no guess');
  eq(E.prior([], []), null, 'nothing either side');
});

check('a marker is not replaced by more words than the audio could hold', () => {
  const words = ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'];
  const verdict = E.boundsOk(words, 1200, { before: 'a', after: 'b' });
  ok(!verdict.ok, 'eight words in 1.2 s is rejected');
  eq(verdict.reason, 'too-many');
  ok(E.boundsOk(['fucking'], 1200, {}).ok, 'one word in 1.2 s is fine');
  ok(E.boundsOk(['fucking', 'stupid'], 1200, {}).ok, 'two words are fine');
});

check('a single bogus word spanning the whole window is rejected', () => {
  const verdict = E.boundsOk([{ text: 'fuck', start: 0, end: 1180 }], 1200, {});
  ok(!verdict.ok, 'one word for the entire window is a decode artefact');
  eq(verdict.reason, 'span');
});

check('a decoder loop is rejected', () => {
  const verdict = E.boundsOk(['fuck', 'fuck', 'fuck', 'fuck'], 4000, {});
  ok(!verdict.ok, 'four of the same word is a loop, not speech');
  eq(verdict.reason, 'loop');
});

check('a near miss is only accepted when it is really the same sound', () => {
  ok(E.nearMiss('sheet', 'shit'), 'vowels differ, consonants do not');
  ok(E.nearMiss('fuk', 'fuck'), 'dropped letter');
  ok(!E.nearMiss('duck', 'fuck'), 'different first letter - do not invent a swear');
  ok(!E.nearMiss('bark', 'fuck'), 'different sound');
  ok(!E.nearMiss('fuck', 'fuck'), 'identical is not a miss');
  ok(!E.nearMiss('an', 'am'), 'too short to trust');
});

check('a misheard swear is corrected from the context', () => {
  const out = E.arbitrate({
    audioWords: [{ text: 'duck', start: 0, end: 200 }],
    beforeWords: ['what', 'the'], afterWords: [], windowMs: 1200, fillFromContext: true
  });
  eq(out.source, 'audio');
  eq(out.words.map((w) => w.text), ['duck'], 'a different first letter is left alone');

  const fixed = E.arbitrate({
    audioWords: [{ text: 'sheet', start: 0, end: 200 }],
    beforeWords: ['holy'], afterWords: [], windowMs: 1200, fillFromContext: true
  });
  eq(fixed.source, 'audio');
  ok(fixed.words[0].text === 'sheet', 'no prior for that context, so nothing to correct against');

  // text kept as a field check: the correction must not lose the word's times
  const corrected = E.arbitrate({
    audioWords: [{ text: 'fuk', start: 40, end: 220 }],
    beforeWords: ['what', 'the'], afterWords: [], windowMs: 1200, fillFromContext: true
  });
  eq(corrected.source, 'audio+prior', 'the engine dropped a letter and the sentence knows the word');
  eq(corrected.words[0].text, 'fuck');
  eq(corrected.words[0].start, 40, 'and it keeps its own timing');
});

check('a silence is filled only from a strong prior, and only when asked', () => {
  const filled = E.arbitrate({
    audioWords: [], beforeWords: ['what', 'the'], afterWords: [], windowMs: 1200, fillFromContext: true
  });
  eq(filled.source, 'prior');
  eq(filled.words.map((w) => w.text), ['fuck'], 'what the [__] has one obvious answer');

  const off = E.arbitrate({
    audioWords: [], beforeWords: ['what', 'the'], afterWords: [], windowMs: 1200, fillFromContext: false
  });
  eq(off.source, 'none');
  eq(off.words.length, 0, 'the switch turns it off');

  const weak = E.arbitrate({
    audioWords: [], beforeWords: ['purple', 'monkey'], afterWords: [], windowMs: 1200, fillFromContext: true
  });
  eq(weak.source, 'none');
  eq(weak.words.length, 0, 'nothing is invented from a context with no evidence');
});

check('an impossible recovery is dropped rather than printed', () => {
  const out = E.arbitrate({
    audioWords: ['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight'],
    beforeWords: ['purple', 'monkey'], afterWords: [], windowMs: 1200, fillFromContext: true
  });
  eq(out.source, 'none');
  eq(out.words.length, 0, 'no eight-word marker, and no prior to fall back on');
});

check('a real swear from the engine is never overruled', () => {
  const out = E.arbitrate({
    audioWords: [{ text: 'fucking', start: 0, end: 300 }, { text: 'stupid', start: 300, end: 600 }],
    beforeWords: ['you'], afterWords: ['idiot'], windowMs: 1200, fillFromContext: true
  });
  eq(out.source, 'audio');
  eq(out.words.map((w) => w.text), ['fucking', 'stupid']);
});

/* ------------------------------------------------ the evidence gate inside applyRecovered */

const GP_TOKENS = [
  { text: 'what', start: 0, end: 200, marker: false },
  { text: 'the', start: 200, end: 400, marker: false },
  { text: '[_]', start: 1000, end: 1200, marker: true, cueStart: 0, cueEnd: 2000 },
  { text: 'out', start: 1400, end: 1600, marker: false }
];
const GP_WINDOWS = [{ tokenIndex: 2, markerCount: 1, start: 250, end: 1550, before: 'the', after: 'out' }];
const GP_DUMP = {
  2: [
    { text: 'the', start: 240, end: 380 },
    { text: 'one', start: 400, end: 500 }, { text: 'two', start: 500, end: 600 },
    { text: 'three', start: 600, end: 700 }, { text: 'four', start: 700, end: 800 },
    { text: 'five', start: 800, end: 900 }, { text: 'six', start: 900, end: 1000 },
    { text: 'out', start: 1400, end: 1590 }
  ]
};

check('without the fourth argument nothing is gated, exactly as 1.7.10', () => {
  const out = H.applyRecovered(GP_TOKENS, GP_WINDOWS, GP_DUMP);
  const swears = out.filter((t) => t.nsfw).map((t) => t.text);
  eq(swears.join(' '), 'one two three four five six', 'the old path still prints whatever it heard');
  eq(out.find((t) => t.nsfw).source, undefined, 'and carries no evidence tags');
});

check('with evidence an impossible recovery is dropped and the marker stays', () => {
  const out = H.applyRecovered(GP_TOKENS, GP_WINDOWS, GP_DUMP, { evidence: E, fillFromContext: false });
  eq(out[2].text, '[_]', 'six words in 1.3 s is not speech, it is a decode artefact');
  eq(out.length, 4, 'nothing was added or lost');
});

check('with evidence a silent marker is filled from a strong prior', () => {
  const out = H.applyRecovered(GP_TOKENS, GP_WINDOWS, {}, { evidence: E, fillFromContext: true });
  eq(out[2].text, 'fuck', 'what the [_] out - the sentence knows the word');
  ok(out[2].nsfw, 'and it is still a swear');
  eq(out[2].source, 'prior', 'tagged as coming from the context');
  ok(out[2].start >= 1000 && out[2].end <= 1200, 'sitting on the marker it replaced');
});

check('a prior fill is refused when the switch is off, and when the context is weak', () => {
  const off = H.applyRecovered(GP_TOKENS, GP_WINDOWS, {}, { evidence: E, fillFromContext: false });
  eq(off[2].text, '[_]', 'the switch is honoured');

  const weakTokens = [
    { text: 'purple', start: 0, end: 200, marker: false },
    { text: 'monkey', start: 200, end: 400, marker: false },
    { text: '[_]', start: 1000, end: 1200, marker: true, cueStart: 0, cueEnd: 2000 },
    { text: 'dance', start: 1400, end: 1600, marker: false }
  ];
  const weak = H.applyRecovered(weakTokens, H.recoveryWindows(weakTokens), {}, { evidence: E, fillFromContext: true });
  eq(weak[2].text, '[_]', 'no evidence, no invention');
});

check('the stats say what the gate did', () => {
  const stats = {};
  H.applyRecovered(GP_TOKENS, GP_WINDOWS, GP_DUMP, { evidence: E, fillFromContext: false, stats });
  eq(stats.rejected, 1, 'one impossible recovery refused');
  eq(stats.filled, undefined, 'and nothing filled');

  const filledStats = {};
  H.applyRecovered(GP_TOKENS, GP_WINDOWS, {}, { evidence: E, fillFromContext: true, stats: filledStats });
  eq(filledStats.ruleFilled, 1, 'one marker answered from the context');

  const goodStats = {};
  H.applyRecovered(GP_TOKENS, GP_WINDOWS, { 2: [
    { text: 'the', start: 240, end: 380 }, { text: 'fucking', start: 1000, end: 1200 },
    { text: 'out', start: 1400, end: 1590 } ] }, { evidence: E, fillFromContext: true, stats: goodStats });
  eq(goodStats.filled, 1, 'a believable recovery counts as filled');
});

check('a believable recovery passes through untouched, with its own times', () => {
  const out = H.applyRecovered(GP_TOKENS, GP_WINDOWS, { 2: [
    { text: 'the', start: 240, end: 380 }, { text: 'fucking', start: 1010, end: 1180 },
    { text: 'out', start: 1400, end: 1590 } ] }, { evidence: E, fillFromContext: true });
  eq(out[2].text, 'fucking');
  eq(out[2].start, 1010, 'the engine timing is kept');
  eq(out[2].source, 'audio');
});

/* ------------------------------------------------ recovery evaluation (the numbers, not a feeling) */

const evalModule = await import('./recovery_evidence.test.mjs');

check('recovery precision holds, and no impossible recovery reaches the screen', () => {
  const result = evalModule.runFixtures();
  console.log('       ' + evalModule.formatMetrics(result));
  ok(!result.problems.length, result.problems.join('; '));
  ok(result.precision >= 0.8, 'precision ' + result.precision + ' under the 0.8 gate');
  ok(result.markersFilled > 0, 'nothing was recovered at all');
});

check('captionsDriving is defined, and the audio path cannot lose a blob to it', () => {
  const src = fs.readFileSync(new URL('../ext/src/content.js', import.meta.url), 'utf8');
  ok(/function captionsDriving\s*\(/.test(src), 'the helper exists');
  ok(src.indexOf('captionsDriving()') !== -1, 'and is used');
  // it used to be called without ever being defined: the blob send threw and no audio reached the engine
  ok(/try \{ bufferOnly = captionsDriving\(\); \} catch/.test(src), 'with a fallback if it throws');
});

check('both engines remember their audio, or a censored word has nothing to listen to', () => {
  const src = fs.readFileSync(new URL('../ext/src/offscreen.js', import.meta.url), 'utf8');
  const hits = src.split('rememberAudio(startMediaMs').length - 1;
  ok(hits >= 2, 'parakeet and moonshine both keep the audio (' + hits + ')');
});

check('the offscreen document can never lose its listener to a missing storage API', () => {
  const src = fs.readFileSync(new URL('../ext/src/offscreen.js', import.meta.url), 'utf8');
  // A top-level `chrome.storage...` line is what killed it: in Opera GX the offscreen document gets a
  // reduced chrome object (runtime and little else), the call threw at load, and the message listener
  // two lines below never registered - so the document existed and answered nothing.
  const topLevel = src.split(/\r?\n/).filter((line) => /^chrome\.storage/.test(line));
  eq(topLevel, [], 'no unguarded top-level chrome.storage call');
  ok(/if \(typeof chrome === 'undefined' \|\| !chrome\.storage \|\| !chrome\.storage\.local\) return;/.test(src),
    'the warm-up is guarded');
  const listener = src.indexOf('chrome.runtime.onMessage.addListener');
  const warmCall = src.lastIndexOf('warmIfPreviouslyDownloaded();');
  ok(listener !== -1, 'the listener exists');
  ok(warmCall > listener, 'and the warm-up runs only after it is registered');
});

/* ------------------------------------------------ the panel and the manifest still line up */

check('every element the popup asks for exists in its own markup', () => {
  const html = fs.readFileSync(new URL('../ext/popup/popup.html', import.meta.url), 'utf8');
  const js = fs.readFileSync(new URL('../ext/popup/popup.js', import.meta.url), 'utf8');
  const ids = new Set(Array.from(html.matchAll(/id="([^"]+)"/g)).map((m) => m[1]));
  const asked = Array.from(js.matchAll(/\$\('([^']+)'\)/g)).map((m) => m[1]);
  // Leftovers from the live preview panel that 1.7.7 deleted from the markup. Every access is already
  // null-guarded, so they are dead rather than broken; listed here so the check still catches a NEW one.
  const knownDead = new Set(['previewBlock', 'preview', 'previewLabel']);
  const missing = Array.from(new Set(asked)).filter((id) => !ids.has(id) && !knownDead.has(id));
  eq(missing, [], 'popup.js reaches for ids that do not exist');
  ok(ids.has('recoverFromContext'), 'the context-fill switch is in the panel');
});

check('the censored-word engine loads before the code that calls it', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../ext/manifest.json', import.meta.url), 'utf8'));
  const isolated = manifest.content_scripts.filter((cs) => (cs.js || []).indexOf('src/content.js') !== -1)[0];
  ok(!!isolated, 'the isolated content script is declared');
  const order = isolated.js;
  const engine = ['nsfw/src/rules.js', 'nsfw/src/timedtext.js', 'nsfw/src/audio-capture.js',
    'nsfw/src/orchestrator.js', 'src/hybrid.js'];
  for (const file of engine) {
    ok(order.indexOf(file) !== -1, file + ' is in the script list');
    ok(order.indexOf(file) < order.indexOf('src/content.js'), file + ' loads before content.js');
  }
  ok(order.indexOf('src/hybrid.js') < order.indexOf('nsfw/src/rules.js'),
    'the cue plumbing loads before the engine that decorates it');
});

check('the engine runs in an offscreen document that the service worker knows about', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../ext/manifest.json', import.meta.url), 'utf8'));
  ok((manifest.permissions || []).indexOf('offscreen') !== -1, 'the offscreen permission is declared');
  const bg = fs.readFileSync(new URL('../ext/src/background.js', import.meta.url), 'utf8');
  ok(/nsfw\/src\/offscreen\.html/.test(bg), 'the worker creates the engine document');
  ok(/uncensoredWhisper/.test(bg), 'and relays the engine requests');
  const page = fs.readFileSync(new URL('../ext/offscreen.html', import.meta.url), 'utf8');
  ok(/nsfw\/src\/offscreen\.js/.test(page), 'and the document hosts the ported engine');
});

check('audio leaves the page base64-encoded, because runtime messages are JSON-only here', () => {
  const capture = fs.readFileSync(new URL('../ext/nsfw/src/audio-capture.js', import.meta.url), 'utf8');
  ok(/samplesToBase64\(copy\)/.test(capture), 'the samples are encoded before the message');
  ok(/audioEncoding: "float32-base64"/.test(capture), 'and labelled, so the far end knows');
  const offscreen = fs.readFileSync(new URL('../ext/nsfw/src/offscreen.js', import.meta.url), 'utf8');
  ok(/decodeSamples\(payload\.audio\)/.test(offscreen), 'the offscreen document decodes it');
  ok(/\[buffer\]/.test(offscreen), 'and hands the worker a real transferable buffer');
});
/* ------------------------------------------------- the settings panel carries no dead
 * local-captions UI. "Local captions" never selects a transcript any more (the censored-word
 * engine decorates YouTube's own track), so the switch, its note and the speech-model read-out
 * that answered it were all showing nothing. The engine answers to its own switch.
 */

check('the style defaults carry no local-captions switch', () => {
  ok(!('localCaptions' in D.DEFAULTS), 'DEFAULTS still asks for a local-captions transcript');
  ok(D.DEFAULTS.recoverSwears === true, 'Restore censored words stays on by default');
  eq(D.withDefaults({}).recoverSwears, true, 'and survives a merge with an old stored style');
});

check('a censored word is coloured without any local-captions switch', () => {
  eq(C.highlightColour('Fuck', { nsfwHighlight: '#FF2D2D' }), '#FF2D2D', 'the swear takes the colour');
  eq(C.highlightColour('Fuck', {}), '#FF2D2D', 'and the default colour with no setting at all');
  eq(C.highlightColour('rubbish', { nsfwHighlight: '#FF2D2D' }), '', 'an ordinary word does not');
});

check('the panel offers Restore censored words, and no local-captions UI', () => {
  const html = fs.readFileSync(new URL('../ext/popup/popup.html', import.meta.url), 'utf8');
  ok(html.indexOf('id="recoverSwears"') !== -1, 'the censored-word switch is in the panel');
  ok(html.indexOf('id="recoverFromContext"') !== -1, 'and its context-fill sub-switch');
  ok(/id="nsfwColourRow">/.test(html), 'the NSFW colour row is no longer conditional');
  ok(html.indexOf('id="recoverRow" hidden') === -1, 'the censored-word row is never hidden');
  for (const dead of ['localCaptions', 'localNote', 'localStatus', 'modelLine', 'dlWrap', 'modelName']) {
    eq(html.indexOf(dead), -1, 'the panel no longer carries ' + dead);
  }
});

check('the popup keeps no code for the dead local-captions pipeline', () => {
  const src = fs.readFileSync(new URL('../ext/popup/popup.js', import.meta.url), 'utf8');
  for (const dead of ['localCaptions', 'paintDownload', 'paintModel', 'syncDownloadBar', 'showLocalStatus']) {
    eq(src.indexOf(dead), -1, 'popup.js no longer mentions ' + dead);
  }
});

check('the engine answers to Restore censored words alone', () => {
  const src = fs.readFileSync(new URL('../ext/src/content.js', import.meta.url), 'utf8');
  eq(src.indexOf('style.localCaptions'), -1, 'content.js still gates the engine on localCaptions');
  ok(/const on = state\.style\.recoverSwears !== false;/.test(src),
    'the engine switch reads recoverSwears');
  ok(/engine\.setEnabled\(on\)/.test(src), 'and hands that one answer to the engine');
  ok(/obj\[ENGINE_SWITCH\.key\] = on;/.test(src),
    'the same answer is persisted, so it survives a reload');
  ok(/syncEngineSwitch\(\);.+the switch is a stored setting/.test(src),
    'and is applied as soon as the stored style is read');
  ok(/setNativeCaptionsOff\(\);\r?\n    state\.trackLabel = 'youtube captions';/.test(src),
    "YouTube's own caption box is hidden while WordPunch draws, with no switch in the way");
});

check('the context-fill fallback is wired to the panel switch and the engine fallback', () => {
  const manifest = JSON.parse(fs.readFileSync(new URL('../ext/manifest.json', import.meta.url), 'utf8'));
  const scripts = [].concat.apply([], (manifest.content_scripts || []).map((c) => c.js || []));
  const evAt = scripts.indexOf('src/evidence.js');
  const contentAt = scripts.indexOf('src/content.js');
  ok(evAt !== -1, 'evidence.js is loaded as a content script again');
  ok(contentAt !== -1 && evAt < contentAt, 'and it is defined before the code that calls it');

  const src = fs.readFileSync(new URL('../ext/src/content.js', import.meta.url), 'utf8');
  ok(/recoverFromContext === false/.test(src), 'content.js reads the Context fill switch');
  ok(/H\.fillUnansweredFromContext\(/.test(src), 'and calls the fallback');
  ok(/contextFill\(mergeResolutions\(H\.tokensFromCues\(cues\)\)\)/.test(src),
    'the fallback runs on the track once the engine has had its say');
  ok(/contextFill\(mergeResolutions\(H\.tokensFromCues\(HYBRID\.cues\)\)\)/.test(src),
    'and again on every engine answer, so audio still outranks it');
  ok(/a fill that fails leaves the marker on screen/.test(src), 'a failing fill cannot break the repaint');
});

check('the fallback is on by default and fills a marker the engine never answered', () => {
  eq(D.DEFAULTS.recoverFromContext, true, 'Context fill ships on');
  eq(D.withDefaults(null).recoverFromContext, true, 'and stays on for a style that predates the switch');
  eq(D.withDefaults({ recoverFromContext: false }).recoverFromContext, false, 'an explicit off is kept');

  const filled = H.fillUnansweredFromContext(GP_TOKENS, { enabled: true, evidence: E });
  eq(filled[2].text, 'fuck', 'what the [_] out is filled from the sentence');
  ok(filled[2].nsfw, 'and coloured like any other swear');
  eq(filled[2].source, 'prior', 'tagged as coming from the context');

  const off = H.fillUnansweredFromContext(GP_TOKENS, { enabled: false, evidence: E });
  eq(off[2].text, '[_]', 'with the switch off the marker stays honest');

  const answered = [{ text: 'shit', start: 0, end: 200, marker: false }];
  eq(H.fillUnansweredFromContext(answered, { enabled: true, evidence: E }), answered,
    'a track with no markers is handed back untouched');

  const weak = [
    { text: 'purple', start: 0, end: 200, marker: false },
    { text: 'monkey', start: 200, end: 400, marker: false },
    { text: '[_]', start: 1000, end: 1200, marker: true, cueStart: 0, cueEnd: 2000 },
    { text: 'dance', start: 1400, end: 1600, marker: false }
  ];
  eq(H.fillUnansweredFromContext(weak, { enabled: true, evidence: E })[2].text, '[_]',
    'a weak context invents nothing');
});

check('a malformed style cannot wedge the type size', () => {
  const bad = D.withDefaults({ fontSize: 'abc', fontWeight: null, outlineWidth: '', linesShown: 0 });
  eq(bad.fontSize, 52, 'a non-numeric size falls back to the default');
  eq(bad.fontWeight, 700, 'so does a null weight');
  eq(bad.outlineWidth, 3, 'and an empty outline width');
  eq(bad.linesShown, 1, 'zero lines become one');
  eq(D.withDefaults({ fontSize: 0 }).fontSize, 52, 'a zero size is not a size');
  eq(D.withDefaults({ fontSize: '88' }).fontSize, 88, 'a numeric string is honoured');

  const css = C.cssFor(D.withDefaults({ fontSize: 'abc' }));
  ok(css.indexOf('font-size:52px') !== -1, 'the painted size is never undefined: ' + css.match(/font-size:[^;]*/)[0]);
  ok(css.indexOf('undefined') === -1 && css.indexOf('NaN') === -1, 'no undefined or NaN reaches the CSS');
});

check('the Minimal preset carries every key it used to inherit by accident', () => {
  const p = D.PRESETS.minimal;
  for (const key of ['shadowIntensity', 'letterSpacing', 'positionBottom', 'fontSize', 'fontWeight']) {
    ok(p[key] !== undefined, 'Minimal still sets ' + key);
  }
  ok(!('dropStutter' in p), 'and it does not carry the chips that were swallowed into a comment');
});

check('the panel applies a change before it paints, and a paint error cannot stop the save', () => {
  const src = fs.readFileSync(new URL('../ext/popup/popup.js', import.meta.url), 'utf8');
  const body = src.slice(src.indexOf('function setStyle('), src.indexOf('function setStyle(') + 900);
  const saveAt = body.indexOf('save(immediate)');
  const applyAt = body.indexOf('applyToTabs()');
  const paintAt = body.indexOf('renderControls()');
  ok(saveAt !== -1 && applyAt !== -1 && paintAt !== -1, 'the three steps are all there');
  ok(saveAt < paintAt, 'the save happens before the paint');
  ok(applyAt < paintAt, 'and so does the live apply');
  ok(/try \{ renderControls\(\); \} catch/.test(body), 'the paint is guarded');
  ok(/D\.normalise\(Object\.assign/.test(body), 'and the numeric controls are coerced on the way in');
});

console.log(pass + ' passed, ' + fail + ' failed');
if (fail) {
  failures.forEach((f) => console.log('  - ' + f));
  process.exitCode = 1;
}
