from __future__ import annotations

import httpx
from fastapi import HTTPException

from .settings import get_settings


def _headers(token: str) -> dict[str, str]:
    return {
        "apikey": get_settings().supabase_anon_key,
        "Authorization": f"Bearer {token}",
        "Accept": "application/json",
    }


def _configured() -> str:
    settings = get_settings()
    if not settings.supabase_url or not settings.supabase_anon_key:
        raise HTTPException(503, "API security configuration is incomplete")
    return settings.supabase_url


def _check(response: httpx.Response) -> None:
    if response.status_code >= 500:
        raise HTTPException(503, "Authorization service unavailable")
    if response.status_code >= 400:
        raise HTTPException(403, "Authorization check failed")


async def postgrest_get(path: str, token: str, params: dict[str, str]) -> list[dict]:
    """Query PostgREST with the caller's own JWT so row-level security stays active."""
    base = _configured()
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            response = await client.get(f"{base}/rest/v1/{path}", headers=_headers(token), params=params)
    except httpx.HTTPError as exc:
        raise HTTPException(503, "Authorization service unavailable") from exc
    _check(response)
    return response.json()


async def postgrest_rpc(function: str, token: str, payload: dict) -> object:
    base = _configured()
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            response = await client.post(f"{base}/rest/v1/rpc/{function}", headers=_headers(token), json=payload)
    except httpx.HTTPError as exc:
        raise HTTPException(503, "Authorization service unavailable") from exc
    _check(response)
    return response.json()
