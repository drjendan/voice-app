from __future__ import annotations

import logging
from typing import Literal

from fastapi import HTTPException, status
from pydantic import BaseModel, UUID4, Field, ConfigDict

from . import supabase_client as db
from .security import AuthenticatedUser, enforce_user_rate_limit, require_mfa

logger = logging.getLogger("evolve.audio_api")

Operation = Literal["studio_restoration", "live_performance"]

# Artist-scoped roles permitted to request vocal processing. `viewer` is read-only.
PROCESSING_ROLES = {"artist_owner", "artist_manager", "audio_engineer", "model_engineer"}


class RestorationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    scope: str | None = Field(None, pattern="^[a-f0-9]{64}$")
    strength: int = Field(55, ge=0, le=100, strict=True)
    artist_id: UUID4
    authorization_id: UUID4
    model_id: UUID4
    input_recording_id: UUID4
    operation: Operation = "studio_restoration"


def _deny(user: AuthenticatedUser, req: RestorationRequest, reason: str, detail: str) -> HTTPException:
    logger.warning("processing denied user=%s artist=%s reason=%s", user.id, req.artist_id, reason)
    return HTTPException(status.HTTP_403_FORBIDDEN, detail)


async def authorize_processing(user: AuthenticatedUser, token: str, req: RestorationRequest) -> None:
    """Server-side gate. Every check fails closed; RLS also applies because the user's JWT is used."""
    require_mfa(user)
    enforce_user_rate_limit(user)
    artist_id = str(req.artist_id)

    artists = await db.postgrest_get(
        "artists", token, {"select": "id,organization_id", "id": f"eq.{artist_id}", "limit": "1"}
    )
    if not artists:
        raise _deny(user, req, "artist_not_visible", "Artist access denied")

    memberships = await db.postgrest_get(
        "artist_memberships",
        token,
        {"select": "role", "artist_id": f"eq.{artist_id}", "user_id": f"eq.{user.id}", "limit": "1"},
    )
    if not memberships or memberships[0].get("role") not in PROCESSING_ROLES:
        raise _deny(user, req, "role_not_permitted", "Role does not permit vocal processing")

    org_rows = await db.postgrest_get(
        "organization_memberships",
        token,
        {
            "select": "role",
            "organization_id": f"eq.{artists[0]['organization_id']}",
            "user_id": f"eq.{user.id}",
            "limit": "1",
        },
    )
    if not org_rows:
        raise _deny(user, req, "not_org_member", "Organization access denied")

    # Reuses the database definition of "active": approved, effective, not expired.
    active = await db.postgrest_rpc(
        "authorization_is_active",
        token,
        {"target_authorization": str(req.authorization_id), "target_artist": artist_id},
    )
    if active is not True:
        raise _deny(user, req, "authorization_inactive", "Active artist authorization required")

    auth_rows = await db.postgrest_get(
        "artist_authorizations",
        token,
        {
            "select": "permitted_uses",
            "id": f"eq.{req.authorization_id}",
            "artist_id": f"eq.{artist_id}",
            "limit": "1",
        },
    )
    if not auth_rows or req.operation not in (auth_rows[0].get("permitted_uses") or []):
        raise _deny(user, req, "use_not_permitted", "Authorization does not permit this operation")

    models = await db.postgrest_get(
        "voice_models",
        token,
        {
            "select": "id,status",
            "id": f"eq.{req.model_id}",
            "artist_id": f"eq.{artist_id}",
            "authorization_id": f"eq.{req.authorization_id}",
            "limit": "1",
        },
    )
    if not models or models[0].get("status") not in {"approved", "active"}:
        raise _deny(user, req, "model_not_approved", "Approved model required")

    recordings = await db.postgrest_get(
        "recordings",
        token,
        {"select": "id", "id": f"eq.{req.input_recording_id}", "artist_id": f"eq.{artist_id}", "limit": "1"},
    )
    if not recordings:
        raise _deny(user, req, "recording_not_visible", "Input recording access denied")
