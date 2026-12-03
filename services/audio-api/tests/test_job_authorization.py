from __future__ import annotations

import uuid

import pytest

from tests.conftest import (
    ARTIST_A, ARTIST_B, AUTH_A, AUTH_B, MODEL_A, MODEL_B, REC_A, REC_B,
    USER_ENGINEER_B, USER_OUTSIDER, USER_OWNER_A, USER_VIEWER_A, token_for,
)


def payload(**overrides):
    body = {
        "artist_id": ARTIST_A,
        "authorization_id": AUTH_A,
        "model_id": MODEL_A,
        "input_recording_id": REC_A,
        "operation": "studio_restoration",
    }
    body.update(overrides)
    return body


def post(client, user, body, aal="aal2"):
    return client.post("/v1/restoration/jobs", json=body, headers=token_for(user, aal))


def test_approved_request_passes_gate(client, fake_db):
    response = post(client, USER_OWNER_A, payload())
    # 501 = every security check passed; the processing engine itself does not exist yet.
    assert response.status_code == 501
    assert "not implemented" in response.json()["detail"]
    assert fake_db.rpc_calls[0][0] == "authorization_is_active"


def test_requires_mfa(client):
    assert post(client, USER_OWNER_A, payload(), aal="aal1").status_code == 403


@pytest.mark.parametrize("state", ["revoked", "expired", "draft"])
def test_inactive_authorization_blocks_processing(client, fake_db, state):
    row = fake_db.tables["artist_authorizations"][0]
    row["active"] = False
    row["status"] = state
    response = post(client, USER_OWNER_A, payload())
    assert response.status_code == 403
    assert "authorization" in response.json()["detail"].lower()


def test_operation_must_be_permitted(client):
    # Authorization A permits studio_restoration only.
    response = post(client, USER_OWNER_A, payload(operation="live_performance"))
    assert response.status_code == 403
    assert "operation" in response.json()["detail"]


def test_unknown_operation_rejected(client):
    assert post(client, USER_OWNER_A, payload(operation="voice_cloning")).status_code == 422


def test_viewer_role_cannot_process(client):
    assert post(client, USER_VIEWER_A, payload()).status_code == 403


def test_user_without_membership_denied(client):
    assert post(client, USER_OUTSIDER, payload()).status_code == 403


def test_org_membership_required(client, fake_db):
    fake_db.tables["organization_memberships"] = [
        m for m in fake_db.tables["organization_memberships"] if m["user_id"] != USER_OWNER_A
    ]
    assert post(client, USER_OWNER_A, payload()).status_code == 403


# --- Cross-artist isolation ---

def test_cannot_process_another_artists_assets(client):
    assert post(client, USER_ENGINEER_B, payload()).status_code == 403


@pytest.mark.parametrize(
    "overrides",
    [
        {"authorization_id": AUTH_B},
        {"model_id": MODEL_B},
        {"input_recording_id": REC_B},
    ],
)
def test_mixing_artist_a_with_artist_b_resources_denied(client, overrides):
    assert post(client, USER_OWNER_A, payload(**overrides)).status_code == 403


def test_artist_b_engineer_cannot_use_artist_a_id_with_own_resources(client):
    body = payload(authorization_id=AUTH_B, model_id=MODEL_B, input_recording_id=REC_B, artist_id=ARTIST_A)
    assert post(client, USER_ENGINEER_B, body).status_code == 403


def test_model_must_be_approved(client, fake_db):
    fake_db.tables["voice_models"][0]["status"] = "inactive"
    assert post(client, USER_OWNER_A, payload()).status_code == 403


def test_unknown_ids_denied(client):
    assert post(client, USER_OWNER_A, payload(model_id=str(uuid.uuid4()))).status_code == 403
    assert post(client, USER_OWNER_A, payload(artist_id=str(uuid.uuid4()))).status_code == 403


def test_authorization_service_failure_fails_closed(client, monkeypatch):
    from fastapi import HTTPException
    from app import supabase_client

    async def boom(*_args, **_kwargs):
        raise HTTPException(503, "Authorization service unavailable")

    monkeypatch.setattr(supabase_client, "postgrest_rpc", boom)
    assert post(client, USER_OWNER_A, payload()).status_code == 503


def test_non_true_rpc_result_is_denied(client, monkeypatch):
    from app import supabase_client

    async def odd(*_args, **_kwargs):
        return "true"

    monkeypatch.setattr(supabase_client, "postgrest_rpc", odd)
    assert post(client, USER_OWNER_A, payload()).status_code == 403
