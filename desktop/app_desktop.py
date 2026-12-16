"""Fast offline-first Windows PC Desktop Application for Fluid Travel (WebView2 + lightweight local server)."""
from __future__ import annotations

import argparse
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.request

ROOT_DIR = Path(getattr(sys, "_MEIPASS", Path(__file__).resolve().parent.parent)).resolve()
if str(ROOT_DIR) not in sys.path:
    sys.path.insert(0, str(ROOT_DIR))

if sys.stdout is None:
    sys.stdout = open(os.devnull, "w", encoding="utf-8")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w", encoding="utf-8")


def find_free_port(preferred: int = 18765) -> int:
    for port in [preferred, *range(preferred + 1, preferred + 30)]:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            if s.connect_ex(("127.0.0.1", port)) != 0:
                return port
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return int(s.getsockname()[1])


def wait_for_health(url: str, timeout_sec: float = 10.0) -> bool:
    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.0) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            time.sleep(0.05)
    return False


def find_edge_exe() -> str | None:
    candidates = [
        os.path.expandvars(r"%ProgramFiles(x86)%\Microsoft\Edge\Application\msedge.exe"),
        os.path.expandvars(r"%ProgramFiles%\Microsoft\Edge\Application\msedge.exe"),
        os.path.expandvars(r"%LocalAppData%\Microsoft\Edge\Application\msedge.exe"),
        shutil.which("msedge") or "",
    ]
    for path in candidates:
        if path and os.path.isfile(path):
            return path
    return None


class _DesktopRequestHandler(SimpleHTTPRequestHandler):
    extensions_map = {
        **SimpleHTTPRequestHandler.extensions_map,
        ".js": "application/javascript; charset=utf-8",
        ".css": "text/css; charset=utf-8",
        ".webmanifest": "application/manifest+json; charset=utf-8",
        ".svg": "image/svg+xml",
    }

    def log_message(self, format: str, *args) -> None:  # noqa: A002
        return

    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0]
        if path == "/api/health":
            body = json.dumps({"status": "ok", "service": "fluid-travel-desktop", "backend": False}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path == "/js/desktop-mode.js":
            body = b"window.__FLUID_DESKTOP_OFFLINE__ = true;\n"
            self.send_response(200)
            self.send_header("Content-Type", "application/javascript; charset=utf-8")
            self.send_header("Cache-Control", "no-store")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        if path == "/":
            self.path = "/index.html"
        super().do_GET()


def start_fast_static_server(port: int):
    handler = partial(_DesktopRequestHandler, directory=str(ROOT_DIR))
    httpd = ThreadingHTTPServer(("127.0.0.1", port), handler)
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, thread


def start_embedded_backend(port: int):
    import uvicorn
    from backend.main import app

    config = uvicorn.Config(
        app,
        host="127.0.0.1",
        port=port,
        log_level="warning",
        log_config=None,
        access_log=False,
    )
    server = uvicorn.Server(config)
    thread = threading.Thread(target=server.run, daemon=True)
    thread.start()
    return server, thread


def run_desktop(smoke_test: bool = False, with_backend: bool = False) -> int:
    port = find_free_port(18765)
    base_url = f"http://127.0.0.1:{port}"

    if with_backend:
        server, thread = start_embedded_backend(port)
        stop_fn = lambda: setattr(server, "should_exit", True)
        if not wait_for_health(f"{base_url}/api/health", timeout_sec=15.0):
            stop_fn()
            thread.join(timeout=2.0)
            print("ERROR: Embedded FastAPI server failed to become healthy.", file=sys.stderr)
            return 1
    else:
        httpd, thread = start_fast_static_server(port)
        stop_fn = httpd.shutdown

    if smoke_test:
        try:
            with urllib.request.urlopen(f"{base_url}/api/health", timeout=2.0) as h:
                assert h.status == 200
            with urllib.request.urlopen(f"{base_url}/", timeout=2.0) as r:
                body = r.read().decode("utf-8", errors="ignore")
                assert r.status == 200 and "Fluid Travel" in body
            print(f"DESKTOP_SMOKE_OK port={port} with_backend={with_backend}")
            return 0
        finally:
            stop_fn()
            thread.join(timeout=2.0)

    try:
        try:
            import webview

            webview.create_window(
                "旅途 · Fluid Travel",
                base_url,
                width=1380,
                height=880,
                min_size=(960, 640),
                background_color="#EEF4FF",
                text_select=True,
            )
            webview.start(gui="edgechromium")
            return 0
        except Exception as exc:
            edge = find_edge_exe()
            if edge:
                profile_dir = Path(os.getenv("LOCALAPPDATA", str(ROOT_DIR))) / "FluidTravel" / "edge-app-profile"
                profile_dir.mkdir(parents=True, exist_ok=True)
                proc = subprocess.Popen(
                    [
                        edge,
                        f"--app={base_url}",
                        f"--user-data-dir={profile_dir}",
                        "--window-size=1380,880",
                    ]
                )
                proc.wait()
                return 0
            print(f"ERROR: Cannot start desktop window ({exc})", file=sys.stderr)
            return 1
    finally:
        stop_fn()
        thread.join(timeout=2.0)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Fluid Travel PC Desktop Application")
    parser.add_argument("--smoke-test", action="store_true", help="Verify local desktop server and exit")
    parser.add_argument("--with-backend", action="store_true", help="Start full embedded FastAPI backend instead of fast offline shell")
    args = parser.parse_args(argv)
    return run_desktop(smoke_test=args.smoke_test, with_backend=args.with_backend)


if __name__ == "__main__":
    raise SystemExit(main())
