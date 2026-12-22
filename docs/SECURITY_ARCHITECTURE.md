# Security Architecture

## Security objective
Protect each artist's recordings, derived training material, voice models, authorization records, and processed outputs as high-value assets. The platform assumes credentials, devices, and networks may be compromised and therefore applies least privilege and tenant/artist isolation.

## Crown-jewel assets
- Historical master recordings and isolated vocal stems
- Current private performances
- Training datasets and embeddings
- Voice-model files and model versions
- Unreleased restored audio
- Authorization documents

These assets must never be committed to Git, stored in public buckets, or exposed through permanent public URLs.

## Trust boundaries
1. Browser application: untrusted client. Never receives service-role credentials or direct model files.
2. Supabase Auth/Postgres: identity, tenant membership, artist membership, metadata, RLS enforcement.
3. Private object storage: encrypted audio/model objects addressed by private paths.
4. Audio API: trusted processing boundary. It validates user identity, artist membership, authorization status, requested model, and asset scope before processing.
5. Model runtime: isolated service/worker. Models are invoked rather than downloaded to normal users.

## Required production controls
- MFA for privileged and artist-facing accounts
- Row-level security on every tenant/artist table
- Separate production/dev environments
- Private storage buckets only
- Short-lived signed URLs
- Server-side upload validation and file-size/type limits
- Malware scanning where applicable
- Rate limiting and brute-force protection
- Secret management outside source control
- Audit logging for login, upload, playback, processing, export, permission changes, and failed access
- Automatic access revocation when membership or authorization expires
- Backup encryption and tested recovery
- Incident response procedure

## Authorization gate
No restoration job should begin unless:
1. the user is authenticated;
2. the user has access to the artist;
3. an active artist authorization covers the requested use;
4. the requested model version is approved and tied to that authorization;
5. input and output assets resolve to the same artist scope;
6. an audit event is emitted.

## Model protection
Normal users should never receive downloadable model weights. The web app requests processing from the audio service. Higher-security deployments may use per-artist encryption keys and encrypted edge-performance packages bound to approved devices.

## Milestone 1 safety rule
Real artist material remains disabled until authentication, MFA, database RLS, private storage, signed URLs, and audit controls are configured and verified in the deployment environment.

## Model integrity after migration 0007

A model version permanently binds an artist, authorization and unique artist-prefixed object path. The composite foreign key prevents cross-artist consent. Triggers prevent moving the artist between organizations, moving the grant or rebinding the model. Register metadata before uploading. A replacement grant requires a new version and path.

Model writes and model-backed jobs and experiments lock the relevant rows FOR SHARE and check approval and wall-clock validity after waiting. Revocation can proceed after the transaction ends. Job transitions recheck the exact grant. Experiments require matching restoration consent. Authenticated model writers need organization membership, the existing artist role and AAL2. Storage policies check the exact path and grant, with approved or active status required for download. Revocation preserves metadata and audit history.

The API must continue checking the specific requested operation in authz.py. Jobs have no operation column. Never use service credentials for user downloads, as privileged reads bypass RLS. Revalidate at execution and delivery. Database checks cannot recall issued URLs or bytes already fetched. Keep signed URLs short-lived and test real expiry before release.

## Development identity and session boundaries

Only authenticated sessions can enter Security Setup. A new invitee may establish a password and verify TOTP without tenant membership. The UI queries memberships for the current UUID only. A separate is_platform_admin check allows first organization creation at AAL2. Database functions and RLS enforce access independently. Initial elevation must include an audit insert in the same transaction. Existing organization creation and membership triggers cover subsequent actions.

The development build accepts only the verified Supabase URL. Netlify CSP pins its HTTPS and WebSocket origins. Hosted audio requests stop before token access. Local requests require an explicit loopback endpoint and refuse redirects. Never promote these development settings to production.

Six [local concurrency cases](MILESTONE_3_1B_2_AUTHENTICATION_VALIDATION.md#revocation-ordering) verified both commit orders. Check active consent before dispatch, periodically while processing, and before releasing results. Cancel or quarantine work on revocation. Prefer authenticated streaming for immediate cutoff and short-lived signed URLs otherwise.
