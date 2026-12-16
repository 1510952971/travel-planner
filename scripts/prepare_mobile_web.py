"""Build clean static web bundle into www/ for Capacitor Android/iOS and pure static hosting."""
from __future__ import annotations

from pathlib import Path
import shutil
import sys

ROOT = Path(__file__).resolve().parent.parent
WWW = ROOT / "www"

FILES = (
    "index.html",
    "manifest.webmanifest",
    "sw.js",
)
DIRS = (
    "css",
    "js",
    "assets",
)


def main() -> int:
    if WWW.exists():
        shutil.rmtree(WWW)
    WWW.mkdir(parents=True, exist_ok=True)

    for rel in FILES:
        src = ROOT / rel
        if not src.is_file():
            print(f"ERROR: Missing required frontend file: {src}", file=sys.stderr)
            return 1
        shutil.copy2(src, WWW / rel)

    for rel in DIRS:
        src = ROOT / rel
        if src.is_dir():
            shutil.copytree(src, WWW / rel)

    file_count = sum(1 for p in WWW.rglob("*") if p.is_file())
    print(f"Prepared clean mobile/web bundle in {WWW} ({file_count} files)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
