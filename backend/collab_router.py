"""Trip collaboration: member roles, invites, and permission management."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import secrets
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field

from backend.auth import get_current_user
from backend.db import db_session, utc_now_iso
from backend.trips_router import _require_trip_role

router = APIRouter(tags=["collab"])


class InviteCreateRequest(BaseModel):
    role: str = Field(default="editor", pattern="^(editor|viewer)$")
    expires_hours: int = Field(default=72, ge=1, le=720)
    max_uses: int = Field(default=20, ge=1, le=200)


class MemberRoleUpdateRequest(BaseModel):
    role: str = Field(pattern="^(editor|viewer)$")


@router.get("/api/trips/{trip_id}/members")
def list_members(trip_id: str, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    with db_session() as db:
        _require_trip_role(db, trip_id, user["id"], ("owner", "editor", "viewer"))
        rows = db.fetchall(
            """
            SELECT m.trip_id, m.user_id, m.role, m.joined_at, u.username, u.display_name
            FROM trip_members m
            JOIN users u ON m.user_id = u.id
            WHERE m.trip_id = ?
            ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'editor' THEN 1 ELSE 2 END, m.joined_at ASC
            """,
            (trip_id,),
        )
    return {"members": rows}


@router.patch("/api/trips/{trip_id}/members/{target_user_id}")
def update_member_role(
    trip_id: str,
    target_user_id: str,
    req: MemberRoleUpdateRequest,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    with db_session() as db:
        trip, _ = _require_trip_role(db, trip_id, user["id"], ("owner",))
        if target_user_id == trip["owner_id"]:
            raise HTTPException(status_code=400, detail="Cannot change owner role")
        existing = db.fetchone(
            "SELECT * FROM trip_members WHERE trip_id = ? AND user_id = ?",
            (trip_id, target_user_id),
        )
        if not existing:
            raise HTTPException(status_code=404, detail="Member not found")
        db.execute(
            "UPDATE trip_members SET role = ? WHERE trip_id = ? AND user_id = ?",
            (req.role, trip_id, target_user_id),
        )
    return {"ok": True, "trip_id": trip_id, "user_id": target_user_id, "role": req.role}


@router.delete("/api/trips/{trip_id}/members/{target_user_id}")
def remove_member(
    trip_id: str,
    target_user_id: str,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    with db_session() as db:
        trip, role = _require_trip_role(db, trip_id, user["id"], ("owner", "editor", "viewer"))
        if target_user_id == trip["owner_id"]:
            raise HTTPException(status_code=400, detail="Owner cannot be removed")
        if role != "owner" and target_user_id != user["id"]:
            raise HTTPException(status_code=403, detail="Only owner can remove other members")
        db.execute(
            "DELETE FROM trip_members WHERE trip_id = ? AND user_id = ?",
            (trip_id, target_user_id),
        )
    return {"ok": True, "trip_id": trip_id, "removed_user_id": target_user_id}


@router.post("/api/trips/{trip_id}/invites", status_code=201)
def create_invite(
    trip_id: str,
    req: InviteCreateRequest,
    user: dict[str, Any] = Depends(get_current_user),
) -> dict[str, Any]:
    with db_session() as db:
        _, caller_role = _require_trip_role(db, trip_id, user["id"], ("owner", "editor"))
        if caller_role != "owner" and req.role != "viewer":
            raise HTTPException(status_code=403, detail="Only owner can create editor invites")
        token = secrets.token_urlsafe(18)
        now = utc_now_iso()
        exp = (datetime.now(timezone.utc) + timedelta(hours=req.expires_hours)).strftime(
            "%Y-%m-%dT%H:%M:%SZ"
        )
        db.execute(
            """
            INSERT INTO trip_invites (token, trip_id, role, created_by, expires_at, max_uses, uses, created_at)
            VALUES (?, ?, ?, ?, ?, ?, 0, ?)
            """,
            (token, trip_id, req.role, user["id"], exp, req.max_uses, now),
        )
    return {
        "token": token,
        "trip_id": trip_id,
        "role": req.role,
        "expires_at": exp,
        "max_uses": req.max_uses,
    }


@router.post("/api/invites/{token}/accept")
def accept_invite(token: str, user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    with db_session() as db:
        inv = db.fetchone("SELECT * FROM trip_invites WHERE token = ?", (token,))
        if not inv:
            raise HTTPException(status_code=404, detail="Invite not found")
        if int(inv["uses"]) >= int(inv["max_uses"]):
            raise HTTPException(status_code=410, detail="Invite usage limit reached")
        if str(inv["expires_at"]) < utc_now_iso():
            raise HTTPException(status_code=410, detail="Invite expired")

        trip_id = inv["trip_id"]
        existing = db.fetchone(
            "SELECT role FROM trip_members WHERE trip_id = ? AND user_id = ?",
            (trip_id, user["id"]),
        )
        assigned_role = inv["role"]
        if existing:
            # Never downgrade an existing owner/editor when accepting a lower-role invite
            rank = {"viewer": 0, "editor": 1, "owner": 2}
            if rank.get(existing["role"], 0) >= rank.get(assigned_role, 0):
                assigned_role = existing["role"]
            else:
                db.execute(
                    "UPDATE trip_members SET role = ? WHERE trip_id = ? AND user_id = ?",
                    (assigned_role, trip_id, user["id"]),
                )
        else:
            db.execute(
                "INSERT INTO trip_members (trip_id, user_id, role, joined_at) VALUES (?, ?, ?, ?)",
                (trip_id, user["id"], assigned_role, utc_now_iso()),
            )
            db.execute("UPDATE trip_invites SET uses = uses + 1 WHERE token = ?", (token,))

    return {"ok": True, "trip_id": trip_id, "role": assigned_role}
