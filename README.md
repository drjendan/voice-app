# Evolve AI Vocal

Secure, authorized vocal preservation and restoration platform for studio and live-performance use.

**Current branch status:** Milestone 3.1 — Security Hardening and Baseline Stabilization (`milestone-3-1-security-hardening`). See [docs/MILESTONE_3_1.md](docs/MILESTONE_3_1.md) and [docs/PRODUCT_ROADMAP.md](docs/PRODUCT_ROADMAP.md).

## Architecture

| Layer | Technology | Role |
| --- | --- | --- |
| Frontend | React, TypeScript, Vite (Netlify) | UI, role/MFA route gating (UX only) |
| Database / Auth / Storage | Supabase (Postgres, RLS, private buckets) | Authoritative authorization, artist isolation, audit log |
| Audio API | Python 3.12, FastAPI (Render) | Authenticated DSP processing and server-side authorization checks |

Authorization is enforced in three places; the lower layers are authoritative: frontend gating (UX) → audio API (JWT, MFA, membership, authorization, permitted use) → database RLS and storage policies.

## DSP enhancement vs. AI singing voice conversion

- **DSP enhancement (implemented):** deterministic signal processing in `services/audio-api/app/audio_engine.py` — analysis, noise reduction, EQ, de-essing, dynamics, and reference-conditioned spectral matching. No machine learning, no training, no GPU. It cleans and shapes a recording; it does not change who is singing.
- **AI singing voice conversion (not implemented):** a trained neural model that re-synthesizes a vocal in a target artist's voice. Requires model training, versioned artifacts, GPU inference and licensed engines. This is the scope of Milestone 3.2 and later, and is gated by artist authorization with `model_training` use.

Nothing in the current Restoration Studio is AI voice conversion.

## Local setup

Requirements: **Python 3.12**, Node.js 20+.

```powershell
# Frontend
npm install
npm run typecheck
npm test
npm run build

# Audio API (Windows; use python3.12 -m venv on macOS/Linux)
cd services/audio-api
py -3.12 -m venv .venv
.\.venv\Scripts\python -m pip install -r requirements-dev.txt
.\.venv\Scripts\python -m pytest -q
```

Copy `.env.example` and `services/audio-api/.env.example` and fill in values locally; never commit them. Python 3.13+ is unsupported (the pinned numpy has no wheels).

To run the API locally with test mode: set `APP_ENV=development`, `ENABLE_POC_TEST_MODE=true`, plus `SUPABASE_URL` and `SUPABASE_ANON_KEY`, then `uvicorn app.main:app`. Interactive docs are served only in development.

## Security posture

- All `/v1/poc/*` and `/v1/restoration/*` endpoints require a valid Supabase JWT; test mode additionally requires MFA, an allow-listed user, and is unavailable when `APP_ENV=production`.
- Request-size limits, per-user and per-IP rate limits, and log hygiene (ids only; no audio, tokens or filenames).
- Processing jobs require an active authorization (`authorization_is_active`), a permitted use matching the operation, artist/org membership, and an approved model.
- Database changes are in `supabase/migrations/0006_security_hardening.sql` (**not applied automatically; review first**). Disposable-environment RLS tests: `supabase/tests/rls_hardening_tests.sql`.

## Documentation

- [docs/MILESTONE_1.md](docs/MILESTONE_1.md), [docs/MILESTONE_2.md](docs/MILESTONE_2.md), [docs/MILESTONE_3_1.md](docs/MILESTONE_3_1.md)
- [docs/SECURITY_ARCHITECTURE.md](docs/SECURITY_ARCHITECTURE.md)
- [docs/DEPLOYMENT_SECURITY_CHECKLIST.md](docs/DEPLOYMENT_SECURITY_CHECKLIST.md)
- [docs/PRODUCT_ROADMAP.md](docs/PRODUCT_ROADMAP.md)

Real artist material must not be loaded until the target Supabase environment passes the deployment checklist.
