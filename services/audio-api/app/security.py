from __future__ import annotations

import logging
import os
import time
from collections import defaultdict, deque
from functools import lru_cache
from threading import Lock
from typing import Annotated

import jwt
from fastapi import Depends, HTTPException, Request, status
from jwt import PyJWKClient
from pydantic import BaseModel, UUID4

from .settings import get_settings

logger = logging.getLogger("evolve.audio_api")


class AuthenticatedUser(BaseModel):
    id: UUID4
    aal: str | None = None


class SlidingWindowLimiter:
    """In-memory per-process limiter. Use a shared store if the API scales out."""

    def __init__(self) -> None:
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._lock = Lock()

    def allow(self, key: str, limit: int, window: float = 60.0) -> bool:
        now = time.monotonic()
        with self._lock:
            hits = self._hits[key]
            while hits and now - hits[0] > window:
                hits.popleft()
            if len(hits) >= limit:
                return False
            hits.append(now)
            return True

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


limiter = SlidingWindowLimiter()


@lru_cache
def jwks_client() -> PyJWKClient:
    url = get_settings().supabase_url
    if not url:
        raise RuntimeError("SUPABASE_URL is not configured")
    return PyJWKClient(f"{url}/auth/v1/.well-known/jwks.json")


def get_bearer_token(request: Request) -> str:
    header = request.headers.get("authorization", "")
    scheme, _, value = header.partition(" ")
    if scheme.lower() != "bearer" or not value.strip():
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Bearer token required")
    return value.strip()


def verify_token(token: str) -> dict:
    """Validate a Supabase access token and return its claims."""
    settings = get_settings()
    signing_key = jwks_client().get_signing_key_from_jwt(token)
    claims = jwt.decode(
        token,
        signing_key.key,
        algorithms=["RS256", "ES256"],
        audience="authenticated",
        issuer=f"{settings.supabase_url}/auth/v1",
        options={"require": ["exp", "sub", "aud", "iss"]},
    )
    if claims.get("role") != "authenticated":
        raise jwt.InvalidTokenError("not an authenticated user token")
    return claims


def current_user(token: Annotated[str, Depends(get_bearer_token)]) -> AuthenticatedUser:
    try:
        claims = verify_token(token)
        return AuthenticatedUser(id=claims["sub"], aal=claims.get("aal"))
    except Exception as exc:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Invalid access token") from exc


def require_mfa(user: AuthenticatedUser) -> None:
    if get_settings().require_mfa and user.aal != "aal2":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Multi-factor authentication required")


def enforce_user_rate_limit(user: AuthenticatedUser) -> None:
    if not limiter.allow(f"user:{user.id}", get_settings().rate_limit_user_per_minute):
        raise HTTPException(status.HTTP_429_TOO_MANY_REQUESTS, "Rate limit exceeded", headers={"Retry-After": "60"})


def require_poc_enabled() -> None:
    settings = get_settings()
    if settings.is_production or not settings.enable_poc_test_mode:
        raise HTTPException(status.HTTP_404_NOT_FOUND, "POC test mode is disabled")


def poc_user(
    _enabled: Annotated[None, Depends(require_poc_enabled)],
    user: Annotated[AuthenticatedUser, Depends(current_user)],
) -> AuthenticatedUser:
    """Authenticated, MFA-verified, allow-listed test user in a non-production environment."""
    settings = get_settings()
    require_mfa(user)
    if str(user.id) in os.getenv("PILOT_TEST_USER_IDS","").split(","):
        raise HTTPException(403,"Pilot identities must use assigned jobs")
    allowlist = settings.poc_test_user_ids
    # An empty allow-list is only tolerated on a developer machine.
    if str(user.id) not in allowlist and not (settings.app_env == "development" and not allowlist):
        logger.warning("poc access denied user=%s", user.id)
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Not an authorized POC test user")
    enforce_user_rate_limit(user)
    return user
