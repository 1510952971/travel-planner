"""SSRF-safe URL fetching and strict roadbook JSON sanitization."""
from __future__ import annotations

import html
import ipaddress
import json
import re
import socket
from typing import Any
from urllib.parse import urlparse

from fastapi import APIRouter, HTTPException
import httpx
from pydantic import BaseModel, Field

router = APIRouter(prefix="/api/guide", tags=["guide"])


class FetchUrlRequest(BaseModel):
    url: str = Field(min_length=4, max_length=2048)


def _is_forbidden_ip(ip_str: str) -> bool:
    try:
        ip = ipaddress.ip_address(ip_str.split("%")[0])
    except ValueError:
        return True
    return bool(
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
        or not ip.is_global
    )


def validate_public_url(raw_url: str, resolve_dns: bool = True) -> str:
    url = (raw_url or "").strip()
    if not re.match(r"^https?://", url, re.I):
        raise HTTPException(status_code=400, detail="Only http:// and https:// URLs are allowed")
    parsed = urlparse(url)
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise HTTPException(status_code=400, detail="URL missing hostname")
    if host in ("localhost", "localhost.localdomain") or host.endswith((".local", ".internal", ".localhost")):
        raise HTTPException(status_code=400, detail="Forbidden local/internal host")

    # Direct IP literal check
    try:
        ipaddress.ip_address(host)
        if _is_forbidden_ip(host):
            raise HTTPException(status_code=400, detail="Forbidden private or loopback IP")
    except ValueError:
        if resolve_dns:
            try:
                infos = socket.getaddrinfo(host, None)
            except socket.gaierror as exc:
                raise HTTPException(status_code=400, detail=f"DNS resolution failed: {host}") from exc
            for info in infos:
                addr = info[4][0]
                if _is_forbidden_ip(addr):
                    raise HTTPException(status_code=400, detail="URL resolves to private/internal IP")

    return url


def extract_readable_text(raw_html: str) -> tuple[str, str]:
    title_m = re.search(r"<title[^>]*>(.*?)</title>", raw_html, re.I | re.S)
    title = html.unescape(re.sub(r"\s+", " ", title_m.group(1))).strip() if title_m else ""
    cleaned = re.sub(r"<(script|style|noscript|svg)[^>]*>[\s\S]*?</\1>", " ", raw_html, flags=re.I)
    cleaned = re.sub(r"</?(p|div|li|tr|h[1-6]|br|section|article)[^>]*>", "\n", cleaned, flags=re.I)
    cleaned = re.sub(r"<[^>]+>", " ", cleaned)
    cleaned = html.unescape(cleaned)
    lines = [re.sub(r"[ \t]+", " ", ln).strip() for ln in cleaned.splitlines()]
    text = "\n".join(ln for ln in lines if ln)
    return title, text[:32000]


def sanitize_roadbook_json(raw: Any) -> dict[str, Any]:
    if isinstance(raw, str):
        s = raw.strip()
        fence = re.search(r"```(?:json)?\s*([\s\S]*?)```", s, re.I)
        if fence:
            s = fence.group(1).strip()
        start = s.find("{")
        end = s.rfind("}")
        if start >= 0 and end > start:
            s = s[start : end + 1]
        raw = json.loads(s)

    if not isinstance(raw, dict) or not isinstance(raw.get("days"), list):
        raise ValueError("Roadbook payload must be a JSON object containing a 'days' list")

    days_out: list[dict[str, Any]] = []
    for idx, day in enumerate(raw["days"]):
        if not isinstance(day, dict):
            continue
        acts_out: list[dict[str, Any]] = []
        for act in day.get("activities") or []:
            if not isinstance(act, dict):
                continue
            place = str(act.get("place") or "").strip()
            note = str(act.get("note") or "").strip()
            if not place and not note:
                continue
            item: dict[str, Any] = {
                "time": str(act.get("time") or "").strip(),
                "place": place,
                "note": note,
            }
            lat = act.get("lat")
            lng = act.get("lng")
            if isinstance(lat, (int, float)) and isinstance(lng, (int, float)):
                if -90 <= float(lat) <= 90 and -180 <= float(lng) <= 180:
                    item["lat"] = float(lat)
                    item["lng"] = float(lng)
                    item["coordSystem"] = str(act.get("coordSystem") or "wgs84")
                    item["coordStatus"] = str(act.get("coordStatus") or "verified")
            intel = act.get("intelMeta")
            if isinstance(intel, dict):
                item["intelMeta"] = {
                    "category": str(intel.get("category") or "spot"),
                    "ticketInfo": str(intel.get("ticketInfo") or ""),
                    "costEst": str(intel.get("costEst") or ""),
                    "avoidTip": str(intel.get("avoidTip") or ""),
                    "rainBackup": str(intel.get("rainBackup") or ""),
                    "verified": bool(intel.get("verified", False)),
                }
            if act.get("isPhotoSpot"):
                item["isPhotoSpot"] = True
            acts_out.append(item)

        days_out.append(
            {
                "day": idx + 1,
                "date": str(day.get("date") or ""),
                "title": str(day.get("title") or f"D{idx + 1}"),
                "city": str(day.get("city") or ""),
                "note": str(day.get("note") or ""),
                "activities": acts_out,
            }
        )

    dests = [str(d).strip() for d in (raw.get("destinations") or []) if str(d).strip()]
    return {
        "title": str(raw.get("title") or "AI 行程路书"),
        "destinations": dests,
        "summary": str(raw.get("summary") or ""),
        "days": days_out,
    }


MAX_FETCH_BYTES = 2 * 1024 * 1024


@router.post("/fetch-url")
async def fetch_url(req: FetchUrlRequest) -> dict[str, Any]:
    safe_url = validate_public_url(req.url, resolve_dns=True)
    headers = {
        "User-Agent": "Mozilla/5.0 (compatible; FluidTravelBot/2.0)",
        "Accept": "text/html,text/plain,application/xhtml+xml;q=0.9,*/*;q=0.8",
    }
    try:
        async with httpx.AsyncClient(timeout=12.0, follow_redirects=False) as client:
            async with client.stream("GET", safe_url, headers=headers) as resp:
                if resp.is_redirect and resp.headers.get("location"):
                    next_url = validate_public_url(resp.headers["location"], resolve_dns=True)
                    async with client.stream("GET", next_url, headers=headers) as resp2:
                        return await _read_capped_response(resp2, next_url)
                return await _read_capped_response(resp, safe_url)
    except HTTPException:
        raise
    except httpx.HTTPError as exc:
        raise HTTPException(status_code=502, detail=f"Failed to fetch URL: {exc}") from exc


async def _read_capped_response(resp: httpx.Response, final_url: str) -> dict[str, Any]:
    if resp.status_code >= 400:
        raise HTTPException(status_code=502, detail=f"Upstream returned HTTP {resp.status_code}")
    buf = bytearray()
    async for chunk in resp.aiter_bytes():
        buf.extend(chunk)
        if len(buf) >= MAX_FETCH_BYTES:
            break
    raw_body = bytes(buf[:MAX_FETCH_BYTES]).decode(resp.encoding or "utf-8", errors="replace")
    ctype = (resp.headers.get("content-type") or "").lower()
    if "html" in ctype or "<html" in raw_body[:500].lower():
        title, text = extract_readable_text(raw_body)
    else:
        title, text = "", raw_body[:32000]
    return {"url": final_url, "title": title, "text": text}
