"""Authentication, password hashing, and JWT dependencies."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
import hashlib
import hmac
import secrets
from typing import Any
import uuid

from fastapi import APIRouter, Depends, HTTPException, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
import jwt
from pydantic import BaseModel, Field

from backend.config import get_jwt_expire_hours, get_jwt_secret
from backend.db import db_session, utc_now_iso

router = APIRouter(prefix="/api/auth", tags=["auth"])
_bearer = HTTPBearer(auto_error=False)


class RegisterRequest(BaseModel):
    username: str = Field(min_length=2, max_length=48)
    password: str = Field(min_length=6, max_length=128)
    email: str | None = Field(default=None, max_length=120)
    display_name: str | None = Field(default=None, max_length=64)


class LoginRequest(BaseModel):
    username: str = Field(min_length=1, max_length=120)
    password: str = Field(min_length=1, max_length=128)


def hash_password(password: str) -> str:
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("ascii"), 600_000)
    return f"pbkdf2_sha256$600000${salt}${dk.hex()}"


def verify_password(password: str, stored: str) -> bool:
    try:
        alg, iters_s, salt, digest_hex = stored.split("$", 3)
        if alg != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac(
            "sha256", password.encode("utf-8"), salt.encode("ascii"), int(iters_s)
        )
        return hmac.compare_digest(dk.hex(), digest_hex)
    except Exception:
        return False


def create_access_token(user: dict[str, Any]) -> str:
    now = datetime.now(timezone.utc)
    payload = {
        "sub": user["id"],
        "username": user["username"],
        "display_name": user.get("display_name") or user["username"],
        "iat": int(now.timestamp()),
        "exp": int((now + timedelta(hours=get_jwt_expire_hours())).timestamp()),
    }
    return jwt.encode(payload, get_jwt_secret(), algorithm="HS256")


def decode_access_token(token: str) -> dict[str, Any]:
    try:
        return jwt.decode(token, get_jwt_secret(), algorithms=["HS256"])
    except jwt.PyJWTError as exc:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Invalid or expired token",
        ) from exc


def _public_user(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "username": row["username"],
        "email": row.get("email"),
        "display_name": row["display_name"],
        "created_at": row["created_at"],
    }


def get_user_by_token(token: str) -> dict[str, Any]:
    claims = decode_access_token(token)
    uid = claims.get("sub")
    if not uid:
        raise HTTPException(status_code=401, detail="Invalid token payload")
    with db_session() as db:
        row = db.fetchone("SELECT * FROM users WHERE id = ?", (uid,))
    if not row:
        raise HTTPException(status_code=401, detail="User no longer exists")
    return _public_user(row)


def get_current_user(
    creds: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> dict[str, Any]:
    if not creds or not creds.credentials:
        raise HTTPException(status_code=401, detail="Authentication required")
    return get_user_by_token(creds.credentials)


def get_optional_user(
    creds: HTTPAuthorizationCredentials | None = Depends(_bearer),
) -> dict[str, Any] | None:
    if not creds or not creds.credentials:
        return None
    try:
        return get_user_by_token(creds.credentials)
    except HTTPException:
        return None


@router.post("/register", status_code=201)
def register(req: RegisterRequest) -> dict[str, Any]:
    username = req.username.strip()
    email = req.email.strip().lower() if req.email and req.email.strip() else None
    display_name = (req.display_name or username).strip() or username
    if not username:
        raise HTTPException(status_code=400, detail="Username cannot be empty")

    with db_session() as db:
        exists = db.fetchone("SELECT id FROM users WHERE username = ?", (username,))
        if exists:
            raise HTTPException(status_code=409, detail="Username already exists")
        if email:
            exists_email = db.fetchone("SELECT id FROM users WHERE email = ?", (email,))
            if exists_email:
                raise HTTPException(status_code=409, detail="Email already registered")

        user = {
            "id": "u_" + uuid.uuid4().hex[:12],
            "username": username,
            "email": email,
            "password_hash": hash_password(req.password),
            "display_name": display_name,
            "created_at": utc_now_iso(),
        }
        db.execute(
            """
            INSERT INTO users (id, username, email, password_hash, display_name, created_at)
            VALUES (?, ?, ?, ?, ?, ?)
            """,
            (
                user["id"],
                user["username"],
                user["email"],
                user["password_hash"],
                user["display_name"],
                user["created_at"],
            ),
        )

    pub = _public_user(user)
    return {
        "access_token": create_access_token(pub),
        "token_type": "bearer",
        "user": pub,
    }


@router.post("/login")
def login(req: LoginRequest) -> dict[str, Any]:
    ident = req.username.strip()
    with db_session() as db:
        row = db.fetchone(
            "SELECT * FROM users WHERE username = ? OR email = ?",
            (ident, ident.lower()),
        )
    if not row or not verify_password(req.password, row["password_hash"]):
        raise HTTPException(status_code=401, detail="Invalid username or password")

    pub = _public_user(row)
    return {
        "access_token": create_access_token(pub),
        "token_type": "bearer",
        "user": pub,
    }


@router.get("/me")
def me(user: dict[str, Any] = Depends(get_current_user)) -> dict[str, Any]:
    return {"user": user}
