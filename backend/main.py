"""FastAPI application entrypoint for Fluid Travel."""
from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from backend.ai_gateway import router as ai_router
from backend.auth import router as auth_router
from backend.collab_router import router as collab_router
from backend.config import BASE_DIR, get_cors_origins
from backend.db import init_db
from backend.guide_proxy import router as guide_router
from backend.intel_router import router as intel_router
from backend.trips_router import router as trips_router
from backend.ws_hub import router as ws_router


@asynccontextmanager
async def lifespan(_app: FastAPI):
    init_db()
    yield


app = FastAPI(
    title="旅途 · Fluid Travel API",
    version="2.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=get_cors_origins(),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth_router)
app.include_router(trips_router)
app.include_router(collab_router)
app.include_router(ws_router)
app.include_router(intel_router)
app.include_router(ai_router)
app.include_router(guide_router)


@app.get("/api/health")
def health() -> dict[str, Any]:
    return {"status": "ok", "service": "fluid-travel"}


@app.get("/")
def root_index():
    index_path = BASE_DIR / "index.html"
    if index_path.is_file():
        return FileResponse(str(index_path))
    return JSONResponse({"ok": True, "message": "Fluid Travel API"})


@app.get("/sw.js")
def service_worker():
    sw_path = BASE_DIR / "sw.js"
    if sw_path.is_file():
        return FileResponse(str(sw_path), media_type="application/javascript")
    return JSONResponse({"detail": "Not found"}, status_code=404)


@app.get("/manifest.webmanifest")
def web_manifest():
    mf_path = BASE_DIR / "manifest.webmanifest"
    if mf_path.is_file():
        return FileResponse(str(mf_path), media_type="application/manifest+json")
    return JSONResponse({"detail": "Not found"}, status_code=404)


@app.get("/README.md")
def readme_file():
    p = BASE_DIR / "README.md"
    if p.is_file():
        return FileResponse(str(p), media_type="text/markdown")
    return JSONResponse({"detail": "Not found"}, status_code=404)


for sub in ("css", "js", "assets"):
    sub_dir = Path(BASE_DIR) / sub
    if sub_dir.is_dir():
        app.mount(f"/{sub}", StaticFiles(directory=str(sub_dir)), name=f"static-{sub}")
