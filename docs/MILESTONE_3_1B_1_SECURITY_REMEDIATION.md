# Milestone 3.1B.1 security remediation

On 2026-12-22, the linked development project voice-app-dev (`cvnqdwunhibzbzutnryo`) passed the database regression suite. Render remains on hold.

## Finding and repair

The original failure was `FAIL (was allowed): model consent must match artist`. The role policy in 0002 checked the destination artist. Separate foreign keys in 0001 validated each identifier independently. The API checked the requested artist, model, grant, operation and approval, but direct SQL and PostgREST writes did not inherit those checks. Job inserts in 0006 covered only part of the lifecycle.

Migration 0007 adds a composite foreign key, immutable ownership and version bindings, and locking triggers on model, job and experiment inserts and updates. These triggers also apply to ordinary service-role writes. Restrictive policies add AAL2 and exact storage consent checks while preserving historical reads. No cascading delete was added. See [architecture](SECURITY_ARCHITECTURE.md) for workflow and trust boundaries.

## Execution evidence

- Remote history matched 0001 through 0006. Preflight found zero models, violations, jobs, experiments, storage objects or users.
- A transactional rehearsal completed and rolled back. The linked dry run listed only 0007. Push succeeded and a fresh migration list matched 0001 through 0007.
- The installed [SQL suite](../supabase/tests/rls_hardening_tests.sql) reached its completion marker with assertions enabled. All 94 checks passed, including 21 row counts, 14 allowed operations, 30 expected denials, 20 SQLSTATE-specific rejections and 9 assertions. The original cross-organization case now requires SQLSTATE 23514.
- Coverage includes same-organization mismatch, reassignment, missing and inactive grants, approval, job use, experiment mismatch, service writes, role and MFA restrictions, storage, recording and audit controls. An independent active grant remained during revocation and expiry checks. The suite inspected locking reads and expiry within one transaction. A two-session revocation race remains untested.
- After rollback, counts were zero for users, platform admins, organizations, grants, invitations, models, recordings, jobs, experiments, audit events and stored objects.
- Backend pytest passed 83 of 83 with one Starlette deprecation warning. Vitest passed 6 of 6. TypeScript and the Vite build succeeded.

## Release decision

Accept the database correction. Keep Render on hold until the [Auth checklist](DEVELOPMENT_ENVIRONMENT_SETUP.md) is complete and the owner approves provisioning. Verify real TOTP, invitations, redirects, private transfers and signed URL expiry. No persistent administrator was created. Production and previous migrations were unchanged.
