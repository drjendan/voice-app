from __future__ import annotations

import io
import logging
import wave

import pytest

from app.audio_engine import analyze, decode_pcm_wav, encode_pcm16_wav, generate_test_wav, restore
from app.file_validation import sniff_audio_format
from tests.conftest import USER_OWNER_A, token_for

H = lambda: token_for(USER_OWNER_A)  # noqa: E731


def upload(client, path, data, name="t.wav", ctype="audio/wav", field="file", **kwargs):
    return client.post(path, files={field: (name, data, ctype)}, headers=H(), **kwargs)


# --- File validation ---

@pytest.mark.parametrize(
    "data,expected",
    [
        (b"RIFF\x00\x00\x00\x00WAVEfmt ", "wav"),
        (b"fLaC" + b"\x00" * 12, "flac"),
        (b"OggS" + b"\x00" * 12, "ogg"),
        (b"\x00\x00\x00\x18ftypM4A ", "mp4"),
        (b"ID3\x04" + b"\x00" * 12, "mp3"),
        (b"\xff\xfb\x90\x00" + b"\x00" * 12, "mp3"),
        (b"\xff\xf1\x50\x80" + b"\x00" * 12, "aac"),
        (b"MZ\x90\x00" + b"\x00" * 12, None),
        (b"", None),
    ],
)
def test_sniff_audio_format(data, expected):
    assert sniff_audio_format(data) == expected


def test_spoofed_content_type_is_rejected(client):
    response = upload(client, "/v1/poc/analyze", b"MZ" + b"\x00" * 200, name="evil.wav", ctype="audio/wav")
    assert response.status_code == 415


def test_non_wav_audio_rejected(client):
    assert upload(client, "/v1/poc/analyze", b"fLaC" + b"\x00" * 200, name="x.flac").status_code == 415


def test_empty_and_truncated_files_rejected(client):
    assert upload(client, "/v1/poc/analyze", b"").status_code == 400
    header_only = generate_test_wav(1.0)[:30]
    assert upload(client, "/v1/poc/analyze", header_only).status_code in {400, 415}


def test_wav_with_wrong_sample_width_rejected(client):
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1); w.setsampwidth(1); w.setframerate(48000); w.writeframes(b"\x80" * 4800)
    response = upload(client, "/v1/poc/analyze", buf.getvalue())
    assert response.status_code == 400
    assert "16-bit" in response.json()["detail"]


# --- Size limits ---

def test_oversized_file_rejected(client, monkeypatch, wav_bytes):
    monkeypatch.setenv("MAX_UPLOAD_MB", "0")
    assert upload(client, "/v1/poc/analyze", wav_bytes).status_code == 413


def test_declared_content_length_over_limit_rejected_before_parsing(client, monkeypatch):
    monkeypatch.setenv("MAX_UPLOAD_MB", "1")
    headers = {**H(), "Content-Length": str(50 * 1024 * 1024)}
    response = client.post("/v1/poc/analyze", content=b"x", headers=headers)
    assert response.status_code == 413


def test_chunked_body_over_limit_rejected(client, monkeypatch):
    monkeypatch.setenv("MAX_UPLOAD_MB", "1")

    def chunks():
        yield b'--x\r\nContent-Disposition: form-data; name="file"; filename="a.wav"\r\n\r\n'
        for _ in range(8):
            yield b"x" * (1024 * 1024)

    response = client.post(
        "/v1/poc/analyze", content=chunks(), headers={**H(), "Content-Type": "multipart/form-data; boundary=x"}
    )
    assert response.status_code == 413


# --- Rate limiting ---

def test_user_rate_limit(client, monkeypatch):
    monkeypatch.setenv("RATE_LIMIT_USER_PER_MINUTE", "3")
    codes = [client.get("/v1/poc/test-tone?duration=1", headers=H()).status_code for _ in range(5)]
    assert codes[:3] == [200, 200, 200]
    assert codes[3:] == [429, 429]


