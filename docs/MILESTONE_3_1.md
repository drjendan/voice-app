# Milestone 3.1 — Security Hardening and Baseline Stabilization

Branch: `milestone-3-1-security-hardening` (from `milestone-2-voice-restoration-poc` @ `5eb5abe`). No AI models, GPU or hardware work is included.

## Changes

### Audio API (`services/audio-api`, v0.4.0)
- `app/settings.py`: environment-driven settings; stricter defaults outside development (MFA forced, wildcard CORS dropped, docs off).
- `app/security.py`: Supabase JWT validation (JWKS; exp/sub/aud/iss; role=authenticated), MFA (aal2), rate limiter, test-mode gate (`poc_user`).
- `app/authz.py`: server-side processing authorization — artist visibility, artist role (viewer denied), org membership, `authorization_is_active` RPC, permitted use vs. requested operation (`studio_restoration`, `live_performance`), approved/active model matching the authorization, recording ownership. Fails closed.
- `app/supabase_client.py`: PostgREST calls with the caller's JWT (RLS stays active).
- `app/file_validation.py`: magic-byte audio sniffing.
- `app/main.py`: all `/v1/poc/*` routes (including `test-tone`) authenticated; 404 when test mode disabled or `APP_ENV=production`; body-size limit (413), per-IP/per-user rate limits (429), generic 500s, request IDs, `Cache-Control: no-store`, CORS without credentials, docs only in development, logs limited to method/path/status/request id.
- Python 3.12 pinned (`.python-version`, `requirements-dev.txt`, `pytest.ini`).

### Database (`supabase/migrations/0006_security_hardening.sql` — **not applied**)
- Helpers: `is_aal2`, `platform_admins`, `is_platform_admin`, `artist_has_active_authorization`, `storage_artist_id`, `is_org_member_of_artist`.
- `create_organization` / `enroll_artist` require aal2 and platform admin / org owner.
- Controlled enrollment: `invitations` table with `create_invitation`, `revoke_invitation`, `accept_invitations` (confirmed email only).
- Artist membership changes restricted to owners with aal2 and an org-member target (closes manager self-escalation).
- Recordings, processing jobs and storage reads/uploads require an active authorization; uploads/model/authorization-doc writes require aal2; owners can still read for consent administration.
- Storage limits and MIME allow-lists on the audio and model buckets.
- Audit: membership-change triggers; `audit_events` update/delete/truncate blocked (append-only).
- Execute grants restricted to `authenticated`.

### Frontend
- `src/auth/roles.ts`: route/role/MFA rules (`accessFor`), used by `App.tsx` and navigation. UX only.
- Public sign-up removed; access by invitation; invite form on Organizations page; invitations claimed after sign-in.
- Restoration Studio calls the API with the user's Bearer token via `src/lib/audioApi.ts` with friendly 401/403/404/413/415/429 messages.
- Client-side magic-byte check on uploads.
- Live Performance page: text arrows replaced with icons. The source files are valid UTF-8; the garbled characters seen earlier were a Windows PowerShell 5.1 console display artifact, not file corruption.

### Config / CI
- `render.yaml`: `autoDeploy: false`, test mode off by default, new variables, proxy headers.
- `netlify.toml`: security headers (CSP, HSTS, frame denial, etc.).
- CI: Python 3.12, `requirements-dev.txt`, type check and vitest.

## Behavior changes to expect
- Test-mode processing returns 401 without a token, 403 without MFA/allow-listing, 404 when disabled.
- Uploads and processing jobs need an active authorization and aal2 once 0006 is applied.
- Managers can no longer manage artist memberships; only owners can.
- `training_eligible` recordings need a `model_training` permitted use (the Authorization page default uses do not include it).

## Required migration
`0006_security_hardening.sql` — review, apply to **staging** first, then run `supabase/tests/rls_hardening_tests.sql` in a **disposable** project (it ends in ROLLBACK). Neither has been executed against a Postgres instance in this milestone; only a syntax parse was performed.

## Required Render / Netlify changes (not applied)
- Render: set `APP_ENV`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `ALLOWED_ORIGINS`; set `ENABLE_POC_TEST_MODE=true` and `POC_TEST_USER_IDS` only if test mode is needed; redeploy manually. The live service previously had test mode on and endpoints unauthenticated.
- Netlify: set `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `VITE_AUDIO_API_URL`; restrict production branch and disable deploy previews/branch deploys for this branch if undesired (cannot be verified from the repo).

## Manual steps for the product owner
1. Disable public sign-ups in Supabase Auth; enable email confirmation and TOTP MFA.
2. After applying 0006, insert the first row into `platform_admins` (SQL editor).
3. Configure Render and Netlify as above.
4. Run the RLS test script in a disposable project and the deployment checklist.

## Outstanding findings
- Retention/deletion workflow for revoked authorizations is still server-side future work.
- In-memory rate limiter is per-process.
- File validation is magic-byte only; no malware scanning or server-side post-upload validation.
- Processing denials are logged but not written to `audit_events` by the API.
- Artist deletion may be blocked by audit foreign keys (pre-existing).
- RLS/migration behavior not yet verified on a live Postgres.
- `/v1/restoration/jobs` still returns 501 after authorization (no job pipeline yet).
