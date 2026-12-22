# Milestone 3.1B.2 authentication validation

Development only, 2026-12-22. Branch `milestone-3-1-security-hardening` started at `633853932f513e8229f31fe73b3ce0053275dd73`. Only CLI scratch metadata was untracked. Linked voice-app-dev reference `cvnqdwunhibzbzutnryo` matched migrations 0001 through 0007. No remote schema changes.

## Live Auth evidence

- Email is enabled and auto-confirm is off. **Open signup is still enabled.** The denial requirement fails configuration review. No unsolicited signup email was sent. In Authentication > Sign In / Providers, turn off Allow new users to sign up, retain Confirm email and save. Verify disable_signup is true and test a controlled registration for signup_disabled before inviting the owner.
- Anonymous sign-in returned anonymous_provider_disabled. Keep it off.
- Generated invitation links without sending mail. Supabase accepted a single-use invite token and confirmed the synthetic account. Password setup and password sign-in produced AAL1. The organization RPC denied AAL1 for missing MFA. A real authenticator enrollment, challenge and verification produced AAL2. The non-admin identity still failed organization creation for insufficient permission.
- Invalid access and revoked refresh tokens were rejected. The client expiry boundary was tested with synthetic timestamps. Natural hosted token expiry, actual inbox delivery and full browser onboarding remain untested.
- Removed both disposable identities. Read-back showed zero users, sessions, MFA factors, platform admins, organizations, models, jobs, experiments, storage objects and application audit rows. Supabase can retain its own authentication logs.

## Development origins and configuration

Netlify confirmed https://voice-app-dev.netlify.app. The site's primary, milestone branch and dev contexts returned no VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY or VITE_AUDIO_API_URL. Set the first two to https://cvnqdwunhibzbzutnryo.supabase.co and its public client key using Netlify project settings before an approved build. Leave the API blank. Never add service credentials to Vite. No deployment or remote environment edit was performed.

In Supabase Authentication > URL Configuration use Site URL `https://voice-app-dev.netlify.app`. Permit only `https://voice-app-dev.netlify.app/` and `http://127.0.0.1:5173/`. A generated link accepted the local root and substituted the development site for an unrelated HTTPS destination. Review the full allowlist manually for stale entries and wildcards. The SDK detects the session at the root. /login and /security-setup are internal routes. No callback or user-supplied next URL is needed.

## Owner onboarding

1. Wait for explicit invitation approval. Confirm the development build is served at the intended return URL and signup is closed. In development Authentication > Users > Add user > Send invitation, use the privately approved owner email only. No account was created for the owner during this milestone.
2. Open the email personally. Verify the destination, accept the invitation and check the confirmed email and UUID in Auth. Stop on any mismatch.
3. At /security-setup save a unique password using a password manager. Keep all secrets private.
4. Choose Enroll authenticator, scan the QR privately and select Verify MFA with the current code. Sign out, sign back in and complete the existing factor challenge. Confirm AAL2.
5. Obtain separate approval for elevation. In the verified development SQL editor substitute the confirmed UUID and approved email below. Record the operator and approval in the change log. This single statement grants and audits together. Require exactly one returned event. Zero means stop and investigate.

```sql
with granted as (
  insert into public.platform_admins(user_id)
  select u.id from auth.users u
  where u.id = '<confirmed-uuid>'::uuid
    and lower(u.email) = lower('<approved-email>')
    and u.email_confirmed_at is not null
    and exists (select 1 from auth.mfa_factors f where f.user_id=u.id
                and f.factor_type='totp' and f.status='verified')
    and not exists (select 1 from public.platform_admins)
  on conflict do nothing returning user_id
)
insert into public.audit_events(event_type,resource_type,resource_id,result,metadata)
select 'platform_admin.bootstrap','platform_admin',user_id::text,'success',
       jsonb_build_object('operator',session_user) from granted
returning id,resource_id,occurred_at;
```

6. Refresh the session and verify is_platform_admin() under the owner's session. Require MFA for /organizations. With approval create the first synthetic organization, verify its platform_owner membership and organization.created audit event, and confirm a separate viewer cannot create organizations. Platform administration alone supplies no artist membership. Follow the [invitation procedure](DEVELOPMENT_ENVIRONMENT_SETUP.md#invitation-based-access) for scoped users.

## Revocation ordering

