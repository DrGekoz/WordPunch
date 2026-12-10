"""Serves the downloaded test video to the extension on 127.0.0.1:8799.

The extension only runs on YouTube and this origin, so the accuracy harness plays the local file
exactly the way the product plays a YouTube video: a plain <video> element the content script attaches to.
"""
import http.server
import os
import re
import socketserver

ROOT = os.path.dirname(os.path.abspath(__file__))
PORT = 8801

PAGE = b"""<!doctype html>
<html><head><meta charset="utf-8"><title>WordPunch accuracy harness</title>
<style>html,body{margin:0;background:#111;color:#eee;font:13px system-ui}
video{width:100%;max-height:92vh;background:#000}
p{padding:6px 10px;margin:0;color:#888}</style></head>
<body>
<video id="v" src="/testvid.mp4" controls playsinline preload="auto"></video>
<p>Local test video for WordPunch. Muted playback is enough - captions come from the audio track.</p>
</body></html>
"""


class Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=ROOT, **kwargs)

    def _range(self, size):
        header = self.headers.get("Range") or ""
        m = re.match(r"bytes=(\d*)-(\d*)", header)
        if not m:
            return None
        start = int(m.group(1)) if m.group(1) else 0
        end = int(m.group(2)) if m.group(2) else size - 1
        return start, min(end, size - 1)

    def do_HEAD(self):
        path = self.translate_path(self.path)
        if self.path.startswith("/watch") or self.path == "/":
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(PAGE)))
            self.end_headers()
            return
        if not os.path.isfile(path):
            self.send_error(404)
            return
        self.send_response(200)
        self.send_header("Content-Type", self.guess_type(path))
        self.send_header("Content-Length", str(os.path.getsize(path)))
        self.end_headers()

    def do_GET(self):
        # serve the page on a YouTube-shaped path so the extension treats it as a watch page
        if self.path == "/" or self.path.startswith("/watch") or self.path == "/index.html":
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(PAGE)))
            self.end_headers()
            self.wfile.write(PAGE)
            return
        # byte ranges for the video, so the player can seek instead of downloading it all first
        path = self.translate_path(self.path)
        if os.path.isfile(path):
            size = os.path.getsize(path)
            rng = self._range(size)
            if rng:
                start, end = rng
                self.send_response(206)
                self.send_header("Content-Type", self.guess_type(path))
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
                self.send_header("Content-Length", str(end - start + 1))
                self.send_header("Accept-Ranges", "bytes")
                self.end_headers()
                with open(path, "rb") as fh:
                    fh.seek(start)
                    remaining = end - start + 1
                    while remaining > 0:
                        chunk = fh.read(min(262144, remaining))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        remaining -= len(chunk)
                return
        return super().do_GET()

    def log_message(self, fmt, *args):
        pass


if __name__ == "__main__":
    class Server(socketserver.ThreadingMixIn, http.server.HTTPServer):
        daemon_threads = True
        allow_reuse_address = False

    with Server(("127.0.0.1", PORT), Handler) as httpd:
        print(f"serving {ROOT} on http://127.0.0.1:{PORT}/", flush=True)
        httpd.serve_forever()
