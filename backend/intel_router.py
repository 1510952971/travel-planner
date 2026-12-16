"""Reusable City Intel Library API (food, spots, stays, tickets, avoidance, rain backups)."""
from __future__ import annotations

import json
from typing import Any
import uuid

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.auth import get_current_user
from backend.db import db_session, utc_now_iso
from backend.trips_router import get_trip_role

router = APIRouter(prefix="/api/intel", tags=["intel"])

VALID_CATEGORIES = {"food", "spot", "stay", "ticket", "avoid", "rain_backup"}
VALID_STATUSES = {"verified", "unverified"}


class IntelCardCreate(BaseModel):
    city: str = Field(min_length=1, max_length=80)
    category: str = Field(default="spot")
    title: str = Field(min_length=1, max_length=120)
    content: dict[str, Any] = Field(default_factory=dict)
    verification_status: str = Field(default="unverified")
    source_trip_id: str | None = None


class IntelCardUpdate(BaseModel):
    city: str | None = Field(default=None, min_length=1, max_length=80)
    category: str | None = None
    title: str | None = Field(default=None, min_length=1, max_length=120)
    content: dict[str, Any] | None = None
    verification_status: str | None = None


class PromoteFromTripRequest(BaseModel):
    items: list[IntelCardCreate] = Field(min_length=1, max_length=100)


def _format_card(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "city": row["city"],
        "category": row["category"],
        "title": row["title"],
        "content": json.loads(row["content_json"]),
        "verification_status": row["verification_status"],
        "source_trip_id": row.get("source_trip_id"),
        "created_by": row["created_by"],
        "updated_by": row["updated_by"],
        "created_at": row["created_at"],
        "updated_at": row["updated_at"],
    }


