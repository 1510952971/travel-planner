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


def test_pwa_manifest_icons_and_mobile_bundle():
    import json

    with TestClient(app) as client:
        mf_res = client.get("/manifest.webmanifest")
        assert mf_res.status_code == 200
        mf = mf_res.json()
        assert mf["display"] == "standalone"
        assert len(mf["icons"]) >= 3
        for icon in mf["icons"]:
            route = "/" + icon["src"].lstrip("./")
            r = client.get(route)
            assert r.status_code == 200 and len(r.content) > 100

    # prepare_mobile_web.py must exclude backend/data/secrets
    prep = subprocess.run(
        ["python", str(ROOT / "scripts" / "prepare_mobile_web.py")],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    assert "Prepared clean mobile/web bundle" in prep.stdout
    www = ROOT / "www"
    assert (www / "index.html").is_file()
    assert (www / "manifest.webmanifest").is_file()
    assert not (www / "backend").exists()
    assert not (www / "data").exists()
    assert not (www / ".jwt_secret").exists()

    for path in (
        "/css/styles.css",
        "/css/modules/ui-overlays.css",
        "/assets/vendor/leaflet/leaflet.css",
        "/assets/vendor/leaflet/leaflet.js",
        "/js/modules/local-store.js",
    ):
        with TestClient(app) as client:
            assert client.get(path).status_code == 200, f"Offline vendor/css route failed: {path}"

    # Verify local-store.js fallback + stats in Node
    ls_check = subprocess.run(
        [
            "node",
            "-e",
            """
            const store = {};
            globalThis.localStorage = {
              getItem: (k) => (k in store ? store[k] : null),
              setItem: (k, v) => { store[k] = String(v); },
            };
            globalThis.window = globalThis;
            require('./js/modules/local-store.js');
            const ls = globalThis.TravelLocalStore;
            ls.saveState('k1', { trips: [{ id: 't1', updatedAt: 100 }], activeId: 't1', rates: {}, gearList: [] });
            ls.getStorageStats('k1').then((st) => {
              console.log(JSON.stringify({ saved: !!store.k1, kb: st.estimatedKB }));
            });
            """,
        ],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    ls_data = json.loads(ls_check.stdout.strip())
    assert ls_data["saved"] is True

    # Verify multi-provider AI config isolation & Ollama key-free readiness
    ai_check = subprocess.run(
        [
            "node",
            "-e",
            """
            const store = { travel_xai_api_key: 'xai-secret-123' };
            globalThis.localStorage = {
              getItem: (k) => (k in store ? store[k] : null),
              setItem: (k, v) => { store[k] = String(v); },
              removeItem: (k) => { delete store[k]; },
            };
            globalThis.window = globalThis;
            require('./js/guide-import.js');
            const gi = globalThis.TravelGuideImport;
            const provCount = Object.keys(gi.AI_PROVIDERS).length;
            gi.setAiConfig({ provider: 'deepseek', apiKey: '' });
            const dsNoLeak = gi.getAiConfig().apiKey === '';
            gi.setAiConfig({ provider: 'ollama' });
            const ollamaReady = gi.hasAiConfigured();
            console.log(JSON.stringify({ provCount, dsNoLeak, ollamaReady }));
            """,
        ],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    ai_data = json.loads(ai_check.stdout.strip())
    assert ai_data["provCount"] >= 10
    assert ai_data["dsNoLeak"] is True
    assert ai_data["ollamaReady"] is True

    # Verify multi-account local isolation, PIN verification & per-account sync session scoping
    acc_check = subprocess.run(
        [
            "node",
            "-e",
            """
            const store = {};
            globalThis.localStorage = {
              getItem: (k) => (k in store ? store[k] : null),
              setItem: (k, v) => { store[k] = String(v); },
              removeItem: (k) => { delete store[k]; },
            };
            globalThis.navigator = { onLine: true };
            globalThis.window = {
              location: { protocol: 'https:', origin: 'https://tauri.localhost', host: 'tauri.localhost', hostname: 'tauri.localhost' },
              __TAURI_INTERNALS__: {},
              addEventListener: () => {},
            };
            require('./js/modules/local-store.js');
            require('./js/modules/sync-client.js');
            const ls = globalThis.window.TravelLocalStore;
            const sc = globalThis.window.TravelSyncClient;
            (async () => {
              const defKey = ls.getActiveStorageKey();
              await ls.flushState(defKey, { trips: [{ id: 'tA', title: 'A-trip' }], activeId: 'tA', rates: {}, gearList: [] });
              const accB = await ls.createLocalAccount({ displayName: 'Account B', avatarColor: 'violet', pin: '2468' });
              const pinBad = await ls.verifyPin(accB, '0000');
              const pinOk = await ls.verifyPin(accB, '2468');
              ls.setActiveAccountId(accB.id);
              sc.notifyAccountSwitched();
              const bKey = ls.getActiveStorageKey();
              await ls.flushState(bKey, { trips: [{ id: 'tB', title: 'B-trip' }], activeId: 'tB', rates: {}, gearList: [] });
              const bNotLogged = !sc.isLoggedIn();
              ls.setActiveAccountId('default');
              sc.notifyAccountSwitched();
              const aLoaded = ls.loadAccountSync(ls.getActiveStorageKey());
              const bLoaded = ls.loadAccountSync(bKey);
              console.log(JSON.stringify({
                defKey,
                bDiffKey: bKey !== defKey,
                pinBad,
                pinOk,
                bNotLogged,
                aTitle: aLoaded.trips[0].title,
                bTitle: bLoaded.trips[0].title,
              }));
            })();
            """,
        ],
        cwd=ROOT,
        capture_output=True,
        text=True,
        check=True,
    )
    acc_data = json.loads(acc_check.stdout.strip())
    assert acc_data["defKey"] == "travel_planner_v1"
    assert acc_data["bDiffKey"] is True
    assert acc_data["pinBad"] is False
    assert acc_data["pinOk"] is True
    assert acc_data["bNotLogged"] is True
    assert acc_data["aTitle"] == "A-trip"
    assert acc_data["bTitle"] == "B-trip"

    # Node unit test: sync-client offline-first & Capacitor backend toggle
    node_script = """
    const store = {};
    globalThis.localStorage = {
      getItem: (k) => (k in store ? store[k] : null),
      setItem: (k, v) => { store[k] = String(v); },
      removeItem: (k) => { delete store[k]; },
    };
    globalThis.navigator = { onLine: true };
    globalThis.window = {
      location: { protocol: 'https:', origin: 'https://localhost', host: 'localhost' },
      Capacitor: { isNativePlatform: () => true, platform: 'android' },
      addEventListener: () => {},
    };
    require('./js/modules/sync-client.js');
    const sc = globalThis.window.TravelSyncClient;
    const defOff = sc.hasBackendOrigin();
    sc.setBackendConfig({ mode: 'custom', url: '192.168.1.50:8765/' });
    const customOn = sc.hasBackendOrigin();
    const resolved = sc.resolveApiUrl('/api/trips');
    // Simulate logged-in session on server A, toggle offline, queue an edit, switch back -> still logged in and outbox retained; switch to server B -> session cleared
    store['travel_auth_token_v1'] = 'tok-server-a';
    store['travel_auth_user_v1'] = JSON.stringify({ username: 'u1' });
    store['travel_session_origin_v1'] = 'http://192.168.1.50:8765';
    sc.setBackendConfig({ mode: 'offline' });
    const forcedOff = sc.hasBackendOrigin();
    sc.queueTripSync({ id: 't1', title: 'offline-edit', version: 1, days: [] });
    const outboxEntry = JSON.parse(store['travel_sync_outbox_v1'] || '[]')[0] || {};
    const queuedOfflineCount = JSON.parse(store['travel_sync_outbox_v1'] || '[]').length;
    const queuedOfflineOriginOk = outboxEntry.origin === 'http://192.168.1.50:8765';
    sc.setBackendConfig({ mode: 'custom', url: 'http://192.168.1.50:8765' });
    const stillLoggedSame = sc.isLoggedIn();
    sc.setBackendConfig({ mode: 'custom', url: 'https://other.example.com' });
    const clearedOnSwitch = !sc.isLoggedIn();
    sc.setBackendConfig({ mode: 'offline' });
    sc.apiFetch('/api/trips').then((r) => {
      console.log(JSON.stringify({
        defOff,
        customOn,
        resolved,
        forcedOff,
        queuedOfflineCount,
        queuedOfflineOriginOk,
        stillLoggedSame,
        clearedOnSwitch,
        offlineFlag: !!r.offline,
      }));
    });
    """
    res = subprocess.run(
        ["node", "-"],
        input=node_script,
        cwd=ROOT,
        capture_output=True,
        text=True,
        encoding="utf-8",
        check=True,
    )
    data = json.loads(res.stdout.strip())
    assert data["defOff"] is False
    assert data["customOn"] is True
    assert data["resolved"] == "http://192.168.1.50:8765/api/trips"
    assert data["forcedOff"] is False
    assert data["queuedOfflineCount"] == 1
    assert data["queuedOfflineOriginOk"] is True
    assert data["stillLoggedSame"] is True
    assert data["clearedOnSwitch"] is True
    assert data["offlineFlag"] is True
