"""Run with pytest and Playwright Chromium, or set TRAVEL_BROWSER_CHANNEL=msedge."""
import functools
import http.server
import os
from pathlib import Path
import threading

import pytest

pw = pytest.importorskip("playwright.sync_api")
ROOT = Path(__file__).resolve().parents[1]


@pytest.fixture
def page():
    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=str(ROOT))
    with http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler) as server, pw.sync_playwright() as driver:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        origin = f"http://127.0.0.1:{server.server_port}/"
        browser = driver.chromium.launch(channel=os.getenv("TRAVEL_BROWSER_CHANNEL"))
        try:
            tab = browser.new_page(viewport={"width": 390, "height": 844}, service_workers="block")
            tab.route("**/*", lambda r: r.continue_() if r.request.url.startswith(origin) else r.abort())
            errors = []
            tab.on("pageerror", lambda exc: errors.append(str(exc)))
            tab.set_default_timeout(6000)
            tab.goto(origin)
            yield tab
            assert not errors
        finally:
            browser.close()
            server.shutdown()


def test_trip_workspace(page):
    page.fill("#inspire-prompt", "东京→京都 5 天环线自驾")
    assert page.input_value("#plan-stops") == "东京 → 京都"
    assert page.input_value("#plan-days") == "5"
    page.fill("#inspire-prompt", "三亚 3 天 亲子 预算 1500")
    assert page.input_value("#plan-stops") == "三亚"
    assert page.input_value("#plan-budget") == "1500"
    page.fill("#inspire-prompt", "上海 3 天 美食")
    assert page.input_value("#plan-stops") == "上海"
    page.click("#btn-inspire")
    page.click("#gacha-keep")
    page.wait_for_selector(".stop-info")
    assert "多城" not in page.input_value("#trip-title")
    assert not page.is_visible("#map-pane")
    for width, height in [(360, 740), (390, 844), (767, 900), (768, 1024), (820, 1024),
                          (960, 640), (1024, 768), (1099, 768), (1100, 768), (1380, 880), (1440, 900)]:
        page.set_viewport_size({"width": width, "height": height})
        page.wait_for_timeout(350)  # sidebar transition
        assert page.is_visible("#map-pane") == (width >= 768)
        assert page.is_visible("#sidebar") == (width >= 1100)
        assert page.evaluate("document.documentElement.scrollWidth <= innerWidth")
        station = page.locator(".stop-info").nth(1).bounding_box()
        assert station["y"] + station["height"] < height - 75
        page.locator(".stop-info").first.click()
        place = page.locator(".act-field-place input").first.bounding_box()
        time = page.locator(".act-field-time input").first.bounding_box()
        assert place["width"] > 100
        assert time["x"] >= place["x"] + place["width"] - 1 or time["y"] >= place["y"] + place["height"] - 1
        page.locator(".act-field-actions button[title=收起编辑]").first.click()
    page.locator(".tool-group summary").first.click()
    page.click('[data-tab="pack"]')
    assert page.is_visible("#panel-pack")
    page.click('[data-tab="days"]')
    page.set_viewport_size({"width": 390, "height": 844})
    page.click(".drawer-trigger")
    assert page.is_visible("#sidebar")
    page.click("#btn-sidebar-collapse")
    page.click('[data-mob-tab="map"]')
    assert not page.is_visible(".timeline-pane")
    assert page.locator("#trip-map").bounding_box()["height"] >= 844 * 0.7
    page.click('[data-mob-tab="budget"]')
    page.click("#btn-add-budget")
    amount = page.locator('#budget-tbody input[type="number"]').last
    amount.press_sequentially("123.45")
    assert amount.input_value() == "123.45"
    page.locator(".bill-summary button").last.click()
    assert "123.45" in page.locator(".bill-summary").last.inner_text()
    page.click('[data-open="split"]')
    assert page.is_visible("#panel-split")
    page.click('[data-mob-tab="days"]')
    page.click("#btn-more-menu")
    page.click("#edit-route")
    assert page.is_visible("#config-bar-body")
    page.click("#btn-config-collapse")
    page.reload()
    page.click('[data-mob-tab="budget"]')
    assert "123.45" in page.locator(".bill-summary").last.inner_text()
