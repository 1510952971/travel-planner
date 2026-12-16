"""End-to-end smoke test covering FastAPI static serving, full trip/collab/intel workflow, and JS modules."""
from __future__ import annotations

import os
from pathlib import Path
import subprocess
import pytest
from fastapi.testclient import TestClient

os.environ["DATABASE_URL"] = "sqlite:///:memory:"

from backend.db import reset_memory_db
from backend.main import app

ROOT = Path(__file__).resolve().parent.parent


@pytest.fixture(autouse=True)
def _clean_db():
    reset_memory_db("sqlite:///:memory:")
    yield
    reset_memory_db("sqlite:///:memory:")


def test_full_stack_serving_and_workflow():
    with TestClient(app) as client:
        # 1) Static frontend & new module scripts served cleanly
        assert client.get("/api/health").status_code == 200
        idx = client.get("/")
        assert idx.status_code == 200 and "bento-overview-grid" in idx.text
        for path in (
            "/css/styles.css",
            "/js/geo-utils.js",
            "/js/map.js",
            "/js/astro.js",
            "/js/photo-extra.js",
            "/js/export.js",
            "/js/guide-import.js",
            "/js/modules/photo-spot.js",
            "/js/modules/sync-client.js",
            "/js/modules/intel-ui.js",
            "/js/app.js",
            "/sw.js",
        ):
            r = client.get(path)
            assert r.status_code == 200, f"Static route failed: {path} -> {r.status_code}"

        # 2) Register -> Create Trip with Photo Spot -> Invite Collaborator -> Promote Intel -> Revision Rollback
        t1 = client.post(
            "/api/auth/register",
            json={"username": "lead_photog", "password": "password123"},
        ).json()["access_token"]
        t2 = client.post(
            "/api/auth/register",
            json={"username": "travel_buddy", "password": "password123"},
        ).json()["access_token"]
        h1, h2 = {"Authorization": f"Bearer {t1}"}, {"Authorization": f"Bearer {t2}"}

        trip_payload = {
            "title": "川西摄影线",
            "destinations": ["成都", "康定"],
            "days": [
                {
                    "date": "2026-10-03",
                    "city": "康定",
                    "title": "D1 折多山日落",
                    "activities": [
                        {
                            "time": "17:45",
                            "place": "鱼子西观景台",
                            "lat": 30.056,
                            "lng": 101.662,
                            "coordSystem": "wgs84",
                            "coordStatus": "verified",
                            "isPhotoSpot": True,
                            "photoSpot": {
                                "bearingDeg": 255,
                                "focalMm": "70-200mm",
                                "tripod": True,
                                "status": "planned",
                                "votes": ["lead_photog"],
                                "comments": [],
                            },
                        }
                    ],
                }
            ],
        }
        cr = client.post("/api/trips", json={"payload": trip_payload}, headers=h1)
        assert cr.status_code == 201
        tid = cr.json()["id"]

        inv = client.post(f"/api/trips/{tid}/invites", json={"role": "editor"}, headers=h1).json()["token"]
        assert client.post(f"/api/invites/{inv}/accept", headers=h2).status_code == 200

        promo = client.post(
            f"/api/intel/promote-from-trip/{tid}",
            json={
                "items": [
                    {
                        "city": "康定",
                        "category": "spot",
                        "title": "鱼子西观景台",
                        "content": {"avoidTip": "注意高反与防风保暖"},
                        "verification_status": "verified",
                    }
                ]
            },
            headers=h2,
        )
        assert promo.status_code == 201
        intel_cards = client.get("/api/intel?city=康定", headers=h1).json()["cards"]
        assert len(intel_cards) == 1 and intel_cards[0]["verification_status"] == "verified"

        # Buddy updates trip -> version 2, then restore back to version 1 -> version 3
        upd = client.put(
            f"/api/trips/{tid}",
            json={"payload": dict(trip_payload, title="川西摄影线-已修订"), "base_version": 1},
            headers=h2,
        )
        assert upd.status_code == 200 and upd.json()["version"] == 2
        revs = client.get(f"/api/trips/{tid}/revisions", headers=h1).json()["revisions"]
        v1_id = [rv["id"] for rv in revs if rv["version"] == 1][0]
        rst = client.post(f"/api/trips/{tid}/revisions/{v1_id}/restore", headers=h1)
        assert rst.status_code == 200 and rst.json()["version"] == 3


def test_all_frontend_js_modules_node_check():
    js_files = list((ROOT / "js").rglob("*.js")) + [ROOT / "sw.js"]
    for p in js_files:
        res = subprocess.run(["node", "--check", str(p)], capture_output=True, text=True)
        assert res.returncode == 0, f"Syntax failure in {p}: {res.stderr}"
