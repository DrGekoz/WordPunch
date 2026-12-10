"""Plays the local test video through the extension and captures what it transcribes.

Runs the real product path: content script attaches to the <video>, records the audio, the offscreen
engine transcribes, and the words are read back with their media timestamps. Playback is muted, so
nothing is heard, and the tab stays in the background.

Writes transcript.json next to this file: [{text, start, end}, ...] plus the playback state.
"""
import json
import os
import sys
import time
import urllib.request

import websocket

HERE = os.path.dirname(os.path.abspath(__file__))
PORT = 9222
URL = os.environ.get("WP_TEST_URL", "https://www.youtube.com/watch?v=D9Ihs241zeg")


def http(path):
    with urllib.request.urlopen(f"http://127.0.0.1:{PORT}{path}", timeout=10) as r:
        return json.loads(r.read().decode())


class S:
    def __init__(self, ws, sid=None):
        self.ws, self.sid, self.id = ws, sid, 0

    def send(self, method, **params):
        self.id += 1
        msg = {"id": self.id, "method": method, "params": params}
        if self.sid:
            msg["sessionId"] = self.sid
        self.ws.send(json.dumps(msg))
        while True:
            r = json.loads(self.ws.recv())
            if r.get("id") == self.id:
                if "error" in r:
                    raise RuntimeError(f"{method}: {r['error']}")
                return r.get("result", {})

    def eval(self, expr):
        r = self.send("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True)
        if "exceptionDetails" in r:
            return "ERR:" + str(r["exceptionDetails"].get("text"))
        return r.get("result", {}).get("value")


DUMP = """new Promise(function (resolve) {
  function onWords(e) { document.removeEventListener('wordpunch-words', onWords); resolve(e.detail); }
  document.addEventListener('wordpunch-words', onWords);
  document.dispatchEvent(new CustomEvent('wordpunch-dump-words'));
  setTimeout(function () { document.removeEventListener('wordpunch-words', onWords); resolve('[]'); }, 3000);
})"""


def main():
    max_seconds = int(sys.argv[1]) if len(sys.argv) > 1 else 1500
    v = http("/json/version")
    ws = websocket.create_connection(v["webSocketDebuggerUrl"], suppress_origin=True, timeout=600)
    b = S(ws)
    tab = None
    try:
        # foreground: a backgrounded renderer defers content-script execution, which made the harness flaky
        tab = b.send("Target.createTarget", url=URL, muted=True, background=False)["targetId"]
        p = S(ws, b.send("Target.attachToTarget", targetId=tab, flatten=True)["sessionId"])
        p.send("Runtime.enable")
        p.send("Page.enable")
        try:
            p.send("Page.setWebLifecycleState", state="active")
        except Exception:
            pass
        p.send("Emulation.setFocusEmulationEnabled", enabled=True)

        for _ in range(20):
            time.sleep(2)
            ok = p.eval("""(() => { const v = document.querySelector('video'); if (!v) return 0;
                v.muted = true; v.volume = 0;
                if (v.paused) v.play().catch(function(){});
                return v.duration > 0 ? 1 : 0; })()""")
            if ok == 1:
                break

        started = time.time()
        last_count = -1
        stall = 0
        while time.time() - started < max_seconds:
            time.sleep(20)
            p.eval("""(() => { const v = document.querySelector('video');
                if (v && v.paused) v.play().catch(function(){}); return 1; })()""")
            words = json.loads(p.eval(DUMP) or "[]")
            state = json.loads(p.eval("""(() => { const v = document.querySelector('video');
                return JSON.stringify({t: Math.round(v.currentTime), d: Math.round(v.duration)}); })()"""))
            print(f"  [{int(time.time()-started):>4}s] playhead={state['t']}/{state['d']}s words={len(words)}", flush=True)
            if len(words) == last_count:
                stall += 1
                if stall >= 4 and len(words) > 50:
                    print("  transcript stalled, stopping")
                    break
            else:
                stall = 0
                last_count = len(words)
            if state["t"] >= state["d"] - 5:
                print("  reached the end of the video")
                break

        words = json.loads(p.eval(DUMP) or "[]")
        out = os.path.join(HERE, "transcript.json")
        with open(out, "w", encoding="utf-8") as fh:
            json.dump(words, fh)
        print(f"wrote {out}: {len(words)} words")
        return 0
    finally:
        if tab:
            try:
                b.send("Target.closeTarget", targetId=tab)
            except Exception:
                pass
        ws.close()


if __name__ == "__main__":
    sys.exit(main())
