"""Trip CRUD, optimistic concurrency conflict merge, and revision history APIs."""
from __future__ import annotations

import json
from typing import Any
import uuid

from fastapi import APIRouter, Depends, Header, HTTPException
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

from backend.auth import get_current_user
from backend.db import DbAdapter, db_session, utc_now_iso
from backend.sync_merge import merge_trip_payload

router = APIRouter(prefix="/api/trips", tags=["trips"])


class TripSaveRequest(BaseModel):
    id: str | None = None
    title: str | None = None
    payload: dict[str, Any]
    base_version: int | None = None
    force_overwrite: bool = False
    summary: str = Field(default="更新行程", max_length=200)


def get_trip_role(db: DbAdapter, trip_id: str, user_id: str) -> str | None:
    row = db.fetchone(
        "SELECT role FROM trip_members WHERE trip_id = ? AND user_id = ?",
        (trip_id, user_id),
    )
    if row:
        return str(row["role"])
    owner_row = db.fetchone("SELECT owner_id FROM trips WHERE id = ?", (trip_id,))
    if owner_row and owner_row["owner_id"] == user_id:
        return "owner"
    return None


def _require_trip_role(
    db: DbAdapter, trip_id: str, user_id: str, allowed: tuple[str, ...]
) -> tuple[dict[str, Any], str]:
    trip = db.fetchone("SELECT * FROM trips WHERE id = ?", (trip_id,))
    if not trip:
        raise HTTPException(status_code=404, detail="Trip not found")
    role = get_trip_role(db, trip_id, user_id)
    if not role or role not in allowed:
        raise HTTPException(status_code=403, detail="Insufficient permission for this trip")
    return trip, role


def _record_revision(
    db: DbAdapter,
    trip_id: str,
    version: int,
    user: dict[str, Any],
    summary: str,
    payload: dict[str, Any],
) -> str:
    rev_id = "rev_" + uuid.uuid4().hex[:12]
    db.execute(
        """
        INSERT INTO trip_revisions (id, trip_id, version, actor_id, actor_name, summary, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        """,
        (
            rev_id,
            trip_id,
            version,
            user["id"],
            user.get("display_name") or user["username"],
            summary[:200],
            json.dumps(payload, ensure_ascii=False),
            utc_now_iso(),
        ),
    )
    return rev_id


