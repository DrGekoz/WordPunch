/**
 * Evidence for a censored word.
 *
 * hybrid.js decides *where* to listen and how to put a heard word back into the caption. This file
 * decides whether the thing that came back is believable at all, and supplies the one answer the
 * caption itself can prove when the engine says nothing.
 *
 * Three pieces of evidence, cheapest first:
 *
 *   1. Physics. A 1.2 s window cannot hold eight words, a single word cannot fill the whole window,
 *      and the same word four times in a row is a decoder loop rather than somebody swearing.
 *   2. A prior. Some sentences leave no doubt: "what the [_]" is "fuck" and "an [_]" is "asshole".
 *      The table below is measured data, not opinion - see the attribution note.
 *   3. A near miss. When the engine returns a word that is one letter away from a strong prior on the
 *      same consonant skeleton ("sheet" for "shit"), the prior is the better reading. When it is not
 *      ("duck" for "fuck", where the first letter differs), it is left alone: a visible [_] is
 *      honest, and a wrong swear on screen is not.
 *
 * Nothing here replaces the engine. Audio always outranks a prior; the prior only fills a silence.
 *
 * Vocabulary and the prior table are derived from Uncensored (https://github.com/La5u/Uncensored-Youtube),
 * Copyright (c) 2026 Lasu, MIT licensed. See THIRD_PARTY_LICENSES/uncensored-youtube-MIT.txt. The
 * matching, bounds, near-miss and arbitration logic is WordPunch's own.
 */
