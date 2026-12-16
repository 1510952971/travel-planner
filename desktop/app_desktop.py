"""Native Windows PC Desktop Application for Fluid Travel (WebView2 + embedded FastAPI)."""
from __future__ import annotations

import argparse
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


def wait_for_health(url: str, timeout_sec: float = 15.0) -> bool:
    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.0) as resp:
                if resp.status == 200:
                    return True
        except Exception:
            time.sleep(0.15)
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


def start_embedded_server(port: int):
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


def run_desktop(smoke_test: bool = False) -> int:
    port = find_free_port(18765)
    base_url = f"http://127.0.0.1:{port}"
    server, thread = start_embedded_server(port)

    if not wait_for_health(f"{base_url}/api/health", timeout_sec=15.0):
        server.should_exit = True
        thread.join(timeout=3.0)
        print("ERROR: Embedded FastAPI server failed to become healthy.", file=sys.stderr)
        return 1

    if smoke_test:
        try:
            with urllib.request.urlopen(f"{base_url}/", timeout=2.0) as r:
                body = r.read().decode("utf-8", errors="ignore")
                assert r.status == 200 and "Fluid Travel" in body
            print(f"DESKTOP_SMOKE_OK port={port}")
            return 0
        finally:
            server.should_exit = True
            thread.join(timeout=3.0)

    try:
        try:
            import webview

            webview.create_window(
                "旅途 · Fluid Travel",
                base_url,
                width=1380,
                height=880,
                min_size=(960, 640),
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
        server.should_exit = True
        thread.join(timeout=3.0)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Fluid Travel PC Desktop Application")
    parser.add_argument("--smoke-test", action="store_true", help="Verify embedded server and exit")
    args = parser.parse_args(argv)
    return run_desktop(smoke_test=args.smoke_test)


if __name__ == "__main__":
    raise SystemExit(main())
