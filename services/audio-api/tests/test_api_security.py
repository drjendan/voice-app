from __future__ import annotations

import time

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi.testclient import TestClient

from app import security
from tests.conftest import USER_ENGINEER_B, USER_OUTSIDER, USER_OWNER_A, token_for

POC_ROUTES = [
    ("get", "/v1/poc/test-tone"),
    ("post", "/v1/poc/analyze"),
    ("post", "/v1/poc/restore"),
    ("post", "/v1/poc/reference-profile"),
    ("post", "/v1/poc/restore-reference"),
]


@pytest.mark.parametrize("method,path", POC_ROUTES)
def test_poc_requires_authentication(client, method, path):
    assert getattr(client, method)(path).status_code == 401
    bad = getattr(client, method)(path, headers={"Authorization": "Bearer garbage"})
    assert bad.status_code == 401


def test_jobs_and_session_require_authentication(client):
    assert client.get("/v1/security/session").status_code == 401
    assert client.post("/v1/restoration/jobs", json={}).status_code == 401


@pytest.mark.parametrize("method,path", POC_ROUTES)
def test_poc_requires_mfa(client, method, path):
    response = getattr(client, method)(path, headers=token_for(USER_OWNER_A, "aal1"))
    assert response.status_code == 403
    assert "Multi-factor" in response.json()["detail"]


@pytest.mark.parametrize("method,path", POC_ROUTES)
def test_poc_rejects_users_not_on_allowlist(client, method, path):
    response = getattr(client, method)(path, headers=token_for(USER_OUTSIDER))
    assert response.status_code == 403


def test_poc_disabled_in_production(client, monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    assert client.get("/v1/poc/test-tone", headers=token_for(USER_OWNER_A)).status_code == 404
    assert client.get("/health").json()["poc_test_mode"] is False


def test_poc_disabled_when_flag_off(client, monkeypatch):
    monkeypatch.setenv("ENABLE_POC_TEST_MODE", "false")
    assert client.get("/v1/poc/test-tone", headers=token_for(USER_OWNER_A)).status_code == 404


def test_empty_allowlist_denies_outside_development(client, monkeypatch):
    monkeypatch.setenv("POC_TEST_USER_IDS", "")
    assert client.get("/v1/poc/test-tone", headers=token_for(USER_OWNER_A)).status_code == 403


def test_empty_allowlist_allowed_only_in_local_development(client, monkeypatch):
    monkeypatch.setenv("POC_TEST_USER_IDS", "")
    monkeypatch.setenv("APP_ENV", "development")
    monkeypatch.setenv("REQUIRE_MFA", "false")
    assert client.get("/v1/poc/test-tone", headers=token_for(USER_OWNER_A, "aal1")).status_code == 200


def test_mfa_cannot_be_disabled_outside_development(monkeypatch):
    monkeypatch.setenv("APP_ENV", "production")
    monkeypatch.setenv("REQUIRE_MFA", "false")
    assert security.get_settings().require_mfa is True


def test_api_docs_hidden_outside_development(client):
    assert client.get("/docs").status_code == 404
    assert client.get("/openapi.json").status_code == 404


def test_health_is_public_and_leaks_nothing(client):
    body = client.get("/health").json()
    assert set(body) == {"status", "service", "poc_test_mode"}


def test_session_endpoint_reports_aal(client):
    body = client.get("/v1/security/session", headers=token_for(USER_ENGINEER_B, "aal1")).json()
    assert body == {"user_id": USER_ENGINEER_B, "aal": "aal1"}


# --- Real JWT verification (signature, expiry, audience, issuer, role) ---

@pytest.fixture
def signed(monkeypatch):
    monkeypatch.setenv("SUPABASE_URL", "https://example.supabase.co")
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)

    class Stub:
        def get_signing_key_from_jwt(self, _token):
            return type("K", (), {"key": key.public_key()})()

    monkeypatch.setattr(security, "jwks_client", lambda: Stub())

    def make(signing_key=key, **overrides):
        claims = {
            "sub": USER_OWNER_A,
            "aud": "authenticated",
            "iss": "https://example.supabase.co/auth/v1",
            "role": "authenticated",
            "aal": "aal2",
            "exp": int(time.time()) + 300,
        }
        claims.update(overrides)
        claims = {k: v for k, v in claims.items() if v is not None}
        return jwt.encode(claims, signing_key, algorithm="RS256")

    return make


def _session(token: str):
    from app.main import app

    return TestClient(app).get("/v1/security/session", headers={"Authorization": f"Bearer {token}"})


def test_valid_jwt_is_accepted(signed):
    response = _session(signed())
    assert response.status_code == 200
    assert response.json()["aal"] == "aal2"


@pytest.mark.parametrize(
    "overrides",
    [
        {"exp": int(time.time()) - 10},
        {"aud": "anon"},
        {"iss": "https://evil.example/auth/v1"},
        {"role": "anon"},
        {"exp": None},
    ],
)
def test_invalid_claims_are_rejected(signed, overrides):
    assert _session(signed(**overrides)).status_code == 401


def test_token_signed_with_other_key_is_rejected(signed):
    other = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    assert _session(signed(signing_key=other)).status_code == 401
