"""Runtime configuration for Fluid Travel backend."""
from __future__ import annotations

import os
from pathlib import Path
import secrets
import sys

if getattr(sys, "frozen", False):
    BASE_DIR = Path(getattr(sys, "_MEIPASS", Path(sys.executable).resolve().parent)).resolve()
    _EXE_DIR = Path(sys.executable).resolve().parent
    _DEFAULT_DATA = (
        _EXE_DIR / "data"
        if (_EXE_DIR / ".portable").exists()
        else Path(os.getenv("LOCALAPPDATA", str(_EXE_DIR))) / "FluidTravel" / "data"
    )
else:
    BASE_DIR = Path(__file__).resolve().parent.parent
    _DEFAULT_DATA = BASE_DIR / "data"

DATA_DIR = Path(os.getenv("TRAVEL_DATA_DIR", str(_DEFAULT_DATA))).resolve()
DEFAULT_SQLITE_PATH = DATA_DIR / "travel_planner.db"
_EPHEMERAL_SECRET: str | None = None


def get_database_url() -> str:
    return os.getenv("DATABASE_URL", f"sqlite:///{DEFAULT_SQLITE_PATH}")


def get_jwt_secret() -> str:
    global _EPHEMERAL_SECRET
    env_sec = os.getenv("TRAVEL_JWT_SECRET", "").strip()
    if env_sec:
        return env_sec
    if _EPHEMERAL_SECRET is None:
        secret_file = DATA_DIR / ".jwt_secret"
        try:
            DATA_DIR.mkdir(parents=True, exist_ok=True)
            if secret_file.is_file():
                val = secret_file.read_text(encoding="utf-8").strip()
                if len(val) >= 32:
                    _EPHEMERAL_SECRET = val
                    return _EPHEMERAL_SECRET
            _EPHEMERAL_SECRET = secrets.token_hex(32)
            secret_file.write_text(_EPHEMERAL_SECRET, encoding="utf-8")
        except OSError:
            _EPHEMERAL_SECRET = secrets.token_hex(32)
    return _EPHEMERAL_SECRET


def get_jwt_expire_hours() -> int:
    try:
        return max(1, int(os.getenv("TRAVEL_JWT_EXPIRE_HOURS", "168")))
    except ValueError:
        return 168


def get_cors_origins() -> list[str]:
    raw = os.getenv("TRAVEL_CORS_ORIGINS", "*").strip()
    if raw == "*":
        return ["*"]
    return [x.strip() for x in raw.split(",") if x.strip()]


def get_ai_defaults() -> dict[str, str]:
    return {
        "provider": os.getenv("AI_DEFAULT_PROVIDER", "openai"),
        "base_url": os.getenv("AI_DEFAULT_BASE_URL", ""),
        "model": os.getenv("AI_DEFAULT_MODEL", ""),
        "api_key": os.getenv("AI_DEFAULT_KEY", ""),
    }
