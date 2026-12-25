"""Stand-in for omni-core: it records what reached it. POST /set changes how it answers."""

import json
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

mode = {"status": 200, "cache": "public, max-age=1", "delay": 0}
seen: list[dict[str, object]] = []


class Handler(BaseHTTPRequestHandler):
    def _answer(self) -> None:
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        if self.path == "/set":
            mode.update(json.loads(body))
            seen.clear()
            return self._send(200, "no-store", b"ok")
        if self.path == "/seen-by-upstream":
            return self._send(200, "no-store", json.dumps(seen).encode())
        now = dict(mode)
        seen.append({"method": self.command, "path": self.path, "body": len(body)})
        time.sleep(now["delay"])
        cache = "no-store" if self.path.endswith("/seen") else now["cache"]
        self._send(now["status"], cache, str(now["status"]).encode())

    def _send(self, status: int, cache: str, body: bytes) -> None:
        self.send_response(status)
        self.send_header("Cache-Control", cache)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    do_GET = do_POST = _answer

    def log_message(self, *_args: object) -> None:
        pass


ThreadingHTTPServer(("127.0.0.1", int(os.environ["UPSTREAM_PORT"])), Handler).serve_forever()
