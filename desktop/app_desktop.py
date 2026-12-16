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

    if smoke_test:
        if not wait_for_health(f"{base_url}/api/health", timeout_sec=15.0):
            server.should_exit = True
            thread.join(timeout=3.0)
            print("ERROR: Embedded FastAPI server failed to become healthy.", file=sys.stderr)
            return 1
        try:
            with urllib.request.urlopen(f"{base_url}/", timeout=2.0) as r:
                body = r.read().decode("utf-8", errors="ignore")
                assert r.status == 200 and "Fluid Travel" in body
            print(f"DESKTOP_SMOKE_OK port={port}")
            return 0
        finally:
            server.should_exit = True
            thread.join(timeout=3.0)

    splash_html = """<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"/>
<style>
  html,body{margin:0;height:100%;font-family:"Microsoft YaHei UI","Segoe UI",sans-serif;
  background:radial-gradient(circle at 20% 20%,#dbeafe,#eef4ff 55%,#f8fafc);
  display:flex;align-items:center;justify-content:center;color:#0f172a;overflow:hidden}
  .card{padding:34px 44px;border-radius:26px;background:rgba(255,255,255,.78);
  border:1px solid rgba(255,255,255,.95);box-shadow:0 20px 50px rgba(37,99,235,.14);text-align:center}
  .orb{width:56px;height:56px;margin:0 auto 14px;border-radius:18px;
  background:linear-gradient(135deg,#38bdf8,#2563eb);box-shadow:0 12px 28px rgba(37,99,235,.35);
  animation:pulse 1.3s ease-in-out infinite}
  @keyframes pulse{0%,100%{transform:scale(1)}50%{transform:scale(1.06)}}
  h1{margin:0 0 6px;font-size:20px;font-weight:700}p{margin:0;font-size:13px;color:#64748b}
</style></head><body><div class="card"><div class="orb"></div>
<h1>旅途 · Fluid Travel</h1><p>正在启动本地工作台，请稍候…</p></div></body></html>"""

    try:
        try:
            import webview

            win = webview.create_window(
                "旅途 · Fluid Travel",
                html=splash_html,
                width=1380,
                height=880,
                min_size=(960, 640),
                background_color="#EEF4FF",
                text_select=True,
            )

            def _wait_and_navigate(w):
                if wait_for_health(f"{base_url}/api/health", timeout_sec=15.0):
                    w.load_url(base_url)

            webview.start(_wait_and_navigate, win, gui="edgechromium")
            return 0
        except Exception as exc:
            if not wait_for_health(f"{base_url}/api/health", timeout_sec=15.0):
                print("ERROR: Embedded FastAPI server failed to become healthy.", file=sys.stderr)
                return 1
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
