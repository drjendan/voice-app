from __future__ import annotations

import io
import logging
import os
import time
import uuid
from typing import Annotated

from fastapi import BackgroundTasks, Depends, FastAPI, File, HTTPException, Query, Request, UploadFile, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, StreamingResponse

from .audio_engine import (
    AudioValidationError,
    analyze,
    decode_pcm_wav,
    encode_pcm16_wav,
    generate_test_wav,
    reference_profile,
    restore,
    restore_to_reference,
)
from . import pilot, dispatch
from .authz import RestorationRequest, authorize_processing
from .file_validation import sniff_audio_format
from .security import AuthenticatedUser, current_user, get_bearer_token, limiter, poc_user
from .settings import get_settings

logger = logging.getLogger("evolve.audio_api")
settings = get_settings()

app = FastAPI(
    lifespan=dispatch.lifespan,
    title="Evolve AI Vocal Audio API",
    version="0.4.0",
    docs_url="/docs" if settings.enable_api_docs else None,
    redoc_url=None,
    openapi_url="/openapi.json" if settings.enable_api_docs else None,
)

# Bearer tokens are sent in a header, so cookies/credentials are not needed.
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.allowed_origins,
    allow_credentials=False,
    allow_methods=["GET", "POST", "DELETE"],
    allow_headers=["Authorization", "Content-Type", "X-Request-ID"],
    expose_headers=["X-Evolve-Processor", "X-Evolve-Strength", "X-Request-ID"],
)