def test_ip_rate_limit_applies_to_unauthenticated_requests(client, monkeypatch):
    monkeypatch.setenv("RATE_LIMIT_IP_PER_MINUTE", "2")
    codes = [client.get("/v1/poc/test-tone").status_code for _ in range(4)]
    assert codes == [401, 401, 429, 429]
    assert client.get("/health").status_code == 200


# --- Logging hygiene ---

def test_logs_do_not_contain_tokens_or_audio(client, caplog, wav_bytes):
    caplog.set_level(logging.DEBUG)
    upload(client, "/v1/poc/analyze", wav_bytes)
    client.post("/v1/restoration/jobs", json={"artist_id": "x"}, headers=H())
    text = caplog.text
    assert "Bearer" not in text
    assert f"{USER_OWNER_A}|" not in text
    assert "RIFF" not in text


def test_unhandled_error_returns_generic_message(client, monkeypatch, caplog):
    import app.main as main

    def explode(_audio):
        raise RuntimeError("secret internals Bearer abc")

    monkeypatch.setattr(main, "analyze", explode)
    from fastapi.testclient import TestClient

    safe = TestClient(main.app, raise_server_exceptions=False)
    response = safe.post(
        "/v1/poc/analyze", files={"file": ("t.wav", generate_test_wav(1.0), "audio/wav")}, headers=H()
    )
    assert response.status_code == 500
    assert response.json() == {"detail": "Internal server error"}
    assert "secret internals" not in caplog.text


def test_responses_are_not_cacheable_and_have_request_id(client):
    response = client.get("/v1/poc/test-tone?duration=1", headers=H())
    assert response.headers["cache-control"] == "no-store"
    assert response.headers["x-request-id"]


# --- Restoration Studio regression (authenticated) ---

def test_test_tone_is_valid_wav(client):
    response = client.get("/v1/poc/test-tone?duration=2", headers=H())
    assert response.status_code == 200
    assert sniff_audio_format(response.content) == "wav"


def test_studio_analyze(client, wav_bytes):
    body = upload(client, "/v1/poc/analyze", wav_bytes).json()
    assert body["sample_rate_hz"] == 48000
    assert body["channels"] == 1


def test_studio_restore_strength_changes_output(client, wav_bytes):
    low = upload(client, "/v1/poc/restore", wav_bytes, params={"strength": 0.1})
    high = upload(client, "/v1/poc/restore", wav_bytes, params={"strength": 0.95})
    assert low.status_code == high.status_code == 200
    assert high.headers["x-evolve-processor"] == "milestone2-dsp-poc-v1"
    assert high.headers["x-evolve-strength"] == "0.95"
    assert low.content != high.content
    assert decode_pcm_wav(high.content).sample_rate == 48000


def test_studio_strength_out_of_range_rejected(client, wav_bytes):
    assert upload(client, "/v1/poc/restore", wav_bytes, params={"strength": 2}).status_code == 422


def test_studio_reference_profile(client, wav_bytes):
    body = upload(client, "/v1/poc/reference-profile", wav_bytes, field="reference").json()
    assert body["processor"] == "milestone2-reference-profile-v1"
    assert body["profile"]


def test_studio_restore_with_reference(client, wav_bytes):
    response = client.post(
        "/v1/poc/restore-reference",
        files={"current": ("c.wav", wav_bytes, "audio/wav"), "reference": ("r.wav", wav_bytes, "audio/wav")},
        params={"strength": 0.6},
        headers=H(),
    )
    assert response.status_code == 200
    assert response.headers["x-evolve-processor"] == "milestone2-reference-conditioned-dsp-v1"
    assert sniff_audio_format(response.content) == "wav"


def test_dsp_does_not_clip_or_nan():
    audio = decode_pcm_wav(generate_test_wav(1.0))
    out = decode_pcm_wav(encode_pcm16_wav(restore(audio, 1.0)))
    metrics = analyze(out)
    assert metrics["clipping_ratio"] < 0.01
    assert out.samples.max() <= 1.0
