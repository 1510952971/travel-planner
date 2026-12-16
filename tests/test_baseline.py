"""Phase 1 baseline tests: static assets, JS syntax, coordinate math, GPX/KML/JSON roundtrip."""
from __future__ import annotations

import json
import re
import subprocess
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def _run_node(script: str) -> str:
    proc = subprocess.run(
        ["node", "-"],
        input=script,
        text=True,
        capture_output=True,
        cwd=ROOT,
        encoding="utf-8",
        check=True,
    )
    return proc.stdout.strip()


def test_index_and_sw_assets_exist_and_valid_js():
    index_html = (ROOT / "index.html").read_text(encoding="utf-8")
    sw_js = (ROOT / "sw.js").read_text(encoding="utf-8")

    # No offline-map.js left behind
    assert "offline-map.js" not in index_html
    assert "offline-map.js" not in sw_js
    assert not (ROOT / "js" / "offline-map.js").exists()

    # Check Leaflet restored
    assert "leaflet@1.9.4" in index_html

    # Every local script referenced in index.html must exist and pass node --check
    local_scripts = re.findall(r'<script\s+src="(js/[^"]+)"', index_html)
    assert local_scripts, "Expected local scripts in index.html"
    assert local_scripts.index("js/geo-utils.js") < local_scripts.index("js/map.js")

    for rel in local_scripts + ["sw.js"]:
        path = ROOT / rel
        assert path.is_file(), f"Missing asset: {rel}"
        res = subprocess.run(["node", "--check", str(path)], capture_output=True, text=True)
        assert res.returncode == 0, f"Syntax error in {rel}: {res.stderr}"

    # Every sw.js ASSETS entry exists on disk
    assets_match = re.search(r"const\s+ASSETS\s*=\s*\[(.*?)\];", sw_js, re.S)
    assert assets_match
    for entry in re.findall(r'"([^"]+)"', assets_match.group(1)):
        rel = entry.lstrip("./")
        if not rel:
            continue
        assert (ROOT / rel).exists(), f"Missing sw.js asset: {entry}"


def test_geo_utils_transforms_and_nav_links():
    out = _run_node(
        """
        require('./js/geo-utils.js');
        const g = globalThis.TravelGeo;
        const seoul = g.wgs84ToGcj02(37.5665, 126.978);
        const tokyo = g.wgs84ToGcj02(35.6812, 139.7671);
        const taipei = g.wgs84ToGcj02(25.033, 121.5654);
        const wenchang = g.wgs84ToGcj02(19.54, 110.8);
        const bj = g.wgs84ToGcj02(39.9042, 116.4074);
        const bjBack = g.gcj02ToWgs84(bj[0], bj[1]);
        const links = g.buildNavLinks('西湖', 30.259, 120.148, 'wgs84');
        console.log(JSON.stringify({
          seoulShift: Math.hypot(seoul[0] - 37.5665, seoul[1] - 126.978),
          tokyoShift: Math.hypot(tokyo[0] - 35.6812, tokyo[1] - 139.7671),
          taipeiShift: Math.hypot(taipei[0] - 25.033, taipei[1] - 121.5654),
          wenchangInChina: g.isInChinaMainland(19.54, 110.8),
          wenchangShift: Math.hypot(wenchang[0] - 19.54, wenchang[1] - 110.8),
          bjErr: Math.hypot(bjBack[0] - 39.9042, bjBack[1] - 116.4074),
          links
        }));
        """
    )
    data = json.loads(out)
    assert data["seoulShift"] == 0
    assert data["tokyoShift"] == 0
    assert data["taipeiShift"] == 0
    assert data["wenchangInChina"] is True
    assert data["wenchangShift"] > 0.0005
    assert data["bjErr"] < 1e-6
    assert data["links"]["hasCoords"] is True
    assert "uri.amap.com/marker" in data["links"]["amap"]
    assert "api.map.baidu.com/marker" in data["links"]["baidu"]
    assert "google.com/maps/search" in data["links"]["google"]


def test_export_and_guide_import_roundtrip():
    out = _run_node(
        """
        require('./js/geo-utils.js');
        require('./js/export.js');
        require('./js/guide-import.js');
        const ex = globalThis.TravelExport;
        const gi = globalThis.TravelGuideImport;
        const trip = {
          title: '测试旅程',
          days: [{
            date: '2026-10-01',
            title: 'D1',
            activities: [
              { time: '09:00', place: '西湖', note: '断桥', lat: 30.259, lng: 120.148, coordSystem: 'wgs84', _mapPinned: true },
              { time: '14:00', place: '雷峰塔', note: '', lat: 30.231, lng: 120.149, coordSystem: 'wgs84' },
              { time: '17:00', place: '未定位小店', note: '', coordStatus: 'unresolved' }
            ]
          }],
          budget: [{ category: '门票', amount: 0 }],
          pack: [{ name: '相机', done: true }]
        };
        const gpx = ex.tripToGpx(trip);
        const kml = ex.tripToKml(trip);
        const bundle = ex.bundleToBackupJson([trip], { USD: 7.2 }, [{ name: 'A7M4', weight: 658 }]);
        const pg = gi.parseGpxText(gpx);
        const pk = gi.parseKmlText(kml);
        const pj = gi.toTripDraft(gi.parseGuideText(bundle));
        console.log(JSON.stringify({
          gpxXmlns: gpx.includes('xmlns="http://www.topografix.com/GPX/1/1"'),
          gpxActs: pg.days[0].activities.length,
          kmlActs: pk.days[0].activities.length,
          lat0: pj.days[0].activities[0].lat,
          unresolved2: pj.days[0].activities[2].coordStatus,
          budgetLen: pj.budget.length,
          packLen: pj.pack.length,
          gearLen: JSON.parse(bundle).gearList.length
        }));
        """
    )
    data = json.loads(out)
    assert data["gpxXmlns"] is True
    assert data["gpxActs"] >= 2
    assert data["kmlActs"] >= 2
    assert abs(data["lat0"] - 30.259) < 1e-6
    assert data["unresolved2"] == "unresolved"
    assert data["budgetLen"] == 1
    assert data["packLen"] == 1
    assert data["gearLen"] == 1