class BodyLimitMiddleware:
    """Rejects oversized request bodies, including chunked uploads without Content-Length."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)
        limit = get_settings().max_request_bytes
        declared = dict(scope["headers"]).get(b"content-length")
        if declared and declared.isdigit() and int(declared) > limit:
            return await self._reject(scope, receive, send)

        received = 0
        exceeded = False

        async def counted_receive():
            nonlocal received, exceeded
            if exceeded:
                return {"type": "http.disconnect"}
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    # Frameworks may swallow exceptions raised here, so signal a disconnect instead.
                    exceeded = True
                    return {"type": "http.disconnect"}
            return message

        async def guarded_send(message):
            if not exceeded:
                await send(message)

        try:
            await self.app(scope, counted_receive, guarded_send)
        except Exception:
            if not exceeded:
                raise
        if exceeded:
            await self._reject(scope, receive, send)

    @staticmethod
    async def _reject(scope, receive, send):
        response = JSONResponse({"detail": "Request body too large"}, status_code=413)
        await response(scope, receive, send)


app.add_middleware(BodyLimitMiddleware)


@app.middleware("http")
async def guard_and_log(request: Request, call_next):
    request_id = request.headers.get("x-request-id", "")[:64] or uuid.uuid4().hex
    started = time.monotonic()
    path = request.url.path
    if request.method != "OPTIONS" and path != "/health":
        ip = request.client.host if request.client else "unknown"
        if not limiter.allow(f"ip:{ip}", get_settings().rate_limit_ip_per_minute):
            return JSONResponse(
                {"detail": "Rate limit exceeded"}, status_code=429, headers={"Retry-After": "60", "X-Request-ID": request_id}
            )
    try:
        response = await call_next(request)
    except Exception:
        # Log the failure only: never request bodies, tokens or exception payloads.
        logger.error("unhandled error id=%s path=%s", request_id, path)
        return JSONResponse({"detail": "Internal server error"}, status_code=500, headers={"X-Request-ID": request_id})
    response.headers["X-Request-ID"] = request_id
    response.headers.setdefault("Cache-Control", "no-store")
    logger.info(
        "%s %s -> %s %.0fms id=%s",
        request.method, path, response.status_code, (time.monotonic() - started) * 1000, request_id,
    )
    return response


async def read_test_wav(file: UploadFile) -> bytes:
    limit = get_settings().max_file_bytes
    data = bytearray()
    while chunk := await file.read(1024 * 1024):
        data.extend(chunk)
        if len(data) > limit:
            raise HTTPException(413, f"POC WAV limit is {limit // (1024 * 1024)} MB")
    if len(data) < 44:
        raise HTTPException(400, "Invalid or empty WAV")
    if sniff_audio_format(bytes(data[:16])) != "wav":
        raise HTTPException(415, "Milestone 2 POC accepts PCM WAV only")
    return bytes(data)


def decode_or_400(data: bytes):
    try:
        return decode_pcm_wav(data)
    except AudioValidationError as exc:
        raise HTTPException(400, str(exc)) from exc


@app.get("/health")
async def health() -> dict[str, str | bool]:
    current = get_settings()
    return {
        "status": "ok",
        "service": "audio-api",
        "poc_test_mode": current.enable_poc_test_mode and not current.is_production,
    }


@app.get("/v1/security/session")
async def security_session(user: Annotated[AuthenticatedUser, Depends(current_user)]) -> dict[str, str | None]:
    return {"user_id": str(user.id), "aal": user.aal}


@app.get("/v1/poc/test-tone")
async def poc_test_tone(
    _user: Annotated[AuthenticatedUser, Depends(poc_user)],
    duration: Annotated[float, Query(ge=1.0, le=30.0)] = 6.0,
) -> StreamingResponse:
    wav = generate_test_wav(duration_seconds=duration)
    return StreamingResponse(
        io.BytesIO(wav),
        media_type="audio/wav",
        headers={"Content-Disposition": 'inline; filename="evolve-poc-test.wav"'},
    )


@app.post("/v1/poc/analyze")
async def poc_analyze(
    _user: Annotated[AuthenticatedUser, Depends(poc_user)],
    file: Annotated[UploadFile, File(...)],
) -> dict:
    return analyze(decode_or_400(await read_test_wav(file)))


@app.post("/v1/poc/restore")
async def poc_restore(
    _user: Annotated[AuthenticatedUser, Depends(poc_user)],
    file: Annotated[UploadFile, File(...)],
    strength: Annotated[float, Query(ge=0.0, le=1.0)] = 0.55,
) -> StreamingResponse:
    audio = decode_or_400(await read_test_wav(file))
    output = encode_pcm16_wav(restore(audio, strength=strength))
    return StreamingResponse(
        io.BytesIO(output),
        media_type="audio/wav",
        headers={
            "Content-Disposition": 'inline; filename="evolve-restored-poc.wav"',
            "X-Evolve-Processor": "milestone2-dsp-poc-v1",
            "X-Evolve-Strength": f"{strength:.2f}",
        },
    )


@app.post("/v1/poc/reference-profile")
async def poc_reference_profile(
    _user: Annotated[AuthenticatedUser, Depends(poc_user)],
    reference: Annotated[UploadFile, File(...)],
) -> dict:
    audio = decode_or_400(await read_test_wav(reference))
    return {
        "processor": "milestone2-reference-profile-v1",
        "profile": reference_profile(audio),
        "analysis": analyze(audio),
    }


@app.post("/v1/poc/restore-reference")
async def poc_restore_reference(
    _user: Annotated[AuthenticatedUser, Depends(poc_user)],
    current: Annotated[UploadFile, File(...)],
    reference: Annotated[UploadFile, File(...)],
    strength: Annotated[float, Query(ge=0.0, le=1.0)] = 0.55,
) -> StreamingResponse:
    current_audio = decode_or_400(await read_test_wav(current))
    reference_audio = decode_or_400(await read_test_wav(reference))
    restored, _ = restore_to_reference(current_audio, reference_audio, strength=strength)
    output = encode_pcm16_wav(restored)
    return StreamingResponse(
        io.BytesIO(output),
        media_type="audio/wav",
        headers={
            "Content-Disposition": 'inline; filename="evolve-reference-restored-poc.wav"',
            "X-Evolve-Processor": "milestone2-reference-conditioned-dsp-v1",
            "X-Evolve-Strength": f"{strength:.2f}",
        },
    )


@app.post("/v1/recovery/notify", status_code=202)
async def wake_dispatch(tasks: BackgroundTasks, user: Annotated[AuthenticatedUser, Depends(current_user)],
                        token: Annotated[str, Depends(get_bearer_token)]):
    from . import runtime_db, supabase_client, security
    import os
    if not runtime_db.enabled() or os.getenv("RESERVE_DELIVERY")!="resend":
        raise HTTPException(503,"Dispatcher disabled")
    security.enforce_user_rate_limit(user)
    if user.aal!="aal2" or await supabase_client.postgrest_rpc("reserve_action",token,{"reason":"access"})!="reserve":
        raise HTTPException(403,"Reserve access required")
    tasks.add_task(dispatch.maintain)
    return {"status":"scheduled"}


@app.post("/v1/restoration/jobs", status_code=202)
async def create_restoration_job(
    request: RestorationRequest,
    token: Annotated[str, Depends(get_bearer_token)],
    user: Annotated[AuthenticatedUser, Depends(current_user)],
) -> dict[str, str]:
    await authorize_processing(user, token, request)
    if not request.scope:
        raise HTTPException(403, "An assigned pilot package is required")
    return await pilot.submit(pilot.open_context(user,token,charge=False),request.scope,request.strength,request)


if os.getenv("EVOLVE_PHASE") != "reserve":
    app.include_router(pilot.router)

if settings.app_env in ("development", "staging") and os.getenv("EVOLVE_PHASE") != "reserve":
    from studio import router as studio_router
    app.include_router(studio_router)
