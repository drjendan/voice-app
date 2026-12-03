from __future__ import annotations

import os
import uuid
from dataclasses import dataclass


def _flag(name: str, default: str = "false") -> bool:
    return os.getenv(name, default).strip().lower() in {"1", "true", "yes"}


def _int(name: str, default: int) -> int:
    try:
        return int(os.getenv(name, str(default)))
    except ValueError:
        return default


def _csv(name: str, default: str = "") -> list[str]:
    return [item.strip() for item in os.getenv(name, default).split(",") if item.strip()]


@dataclass(frozen=True)
class Settings:
    app_env: str
    supabase_url: str
    supabase_anon_key: str
    enable_poc_test_mode: bool
    poc_test_user_ids: frozenset[str]
    require_mfa: bool
    enable_api_docs: bool
    allowed_origins: list[str]
    max_file_bytes: int
    rate_limit_user_per_minute: int
    rate_limit_ip_per_minute: int

    @property
    def is_production(self) -> bool:
        return self.app_env == "production"

    @property
    def max_request_bytes(self) -> int:
        # Two files (current + reference) plus multipart overhead.
        return self.max_file_bytes * 2 + 1024 * 1024


def _valid_uuids(values: list[str]) -> frozenset[str]:
    out = set()
    for value in values:
        try:
            out.add(str(uuid.UUID(value)))
        except ValueError:
            continue
    return frozenset(out)


def get_settings() -> Settings:
    app_env = os.getenv("APP_ENV", "development").strip().lower()
    origins = _csv("ALLOWED_ORIGINS", "http://127.0.0.1:5173,http://localhost:5173")
    if app_env != "development":
        origins = [origin for origin in origins if origin != "*"]
    return Settings(
        app_env=app_env,
        supabase_url=os.getenv("SUPABASE_URL", "").rstrip("/"),
        supabase_anon_key=os.getenv("SUPABASE_ANON_KEY", ""),
        enable_poc_test_mode=_flag("ENABLE_POC_TEST_MODE"),
        poc_test_user_ids=_valid_uuids(_csv("POC_TEST_USER_IDS")),
        # MFA can only be relaxed in local development.
        require_mfa=True if app_env != "development" else _flag("REQUIRE_MFA", "true"),
        enable_api_docs=app_env == "development" and _flag("ENABLE_API_DOCS", "true"),
        allowed_origins=origins,
        max_file_bytes=_int("MAX_UPLOAD_MB", 50) * 1024 * 1024,
        rate_limit_user_per_minute=_int("RATE_LIMIT_USER_PER_MINUTE", 20),
        rate_limit_ip_per_minute=_int("RATE_LIMIT_IP_PER_MINUTE", 120),
    )
