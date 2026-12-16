"""Unified multi-provider AI gateway (OpenAI/ChatGPT, Claude, Gemini, DeepSeek, xAI, Custom)."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Depends, HTTPException
import httpx
from pydantic import BaseModel, Field

from backend.auth import get_optional_user
from backend.config import get_ai_defaults
from backend.guide_proxy import sanitize_roadbook_json, validate_public_url

router = APIRouter(prefix="/api/ai", tags=["ai"])

PROVIDER_CATALOG: dict[str, dict[str, Any]] = {
    "openai": {
        "name": "OpenAI / ChatGPT",
        "base_url": "https://api.openai.com/v1",
        "default_model": "gpt-4o-mini",
        "models": ["gpt-4o-mini", "gpt-4o", "gpt-4.1", "o3-mini"],
        "protocol": "openai",
    },
    "anthropic": {
        "name": "Anthropic Claude",
        "base_url": "https://api.anthropic.com/v1",
        "default_model": "claude-sonnet-4-20250514",
        "models": ["claude-sonnet-4-20250514", "claude-3-5-haiku-20241022"],
        "protocol": "anthropic",
    },
    "gemini": {
        "name": "Google Gemini",
        "base_url": "https://generativelanguage.googleapis.com/v1beta",
        "default_model": "gemini-2.5-flash",
        "models": ["gemini-2.5-flash", "gemini-2.5-pro"],
        "protocol": "gemini",
    },
    "deepseek": {
        "name": "DeepSeek",
        "base_url": "https://api.deepseek.com/v1",
        "default_model": "deepseek-chat",
        "models": ["deepseek-chat", "deepseek-reasoner"],
        "protocol": "openai",
    },
    "xai": {
        "name": "xAI Grok",
        "base_url": "https://api.x.ai/v1",
        "default_model": "grok-4.5",
        "models": ["grok-4.5", "grok-3"],
        "protocol": "openai",
    },
    "custom": {
        "name": "Custom OpenAI-Compatible",
        "base_url": "",
        "default_model": "gpt-4o-mini",
        "models": [],
        "protocol": "openai",
    },
}

ROADBOOK_SYSTEM_PROMPT = (
    "你是旅行路书结构化专家。只输出纯 JSON（不要 markdown 代码围栏），结构如下：\n"
    '{"title":"行程标题","destinations":["城市"],"summary":"摘要",'
    '"days":[{"title":"D1 标题","date":"YYYY-MM-DD或空","city":"城市","note":"备注",'
    '"activities":[{"time":"HH:MM","place":"真实地点名","note":"玩法/拍摄/贴士",'
    '"isPhotoSpot":false,'
    '"intelMeta":{"category":"spot|food|stay|ticket|avoid","ticketInfo":"门票预约","costEst":"费用","avoidTip":"避坑","rainBackup":"雨天备选"}}]}]}\n'
    "规则：地点名保持具体真实可检索；不要编造不存在的地名。"
)


def list_supported_providers() -> list[dict[str, Any]]:
    return [{"id": k, **v} for k, v in PROVIDER_CATALOG.items()]


class ChatProxyRequest(BaseModel):
    provider: str = ""
    base_url: str = ""
    model: str = ""
    api_key: str = ""
    messages: list[dict[str, Any]] = Field(min_length=1)
    temperature: float = 0.2


class ParseGuideRequest(BaseModel):
    text: str = Field(min_length=1, max_length=32000)
    provider: str = ""
    base_url: str = ""
    model: str = ""
    api_key: str = ""


class GenerateRoadbookRequest(BaseModel):
    destination: str = Field(min_length=1, max_length=200)
    days: int = Field(default=3, ge=1, le=30)
    style: str = "balanced"
    preferences: str = ""
    provider: str = ""
    base_url: str = ""
    model: str = ""
    api_key: str = ""
    verify_pois: bool = True


def _resolve_provider_config(
    provider: str,
    base_url: str,
    model: str,
    api_key: str,
    has_user: bool = False,
) -> dict[str, str]:
    defaults = get_ai_defaults()
    pid = (provider or defaults["provider"] or "openai").strip().lower()
    spec = PROVIDER_CATALOG.get(pid, PROVIDER_CATALOG["custom"])
    caller_key = (api_key or "").strip()
    caller_base = (base_url or "").strip().rstrip("/")
    default_pid = (defaults["provider"] or "").strip().lower()

    if caller_key:
        eff_key = caller_key
        eff_base = (caller_base or spec["base_url"]).rstrip("/")
    else:
        if not defaults["api_key"]:
            raise HTTPException(status_code=400, detail="Missing API key for AI request")
        if not has_user:
            raise HTTPException(status_code=401, detail="Authentication required to use server AI key")
        # Never leak server AI_DEFAULT_KEY to an arbitrary caller-supplied base_url
        if caller_base and caller_base != (defaults["base_url"] or spec["base_url"]).rstrip("/"):
            raise HTTPException(status_code=403, detail="Cannot override base_url when using server AI key")
        eff_key = defaults["api_key"].strip()
        eff_base = (
            (defaults["base_url"] if (not default_pid or pid == default_pid) else "")
            or spec["base_url"]
        ).rstrip("/")

    if not eff_base:
        raise HTTPException(status_code=400, detail="Custom provider requires base_url")
    # SSRF guard: strict DNS check on caller-supplied custom base_url; built-in official URLs bypass local TUN fake-IP DNS false positives
    known_official_bases = {v["base_url"].rstrip("/") for v in PROVIDER_CATALOG.values() if v["base_url"]}
    validate_public_url(eff_base, resolve_dns=(eff_base not in known_official_bases))

    eff_model = (
        (model or "").strip()
        or (defaults["model"].strip() if (not default_pid or pid == default_pid) else "")
        or spec["default_model"]
    )
    return {
        "provider": pid,
        "protocol": spec["protocol"],
        "base_url": eff_base,
        "model": eff_model,
        "api_key": eff_key,
    }


def _extract_text_parts(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(
            str(p.get("text") or "") for p in content if isinstance(p, dict) and p.get("type") == "text"
        ).strip()
    return str(content or "")


def _parse_data_url(url: str) -> tuple[str, str] | None:
    if not url.startswith("data:") or ";base64," not in url:
        return None
    head, b64 = url.split(";base64,", 1)
    mime = head[5:].strip() or "image/png"
    return mime, b64.strip()


def _to_anthropic_content(content: Any) -> Any:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        blocks: list[dict[str, Any]] = []
        for p in content:
            if not isinstance(p, dict):
                continue
            if p.get("type") == "text":
                blocks.append({"type": "text", "text": str(p.get("text") or "")})
            elif p.get("type") == "image_url":
                url = str(((p.get("image_url") or {}).get("url")) or "")
                parsed = _parse_data_url(url)
                if parsed:
                    blocks.append({"type": "image", "source": {"type": "base64", "media_type": parsed[0], "data": parsed[1]}})
        return blocks or ""
    return str(content or "")


def _to_gemini_parts(content: Any) -> list[dict[str, Any]]:
    if isinstance(content, str):
        return [{"text": content}]
    if isinstance(content, list):
        parts: list[dict[str, Any]] = []
        for p in content:
            if not isinstance(p, dict):
                continue
            if p.get("type") == "text":
                parts.append({"text": str(p.get("text") or "")})
            elif p.get("type") == "image_url":
                url = str(((p.get("image_url") or {}).get("url")) or "")
                parsed = _parse_data_url(url)
                if parsed:
                    parts.append({"inlineData": {"mimeType": parsed[0], "data": parsed[1]}})
        return parts or [{"text": ""}]
    return [{"text": str(content or "")}]


def build_upstream_request(cfg: dict[str, str], messages: list[dict[str, Any]], temperature: float = 0.2) -> tuple[str, dict[str, str], dict[str, Any]]:
    proto = cfg["protocol"]
    if proto == "anthropic":
        sys_parts = [_extract_text_parts(m.get("content")) for m in messages if m.get("role") == "system"]
        anth_msgs = []
        for m in messages:
            if m.get("role") == "system":
                continue
            anth_msgs.append({"role": "assistant" if m.get("role") == "assistant" else "user", "content": _to_anthropic_content(m.get("content"))})
        body: dict[str, Any] = {
            "model": cfg["model"],
            "max_tokens": 4096,
            "temperature": temperature,
            "messages": anth_msgs,
        }
        if sys_parts:
            body["system"] = "\n".join(sys_parts)
        return (
            f"{cfg['base_url']}/messages",
            {"x-api-key": cfg["api_key"], "anthropic-version": "2023-06-01", "content-type": "application/json"},
            body,
        )

    if proto == "gemini":
        sys_parts = [_extract_text_parts(m.get("content")) for m in messages if m.get("role") == "system"]
        contents = []
        for m in messages:
            if m.get("role") == "system":
                continue
            role = "model" if m.get("role") == "assistant" else "user"
            contents.append({"role": role, "parts": _to_gemini_parts(m.get("content"))})
        body = {
            "contents": contents,
            "generationConfig": {"temperature": temperature},
        }
        if sys_parts:
            body["systemInstruction"] = {"parts": [{"text": "\n".join(sys_parts)}]}
        return (
            f"{cfg['base_url']}/models/{cfg['model']}:generateContent?key={cfg['api_key']}",
            {"content-type": "application/json"},
            body,
        )

    return (
        f"{cfg['base_url']}/chat/completions",
        {"Authorization": f"Bearer {cfg['api_key']}", "Content-Type": "application/json"},
        {"model": cfg["model"], "temperature": temperature, "messages": messages},
    )


def parse_upstream_response(protocol: str, data: dict[str, Any]) -> str:
    if protocol == "anthropic":
        blocks = data.get("content") or []
        return "".join(b.get("text", "") for b in blocks if isinstance(b, dict)).strip()
    if protocol == "gemini":
        cands = data.get("candidates") or []
        if cands:
            parts = ((cands[0].get("content") or {}).get("parts")) or []
            return "".join(p.get("text", "") for p in parts if isinstance(p, dict)).strip()
        return ""
    choices = data.get("choices") or []
    if choices:
        return str(((choices[0].get("message") or {}).get("content")) or "").strip()
    return ""


async def call_unified_llm(cfg: dict[str, str], messages: list[dict[str, Any]], temperature: float = 0.2) -> str:
    url, headers, payload = build_upstream_request(cfg, messages, temperature=temperature)
    async with httpx.AsyncClient(timeout=45.0) as client:
        resp = await client.post(url, headers=headers, json=payload)
    if resp.status_code >= 400:
        raise HTTPException(status_code=502, detail=f"AI upstream error ({resp.status_code}): {resp.text[:160]}")
    content = parse_upstream_response(cfg["protocol"], resp.json())
    if not content:
        raise HTTPException(status_code=502, detail="AI upstream returned empty content")
    return content


async def verify_roadbook_pois(roadbook: dict[str, Any]) -> dict[str, Any]:
    """Best-effort coordinate enrichment via free Photon/OSM geocoding."""
    async with httpx.AsyncClient(timeout=4.0) as client:
        for day in roadbook.get("days") or []:
            city = (day.get("city") or "").strip()
            for act in day.get("activities") or []:
                if act.get("lat") is not None and act.get("lng") is not None:
                    continue
                place = (act.get("place") or "").strip()
                if not place:
                    continue
                q = f"{place} {city}".strip()
                try:
                    r = await client.get("https://photon.komoot.io/api/", params={"q": q, "limit": 1})
                    if r.status_code == 200:
                        feats = (r.json() or {}).get("features") or []
                        if feats:
                            coords = ((feats[0].get("geometry") or {}).get("coordinates")) or []
                            if len(coords) >= 2:
                                act["lng"] = float(coords[0])
                                act["lat"] = float(coords[1])
                                act["coordSystem"] = "wgs84"
                                act["coordStatus"] = "verified"
                                continue
                except Exception:
                    pass
                act["coordStatus"] = "unresolved"
    return roadbook


@router.get("/providers")
def get_providers() -> dict[str, Any]:
    return {"providers": list_supported_providers()}


@router.post("/chat-proxy")
async def chat_proxy(req: ChatProxyRequest, user: dict[str, Any] | None = Depends(get_optional_user)) -> dict[str, Any]:
    cfg = _resolve_provider_config(req.provider, req.base_url, req.model, req.api_key, has_user=bool(user))
    content = await call_unified_llm(cfg, req.messages, temperature=req.temperature)
    return {"provider": cfg["provider"], "model": cfg["model"], "content": content}


@router.post("/parse-guide")
async def parse_guide(req: ParseGuideRequest, user: dict[str, Any] | None = Depends(get_optional_user)) -> dict[str, Any]:
    cfg = _resolve_provider_config(req.provider, req.base_url, req.model, req.api_key, has_user=bool(user))
    content = await call_unified_llm(
        cfg,
        [
            {"role": "system", "content": ROADBOOK_SYSTEM_PROMPT},
            {"role": "user", "content": req.text[:28000]},
        ],
    )
    try:
        roadbook = sanitize_roadbook_json(content)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Failed to parse AI roadbook JSON: {exc}") from exc
    return {"provider": cfg["provider"], "model": cfg["model"], "roadbook": roadbook}


@router.post("/generate-roadbook")
async def generate_roadbook(req: GenerateRoadbookRequest, user: dict[str, Any] | None = Depends(get_optional_user)) -> dict[str, Any]:
    cfg = _resolve_provider_config(req.provider, req.base_url, req.model, req.api_key, has_user=bool(user))
    user_prompt = (
        f"请规划一份 {req.days} 天「{req.destination}」旅行路书，风格偏好：{req.style}。"
        + (f"补充要求：{req.preferences}" if req.preferences else "")
        + "\n请尽量包含具体景点/美食/门票预约、费用估算、避坑提示与雨天备选。"
    )
    content = await call_unified_llm(
        cfg,
        [
            {"role": "system", "content": ROADBOOK_SYSTEM_PROMPT},
            {"role": "user", "content": user_prompt},
        ],
    )
    try:
        roadbook = sanitize_roadbook_json(content)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"Failed to parse generated roadbook: {exc}") from exc
    if req.verify_pois:
        roadbook = await verify_roadbook_pois(roadbook)
    return {"provider": cfg["provider"], "model": cfg["model"], "roadbook": roadbook}
