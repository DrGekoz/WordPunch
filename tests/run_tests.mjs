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

const C = globalThis.WordPunchCaptions;
const F = globalThis.WordPunchFonts;
const D = globalThis.WordPunchDefaults;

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

setTimeout(() => {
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

  /* ---- speaker colours ---- */

  check('two speaker colours by default', () => {
    eq(C.speakerColours({}).length, 2);
    eq(C.speakerColours(null).length, 2);
  });

  check('colours follow the order people first speak', () => {
    const words = [
      { text: 'a', start: 0, spk: 1 },
      { text: 'b', start: 100, spk: 1 },
      { text: 'c', start: 200, spk: 0 },
      { text: 'd', start: 300, spk: 2 }
    ];
    const map = C.speakerColourMap(words, ['#111111', '#222222', '#333333']);
    eq(map[1], '#111111');   // spoke first
    eq(map[0], '#222222');
    eq(map[2], '#333333');
  });

  check('speaker colours recycle when there are more voices than colours', () => {
    const words = [0, 1, 2, 3].map((i) => ({ text: 'w', start: i * 100, spk: i }));
    const map = C.speakerColourMap(words, ['#a', '#b']);
    eq(map[0], '#a');
    eq(map[1], '#b');
    eq(map[2], '#a');
    eq(map[3], '#b');
  });

  check('a single voice keeps ordinary captions', () => {
    const map = C.speakerColourMap([{ text: 'x', start: 0 }], ['#a', '#b']);
    eq(map[0], '#a');
    // colouring only starts once a second speaker is present
    eq(C.wordColour({ text: 'x' }, map, { speakers: { enabled: true, colors: ['#a'] } }), '');
  });

  check('two voices colour their words', () => {
    const map = C.speakerColourMap([{ text: 'a', start: 0, spk: 0 }, { text: 'b', start: 9, spk: 1 }], ['#a', '#b']);
    eq(C.wordColour({ text: 'a', spk: 0 }, map, { speakers: { enabled: true } }), '#a');
    eq(C.wordColour({ text: 'b', spk: 1 }, map, { speakers: { enabled: true } }), '#b');
  });

  check('turning speakers off returns no colour', () => {
    const map = C.speakerColourMap([{ text: 'x', start: 0, spk: 0 }], ['#a']);
    eq(C.wordColour({ text: 'x', spk: 0 }, map, { speakers: { enabled: false, colors: ['#a'] } }), '');
  });

  check('adding a speaker picks an unused palette colour', () => {
    ok(C.nextSpeakerColour(['#FFD400', '#4BC0FF']).toUpperCase() !== '#FFD400', 'reused an existing colour');
  });

  check('speaker ids survive text post-processing', () => {
    const cues = [{ start: 0, end: 900, text: 'hi there', level: 1, words: [
      { text: 'hi', start: 0, end: 400, spk: 1 },
      { text: 'there', start: 400, end: 900, spk: 0 }
    ] }];
    const out = C.applyTextOptions(cues, false);
    eq(out[0].words[0].spk, 1);
    eq(out[0].words[1].spk, 0);
  });

  console.log(pass + ' passed, ' + fail + ' failed');
  if (fail) {
    failures.forEach((f) => console.log('  - ' + f));
    process.exitCode = 1;
  }
}, 50);
