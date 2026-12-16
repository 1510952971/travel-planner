"""One-click launcher for Fluid Travel (FastAPI full-stack with static fallback)."""
from __future__ import annotations

import argparse
import importlib.util
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import urllib.request
import webbrowser

ROOT = Path(__file__).resolve().parent.parent


def get_lan_ip() -> str:
    try:
        hostname_ips = socket.gethostbyname_ex(socket.gethostname())[2]
        for ip in hostname_ips:
            if ip.startswith(("192.168.", "10.")) or (
                ip.startswith("172.") and 16 <= int(ip.split(".")[1]) <= 31
            ):
                return ip
    except Exception:
        pass
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
            if ip and not ip.startswith(("127.", "198.18.", "198.19.")):
                return ip
    except OSError:
        pass
    return "127.0.0.1"


def is_port_in_use(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.settimeout(0.35)
        return s.connect_ex(("127.0.0.1", port)) == 0


def is_fluid_travel_running(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health", timeout=1.0) as resp:
            if resp.status == 200 and b"fluid-travel" in resp.read():
                return True
    except Exception:
        pass
    return False


def pick_port(preferred: int = 8765) -> tuple[int, bool]:
    """Return (port, already_running)."""
    if is_port_in_use(preferred):
        if is_fluid_travel_running(preferred):
            return preferred, True
        for p in range(preferred + 1, preferred + 20):
            if not is_port_in_use(p):
                return p, False
    return preferred, False


def has_fullstack_deps() -> bool:
    return (
        importlib.util.find_spec("fastapi") is not None
        and importlib.util.find_spec("uvicorn") is not None
    )


def wait_until_ready(url: str, timeout_sec: float = 15.0) -> bool:
    deadline = time.time() + timeout_sec
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.0) as resp:
                if resp.status < 500:
                    return True
        except Exception:
            time.sleep(0.25)
    return False


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Fluid Travel one-click launcher")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--no-browser", action="store_true")
    parser.add_argument("--check", action="store_true", help="Print launch plan without starting server")
    args = parser.parse_args(argv)

    os.chdir(ROOT)
    port, already = pick_port(args.port)
    lan_ip = get_lan_ip()
    local_url = f"http://127.0.0.1:{port}"
    lan_url = f"http://{lan_ip}:{port}"
    fullstack = has_fullstack_deps()

    if args.check:
        print(f"ROOT={ROOT} PORT={port} ALREADY_RUNNING={already} FULLSTACK={fullstack} LAN={lan_url}")
        return 0

    print("")
    print("============================================================")
    print("  旅途 · Fluid Travel  一键启动")
    print(f"  目录: {ROOT}")
    print("============================================================")

    if already:
        print(f"[OK] 服务已在运行: {local_url}")
        print(f"     手机同 Wi-Fi 访问: {lan_url}")
        if not args.no_browser:
            webbrowser.open(local_url)
        return 0

    if fullstack:
        cmd = [
            sys.executable,
            "-m",
            "uvicorn",
            "backend.main:app",
            "--host",
            "0.0.0.0",
            "--port",
            str(port),
        ]
        probe_url = f"{local_url}/api/health"
        mode_label = "完整版 (FastAPI 多端协同 + AI网关 + 攻略库)"
    else:
        cmd = [sys.executable, "-m", "http.server", str(port)]
        probe_url = local_url
        mode_label = "纯静态游客版 (未检测到 fastapi/uvicorn，已自动降级)"

    print(f"[启动模式] {mode_label}")
    print(f"[本机地址] {local_url}")
    if lan_ip != "127.0.0.1":
        print(f"[手机访问] {lan_url}  (需与电脑处于同一 Wi-Fi)")
    print("[提示] 浏览器打开后请保持本窗口运行，按 Ctrl+C 或关闭窗口可停止服务。")
    print("")

    proc = subprocess.Popen(cmd, cwd=str(ROOT))
    try:
        if wait_until_ready(probe_url, timeout_sec=15.0):
            if not args.no_browser:
                webbrowser.open(local_url)
        else:
            print("[警告] 服务启动超时，请检查端口占用或上方日志。")
        return proc.wait()
    except KeyboardInterrupt:
        print("\n正在停止服务...")
        proc.terminate()
        try:
            proc.wait(timeout=5)
        except subprocess.TimeoutExpired:
            proc.kill()
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
