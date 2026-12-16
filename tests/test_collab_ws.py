"""Collaboration roles, invites, and WebSocket hub tests."""
from __future__ import annotations

import os
import pytest
from fastapi.testclient import TestClient

os.environ["DATABASE_URL"] = "sqlite:///:memory:"

from backend.db import reset_memory_db
from backend.main import app


@pytest.fixture(autouse=True)
def _clean_db():
    reset_memory_db("sqlite:///:memory:")
    yield
    reset_memory_db("sqlite:///:memory:")


def _reg(client: TestClient, username: str) -> tuple[str, dict]:
    r = client.post("/api/auth/register", json={"username": username, "password": "password123"})
    assert r.status_code == 201
    return r.json()["access_token"], r.json()["user"]


def test_invites_roles_and_ws_broadcast():
    with TestClient(app) as client:
        t_owner, u_owner = _reg(client, "owner")
        t_editor, u_editor = _reg(client, "editor")
        t_viewer, u_viewer = _reg(client, "viewer")
        h_owner = {"Authorization": f"Bearer {t_owner}"}
        h_editor = {"Authorization": f"Bearer {t_editor}"}
        h_viewer = {"Authorization": f"Bearer {t_viewer}"}

        tid = client.post(
            "/api/trips",
            json={"payload": {"title": "协同行程", "days": [{"title": "D1", "activities": []}]}},
            headers=h_owner,
        ).json()["id"]

        inv_ed = client.post(f"/api/trips/{tid}/invites", json={"role": "editor"}, headers=h_owner)
        inv_vw = client.post(f"/api/trips/{tid}/invites", json={"role": "viewer"}, headers=h_owner)
        assert inv_ed.status_code == 201 and inv_vw.status_code == 201

        assert client.post(f"/api/invites/{inv_ed.json()['token']}/accept", headers=h_editor).status_code == 200
        assert client.post(f"/api/invites/{inv_vw.json()['token']}/accept", headers=h_viewer).status_code == 200

        # Editor cannot delete trip or create editor invite
        assert client.delete(f"/api/trips/{tid}", headers=h_editor).status_code == 403
        assert client.post(f"/api/trips/{tid}/invites", json={"role": "editor"}, headers=h_editor).status_code == 403
        # Viewer cannot update trip
        assert client.put(f"/api/trips/{tid}", json={"payload": {"title": "hack", "days": []}}, headers=h_viewer).status_code == 403

        members = client.get(f"/api/trips/{tid}/members", headers=h_owner).json()["members"]
        assert len(members) == 3

        # WebSocket presence and broadcast
        with client.websocket_connect(f"/ws/trips/{tid}?token={t_owner}") as ws_o:
            p_o = ws_o.receive_json()
            assert p_o["type"] == "presence"
            with client.websocket_connect(f"/ws/trips/{tid}?token={t_editor}") as ws_e:
                p2 = ws_o.receive_json()
                _ = ws_e.receive_json()
                assert len(p2["online_users"]) == 2
                ws_e.send_json({"type": "trip_patched", "data": {"day": 0}})
                msg = ws_o.receive_json()
                assert msg["type"] == "trip_patched" and msg["actor"]["user_id"] == u_editor["id"]

        # Viewer can connect but cannot broadcast edits
        with client.websocket_connect(f"/ws/trips/{tid}?token={t_viewer}") as ws_v:
            _ = ws_v.receive_json()
            ws_v.send_json({"type": "trip_patched", "data": {"day": 0}})
            err = ws_v.receive_json()
            assert err["type"] == "error"

        # Owner can remove viewer
        assert client.delete(f"/api/trips/{tid}/members/{u_viewer['id']}", headers=h_owner).status_code == 200
        assert client.get(f"/api/trips/{tid}", headers=h_viewer).status_code == 403
