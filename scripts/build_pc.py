"""Build standalone Windows PC executable (dist/FluidTravel/FluidTravel.exe)."""
from __future__ import annotations

from pathlib import Path
import shutil
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent


def main() -> int:
    for d in (ROOT / "build" / "FluidTravel", ROOT / "dist" / "FluidTravel"):
        if d.exists():
            shutil.rmtree(d)

    cmd = [
        sys.executable,
        "-m",
        "PyInstaller",
        "--noconfirm",
        "--clean",
        "--onedir",
        "--windowed",
        "--name",
        "FluidTravel",
        "--icon",
        str(ROOT / "assets" / "app-icon.ico"),
        "--add-data",
        f"{ROOT / 'index.html'};.",
        "--add-data",
        f"{ROOT / 'sw.js'};.",
        "--add-data",
        f"{ROOT / 'manifest.webmanifest'};.",
        "--add-data",
        f"{ROOT / 'README.md'};.",
        "--add-data",
        f"{ROOT / 'css'};css",
        "--add-data",
        f"{ROOT / 'js'};js",
        "--add-data",
        f"{ROOT / 'assets'};assets",
        "--add-data",
        f"{ROOT / 'backend'};backend",
        "--exclude-module",
        "pytest",
        "--exclude-module",
        "_pytest",
        "--exclude-module",
        "tkinter",
        "--exclude-module",
        "unittest",
        "--exclude-module",
        "numpy",
        "--hidden-import",
        "uvicorn.logging",
        "--hidden-import",
        "uvicorn.loops",
        "--hidden-import",
        "uvicorn.loops.auto",
        "--hidden-import",
        "uvicorn.protocols",
        "--hidden-import",
        "uvicorn.protocols.http",
        "--hidden-import",
        "uvicorn.protocols.http.auto",
        "--hidden-import",
        "uvicorn.protocols.websockets",
        "--hidden-import",
        "uvicorn.protocols.websockets.auto",
        "--hidden-import",
        "uvicorn.lifespan",
        "--hidden-import",
        "uvicorn.lifespan.on",
        "--hidden-import",
        "webview",
        "--hidden-import",
        "clr",
        str(ROOT / "desktop" / "app_desktop.py"),
    ]
    print("Building FluidTravel.exe ...")
    subprocess.run(cmd, cwd=str(ROOT), check=True)

    exe = ROOT / "dist" / "FluidTravel" / "FluidTravel.exe"
    if not exe.is_file():
        print(f"ERROR: Missing output executable: {exe}", file=sys.stderr)
        return 1

    print(f"Built OK: {exe}")
    print("Running FluidTravel.exe --smoke-test ...")
    smoke = subprocess.run([str(exe), "--smoke-test"], cwd=str(exe.parent), timeout=30)
    if smoke.returncode != 0:
        print(f"ERROR: Smoke test failed with exit code {smoke.returncode}", file=sys.stderr)
        return smoke.returncode

    print("SMOKE_TEST_PASSED")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