@router.get("")
def list_trips(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    with db_session() as db:
        rows = db.fetchall(
            """
            SELECT t.id, t.owner_id, t.title, t.version, t.payload_json, t.updated_by, t.created_at, t.updated_at, m.role
            FROM trips t
            JOIN trip_members m ON t.id = m.trip_id
            WHERE m.user_id = ?
            ORDER BY t.updated_at DESC
            """,
            (user["id"],),
        )
    items = []
    for r in rows:
        payload = json.loads(r["payload_json"])
        payload["id"] = r["id"]
        payload["version"] = r["version"]
        items.append(
            {
                "id": r["id"],
                "title": r["title"],
                "version": r["version"],
                "role": r["role"],
                "owner_id": r["owner_id"],
                "updated_by": r["updated_by"],
                "created_at": r["created_at"],
                "updated_at": r["updated_at"],
                "payload": payload,
            }
        )
    return {"trips": items}


@router.post("", status_code=201)
def create_trip(req: TripSaveRequest, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    trip_id = (req.id or req.payload.get("id") or ("t_" + uuid.uuid4().hex[:10])).strip()
    payload = dict(req.payload)
    payload["id"] = trip_id
    payload["version"] = 1
    title = (req.title or payload.get("title") or "未命名旅程").strip() or "未命名旅程"
    payload["title"] = title
    now = utc_now_iso()

    with db_session() as db:
        exists = db.fetchone("SELECT id FROM trips WHERE id = ?", (trip_id,))
        if exists:
            trip_id = "t_" + uuid.uuid4().hex[:10]
            payload["id"] = trip_id

        db.execute(
            """
            INSERT INTO trips (id, owner_id, title, version, payload_json, updated_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                trip_id,
                user["id"],
                title,
                1,
                json.dumps(payload, ensure_ascii=False),
                user["id"],
                now,
                now,
            ),
        )
        db.execute(
            "INSERT INTO trip_members (trip_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)",
            (trip_id, user["id"], "owner", now),
        )
        rev_id = _record_revision(db, trip_id, 1, user, req.summary or "创建行程", payload)

    return {
        "id": trip_id,
        "title": title,
        "version": 1,
        "role": "owner",
        "revision_id": rev_id,
        "payload": payload,
    }


@router.get("/{trip_id}")
def get_trip(trip_id: str, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    with db_session() as db:
        row, role = _require_trip_role(db, trip_id, user["id"], ("owner", "editor", "viewer"))
    payload = json.loads(row["payload_json"])
    payload["id"] = row["id"]
    payload["version"] = row["version"]
    return {
        "id": row["id"],
        "title": row["title"],
        "version": row["version"],
        "role": role,
        "owner_id": row["owner_id"],
        "updated_at": row["updated_at"],
        "payload": payload,
    }


@router.put("/{trip_id}")
def update_trip(
    trip_id: str,
    req: TripSaveRequest,
    user: dict[str, Any] = Depends(get_current_user),
    if_match: str | None = Header(default=None),
):
    base_ver = req.base_version
    if base_ver is None and if_match:
        try:
            base_ver = int(if_match.strip().strip('"'))
        except ValueError:
            base_ver = None

    with db_session() as db:
        row, role = _require_trip_role(db, trip_id, user["id"], ("owner", "editor"))
        cur_ver = int(row["version"])
        server_payload = json.loads(row["payload_json"])
        incoming = dict(req.payload)
        incoming["id"] = trip_id

        merged_auto = False
        if base_ver is None or base_ver == cur_ver or req.force_overwrite:
            final_payload = incoming
        else:
            base_rev = db.fetchone(
                "SELECT payload_json FROM trip_revisions WHERE trip_id = ? AND version = ? ORDER BY created_at DESC LIMIT 1",
                (trip_id, base_ver),
            )
            base_payload = json.loads(base_rev["payload_json"]) if base_rev else None
            merged, conflicts = merge_trip_payload(base_payload, server_payload, incoming)
            if conflicts:
                return JSONResponse(
                    status_code=409,
                    content={
                        "detail": "Version conflict detected",
                        "current_version": cur_ver,
                        "base_version": base_ver,
                        "server_payload": server_payload,
                        "merged_preview": merged,
                        "conflicts": conflicts,
                    },
                )
            final_payload = merged
            merged_auto = True

        new_ver = cur_ver + 1
        title = (req.title or final_payload.get("title") or row["title"] or "未命名旅程").strip()
        final_payload["id"] = trip_id
        final_payload["title"] = title
        final_payload["version"] = new_ver
        now = utc_now_iso()

        db.execute(
            """
            UPDATE trips SET title = ?, version = ?, payload_json = ?, updated_by = ?, updated_at = ?
            WHERE id = ?
            """,
            (title, new_ver, json.dumps(final_payload, ensure_ascii=False), user["id"], now, trip_id),
        )
        rev_id = _record_revision(
            db,
            trip_id,
            new_ver,
            user,
            ("自动合并: " if merged_auto else "") + (req.summary or "更新行程"),
            final_payload,
        )

    return {
        "id": trip_id,
        "title": title,
        "version": new_ver,
        "role": role,
        "merged": merged_auto,
        "revision_id": rev_id,
        "payload": final_payload,
    }


@router.delete("/{trip_id}")
def delete_trip(trip_id: str, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    with db_session() as db:
        _require_trip_role(db, trip_id, user["id"], ("owner",))
        db.execute("DELETE FROM trips WHERE id = ?", (trip_id,))
    return {"ok": True, "id": trip_id}


@router.get("/{trip_id}/revisions")
def list_revisions(
    trip_id: str,
    include_payload: bool = False,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    with db_session() as db:
        _require_trip_role(db, trip_id, user["id"], ("owner", "editor", "viewer"))
        rows = db.fetchall(
            """
            SELECT id, trip_id, version, actor_id, actor_name, summary, created_at
            """
            + (", payload_json" if include_payload else "")
            + """
            FROM trip_revisions WHERE trip_id = ? ORDER BY version DESC LIMIT 50
            """,
            (trip_id,),
        )
    out = []
    for r in rows:
        item = {
            "id": r["id"],
            "trip_id": r["trip_id"],
            "version": r["version"],
            "actor_id": r["actor_id"],
            "actor_name": r["actor_name"],
            "summary": r["summary"],
            "created_at": r["created_at"],
        }
        if include_payload and "payload_json" in r:
            item["payload"] = json.loads(r["payload_json"])
        out.append(item)
    return {"revisions": out}


@router.post("/{trip_id}/revisions/{rev_id}/restore")
def restore_revision(
    trip_id: str,
    rev_id: str,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    with db_session() as db:
        row, role = _require_trip_role(db, trip_id, user["id"], ("owner", "editor"))
        rev = db.fetchone(
            "SELECT * FROM trip_revisions WHERE id = ? AND trip_id = ?",
            (rev_id, trip_id),
        )
        if not rev:
            raise HTTPException(status_code=404, detail="Revision not found")
        restored = json.loads(rev["payload_json"])
        new_ver = int(row["version"]) + 1
        title = str(restored.get("title") or row["title"])
        restored["id"] = trip_id
        restored["version"] = new_ver
        restored["title"] = title
        now = utc_now_iso()
        db.execute(
            """
            UPDATE trips SET title = ?, version = ?, payload_json = ?, updated_by = ?, updated_at = ?
            WHERE id = ?
            """,
            (title, new_ver, json.dumps(restored, ensure_ascii=False), user["id"], now, trip_id),
        )
        new_rev_id = _record_revision(
            db,
            trip_id,
            new_ver,
            user,
            f"回滚至 v{rev['version']}",
            restored,
        )
    return {
        "id": trip_id,
        "version": new_ver,
        "role": role,
        "revision_id": new_rev_id,
        "payload": restored,
    }
