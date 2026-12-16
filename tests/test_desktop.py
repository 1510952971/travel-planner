"""Tests for Windows PC desktop app entrypoint and one-click launcher."""
from __future__ import annotations

import os
from pathlib import Path
import subprocess
import sys

ROOT = Path(__file__).resolve().parent.parent


def test_desktop_app_smoke_test(tmp_path):
    env = os.environ.copy()
    env["TRAVEL_DATA_DIR"] = str(tmp_path / "data")
    env["DATABASE_URL"] = f"sqlite:///{tmp_path / 'desktop_test.db'}"
    res = subprocess.run(
        [sys.executable, str(ROOT / "desktop" / "app_desktop.py"), "--smoke-test"],
        cwd=ROOT,
        env=env,
        capture_output=True,
        text=True,
        timeout=20,
    )
    assert res.returncode == 0, res.stderr
    assert "DESKTOP_SMOKE_OK" in res.stdout


def test_web_launcher_check():
    res = subprocess.run(
        [sys.executable, str(ROOT / "scripts" / "launch.py"), "--check"],
        cwd=ROOT,
        capture_output=True,
        text=True,
        timeout=10,
    )
    assert res.returncode == 0, res.stderr
    assert "FULLSTACK=True" in res.stdout
