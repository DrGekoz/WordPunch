"""Compare the extension's transcript against the video's own (human) captions.

Reports:
  * word error rate and a few example substitutions
  * coverage: how much of the reference transcript was actually transcribed
  * timing: for matched words, the offset between our timestamp and the reference one

The reference is testvid.en.srt, the manual English caption track, treated as ground truth.
"""
import difflib
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))


def parse_srt(path):
    """Return [(start_ms, end_ms, text)] from an SRT file."""
    with open(path, encoding="utf-8", errors="replace") as fh:
        raw = fh.read().replace("\r\n", "\n")
    out = []
    for block in raw.split("\n\n"):
        lines = [l for l in block.split("\n") if l.strip()]
        if len(lines) < 2:
            continue
        if "-->" not in block:
            continue
        idx = next(i for i, l in enumerate(lines) if "-->" in l)
        times = lines[idx]
        m = re.match(r"(\d+):(\d+):(\d+)[,.](\d+)\s*-->\s*(\d+):(\d+):(\d+)[,.](\d+)", times)
        if not m:
            continue
        g = [int(x) for x in m.groups()]
        start = ((g[0] * 3600 + g[1] * 60 + g[2]) * 1000) + g[3]
        end = ((g[4] * 3600 + g[5] * 60 + g[6]) * 1000) + g[7]
        text = " ".join(lines[idx + 1:])
        text = re.sub(r"<[^>]+>", "", text)          # strip sdh tags
        text = re.sub(r"\[[^\]]*\]|\([^)]*\)", " ", text)
        out.append((start, end, text.strip()))
    return out


def words_of(text):
    return re.findall(r"[a-z0-9']+", text.lower().replace("'", "'"))


def build_reference_tokens(ref):
    """Spread each caption line's words evenly across its own span, so each has a timestamp."""
    tokens = []
    for start, end, text in ref:
        ws = words_of(text)
        if not ws:
            continue
        span = max(1, end - start)
        step = span / len(ws)
        for i, w in enumerate(ws):
            tokens.append((w, int(start + i * step)))
    return tokens


def timings_for(hyp_tokens, ref_tokens):
    """Match reference tokens to hypothesis tokens in order and report the offset of matched words."""
    hyp_words = [w for w, _ in hyp_tokens]
    ref_words = [w for w, _ in ref_tokens]
    sm = difflib.SequenceMatcher(a=ref_words, b=hyp_words, autojunk=False)
    offsets = []
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag != "equal":
            continue
        for k in range(i2 - i1):
            offsets.append(hyp_tokens[j1 + k][1] - ref_tokens[i1 + k][1])
    return offsets


def main():
    tpath = os.path.join(HERE, "transcript.json")
    spath = os.path.join(HERE, "testvid.en.srt")
    if not os.path.exists(tpath):
        print("no transcript.json yet - run capture_transcript.py first")
        return 2
    hyp = json.load(open(tpath, encoding="utf-8"))
    ref = parse_srt(spath)
    print(f"reference: {len(ref)} caption lines, {sum(len(words_of(t)) for _, _, t in ref)} words")
    print(f"transcript: {len(hyp)} words")

    hyp_tokens = [(w.lower(), int(h["start"])) for h in hyp for w in words_of(h.get("text", ""))]
    ref_tokens = build_reference_tokens(ref)
    if not hyp_tokens:
        print("transcript is empty")
        return 2

    hw = [w for w, _ in hyp_tokens]
    rw = [w for w, _ in ref_tokens]
    sm = difflib.SequenceMatcher(a=rw, b=hw, autojunk=False)
    matches = sum(block.size for block in sm.get_matching_blocks())
    wer = 1.0 - (matches / max(1, len(rw)))
    coverage = matches / max(1, len(rw))
    precision = matches / max(1, len(hw))
    print(f"\nWER  {wer*100:.1f}%   coverage {coverage*100:.1f}% of reference   "
          f"precision {precision*100:.1f}% of ours")

    # a few concrete differences
    shown = 0
    for tag, i1, i2, j1, j2 in sm.get_opcodes():
        if tag == "equal" or shown >= 6:
            continue
        print(f"  ref[{i1}:{i2}] {' '.join(rw[i1:i2])[:60]!r} -> ours {' '.join(hw[j1:j2])[:60]!r}")
        shown += 1

    offsets = timings_for(hyp_tokens, ref_tokens)
    if offsets:
        offsets.sort()
        n = len(offsets)
        print(f"\ntiming on {n} matched words: median {offsets[n//2]/1000:+.2f}s  "
              f"p10 {offsets[n//10]/1000:+.2f}s  p90 {offsets[9*n//10]/1000:+.2f}s")
        near = sum(1 for o in offsets if abs(o) <= 500)
        print(f"within 0.5 s: {near*100/n:.0f}%   within 1 s: "
              f"{sum(1 for o in offsets if abs(o) <= 1000)*100/n:.0f}%")
    return 0


if __name__ == "__main__":
    sys.exit(main())
