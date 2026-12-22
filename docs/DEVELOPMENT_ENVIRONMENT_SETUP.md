# Development Environment Setup

This document prepares a separate development environment for Evolve AI Vocal without affecting the existing production deployment.

## Scope and guardrails

- Do not reuse production credentials, database data, storage objects, or uploaded audio.
- Do not provision GPU infrastructure or begin Milestone 3.2 work.
- Do not merge into main.
- Do not apply migrations or configuration to production.
- Use synthetic or explicitly authorized test recordings only.

## Current branch status

At the time of this write-up:

- Branch: `milestone-3-1-security-hardening`
- Commit: `87c2636821e3d7da204106a38832f3d5f3a5c644`
- Tracked files were clean at preflight. Keep local supabase/.temp files out of Git.

## Target environment names

[Supabase voice-app-dev](https://supabase.com/dashboard/project/cvnqdwunhibzbzutnryo) uses reference `cvnqdwunhibzbzutnryo` and URL https://cvnqdwunhibzbzutnryo.supabase.co. [Netlify voice-app-dev](https://app.netlify.com/projects/voice-app-dev/overview) already exists. Verify its published origin before configuring redirects or CORS.

See [validation results](MILESTONE_3_1B_VALIDATION.md) before proceeding. Render requires separate approval.

- Supabase project: `voice-app-dev`
- Render service: `evolve-ai-vocal-audio-api-dev`
- Netlify project: `voice-app-dev`

## 1) GitHub repository preparation

1. Confirm the branch is the hardened milestone branch:
   - `git checkout milestone-3-1-security-hardening`
2. Confirm the worktree is clean:
   - `git status -sb`
3. Verify the branch is not tied to automatic deployment to production:
   - The repo has `render.yaml` with `autoDeploy: false`.
   - Netlify production remains a separate project and must not be repointed until approval.
4. Review the repo for accidental secrets before any push:
   - Check `.env*` files are local-only.
   - Confirm no service-role keys, tokens, or real artist media are staged.
5. Push only after product-owner approval.

## 2) Supabase development project

Use only the approved development reference above. Stop if the linked reference differs.

### Required setup checklist

- New project only; no production data import
- Email authentication enabled
- Email confirmation enabled
- Public registration disabled
- TOTP MFA enabled for privileged roles
- Separate storage buckets for development only
- Private buckets only; no public object access
- Unique project URL and anon key for dev environment

### Step-by-step

1. Open the existing development project.
2. Copy the project URL and anon key into a local secret manager or `.env.local` file for the development environment only.
3. In Supabase Auth, set:
   - Email provider: enabled
   - Email confirmation: required
   - Public sign-ups: disabled
   - User invites: required for organization and artist access
4. In Auth > Providers > Email, configure password sign-in.
5. In Authentication > Multi-Factor Authentication, enable both enrollment and verification for the authenticator app (TOTP). Save and confirm both settings.
   - In Authentication > Sign In / Providers, turn off **Allow new users to sign up**, keep **Confirm email** on and keep Email enabled. Save, reload and verify the switches.
   - In Authentication > URL Configuration, set Site URL to the exact verified HTTPS origin of voice-app-dev on Netlify. Until a dev frontend is available, use the running local dev origin (for example http://127.0.0.1:5173). Allow only the exact development return URLs used for login and invitations, including the root URL with trailing slash. Avoid wildcard previews and production URLs. Confirm the invitation returns to the intended application before onboarding anyone.
   - See Supabase [Auth settings](https://supabase.com/docs/guides/auth/general-configuration), [TOTP](https://supabase.com/docs/guides/auth/auth-mfa/totp) and [redirects](https://supabase.com/docs/guides/auth/redirect-urls).
6. Verify linked migration history. Versions 0001 through 0007 are already applied.

### Migration order

Applied order for reference

1. `0001_secure_foundation.sql`
2. `0002_auth_storage_and_writes.sql`
3. `0003_audit_and_guardrails.sql`
4. `0004_policy_hardening.sql`
5. `0005_restoration_experiments.sql`
6. `0006_security_hardening.sql`
7. `0007_model_authorization_integrity.sql`

Important dependency note:

- `0006_security_hardening.sql` depends on the objects created by earlier migrations, including organizations, artists, memberships, authorizations, audit events, storage policies, and role helpers.
- Do not run `0006` alone in a fresh project.
- Do not apply any migration to production.

### Initial platform administrator

The security migration intentionally requires a row in `public.platform_admins` before organization creation is allowed. This prevents a deadlock in a fresh dev project.

Required sequence:

1. After explicit owner approval, invite the initial user in Supabase Auth for the platform owner.
2. Use Authentication > Users > Add user > Send invitation. Have the approved owner follow the email link and open `/security-setup`, select **Enroll authenticator**, scan the QR privately, enter the current code and select **Verify MFA**. Verify the confirmed account UUID and verified TOTP factor before bootstrap.
3. In the Supabase SQL editor, insert the first row into `public.platform_admins`:

```sql
insert into public.platform_admins (user_id)
select id
from auth.users
where id = '<approved-owner-uuid>'::uuid and email_confirmed_at is not null
  and exists (select 1 from auth.mfa_factors f where f.user_id = auth.users.id
              and f.factor_type = 'totp' and f.status = 'verified')
on conflict do nothing;
```

4. The user must have an MFA session (AAL2) before calling `public.create_organization(...)`.
5. Do not create the first platform admin row before the corresponding Supabase user exists.

### Invitation-based access

After bootstrap, create the development organization and enroll a synthetic artist from an AAL2 session. As its platform owner, call `create_invitation(target_org, invite_email, invite_role, target_artist)` with the dev organization UUID, controlled test address, least-privilege role and matching artist UUID. Use viewer for read tests, audio_engineer for recordings and model_engineer for model management. Never invite platform_owner. Use Authentication > Users > Add user > Send invitation separately for Auth access. The app calls `accept_invitations()` on sign-in. Verify both membership tables and cross-artist denial. Revoke pending invitations and remove disposable access after testing.

Required configuration:

- Public sign-up: disabled
- Invitation flow: enabled by the app using the `create_invitation`, `revoke_invitation`, and `accept_invitations` functions
- Email confirmation required before an invitation is accepted
- Invitation expiry and revocation remain enforced by SQL checks

### Private storage validation

Validate these buckets in the dev project:

- `artist-audio`
- `artist-models`
- `authorization-docs`

Check that:

- buckets are private
- anonymous access is denied
- signed URLs are short-lived
- object paths preserve artist isolation
- upload sizes and MIME types align with the hardened migration

### RLS hardening tests

Run the disposable validation script in a disposable Supabase dev instance or a local staging database clone:

- `supabase/tests/rls_hardening_tests.sql`

This script is intended to run in a disposable test environment, and it ends in a rollback. Do not run it against production.

Validate:

- active authorization passes when approved and in-date
- expired authorization fails
- revoked authorization fails
- mismatched artist authorization fails
- cross-artist reads/writes are denied
- storage reads/uploads respect authorization requirements
- MFA is enforced for sensitive writes

## 3) Render development API

Create a new Render Web Service: `evolve-ai-vocal-audio-api-dev`.

### Service configuration

- Repository: existing GitHub repo
- Branch: `milestone-3-1-security-hardening`
- Root directory: `services/audio-api`
- Build command: `pip install -r requirements.txt`
- Start command:

```bash
uvicorn app.main:app --host 0.0.0.0 --port $PORT --proxy-headers --forwarded-allow-ips='*'
```

- Python version: `3.12`
- Health check path: `/health`
- Auto-deploy: disabled until the dev service is reviewed
- Use separate environment variables from production

### Required environment variables

Do not commit actual values. Use Render secret settings.

- `APP_ENV=development`
- `SUPABASE_URL=https://cvnqdwunhibzbzutnryo.supabase.co`
- `SUPABASE_ANON_KEY=<dev-anon-key>`
- `ALLOWED_ORIGINS=<verified-dev-netlify-origin>`
- `ENABLE_POC_TEST_MODE=false`
- `POC_TEST_USER_IDS=<comma-separated UUIDs for test users only>`
- `MAX_UPLOAD_MB=50`
- `RATE_LIMIT_USER_PER_MINUTE=20`
- `RATE_LIMIT_IP_PER_MINUTE=120`
- `PYTHON_VERSION=3.12`

### CORS and security notes

- Keep CORS restricted to the development Netlify origin.
- Do not enable credentialed cross-origin access broadly.
- Prefer explicit origins only.
- Keep `/docs` and `/openapi.json` disabled outside local development.

### Test mode policy

- `ENABLE_POC_TEST_MODE` must be `false` by default for dev unless a specific test user is explicitly allow-listed.
- If test mode is enabled for development testing, it must be limited to known test accounts and non-production environment values only.
- Never enable production-style POC access on a live production site.

## 4) Netlify development application

Use the existing voice-app-dev site.

### Site configuration

- Repository: existing GitHub repo
- Branch: `milestone-3-1-security-hardening`
- Build command: `npm run build`
- Publish directory: `dist`
- Node version: `20`
- Use a dedicated development project, not the current production site

### Required environment variables

Do not commit actual values. Use Netlify environment variables.

- `VITE_SUPABASE_URL=https://cvnqdwunhibzbzutnryo.supabase.co`
- `VITE_SUPABASE_ANON_KEY=<dev-anon-key>`
- `VITE_AUDIO_API_URL=https://<dev-render-service>.onrender.com`

### Deployment configuration

- Keep this environment isolated from production
- Do not repoint or override the current production site
- Review branch deploy settings before turning on preview deploys
- Keep security headers enabled; match the repo’s `netlify.toml` configuration

## 5) End-to-end validation plan

Use synthetic or explicitly authorized test recordings only. No production artist media.

### Functional validation checklist

1. Platform administrator login
   - Sign in with the initial platform-admin account
   - Confirm email is verified
   - Confirm MFA enrollment and verification works
2. MFA enforcement
   - Confirm the user cannot perform sensitive admin actions without AAL2
3. Organization creation
   - Create a development organization with the admin account
4. Artist enrollment
   - Create at least one test artist in the organization
5. Artist authorization
   - Create and approve an authorization for the test artist
   - Validate effective-at and expires-at logic
6. Secure audio upload
   - Upload a small synthetic WAV or audio fixture
   - Confirm object storage is private and user-scoped
7. Voice library access
   - Confirm the user sees only records belonging to their artist scope
8. Authenticated Restoration Studio processing
   - Use a valid user session and MFA for a valid operation
9. Historical reference conditioning
   - Validate the app still works with historical reference inputs
10. Audio playback and export
   - Confirm playback is only available through the authorized workflow
11. Expired and revoked authorization
   - Confirm processing fails after expiration and after revoke
12. Cross-artist access prevention
   - Confirm a different artist cannot access audio, models, or jobs from another artist
13. Unauthorized API requests
   - Confirm requests without JWT, without MFA, or with mismatched artist scope are rejected
14. Audit logging
   - Verify append-only event logging is preserved

## 6) Product-owner setup checklist

Use this checklist in order:

- [ ] Confirm the repo is clean and the milestone branch is correct.
- [ ] Confirm the startup branch is not connected to production deployment automation.
- [x] Verify the existing voice-app-dev Supabase project.
- [ ] Configure email authentication and disable public registration.
- [ ] Enable TOTP MFA for the platform admin account.
- [x] Apply migrations `0001` through `0007` in order.
- [ ] Insert the first row into `public.platform_admins` once the admin user exists.
- [ ] Confirm the invitation flow is enabled and working.
- [ ] Create the Render development API service.
- [ ] Configure environment variables without exposing secrets.
- [ ] Use the existing Netlify development site and attach the dev API URL.
- [ ] Run the RLS hardening tests in a disposable/test environment.
- [ ] Validate cross-artist isolation and MFA enforcement.
- [ ] Validate a synthetic end-to-end processing flow.

## 7) Stop condition

Do not proceed to infrastructure provisioning or deployment changes without explicit product-owner approval.
