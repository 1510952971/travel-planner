"""Backend auth, trips CRUD, optimistic merge, and revision rollback tests."""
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


def _reg(client: TestClient, username: str, email: str | None = None) -> tuple[str, dict]:
    resp = client.post(
        "/api/auth/register",
        json={"username": username, "password": "password123", "email": email},
    )
    assert resp.status_code == 201, resp.text
    data = resp.json()
    return data["access_token"], data["user"]


def test_auth_register_login_me_and_duplicate():
    with TestClient(app) as client:
        tok, user = _reg(client, "alice", "alice@example.com")
        assert user["username"] == "alice"
        assert client.get("/api/auth/me", headers={"Authorization": f"Bearer {tok}"}).status_code == 200
        assert client.get("/api/auth/me").status_code == 401

        dup = client.post("/api/auth/register", json={"username": "alice", "password": "password123"})
        assert dup.status_code == 409

        login_ok = client.post("/api/auth/login", json={"username": "alice@example.com", "password": "password123"})
        assert login_ok.status_code == 200
        assert client.post("/api/auth/login", json={"username": "alice", "password": "wrong"}).status_code == 401


def test_trip_three_way_merge_conflict_and_revision_restore():
    with TestClient(app) as client:
        tok, _ = _reg(client, "planner")
        hdr = {"Authorization": f"Bearer {tok}"}
        base = {
            "title": "杭州两日",
            "days": [
                {"title": "D1", "activities": [{"place": "西湖"}]},
                {"title": "D2", "activities": [{"place": "灵隐寺"}]},
            ],
        }
        created = client.post("/api/trips", json={"payload": base}, headers=hdr)
        assert created.status_code == 201
        tid = created.json()["id"]

        # Update D1 -> version 2
        p_d1 = {
            "title": "杭州两日",
            "days": [
                {"title": "D1-更新", "activities": [{"place": "断桥"}]},
                {"title": "D2", "activities": [{"place": "灵隐寺"}]},
            ],
        }
        r1 = client.put(f"/api/trips/{tid}", json={"payload": p_d1, "base_version": 1}, headers=hdr)
        assert r1.status_code == 200 and r1.json()["version"] == 2

        # Disjoint update on D2 against base_version 1 -> auto-merge -> version 3
        p_d2 = {
            "title": "杭州两日",
            "days": [
                {"title": "D1", "activities": [{"place": "西湖"}]},
                {"title": "D2-更新", "activities": [{"place": "九溪"}]},
            ],
        }
        r2 = client.put(f"/api/trips/{tid}", json={"payload": p_d2, "base_version": 1}, headers=hdr)
        assert r2.status_code == 200
        j2 = r2.json()
        assert j2["merged"] is True and j2["version"] == 3
        assert j2["payload"]["days"][0]["title"] == "D1-更新"
        assert j2["payload"]["days"][1]["title"] == "D2-更新"

        # Overlapping D1 conflict against base_version 1 -> 409
        p_conf = {
            "title": "杭州两日",
            "days": [
                {"title": "D1-冲突", "activities": [{"place": "雷峰塔"}]},
                {"title": "D2", "activities": [{"place": "灵隐寺"}]},
            ],
        }
        r3 = client.put(f"/api/trips/{tid}", json={"payload": p_conf, "base_version": 1}, headers=hdr)
        assert r3.status_code == 409
        assert r3.json()["conflicts"][0]["day_index"] == 0

        # Revisions & restore back to v1
        revs = client.get(f"/api/trips/{tid}/revisions", headers=hdr).json()["revisions"]
        assert len(revs) == 3
        v1_id = [rv["id"] for rv in revs if rv["version"] == 1][0]
        restored = client.post(f"/api/trips/{tid}/revisions/{v1_id}/restore", headers=hdr)
        assert restored.status_code == 200
        assert restored.json()["version"] == 4
        assert restored.json()["payload"]["days"][0]["title"] == "D1"
