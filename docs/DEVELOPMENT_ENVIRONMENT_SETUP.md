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
- Commit: `54a68a3`
- Working tree: clean
- Remote push status: not yet pushed to origin; waiting for product-owner approval before proceeding with infrastructure setup
- Deployment isolation: the repo does not indicate a production deployment connection for this branch; the Render config sets `autoDeploy: false`, and the production deployment remains a separate environment

## Target environment names

- Supabase project: `evolve-ai-vocal-dev`
- Render service: `evolve-ai-vocal-audio-api-dev`
- Netlify project: `evolve-ai-vocal-dev`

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

Create a new Supabase project named `evolve-ai-vocal-dev` in the Supabase dashboard.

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

1. Log into Supabase and create a new project named `evolve-ai-vocal-dev`.
2. Copy the project URL and anon key into a local secret manager or `.env.local` file for the development environment only.
3. In Supabase Auth, set:
   - Email provider: enabled
   - Email confirmation: required
   - Public sign-ups: disabled
   - User invites: required for organization and artist access
4. In Auth > Providers > Email, configure password sign-in.
5. In Auth > Settings, enable TOTP MFA for admin users.
6. In Supabase SQL editor, verify the database is empty before applying migrations.

### Migration order

Apply migrations in this order:

1. `0001_secure_foundation.sql`
2. `0002_auth_storage_and_writes.sql`
3. `0003_audit_and_guardrails.sql`
4. `0004_policy_hardening.sql`
5. `0005_restoration_experiments.sql`
6. `0006_security_hardening.sql`

Important dependency note:

- `0006_security_hardening.sql` depends on the objects created by earlier migrations, including organizations, artists, memberships, authorizations, audit events, storage policies, and role helpers.
- Do not run `0006` alone in a fresh project.
- Do not apply any migration to production.

### Initial platform administrator

The security migration intentionally requires a row in `public.platform_admins` before organization creation is allowed. This prevents a deadlock in a fresh dev project.

Required sequence:

1. Create an initial authenticated user in Supabase Auth for the platform owner.
2. Confirm the user email and enable MFA.
3. In the Supabase SQL editor, insert the first row into `public.platform_admins`:

```sql
insert into public.platform_admins (user_id)
select id
from auth.users
where email = 'your-platform-admin@example.com';
```

4. The user must have an MFA session (AAL2) before calling `public.create_organization(...)`.
5. Do not create the first platform admin row before the corresponding Supabase user exists.

### Invitation-based access

The hardened flow uses invitations rather than open self-registration.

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
- `SUPABASE_URL=https://<dev-project>.supabase.co`
- `SUPABASE_ANON_KEY=<dev-anon-key>`
- `ALLOWED_ORIGINS=https://evolve-ai-vocal-dev.netlify.app`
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

Create a separate Netlify site: `evolve-ai-vocal-dev`.

### Site configuration

- Repository: existing GitHub repo
- Branch: `milestone-3-1-security-hardening`
- Build command: `npm run build`
- Publish directory: `dist`
- Node version: `20`
- Use a dedicated development project, not the current production site

### Required environment variables

Do not commit actual values. Use Netlify environment variables.

- `VITE_SUPABASE_URL=https://<dev-project>.supabase.co`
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
- [ ] Create the `evolve-ai-vocal-dev` Supabase project.
- [ ] Configure email authentication and disable public registration.
- [ ] Enable TOTP MFA for the platform admin account.
- [ ] Apply migrations `0001` through `0006` in order.
- [ ] Insert the first row into `public.platform_admins` once the admin user exists.
- [ ] Confirm the invitation flow is enabled and working.
- [ ] Create the Render development API service.
- [ ] Configure environment variables without exposing secrets.
- [ ] Create the Netlify development site and attach the dev API URL.
- [ ] Run the RLS hardening tests in a disposable/test environment.
- [ ] Validate cross-artist isolation and MFA enforcement.
- [ ] Validate a synthetic end-to-end processing flow.

## 7) Stop condition

Do not proceed to infrastructure provisioning or deployment changes without explicit product-owner approval.
