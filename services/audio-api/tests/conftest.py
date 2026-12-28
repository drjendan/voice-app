from __future__ import annotations

import uuid

import pytest
from fastapi.testclient import TestClient

from app import security, supabase_client
from app.audio_engine import generate_test_wav

ARTIST_A = str(uuid.uuid4())
ARTIST_B = str(uuid.uuid4())
ORG_A = str(uuid.uuid4())
ORG_B = str(uuid.uuid4())
AUTH_A = str(uuid.uuid4())
AUTH_B = str(uuid.uuid4())
MODEL_A = str(uuid.uuid4())
MODEL_B = str(uuid.uuid4())
REC_A = str(uuid.uuid4())
REC_B = str(uuid.uuid4())

USER_OWNER_A = str(uuid.uuid4())
USER_VIEWER_A = str(uuid.uuid4())
USER_ENGINEER_B = str(uuid.uuid4())
USER_OUTSIDER = str(uuid.uuid4())


class FakeSupabase:
    """Minimal PostgREST/RLS stand-in: rows are visible only to users with an artist membership."""

    def __init__(self) -> None:
        self.tables = {
            "artists": [
                {"id": ARTIST_A, "organization_id": ORG_A},
                {"id": ARTIST_B, "organization_id": ORG_B},
            ],
            "artist_memberships": [
                {"artist_id": ARTIST_A, "user_id": USER_OWNER_A, "role": "artist_owner"},
                {"artist_id": ARTIST_A, "user_id": USER_VIEWER_A, "role": "viewer"},
                {"artist_id": ARTIST_B, "user_id": USER_ENGINEER_B, "role": "audio_engineer"},
            ],
            "organization_memberships": [
                {"organization_id": ORG_A, "user_id": USER_OWNER_A, "role": "platform_owner"},
                {"organization_id": ORG_A, "user_id": USER_VIEWER_A, "role": "viewer"},
                {"organization_id": ORG_B, "user_id": USER_ENGINEER_B, "role": "audio_engineer"},
            ],
            "artist_authorizations": [
                {"id": AUTH_A, "artist_id": ARTIST_A, "status": "approved", "active": True,
                 "permitted_uses": ["studio_restoration"]},
                {"id": AUTH_B, "artist_id": ARTIST_B, "status": "approved", "active": True,
                 "permitted_uses": ["studio_restoration", "live_performance"]},
            ],
            "voice_models": [
                {"id": MODEL_A, "artist_id": ARTIST_A, "authorization_id": AUTH_A, "status": "approved"},
                {"id": MODEL_B, "artist_id": ARTIST_B, "authorization_id": AUTH_B, "status": "approved"},
            ],
            "recordings": [
                {"id": REC_A, "artist_id": ARTIST_A},
                {"id": REC_B, "artist_id": ARTIST_B},
            ],
        }
        self.rpc_calls: list[tuple[str, dict]] = []

    def _user(self, token: str) -> str:
        return token.split("|")[0]

    def _visible_artists(self, user: str) -> set[str]:
        return {m["artist_id"] for m in self.tables["artist_memberships"] if m["user_id"] == user}

    def get(self, path: str, token: str, params: dict[str, str]) -> list[dict]:
        user = self._user(token)
        rows = list(self.tables[path])
        visible = self._visible_artists(user)
        if path in {"artists"}:
            rows = [r for r in rows if r["id"] in visible]
        elif path in {"artist_memberships", "artist_authorizations", "voice_models", "recordings"}:
            rows = [r for r in rows if r["artist_id"] in visible]
        elif path == "organization_memberships":
            rows = [r for r in rows if r["user_id"] == user]
        for key, value in params.items():
            if key in {"select", "limit"} or not value.startswith("eq."):
                continue
            rows = [r for r in rows if str(r.get(key)) == value[3:]]
        return rows

    def rpc(self, function: str, token: str, payload: dict) -> object:
        self.rpc_calls.append((function, payload))
        if function=="pilot_media_allowed":
            return (self._user(token),payload["target_artist"],payload["target_authorization"],
                    payload["target_model"],payload["target_current"],payload["target_history"],
                    payload["target_action"]) in getattr(self,"assignments",set())
        assert function == "authorization_is_active"
        visible = self._visible_artists(self._user(token))
        if payload["target_artist"] not in visible:
            return False
        return any(
            a["id"] == payload["target_authorization"] and a["artist_id"] == payload["target_artist"] and a["active"]
            for a in self.tables["artist_authorizations"]
        )


def token_for(user: str, aal: str = "aal2") -> dict[str, str]:
    return {"Authorization": f"Bearer {user}|{aal}"}


@pytest.fixture(autouse=True)
def environment(monkeypatch):
    for key, value in {
        "APP_ENV": "staging",
        "SUPABASE_URL": "https://example.supabase.co",
        "SUPABASE_ANON_KEY": "anon-test-key",
        "ENABLE_POC_TEST_MODE": "true",
        "POC_TEST_USER_IDS": f"{USER_OWNER_A},{USER_ENGINEER_B}",
        "RATE_LIMIT_USER_PER_MINUTE": "1000",
        "RATE_LIMIT_IP_PER_MINUTE": "100000",
    }.items():
        monkeypatch.setenv(key, value)
    security.limiter.reset()
    yield
    security.limiter.reset()


@pytest.fixture
def fake_db(monkeypatch) -> FakeSupabase:
    fake = FakeSupabase()

    def fake_verify(token: str) -> dict:
        if "|" not in token:
            raise ValueError("bad token")
        user, aal = token.split("|")
        return {"sub": user, "aal": aal, "role": "authenticated"}

    async def fake_get(path, token, params):
        return fake.get(path, token, params)

    async def fake_rpc(function, token, payload):
        return fake.rpc(function, token, payload)

    monkeypatch.setattr(security, "verify_token", fake_verify)
    monkeypatch.setattr(supabase_client, "postgrest_get", fake_get)
    monkeypatch.setattr(supabase_client, "postgrest_rpc", fake_rpc)
    return fake


@pytest.fixture
def client(fake_db) -> TestClient:
    from app.main import app

    return TestClient(app)


@pytest.fixture(scope="session")
def wav_bytes() -> bytes:
    return generate_test_wav(1.5)
