# Milestone 3.1B Validation

This validation plan covers the staged development-environment setup for Evolve AI Vocal. It is intentionally scoped to preparation and verification only; no production data, production credentials, or production deployment resources are touched.

## Validation status

- Branch: `milestone-3-1-security-hardening`
- Commit: `54a68a3`
- Working tree: clean
- Production deployment status: not modified
- Approval status: waiting for product-owner confirmation before any infrastructure changes

## Pre-flight checks

- [ ] Confirm the correct branch is checked out.
- [ ] Confirm there are no uncommitted changes.
- [ ] Confirm the repo has no secrets or real artist media staged.
- [ ] Confirm the production deployment remains untouched.
- [ ] Confirm no GPU work has started.

## Supabase development validation

- [ ] New project created: `evolve-ai-vocal-dev`
- [ ] Auth email provider enabled
- [ ] Public sign-ups disabled
- [ ] Email confirmation required
- [ ] TOTP MFA enabled for privileged users
- [ ] Migration `0001` applied successfully
- [ ] Migration `0002` applied successfully
- [ ] Migration `0003` applied successfully
- [ ] Migration `0004` applied successfully
- [ ] Migration `0005` applied successfully
- [ ] Migration `0006` applied successfully
- [ ] Initial admin user created
- [ ] First row inserted into `public.platform_admins`
- [ ] Invitation-based access is configured
- [ ] `artist-audio`, `artist-models`, and `authorization-docs` buckets are private
- [ ] Signed URLs are short-lived
- [ ] `supabase/tests/rls_hardening_tests.sql` executed in a disposable environment
- [ ] Cross-artist access denial confirmed

## Render development validation

- [ ] Render service created: `evolve-ai-vocal-audio-api-dev`
- [ ] Branch: `milestone-3-1-security-hardening`
- [ ] Root directory: `services/audio-api`
- [ ] Build command: `pip install -r requirements.txt`
- [ ] Start command configured as `uvicorn app.main:app --host 0.0.0.0 --port $PORT --proxy-headers --forwarded-allow-ips='*'`
- [ ] Health check path: `/health`
- [ ] Python version: `3.12`
- [ ] `APP_ENV=development`
- [ ] `ENABLE_POC_TEST_MODE=false` unless explicitly approved for a test user allow-list
- [ ] `SUPABASE_URL` and `SUPABASE_ANON_KEY` are set to development values only
- [ ] `ALLOWED_ORIGINS` restricted to the dev Netlify origin
- [ ] CORS is not broad or shared with production

## Netlify development validation

- [ ] Netlify project created: `evolve-ai-vocal-dev`
- [ ] Branch: `milestone-3-1-security-hardening`
- [ ] Build command: `npm run build`
- [ ] Publish directory: `dist`
- [ ] `VITE_SUPABASE_URL` set to the development project
- [ ] `VITE_SUPABASE_ANON_KEY` set to the development project anon key
- [ ] `VITE_AUDIO_API_URL` set to the dev Render service URL
- [ ] Production site remains unchanged
- [ ] Security headers remain active

## User workflow validation

- [ ] Platform administrator login succeeds
- [ ] MFA enrollment succeeds and AAL2 is enforced
- [ ] Organization creation succeeds for the platform admin
- [ ] Artist enrollment succeeds within the dev org
- [ ] Authorization is issued and approved
- [ ] Synthetic audio upload succeeds within the artist scope
- [ ] Voice library loads only artist-owned content
- [ ] Restoration Studio processing succeeds with valid auth and MFA
- [ ] Historical reference conditioning still works
- [ ] Playback and export work through the approved workflow
- [ ] Expired authorization blocks processing
- [ ] Revoked authorization blocks processing
- [ ] Cross-artist access is denied
- [ ] Unauthorized API requests are denied
- [ ] Audit events are recorded and append-only

## Stop condition

This validation remains on hold until the product owner approves infrastructure creation and the exact environment setup sequence. No production deployment or production data handling is performed during this milestone stage.