(function (root) {
  'use strict';

  /** Words YouTube actually masks, so a recovered word is expected to be one of these. */
  var LEXICON = [
    'fuck', 'fucks', "fuck's", 'fucking', 'fucked', 'fucker', 'fuckers', 'fuckery',
    'motherfuck', 'motherfucker', 'motherfuckers', 'motherfucking',
    'shit', 'shithole', 'shitting', 'shithead', 'shitheads', 'shitter',
    'bitch', 'bitches', 'moron', 'bullshit', 'dipshit', 'cock', 'cocks',
    'cocksucker', 'arsehole', 'asshole', 'assholes', 'dicked', 'dicking',
    'dickin', 'dickhead', 'dickheads', 'dickwad', 'twat', 'twats', 'whore', 'whores',
    'cunt', 'cunts', 'pussy', 'pussies', 'slut', 'slutty', 'cum', 'cripple',
    'clit', 'bitchy', 'tranny', 'retard', 'retarded', 'cuntskeleton',
    'sluts', 'fuckable', 'clusterfuck', 'dipshits', 'fuckup', 'nigger',
    'faggot', 'blowjob', 'fucko', 'midget', 'fags', 'fuckwit',
    'piss', 'pissed', 'pissing', 'crap', 'shitty', 'dick', 'ass', 'asses',
    'bastard', 'bastards', 'hooker', 'cuck'
  ];

  /**
   * Measured first choices, [word, probability, support].
   *
   * `support` is how many real censored rows the pattern was measured on, so a support of 2 is a
   * curiosity and a support of 772 is an answer. Only literal patterns are carried over: the source
   * table also has `<word-class>` templates, which need a word-class engine WordPunch does not have.
   */
  var PRIORS = {
    '[__] awesome': ['fucking', 0.9286, 42],
    '[__] nothing': ['fucking', 0.8333, 30],
    '[__] out of here': ['fuck', 0.9677, 31],
    '[__] out of me': ['shit', 0.9722, 36],
    '[__] out of them': ['shit', 1, 2],
    '[__] that guy': ['fuck', 1, 22],
    '[__] this guy': ['fuck', 1, 3],
    '[__] thing': ['fucking', 0.9118, 34],
    'all [__] up': ['fucked', 1, 26],
    'all that [__]': ['shit', 0.9, 10],
    'an [__]': ['asshole', 0.9777, 179],
    'any of this [__]': ['shit', 0.8947, 19],
    'are you [__] me': ['shitting', 1, 2],
    'beating the [__] out': ['shit', 0.9091, 11],
    'cluster [__]': ['fuck', 1, 15],
    'get the [__] ': ['fuck', 0.8858, 219],
    'going to be a [__]': ['fucking', 0.9167, 12],
    'how the [__]': ['fuck', 0.913, 23],
    'I [__] it up': ['fucked', 0.8, 35],
    'I [__] up': ['fucked', 0.8636, 44],
    'is [__] up': ['fucked', 0.8667, 15],
    'just [__] around': ['fucking', 1, 2],
    'kick the [__] out': ['shit', 1, 20],
    'scare the [__] out': ['shit', 1, 2],
    "there's a [__] ": ['fucking', 0.96, 25],
    "they're [__] up": ['fucking', 1, 2],
    'this was a [__]': ['fucking', 1, 2],
    'to [__] on': ['shit', 0.9286, 14],
    'was [__] up': ['fucked', 0.9286, 14],
    'watch this [__]': ['shit', 0.8649, 37],
    'we [__] up': ['fucked', 0.9167, 12],
    'what the [__]': ['fuck', 0.9119, 772],
    'who the [__]': ['fuck', 0.9268, 41],
    'why the [__]': ['fuck', 1, 42]
  };

  /** A fill or a correction needs both of these. Below either, the marker stays visible. */
  var MIN_PROBABILITY = 0.9;
  var MIN_SUPPORT = 10;
  /** Slow speech is about one word per 400 ms; 250 ms is the fast end, used as a hard ceiling. */
  var MIN_MS_PER_WORD = 250;
  /** One word covering this much of the window is the engine repeating the phrase, not a word. */
  var MAX_SPAN_SHARE = 0.85;
  /** Four identical words in a row is a loop; three is somebody actually saying it. */
  var LOOP_REPEATS = 4;

  var MARKER = '[__]';

  /** Lower-case, letters and inner apostrophes only. */
  function normal(text) {
    return String(text == null ? '' : text)
      .toLowerCase()
      .replace(/[\u2019]/g, "'")
      .replace(/[^a-z']+/g, '')
      .replace(/^'+|'+$/g, '');
  }

  function textOf(word) {
    if (typeof word === 'string') return word;
    return (word && word.text) || '';
  }

  var LEXICON_SET = (function buildSet() {
    var set = Object.create(null);
    for (var i = 0; i < LEXICON.length; i++) set[normal(LEXICON[i])] = true;
    return set;
  })();

  function isSwear(word) {
    var key = normal(textOf(word));
    return !!key && !!LEXICON_SET[key];
  }

  /**
   * Split a prior pattern into the words before and after the marker.
   *
   * A pattern with a trailing bare `.` (`sick [__].`) encodes a sentence end rather than a word, so it
   * is dropped: matching it as "no constraint after" would fire in the middle of a sentence.
   */
  var PRIOR_ROWS = (function compilePriors() {
    var rows = [];
    Object.keys(PRIORS).forEach(function (pattern) {
      var parts = pattern.split(MARKER);
      var before = parts[0].trim().split(/\s+/).filter(Boolean);
      var afterRaw = (parts[1] || '').trim();
      var after = afterRaw ? afterRaw.split(/\s+/) : [];
      var punctuation = after.some(function (word) { return !normal(word); });
      if (punctuation) return;
      rows.push({
        pattern: pattern,
        before: before.map(normal).filter(Boolean),
        after: after.map(normal).filter(Boolean),
        word: PRIORS[pattern][0],
        probability: PRIORS[pattern][1],
        support: PRIORS[pattern][2]
      });
    });
    return rows;
  })();

  function endsWith(haystack, needle) {
    if (!needle.length || needle.length > haystack.length) return needle.length === 0;
    for (var i = 0; i < needle.length; i++) {
      if (haystack[haystack.length - needle.length + i] !== needle[i]) return false;
    }
    return true;
  }

  function startsWith(haystack, needle) {
    if (!needle.length) return true;
    if (needle.length > haystack.length) return false;
    for (var i = 0; i < needle.length; i++) if (haystack[i] !== needle[i]) return false;
    return true;
  }

  /**
   * The best prior for this context, or null.
   *
   * The most context wins: with "get the [_]" both `get the [__]` and a bare `the`-based entry could
   * fire, and the one that used more of the sentence is the one measured on that sentence. Ties go to
   * the entry with more support behind it.
   */
  function prior(beforeWords, afterWords) {
    var before = (beforeWords || []).map(normal).filter(Boolean);
    var after = (afterWords || []).map(normal).filter(Boolean);
    var best = null;
    var bestScore = -1;
    for (var i = 0; i < PRIOR_ROWS.length; i++) {
      var row = PRIOR_ROWS[i];
      if (!endsWith(before, row.before)) continue;
      if (!startsWith(after, row.after)) continue;
      var score = row.before.length * 2 + row.after.length * 2;
      if (score > bestScore || (score === bestScore && best && row.support > best.support)) {
        best = row;
        bestScore = score;
      }
    }
    if (!best) return null;
    return {
      source: best.pattern,
      word: best.word,
      probability: best.probability,
      support: best.support
    };
  }

  function isStrong(entry) {
    return !!entry && entry.probability >= MIN_PROBABILITY && entry.support >= MIN_SUPPORT;
  }

  function once(text, list) {
    var count = 0;
    for (var i = 0; i < list.length; i++) if (list[i] === text) count++;
    return count;
  }

  /**
   * Is this recovery physically possible in the audio that was returned?
   *
   * Anchors are already stripped by the caller, so everything here is claimed speech inside the
   * marker's own span.
   */
  function boundsOk(words, windowMs, anchors) {
    var list = (words || []).map(textOf).filter(Boolean);
    if (!list.length) return { ok: false, reason: 'empty' };
    var span = Math.max(0, Number(windowMs) || 0);
    var maxWords = Math.max(2, Math.round(span / MIN_MS_PER_WORD));
    if (list.length > maxWords) return { ok: false, reason: 'too-many' };
    if (list.length === 1 && span > 0) {
      var only = words[0];
      var start = Number(only && only.start);
      var end = Number(only && only.end);
      if (isFinite(start) && isFinite(end) && end > start && (end - start) > span * MAX_SPAN_SHARE) {
        return { ok: false, reason: 'span' };
      }
    }
    for (var i = 0; i < list.length; i++) {
      var key = normal(list[i]);
      if (key && once(key, list.map(normal)) >= LOOP_REPEATS) return { ok: false, reason: 'loop' };
    }
    return { ok: true, reason: '' };
  }

  /** Consonant skeleton: first letter kept, vowels dropped, the usual spelling folds applied. */
  function skeleton(word) {
    var text = normal(word);
    if (!text) return '';
    return text.charAt(0) + text.slice(1).replace(/ph/g, 'f').replace(/ck/g, 'k').replace(/c/g, 'k')
      .replace(/[aeiouy]/g, '');
  }

  function editDistance(a, b) {
    var rows = a.length + 1;
    var cols = b.length + 1;
    var grid = [];
    for (var i = 0; i < rows; i++) {
      grid.push([i]);
      for (var j = 1; j < cols; j++) {
        grid[i][j] = i === 0 ? j : Math.min(
          grid[i - 1][j] + 1,
          grid[i][j - 1] + 1,
          grid[i - 1][j - 1] + (a.charAt(i - 1) === b.charAt(j - 1) ? 0 : 1)
        );
      }
    }
    return grid[rows - 1][cols - 1];
  }

  /**
   * Did the engine hear a neighbour of `candidate` rather than the word itself?
   *
   * Deliberately narrow. Same first letter, a real word of at least three letters, and one edit on the
   * consonant skeleton. "sheet"/"shit" and "fuk"/"fuck" pass; "duck"/"fuck" and "bark"/"fuck" do not,
   * because turning those into swears would be invention rather than recovery.
   */
  function nearMiss(word, candidate) {
    var heard = normal(word);
    var want = normal(candidate);
    if (heard.length < 3 || want.length < 3) return false;
    if (heard === want) return false;
    if (heard.charAt(0) !== want.charAt(0)) return false;
    return editDistance(skeleton(heard), skeleton(want)) <= 1;
  }

  function filled(entry, reason) {
    return { words: [{ text: entry.word }], source: 'prior', reason: reason, prior: entry };
  }

  /**
   * Choose what a marker becomes.
   *
   * `audioWords` are the words the engine heard *inside* the marker's span (anchors already removed).
   * Returns `{ words, source, reason }` where source is `audio`, `audio+prior`, `prior`, or `none`.
   * `none` means the marker stays on screen, which is the honest outcome of no evidence.
   */
  function arbitrate(options) {
    var opts = options || {};
    var audio = opts.audioWords || [];
    var heard = audio.map(textOf).filter(Boolean);
    // Judge the physics on everything the engine returned for the window, anchors included: they were
    // spoken inside it too, so eight words in 1.5 s is impossible whether or not two of them are the
    // known words either side of the hole.
    var judged = (opts.rawWords && opts.rawWords.length) ? opts.rawWords : audio;
    var entry = prior(opts.beforeWords || [], opts.afterWords || []);
    var strong = isStrong(entry);
    var fill = !!opts.fillFromContext;

    if (heard.length || judged.length) {
      var verdict = boundsOk(judged, opts.windowMs, opts.anchors || {});
      if (!verdict.ok) {
        if (strong && fill) return filled(entry, verdict.reason);
        return { words: [], source: 'none', reason: verdict.reason };
      }
    }

    if (heard.length) {
      var hasSwear = heard.some(isSwear);
      if (!hasSwear && strong && heard.length === 1 && nearMiss(heard[0], entry.word)) {
        var corrected = audio.slice();
        corrected[0] = Object.assign({}, audio[0], { text: entry.word });
        return { words: corrected, source: 'audio+prior', reason: 'corrected', prior: entry };
      }
      return { words: audio, source: 'audio', reason: '' };
    }

    if (strong && fill) return filled(entry, 'no-audio');
    return { words: [], source: 'none', reason: 'no-audio' };
  }

  var api = {
    LEXICON: LEXICON,
    PRIORS: PRIORS,
    PATTERNS: PRIOR_ROWS.map(function (row) { return row.pattern; }),
    MIN_PROBABILITY: MIN_PROBABILITY,
    MIN_SUPPORT: MIN_SUPPORT,
    isSwear: isSwear,
    normal: normal,
    prior: prior,
    isStrong: isStrong,
    boundsOk: boundsOk,
    nearMiss: nearMiss,
    arbitrate: arbitrate
  };

  root.WordPunchEvidence = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);
