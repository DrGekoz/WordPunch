"""WordPunch local style server.

Keeps WordPunch's subtitle style on disk at %LOCALAPPDATA%\\WordPunch\\wordpunch-style.json and
serves a live editor at http://127.0.0.1:8799 so the style can be tuned from a normal browser page.

Endpoints
    GET  /               editor page
    GET  /style          {"style": {...}, "updatedAt": <ms>}
    POST /style          {"style": {...}, "updatedAt": <ms>}  ->  {"ok": true, "updatedAt": <ms>}
    GET  /status         {"ok": true, "file": "...", "updatedAt": <ms>, "writes": N}
    GET  /fonts.json     the bundled Google Fonts catalogue
    GET  /health         {"ok": true}
"""
from __future__ import annotations

import json
import os
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = "127.0.0.1"
PORT = int(os.environ.get("WORDPUNCH_PORT", "8799"))
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DATA_DIR = os.path.join(os.environ.get("LOCALAPPDATA", os.path.expanduser("~")), "WordPunch")
STYLE_FILE = os.path.join(DATA_DIR, "wordpunch-style.json")
FONTS_FILE = os.path.join(ROOT, "ext", "data", "google-fonts.json")
EDITOR_FILE = os.path.join(ROOT, "server", "editor.html")

_lock = threading.Lock()
_writes = 0


def _load() -> dict:
    try:
        with open(STYLE_FILE, "r", encoding="utf-8") as fh:
            data = json.load(fh)
            if isinstance(data, dict) and isinstance(data.get("style"), dict):
                return data
    except (OSError, ValueError):
        pass
    return {"style": {}, "updatedAt": 0}


def _save(style: dict, updated_at: int | None) -> int:
    global _writes
    stamp = int(updated_at or time.time() * 1000)
    payload = {"style": style, "updatedAt": stamp}
    os.makedirs(DATA_DIR, exist_ok=True)
    tmp = STYLE_FILE + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(payload, fh, indent=1)
    os.replace(tmp, STYLE_FILE)
    with _lock:
        _writes += 1
    return stamp


class Handler(BaseHTTPRequestHandler):
    server_version = "WordPunch/1.0"

    def log_message(self, fmt: str, *args) -> None:  # quieter log
        sys.stdout.write("[%(t)s] %(m)s\n" % {"t": time.strftime("%H:%M:%S"), "m": fmt % args})

    # ---------------------------------------------------------------- helpers
    def _cors(self) -> None:
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "86400")

    def _send(self, code: int, body: bytes, ctype: str) -> None:
        self.send_response(code)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._cors()
        self.end_headers()
        try:
            self.wfile.write(body)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _json(self, code: int, obj) -> None:
        self._send(code, json.dumps(obj).encode("utf-8"), "application/json; charset=utf-8")

    # ---------------------------------------------------------------- verbs
    def do_OPTIONS(self) -> None:  # noqa: N802
        self.send_response(204)
        self._cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?")[0]
        if path in ("/", "/index.html"):
            try:
                with open(EDITOR_FILE, "rb") as fh:
                    self._send(200, fh.read(), "text/html; charset=utf-8")
            except OSError:
                self._send(500, b"editor.html missing", "text/plain; charset=utf-8")
            return
        if path == "/style":
            self._json(200, _load())
            return
        if path == "/status":
            data = _load()
            self._json(200, {
                "ok": True,
                "file": STYLE_FILE,
                "updatedAt": data.get("updatedAt", 0),
                "keys": sorted((data.get("style") or {}).keys()),
                "writes": _writes,
                "pid": os.getpid(),
            })
            return
        if path == "/fonts.json":
            try:
                with open(FONTS_FILE, "rb") as fh:
                    self._send(200, fh.read(), "application/json; charset=utf-8")
            except OSError:
                self._json(404, {"ok": False, "error": "fonts.json missing"})
            return
        if path == "/logo":
            logo = os.path.join(ROOT, "ext", "icons", "brand.png")
            try:
                with open(logo, "rb") as fh:
                    self._send(200, fh.read(), "image/png")
            except OSError:
                self._json(404, {"ok": False, "error": "logo missing"})
            return
        if path == "/health":
            self._json(200, {"ok": True})
            return
        self._json(404, {"ok": False, "error": "not found"})

    def do_POST(self) -> None:  # noqa: N802
        path = self.path.split("?")[0]
        if path != "/style":
            self._json(404, {"ok": False, "error": "not found"})
            return
        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b"{}"
            body = json.loads(raw.decode("utf-8") or "{}")
        except (ValueError, UnicodeDecodeError) as exc:
            self._json(400, {"ok": False, "error": str(exc)})
            return
        style = body.get("style")
        if not isinstance(style, dict):
            self._json(400, {"ok": False, "error": "style object required"})
            return
        stamp = _save(style, body.get("updatedAt"))
        self._json(200, {"ok": True, "updatedAt": stamp, "file": STYLE_FILE})


def main() -> int:
    os.makedirs(DATA_DIR, exist_ok=True)
    if not os.path.exists(STYLE_FILE):
        _save({}, 0)
    try:
        httpd = ThreadingHTTPServer((HOST, PORT), Handler)
    except OSError as exc:
        print(f"[WordPunch] cannot bind {HOST}:{PORT} - {exc}")
        print("[WordPunch] another instance is probably already running.")
        return 1
    print("=" * 58)
    print("  WordPunch style server")
    print("=" * 58)
    print(f"  editor : http://{HOST}:{PORT}")
    print(f"  style  : {STYLE_FILE}")
    print(f"  fonts  : {FONTS_FILE}")
    print("  Ctrl+C to stop")
    print("=" * 58)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\n[WordPunch] stopped")
    finally:
        httpd.server_close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
