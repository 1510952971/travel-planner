"""WebSocket real-time collaboration hub for trips."""
from __future__ import annotations

import asyncio
from dataclasses import dataclass
import json
from typing import Any

from fastapi import APIRouter, HTTPException, Query, WebSocket, WebSocketDisconnect

from backend.auth import get_user_by_token
from backend.db import db_session, utc_now_iso
from backend.trips_router import get_trip_role

router = APIRouter(tags=["ws"])


@dataclass(eq=False)
class RoomClient:
    ws: WebSocket
    user_id: str
    username: str
    display_name: str
    role: str


class TripWsHub:
    """In-memory room manager for per-trip real-time collaboration."""

    def __init__(self) -> None:
        self._rooms: dict[str, set[RoomClient]] = {}
        self._lock = asyncio.Lock()

    async def join(self, trip_id: str, client: RoomClient) -> list[dict[str, str]]:
        async with self._lock:
            room = self._rooms.setdefault(trip_id, set())
            room.add(client)
            return self._presence_snapshot_locked(trip_id)

    async def leave(self, trip_id: str, client: RoomClient) -> list[dict[str, str]]:
        async with self._lock:
            room = self._rooms.get(trip_id)
            if room and client in room:
                room.discard(client)
            if room is not None and not room:
                self._rooms.pop(trip_id, None)
                return []
            return self._presence_snapshot_locked(trip_id)

    def _presence_snapshot_locked(self, trip_id: str) -> list[dict[str, str]]:
        seen: dict[str, dict[str, str]] = {}
        for c in self._rooms.get(trip_id, ()):
            seen[c.user_id] = {
                "user_id": c.user_id,
                "username": c.username,
                "display_name": c.display_name,
                "role": c.role,
            }
        return list(seen.values())

    async def broadcast(
        self,
        trip_id: str,
        message: dict[str, Any],
        exclude: RoomClient | None = None,
    ) -> None:
        async with self._lock:
            targets = [c for c in self._rooms.get(trip_id, ()) if c is not exclude]
        payload = json.dumps(message, ensure_ascii=False)
        for c in targets:
            try:
                await c.ws.send_text(payload)
            except Exception:
                pass


hub = TripWsHub()


@router.websocket("/ws/trips/{trip_id}")
async def trip_websocket(
    websocket: WebSocket,
    trip_id: str,
    token: str = Query(default=""),
) -> None:
    if not token:
        await websocket.close(code=4401)
        return
    try:
        user = get_user_by_token(token)
    except HTTPException:
        await websocket.close(code=4401)
        return

    with db_session() as db:
        role = get_trip_role(db, trip_id, user["id"])
    if not role:
        await websocket.close(code=4403)
        return

    await websocket.accept()
    client = RoomClient(
        ws=websocket,
        user_id=user["id"],
        username=user["username"],
        display_name=user.get("display_name") or user["username"],
        role=role,
    )
    online = await hub.join(trip_id, client)
    await hub.broadcast(
        trip_id,
        {"type": "presence", "trip_id": trip_id, "online_users": online, "at": utc_now_iso()},
    )

    try:
        while True:
            raw = await websocket.receive_text()
            try:
                msg = json.loads(raw)
            except json.JSONDecodeError:
                continue
            if not isinstance(msg, dict):
                continue
            mtype = str(msg.get("type") or "")
            if mtype == "ping":
                await websocket.send_text(json.dumps({"type": "pong", "at": utc_now_iso()}))
                continue
            if mtype in ("trip_patched", "spot_voted", "spot_commented", "revision_created"):
                if client.role not in ("owner", "editor"):
                    await websocket.send_text(
                        json.dumps({"type": "error", "detail": "Viewer cannot broadcast edits"})
                    )
                    continue
                out = {
                    "type": mtype,
                    "trip_id": trip_id,
                    "actor": {
                        "user_id": client.user_id,
                        "username": client.username,
                        "display_name": client.display_name,
                    },
                    "data": msg.get("data") or {},
                    "at": utc_now_iso(),
                }
                await hub.broadcast(trip_id, out, exclude=client)
    except WebSocketDisconnect:
        pass
    finally:
        online_after = await hub.leave(trip_id, client)
        if online_after:
            await hub.broadcast(
                trip_id,
                {
                    "type": "presence",
                    "trip_id": trip_id,
                    "online_users": online_after,
                    "at": utc_now_iso(),
                },
            )
