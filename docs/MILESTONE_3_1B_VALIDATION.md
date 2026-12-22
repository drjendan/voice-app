# Milestone 3.1B Validation

## Development database review, 2026-12-22

[Supabase voice-app-dev](https://supabase.com/dashboard/project/cvnqdwunhibzbzutnryo) uses reference `cvnqdwunhibzbzutnryo` and URL https://cvnqdwunhibzbzutnryo.supabase.co. [Netlify voice-app-dev](https://app.netlify.com/projects/voice-app-dev/overview) already exists. Verify its published origin before configuring redirects or CORS.

Branch `milestone-3-1-security-hardening` at `87c2636821e3d7da204106a38832f3d5f3a5c644` had no tracked changes. CLI metadata was untracked. Dashboard cleanup and the official PNG remain intact.

Authenticated CLI listing and relink confirmed the development reference despite the primary branch label `production`. Remote history was empty. Public relations and functions, public/storage policies, Auth users, buckets and objects all counted zero. The linked dry run listed only 0001 through 0006 in order, without seeds or roles. Push succeeded and remote history matched all six versions.

After 0006, all 12 public tables have RLS enabled. Catalog checks found 30 foreign keys, 18 functions, 9 enabled application triggers, 24 public policies and 7 storage policies. All three expected buckets are private.

## Security findings

**Resolved by 0007.** Before remediation, the expanded rollback test failed with `FAIL (was allowed): model consent must match artist`. An owner registered model metadata for artist A using artist B's authorization. The model policy checks role and the foreign key checks existence. See [remediation evidence](MILESTONE_3_1B_1_SECURITY_REMEDIATION.md). All 94 checks passed after migration. Cross-owner model reads were denied.

The original suite passed after correcting the test helper to use ROW_COUNT for top-level modifying CTEs (initial error 0A000). It covered artist isolation, recording access, consent states, role limits, simulated AAL2, invitations, audit protection and storage metadata. The expanded suite checks SQLSTATEs for denials. The smoke file is a manual checklist. Live file transfers and signed URL lifetime remain unverified. Real TOTP passed in 3.1B.2. After testing there were zero Auth users, admins, organizations, models, objects and audit events.

## Auth follow-up

Email is enabled and auto-confirm is off. Public signup remains open. Disable new signups in development Auth, retain verified TOTP support and restrict Site URL and redirects to verified development endpoints. After owner approval invite the initial admin, confirm email, enroll MFA and bootstrap platform_admins as described in the setup guide. Invite disposable users and assign least-privilege organization and artist roles. No live invitations or role changes were made.

## Supabase development validation

- [x] New project created: `voice-app-dev`
- [x] Auth email provider enabled
- [ ] Public sign-ups disabled
- [x] Email confirmation required
- [x] Real TOTP enrollment and challenge verified on a disposable identity
- [ ] Verify the approved owner at AAL2 after invitation
- [x] Migration `0001` applied successfully
- [x] Migration `0002` applied successfully
- [x] Migration `0003` applied successfully
- [x] Migration `0004` applied successfully
- [x] Migration `0005` applied successfully
- [x] Migration `0006` applied successfully
- [x] Migration `0007` applied and verified
- [ ] Initial admin user created
- [ ] First row inserted into `public.platform_admins`
- [ ] Invitation-based access is configured
- [x] `artist-audio`, `artist-models`, and `authorization-docs` buckets are private
- [ ] Signed URLs are short-lived
- [x] `supabase/tests/rls_hardening_tests.sql` executed in a disposable environment
- [x] Cross-artist recording and model reads denied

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

- [x] Netlify project created: `voice-app-dev`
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

## 3.1B.2 follow-up

[Authentication and concurrency evidence](MILESTONE_3_1B_2_AUTHENTICATION_VALIDATION.md). Public signup remains enabled. Netlify development build variables are missing. No owner invitation or grant has been made.

## Stop condition

Production was untouched. Hold Render and deployment pending Auth validation and product-owner approval.