@router.get("")
def list_intel(
    city: str = "",
    category: str = "",
    verification_status: str = "",
    q: str = "",
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    clauses = [
        "(c.created_by = ? OR (c.source_trip_id IS NOT NULL AND EXISTS (SELECT 1 FROM trip_members m WHERE m.trip_id = c.source_trip_id AND m.user_id = ?)))"
    ]
    params: list[Any] = [user["id"], user["id"]]
    if city.strip():
        clauses.append("LOWER(c.city) LIKE ?")
        params.append(f"%{city.strip().lower()}%")
    if category.strip():
        clauses.append("c.category = ?")
        params.append(category.strip().lower())
    if verification_status.strip():
        clauses.append("c.verification_status = ?")
        params.append(verification_status.strip().lower())
    if q.strip():
        clauses.append("(LOWER(c.title) LIKE ? OR LOWER(c.content_json) LIKE ?)")
        like_q = f"%{q.strip().lower()}%"
        params.extend([like_q, like_q])

    sql = (
        "SELECT c.* FROM city_intel_cards c WHERE "
        + " AND ".join(clauses)
        + " ORDER BY CASE c.verification_status WHEN 'verified' THEN 0 ELSE 1 END, c.updated_at DESC LIMIT 200"
    )
    with db_session() as db:
        rows = db.fetchall(sql, params)
    return {"cards": [_format_card(r) for r in rows]}


@router.post("", status_code=201)
def create_intel(
    req: IntelCardCreate, user: dict[str, Any] = Depends(get_current_user)
) -> dict[str, Any]:
    cat = req.category.strip().lower()
    if cat not in VALID_CATEGORIES:
        raise HTTPException(status_code=400, detail=f"Invalid category: {cat}")
    ver = req.verification_status.strip().lower()
    if ver not in VALID_STATUSES:
        raise HTTPException(status_code=400, detail=f"Invalid verification_status: {ver}")

    with db_session() as db:
        if req.source_trip_id:
            role = get_trip_role(db, req.source_trip_id, user["id"])
            if not role:
                raise HTTPException(status_code=403, detail="No access to source trip")
        card_id = "ic_" + uuid.uuid4().hex[:12]
        now = utc_now_iso()
        db.execute(
            """
            INSERT INTO city_intel_cards
              (id, city, category, title, content_json, verification_status, source_trip_id, created_by, updated_by, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                card_id,
                req.city.strip(),
                cat,
                req.title.strip(),
                json.dumps(req.content, ensure_ascii=False),
                ver,
                req.source_trip_id,
                user["id"],
                user["id"],
                now,
                now,
            ),
        )
        row = db.fetchone("SELECT * FROM city_intel_cards WHERE id = ?", (card_id,))
    assert row is not None
    return {"card": _format_card(row)}


@router.patch("/{card_id}")
def update_intel(
    card_id: str,
    req: IntelCardUpdate,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    with db_session() as db:
        row = db.fetchone("SELECT * FROM city_intel_cards WHERE id = ?", (card_id,))
        if not row:
            raise HTTPException(status_code=404, detail="Intel card not found")
        allowed = row["created_by"] == user["id"]
        if not allowed and row.get("source_trip_id"):
            role = get_trip_role(db, row["source_trip_id"], user["id"])
            allowed = role in ("owner", "editor")
        if not allowed:
            raise HTTPException(status_code=403, detail="Insufficient permission to edit intel card")

        city = req.city.strip() if req.city is not None else row["city"]
        cat = req.category.strip().lower() if req.category is not None else row["category"]
        if cat not in VALID_CATEGORIES:
            raise HTTPException(status_code=400, detail=f"Invalid category: {cat}")
        ver = (
            req.verification_status.strip().lower()
            if req.verification_status is not None
            else row["verification_status"]
        )
        if ver not in VALID_STATUSES:
            raise HTTPException(status_code=400, detail=f"Invalid verification_status: {ver}")
        title = req.title.strip() if req.title is not None else row["title"]
        content_json = (
            json.dumps(req.content, ensure_ascii=False)
            if req.content is not None
            else row["content_json"]
        )
        db.execute(
            """
            UPDATE city_intel_cards
            SET city = ?, category = ?, title = ?, content_json = ?, verification_status = ?, updated_by = ?, updated_at = ?
            WHERE id = ?
            """,
            (city, cat, title, content_json, ver, user["id"], utc_now_iso(), card_id),
        )
        updated = db.fetchone("SELECT * FROM city_intel_cards WHERE id = ?", (card_id,))
    assert updated is not None
    return {"card": _format_card(updated)}


@router.delete("/{card_id}")
def delete_intel(card_id: str, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    with db_session() as db:
        row = db.fetchone("SELECT * FROM city_intel_cards WHERE id = ?", (card_id,))
        if not row:
            raise HTTPException(status_code=404, detail="Intel card not found")
        allowed = row["created_by"] == user["id"]
        if not allowed and row.get("source_trip_id"):
            allowed = get_trip_role(db, row["source_trip_id"], user["id"]) == "owner"
        if not allowed:
            raise HTTPException(status_code=403, detail="Insufficient permission to delete intel card")
        db.execute("DELETE FROM city_intel_cards WHERE id = ?", (card_id,))
    return {"ok": True, "id": card_id}


@router.post("/promote-from-trip/{trip_id}", status_code=201)
def promote_from_trip(
    trip_id: str,
    req: PromoteFromTripRequest,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    with db_session() as db:
        role = get_trip_role(db, trip_id, user["id"])
        if role not in ("owner", "editor"):
            raise HTTPException(status_code=403, detail="Only owner or editor can promote trip intel")
        created: list[dict[str, Any]] = []
        now = utc_now_iso()
        for it in req.items:
            cat = it.category.strip().lower()
            ver = it.verification_status.strip().lower()
            if cat not in VALID_CATEGORIES or ver not in VALID_STATUSES:
                raise HTTPException(status_code=400, detail="Invalid category or verification_status")
            cid = "ic_" + uuid.uuid4().hex[:12]
            db.execute(
                """
                INSERT INTO city_intel_cards
                  (id, city, category, title, content_json, verification_status, source_trip_id, created_by, updated_by, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    cid,
                    it.city.strip(),
                    cat,
                    it.title.strip(),
                    json.dumps(it.content, ensure_ascii=False),
                    ver,
                    trip_id,
                    user["id"],
                    user["id"],
                    now,
                    now,
                ),
            )
            row = db.fetchone("SELECT * FROM city_intel_cards WHERE id = ?", (cid,))
            if row:
                created.append(_format_card(row))
    return {"cards": created}
