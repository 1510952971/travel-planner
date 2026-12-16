"""Database layer supporting SQLite (WAL) and PostgreSQL."""
from __future__ import annotations

from contextlib import contextmanager
from datetime import datetime, timezone
from pathlib import Path
import sqlite3
import threading
from typing import Any, Iterator

from backend.config import get_database_url

_MEM_LOCK = threading.RLock()
_MEM_CONNECTIONS: dict[str, sqlite3.Connection] = {}


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _is_postgres(url: str) -> bool:
    return url.startswith("postgresql://") or url.startswith("postgres://")


def _sqlite_path_from_url(url: str) -> str:
    if url == "sqlite:///:memory:" or url == ":memory:":
        return ":memory:"
    if url.startswith("sqlite:///"):
        raw = url[len("sqlite:///") :]
        return raw
    if url.startswith("sqlite://"):
        return url[len("sqlite://") :]
    return url


class DbAdapter:
    """Thin unified wrapper over sqlite3 / psycopg with dict rows."""

    def __init__(self, conn: Any, dialect: str, keep_open: bool = False) -> None:
        self._conn = conn
        self.dialect = dialect
        self._keep_open = keep_open

    def _adapt_sql(self, sql: str) -> str:
        if self.dialect == "postgres":
            return sql.replace("?", "%s")
        return sql

    def execute(self, sql: str, params: tuple[Any, ...] | list[Any] = ()) -> Any:
        q = self._adapt_sql(sql)
        cur = self._conn.cursor()
        cur.execute(q, tuple(params))
        return cur

    def fetchone(self, sql: str, params: tuple[Any, ...] | list[Any] = ()) -> dict[str, Any] | None:
        cur = self.execute(sql, params)
        row = cur.fetchone()
        if row is None:
            return None
        if isinstance(row, sqlite3.Row):
            return dict(row)
        cols = [d[0] for d in cur.description]
        return dict(zip(cols, row))

    def fetchall(self, sql: str, params: tuple[Any, ...] | list[Any] = ()) -> list[dict[str, Any]]:
        cur = self.execute(sql, params)
        rows = cur.fetchall()
        if not rows:
            return []
        if isinstance(rows[0], sqlite3.Row):
            return [dict(r) for r in rows]
        cols = [d[0] for d in cur.description]
        return [dict(zip(cols, r)) for r in rows]

    def commit(self) -> None:
        self._conn.commit()

    def rollback(self) -> None:
        self._conn.rollback()

    def close(self) -> None:
        if not self._keep_open:
            self._conn.close()


SCHEMA_SQL_STATEMENTS = [
    """
    CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        email TEXT UNIQUE,
        password_hash TEXT NOT NULL,
        display_name TEXT NOT NULL,
        created_at TEXT NOT NULL
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS trips (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL,
        title TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        payload_json TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY (owner_id) REFERENCES users(id) ON DELETE CASCADE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS trip_members (
        trip_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        role TEXT NOT NULL,
        joined_at TEXT NOT NULL,
        PRIMARY KEY (trip_id, user_id),
        FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS trip_invites (
        token TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL,
        role TEXT NOT NULL,
        created_by TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        max_uses INTEGER NOT NULL DEFAULT 20,
        uses INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS trip_revisions (
        id TEXT PRIMARY KEY,
        trip_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        actor_id TEXT NOT NULL,
        actor_name TEXT NOT NULL,
        summary TEXT NOT NULL,
        payload_json TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY (trip_id) REFERENCES trips(id) ON DELETE CASCADE
    )
    """,
    """
    CREATE TABLE IF NOT EXISTS city_intel_cards (
        id TEXT PRIMARY KEY,
        city TEXT NOT NULL,
        category TEXT NOT NULL,
        title TEXT NOT NULL,
        content_json TEXT NOT NULL,
        verification_status TEXT NOT NULL DEFAULT 'unverified',
        source_trip_id TEXT,
        created_by TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    )
    """,
    "CREATE INDEX IF NOT EXISTS idx_trip_members_user ON trip_members(user_id)",
    "CREATE INDEX IF NOT EXISTS idx_trip_revisions_trip ON trip_revisions(trip_id, version)",
    "CREATE INDEX IF NOT EXISTS idx_city_intel_city ON city_intel_cards(city, category, verification_status)",
]


def open_connection(database_url: str | None = None) -> DbAdapter:
    url = database_url or get_database_url()
    if _is_postgres(url):
        import psycopg  # type: ignore

        conn = psycopg.connect(url)
        return DbAdapter(conn, "postgres", keep_open=False)

    path_str = _sqlite_path_from_url(url)
    if path_str == ":memory:":
        with _MEM_LOCK:
            conn = _MEM_CONNECTIONS.get(url)
            if conn is None:
                conn = sqlite3.connect(":memory:", check_same_thread=False)
                conn.row_factory = sqlite3.Row
                conn.execute("PRAGMA foreign_keys = ON")
                _MEM_CONNECTIONS[url] = conn
            return DbAdapter(conn, "sqlite", keep_open=True)

    db_file = Path(path_str)
    db_file.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_file), check_same_thread=False, timeout=15.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA synchronous = NORMAL")
    conn.execute("PRAGMA foreign_keys = ON")
    return DbAdapter(conn, "sqlite", keep_open=False)


def reset_memory_db(database_url: str = "sqlite:///:memory:") -> None:
    with _MEM_LOCK:
        conn = _MEM_CONNECTIONS.pop(database_url, None)
        if conn is not None:
            conn.close()


def init_db(database_url: str | None = None) -> None:
    db = open_connection(database_url)
    try:
        for stmt in SCHEMA_SQL_STATEMENTS:
            db.execute(stmt)
        db.commit()
    finally:
        db.close()


@contextmanager
def db_session(database_url: str | None = None) -> Iterator[DbAdapter]:
    db = open_connection(database_url)
    try:
        yield db
        db.commit()
    except Exception:
        db.rollback()
        raise
    finally:
        db.close()
