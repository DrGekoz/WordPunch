/* WordPunch — recovery evaluation harness.
 *
 * The reference extension measures recovery instead of asserting it, and that is the lesson worth
 * copying: "it looks right on the video I tried" is not evidence. Every row below is a caption + what
 * the speech engine returned + what was actually said. Precise numbers come out the other end.
 *
 * Run: node tests/recovery_evidence.test.mjs
 * Also runs inside node tests/run_tests.mjs, where the same numbers act as a gate.
 *
 * Precision = recovered words that match the truth / every recovered word printed.
 * Coverage  = markers filled / markers seen. Coverage with a low precision is the bad trade, which is
 *             why precision gates and coverage only reports.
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
load('src/defaults.js');
load('src/evidence.js');
load('src/hybrid.js');

const H = globalThis.WordPunchHybrid;
const E = globalThis.WordPunchEvidence;

const MIN_PRECISION = 0.8;

/** A caption with one marker, and whatever sits around it. */
function caption(before, after, markerStart = 1000, markerEnd = 1200) {
  const tokens = [];
  let t = 0;
  for (const word of before) {
    tokens.push({ text: word, start: t, end: t + 200, marker: false });
    t += 200;
  }
  const beforeLast = tokens.length ? tokens[tokens.length - 1].end : 0;
  tokens.push({ text: '[_]', start: markerStart, end: markerEnd, marker: true, cueStart: 0, cueEnd: 2400 });
  t = markerEnd + 200;
  for (const word of after) {
    tokens.push({ text: word, start: t, end: t + 200, marker: false });
    t += 200;
  }
  return tokens;
}

function heard(words, start = 1010) {
  let t = start;
  return words.map((word) => {
    const w = { text: word, start: t, end: t + 180 };
    t += 180;
    return w;
  });
}

/**
 * truth: the words that were actually spoken where the marker is. Empty means "nothing recoverable -
 * the marker must stay visible". `knownMiss` marks a row we expect to get wrong, so the number is
 * reported rather than hidden.
 */
const FIXTURES = [
  {
    name: 'clean recovery',
    tokens: caption(['holy'], ['man', 'that']),
    heard: heard(['fucking']),
    truth: ['fucking']
  },
  {
    name: 'mishear corrected from the sentence',
    tokens: caption(['what', 'the'], ['is', 'this']),
    heard: heard(['fuk']),
    truth: ['fuck']
  },
  {
    name: 'decoder loop rejected',
    tokens: caption(['holy'], ['man']),
    heard: heard(['fuck', 'fuck', 'fuck', 'fuck']),
    truth: []
  },
  {
    name: 'over-budget dump rejected',
    tokens: caption(['holy'], ['man']),
    heard: heard(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight']),
    truth: []
  },
  {
    name: 'silent engine, strong prior',
    tokens: caption(['what', 'the'], ['is', 'this']),
    heard: [],
    truth: ['fuck']
  },
  {
    name: 'silent engine, no evidence',
    tokens: caption(['purple', 'monkey'], ['dance']),
    heard: [],
    truth: []
  },
  {
    name: 'a run of swears',
    tokens: caption(['you'], ['idiot']),
    heard: heard(['fucking', 'stupid']),
    truth: ['fucking', 'stupid']
  },
  {
    // The honest miss: "duck" for "fuck" differs in the first letter, so the gate will not touch it.
    // A visible wrong word is still worse than a visible marker, and that is the trade recorded here.
    name: 'known miss: first letter differs',
    tokens: caption(['what', 'the'], ['is', 'this']),
    heard: heard(['duck']),
    truth: ['fuck'],
    knownMiss: true
  }
];

export function runFixtures() {
  const rows = [];
  let recoveredWords = 0;
  let correctWords = 0;
  let markers = 0;
  let markersFilled = 0;
  const problems = [];

  for (const fixture of FIXTURES) {
    const windows = H.recoveryWindows(fixture.tokens);
    const stats = {};
    const merged = H.applyRecovered(
      fixture.tokens,
      windows,
      fixture.heard && fixture.heard.length ? { [windows[0].tokenIndex]: fixture.heard } : {},
      { evidence: E, fillFromContext: true, stats }
    );

    const printed = merged.filter((t) => t.nsfw).map((t) => t.text);
    const left = merged.filter((t) => t.marker).length;
    markers += 1;
    if (printed.length) markersFilled += 1;

    const truth = fixture.truth;
    const matched = printed.filter((word, i) => truth[i] === word).length;
    recoveredWords += printed.length;
    correctWords += matched;

    const exact = printed.length === truth.length && matched === truth.length;
    rows.push({
      name: fixture.name,
      printed,
      truth,
      left,
      ok: exact,
      knownMiss: !!fixture.knownMiss,
      stats
    });

    // Hard gates that do not depend on the aggregate: an impossible recovery must never be printed.
    if (fixture.name.indexOf('rejected') !== -1 && printed.length) {
      problems.push(fixture.name + ' printed ' + JSON.stringify(printed));
    }
    if (!truth.length && printed.length) {
      problems.push(fixture.name + ' invented ' + JSON.stringify(printed));
    }
  }

  const precision = recoveredWords ? correctWords / recoveredWords : 1;
  const coverage = markers ? markersFilled / markers : 0;
  return { rows, precision, coverage, recoveredWords, correctWords, markers, markersFilled, problems };
}

export function formatMetrics(result) {
  const pct = (n) => (Math.round(n * 1000) / 10).toFixed(1) + '%';
  return 'precision ' + pct(result.precision) + ' (' + result.correctWords + '/' + result.recoveredWords +
    ' words)  coverage ' + pct(result.coverage) + ' (' + result.markersFilled + '/' + result.markers +
    ' markers)  fixtures ' + result.rows.length;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const result = runFixtures();
  console.log('\n  recovery evaluation');
  for (const row of result.rows) {
    const mark = row.ok ? 'ok  ' : (row.knownMiss ? 'miss' : 'FAIL');
    console.log('  ' + mark + ' ' + row.name.padEnd(34) +
      ' printed=' + JSON.stringify(row.printed) + ' truth=' + JSON.stringify(row.truth));
  }
  console.log('\n  ' + formatMetrics(result) + '\n');
  if (result.problems.length) {
    console.log('  FAIL ' + result.problems.join('; '));
    process.exitCode = 1;
  }
  if (result.precision < MIN_PRECISION) {
    console.log('  FAIL precision ' + result.precision + ' below the ' + MIN_PRECISION + ' gate');
    process.exitCode = 1;
  }
  if (!result.problems.length && result.precision >= MIN_PRECISION) {
    console.log('  ok   precision gate (' + MIN_PRECISION + ') and no impossible recovery accepted\n');
  }
}
