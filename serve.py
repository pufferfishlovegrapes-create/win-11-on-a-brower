"""Serve the ARM64 firmware and installer experiment on port 8080."""
import os
from pathlib import Path
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import runpy
import sys
import threading
import subprocess

root = Path(os.getenv("UNKERNEL_ROOT", "../web-luix-thing"))
sys.argv = ["boot-test.py", "--uefi"]
# Reuse the same verified ARM64 packages as the Node boot test.
bundle = runpy.run_path("boot-test.py", run_name="browser")["output"].getvalue()
files = {"/": Path("index.html"), "/desktop.mjs": Path("desktop.mjs"),
         "/debian.erofs": root / "vendor/build/distro/debian.erofs"}
for path in (root / "dist").rglob("*.mjs"):
    files["/" + path.relative_to(root).as_posix()] = path
files["/kernel.wasm"] = root / "dist/unkernel.wasm"

class Handler(BaseHTTPRequestHandler):
    def do_GET(self):
        if self.path == "/tools.tar":
            data = bundle
        elif self.path in files:
            data = files[self.path].read_bytes()
        else:
            return self.send_error(404)
        types = {".mjs": "text/javascript", ".wasm": "application/wasm"}
        self.send_response(200)
        self.send_header("Content-Type", "text/html" if self.path == "/" else
                         types.get(Path(self.path).suffix, "application/octet-stream"))
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as backend:
    threading.Thread(target=backend.serve_forever, daemon=True).start()
    try:
        subprocess.run(["node", "gateway.mjs", str(backend.server_port)], check=True)
    finally:
        backend.shutdown()