The remote scratch schema approach was rejected because it would commit fixtures without integrated cleanup. Used a disposable loopback PostgreSQL 17.12 cluster instead. Loaded the foundation tables with stub Auth dependencies, the experiment table and the unmodified 0007 integrity function and triggers. Two actual PostgreSQL clients ran at READ COMMITTED with synthetic grants. This isolates trigger locking from hosted RLS.

For each of model INSERT, model UPDATE and processing job INSERT, hold session A open after the first write. Start B's competing statement and verify A is listed by pg_blocking_pids(B) before committing A. With revocation first, B waited then failed with 23514. With the operation first, it succeeded and revocation waited until commit. In all six cases a fresh attempt after revocation failed with 23514. The local cluster was stopped and deleted.

Recheck consent at dispatch, during long jobs and before output release. Cancel or quarantine unauthorized results. Revocation cannot terminate running work or recall signed URLs. Minimize URL lifetime and use a reauthorizing download proxy where immediate cutoff is required.

## Validation and release decision

94 hosted SQL assertions, 6 local concurrency cases, 83 backend tests and 10 frontend tests passed with zero failures. One Starlette deprecation warning. TypeScript and Vite build passed. Real Auth observations above are separate. Hold Render pending signup closure, allowlist review, Netlify setup, owner approval, browser onboarding and signed URL validation.

## Development deployment checkpoint, 2026-12-22

This checkpoint supersedes the earlier signup and missing-variable findings. Public signup and anonymous login were rejected, email confirmation was required, and a disposable identity reached AAL2. Both approved redirect roots worked and an unrelated destination fell back to development. Netlify build variables matched the development project and public client key.

The three commits through c5cb978527a28fe01c4bc4f76ddd9b4e4d05820f were pushed to milestone-3-1-security-hardening. GitHub CI passed. Netlify published this exact revision to https://voice-app-dev.netlify.app. The protected site tracks a separate branch. Live HTTP checks confirmed the login, setup and organization routes, matching PNG bytes, dashboard content, development-only Supabase CSP and connectivity, empty audio endpoint and absence of processing routes. Visual and signed-in owner checks remain pending.

Supabase accepted one invitation for the approved owner. Email confirmation was pending at send time. No administrator grant was made. Verify the identity and current AAL2 session before executing the audited grant. Keep Render on hold.

## Owner bootstrap, 2026-12-22

Supersedes the invitation checkpoint. One invited identity matched the privately approved address. The server confirmed email verification, a verified TOTP factor and an unexpired AAL2 session linked to that factor with a non-revoked refresh token. No previous platform administrator or bootstrap event existed.

The restricted grant transaction locked platform_admins, repeated the eligibility checks and inserted one administrator and one platform_admin.bootstrap success event (199, 22:46:08 UTC). Independent read-back matched the event resource to the owner. A rollback test using simulated AAL2 claims for the verified UUID exercised is_platform_admin, create_organization, owner membership and organization.created. Final counts were one user, one platform administrator, one bootstrap event and zero organizations.

The UI correction uses the platform administrator RPC separately from tenant memberships. Root and organization administration require AAL2 for platform administrators. Roleless users see pending authorization. An invitation callback marks password setup pending for that user in browser storage, without storing callback tokens. The marker survives reload and clears after successful password setup; it does not apply to a different user or a returning user who completed setup.

Regression results were 94 hosted rollback checks, 83 backend tests and 18 frontend tests passing. TypeScript and Vite passed. The backend reported a Starlette deprecation warning. Router tests rendered the app with simulated identities for platform administrator, organization owner, artist and pending access. The browser-storage marker test covers reload, a different user and completion. These tests did not inspect the owner's browser. Confirm the hosted root, Organizations and Security Setup after publishing the UI correction. Do not repeat the bootstrap.

## UI deployment verification, 2026-12-22

The UI revision `97f57b64cafda90201701dee23b6ab0b6715a237` passed both GitHub CI jobs and was published by Netlify to https://voice-app-dev.netlify.app from `milestone-3-1-security-hardening`. The development site returned the configured development-only Supabase CSP, and the published official logo matched the repository bytes.

In the signed-in owner's browser, the AAL2 session displayed the Platform Administrator Dashboard, Organizations and Security Setup navigation, without artist navigation. Organizations displayed the creation control; no organization was created. Security Setup showed one verified factor and no invitation password form. Other role experiences were tested with simulated identities, not separate live accounts. No production, Render or Milestone 3.2 changes were made.
