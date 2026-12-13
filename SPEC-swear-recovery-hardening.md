# WordPunch — swear-recovery hardening spec

Hardening pass on WordPunch's censored-word recovery, borrowing the proven architecture of
[La5u/Uncensored-Youtube](https://github.com/La5u/Uncensored-Youtube) (MIT). Nothing in the working
recovery path is replaced; the new layer is additive and opt-in at the call site, so any regression
is a one-line revert.

## Problem

WordPunch finds each `[_]` marker, asks the local speech engine to re-listen to the audio between the
two anchor words, and prints whatever comes back. There is no evidence check at all between "the model
returned words" and "those words go on screen":

1. **A mishearing is printed as confidently as a certainty.** If the engine hears "duck" where the
   speaker said "fuck", the caption says "duck" in the swear colour.
2. **Nothing bounds how much text one marker may become.** A 1.5 s window can return eight words (a
   decoder loop, or a merged neighbouring phrase) and all eight are printed.
3. **A silent or slow engine leaves the marker as `[_]` forever**, even when the surrounding caption
   makes the word obvious ("what the `[_]`").
4. **There is no measurement.** No fixture measures recovery precision, so a change that makes it worse
   looks the same as a change that makes it better.

The reference extension answers all four: a measured context→word prior table, a curated allowed
vocabulary, candidate scoring with a confidence gate, and precision/coverage figures per code version.

## Solution

Four additions, all pure logic in a new `ext/src/evidence.js` plus one optional argument threaded
through `hybrid.js`:

1. **Context priors.** A port of the reference's measured prior table (`"what the [__]" → fuck, 0.91,
   support 772`), matched against up to three caption words either side of the marker. Literal
   patterns only; word-class templates are skipped because they need a word-class engine.
2. **Physical bounds.** A recovery is rejected outright when it is impossible for the audio: more
   words than the window's duration can hold, one word spanning nearly the whole window, or a word
   repeated three or more times (decoder loop).
3. **Conservative near-miss correction.** When the engine's word is not a swear but a high-support
   prior names one, and the two words are one letter apart *on the same consonant skeleton with the
   same first letter* ("sheet" → "shit"), the prior word wins. Anything looser than that risks
   inventing swears.
4. **Provisional rule fill.** With `recoverFromContext` on, a marker with no usable audio is filled
   from a prior only when that prior is strong (probability ≥ 0.90 and support ≥ 10). Audio always
   outranks it.

Every recovery now carries a `source` (`audio`, `audio+prior`, `prior`) and `data-wp-recovery` reports
`rule:<n> corrected:<n> rejected:<n>` alongside the existing counts.

## Non-goals

- Closed-set Whisper scoring (the reference's `scoreCandidates`). It needs vendored whisper-tiny.en,
  ONNX Runtime and access to decoder logits; the live engine is Parakeet, which exposes none of that.
  Explicitly deferred — see `autonomous-decision`: no new model, no new dependency, no new download.
- The rule compiler, text model and acoustic head from the reference.
- Any change to audio capture, caption acquisition, or the renderer.

## Decisions

| Decision | Choice | Why |
|---|---|---|
| Where the logic lives | new `ext/src/evidence.js`, pure, node-loadable | testable without a browser; `hybrid.js` stays a scheduler |
| Back-compat | `applyRecovered(tokens, windows, heard)` unchanged | three-arg calls take the old path exactly |
| Gate strictness | bounds reject, never silently substitute non-swears | a wrong swear is worse than a visible `[_]` |
| Rule fill default | on, reversible in the popup | the frame where a marker sits unfilled is the bug being fixed |
| Prior data | ported from the MIT reference, attributed | real measurements, not invented numbers |
| Measurement | fixtures with ground truth, precision/coverage gates in `npm test` | the reference's actual lesson |

## User stories

- The word restored on screen is the word that was spoken, or the marker stays.
- A marker is never replaced by a paragraph.
- A marker that the engine never answers still gets a word when the sentence leaves no doubt.
- Turning the new behaviour off restores 1.7.10 byte-for-byte.

## Acceptance

- `node tests/run_tests.mjs` green, including the new evidence suite.
- Fixture set: precision ≥ 0.95 on in-lexicon recoveries, zero over-budget recoveries accepted,
  every loop rejected, rule fill only at or above the gate.
- Legacy path proven identical: the pre-existing recovery tests pass untouched.
