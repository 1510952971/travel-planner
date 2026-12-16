"""AI gateway, guide SSRF proxy, and reusable City Intel Library tests."""
from __future__ import annotations

import os
from unittest.mock import AsyncMock, patch
import pytest
from fastapi.testclient import TestClient

os.environ["DATABASE_URL"] = "sqlite:///:memory:"

from backend.ai_gateway import build_upstream_request, list_supported_providers, parse_upstream_response
from backend.db import reset_memory_db
from backend.main import app


@pytest.fixture(autouse=True)
def _clean_db():
    reset_memory_db("sqlite:///:memory:")
    yield
    reset_memory_db("sqlite:///:memory:")


def _reg(client: TestClient, username: str) -> str:
    r = client.post("/api/auth/register", json={"username": username, "password": "password123"})
    assert r.status_code == 201
    return r.json()["access_token"]


def test_ai_providers_and_mocked_gateway_parse():
    providers = {p["id"] for p in list_supported_providers()}
    assert {"openai", "anthropic", "gemini", "deepseek", "xai", "custom"}.issubset(providers)

    # Anthropic and Gemini response parsers
    assert parse_upstream_response("anthropic", {"content": [{"text": "hello"}]}) == "hello"
    assert parse_upstream_response("gemini", {"candidates": [{"content": {"parts": [{"text": "world"}]}}]}) == "world"

    with TestClient(app) as client:
        with patch("backend.ai_gateway.call_unified_llm", new=AsyncMock(return_value='{"title":"杭州游","destinations":["杭州"],"days":[{"title":"D1","city":"杭州","activities":[{"time":"09:00","place":"西湖","intelMeta":{"category":"spot","avoidTip":"早去避堵"}}]}]}')):
            resp = client.post(
                "/api/ai/parse-guide",
                json={"provider": "deepseek", "api_key": "sk-test", "text": "Day1 杭州西湖"},
            )
            assert resp.status_code == 200, resp.text
            rb = resp.json()["roadbook"]
            assert rb["title"] == "杭州游"
            assert rb["days"][0]["activities"][0]["intelMeta"]["avoidTip"] == "早去避堵"


def test_guide_proxy_ssrf_blocks_private_targets():
    with TestClient(app) as client:
        for url in (
            "http://127.0.0.1:8765/",
            "http://localhost/secret",
            "http://10.0.0.1/",
            "http://192.168.1.10/",
            "http://169.254.169.254/latest/meta-data/",
            "file:///etc/passwd",
        ):
            r = client.post("/api/guide/fetch-url", json={"url": url})
            assert r.status_code == 400, (url, r.status_code)

        # AI gateway custom base_url also blocks SSRF
        r_ai = client.post(
            "/api/ai/chat-proxy",
            json={
                "provider": "custom",
                "base_url": "http://127.0.0.1:9000/v1",
                "api_key": "sk-test",
                "messages": [{"role": "user", "content": "hi"}],
            },
        )
        assert r_ai.status_code == 400


def test_city_intel_crud_filter_and_promote():
    with TestClient(app) as client:
        tok = _reg(client, "chef")
        hdr = {"Authorization": f"Bearer {tok}"}

        tid = client.post(
            "/api/trips",
            json={"payload": {"title": "成都美食线", "days": []}},
            headers=hdr,
        ).json()["id"]

        c1 = client.post(
            "/api/intel",
            json={
                "city": "成都",
                "category": "food",
                "title": "冒椒火辣串串",
                "content": {"costEst": "80元", "avoidTip": "下午5点前拿号"},
                "verification_status": "verified",
            },
            headers=hdr,
        )
        assert c1.status_code == 201
        cid = c1.json()["card"]["id"]

        promo = client.post(
            f"/api/intel/promote-from-trip/{tid}",
            json={
                "items": [
                    {
                        "city": "成都",
                        "category": "rain_backup",
                        "title": "成都博物馆",
                        "content": {"ticketInfo": "免费需预约"},
                        "verification_status": "unverified",
                    }
                ]
            },
            headers=hdr,
        )
        assert promo.status_code == 201

        only_verified = client.get("/api/intel?city=成都&verification_status=verified", headers=hdr).json()["cards"]
        assert len(only_verified) == 1 and only_verified[0]["id"] == cid

        upd = client.patch(f"/api/intel/{cid}", json={"verification_status": "unverified"}, headers=hdr)
        assert upd.status_code == 200 and upd.json()["card"]["verification_status"] == "unverified"

        assert client.delete(f"/api/intel/{cid}", headers=hdr).status_code == 200
