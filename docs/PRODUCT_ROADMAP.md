# Evolve AI Vocal — Product Roadmap

| Milestone | Scope | Status |
| --- | --- | --- |
| 1 | Secure platform foundation: auth, MFA enrollment, artist isolation, private storage, audit | Complete |
| 2 | Voice Restoration POC: DSP restoration, historical reference conditioning, experiments | Complete |
| 3.1 | Security hardening and baseline stabilization | Complete pending review |
| 3.2 | Staging verification, retention/deletion workflow, server-side job pipeline (no models yet) | Planned |
| 3.3 | Model registry, training-data export and versioning, GPU worker contract | Planned |
| 3.4 | External singing voice conversion engine integration (training + inference on GPU) | Planned |
| 4 | Live Performance Mode: low-latency inference, bypass path, hardware | Planned |

## Principles
- DSP enhancement and AI singing voice conversion remain separate, clearly labeled capabilities.
- No artist voice is trained or converted without an active authorization that permits `model_training` / the specific use.
- Backend and database enforcement are authoritative; the UI only reflects them.

## Remaining requirements before AI work (Milestone 3.2+)
- Apply and verify migration 0006 on staging; run `supabase/tests/rls_hardening_tests.sql` in a disposable project.
- Server-side retention/deletion workflow for revoked authorizations (client deletion is intentionally withheld).
- Shared rate-limit store if the API is scaled beyond one instance.
- Post-upload server-side audio validation and malware scanning.
- API-written audit events for processing denials (currently server logs only).
- Job queue, GPU worker isolation, model artifact encryption and versioning.
- Licensing review of candidate singing voice conversion models (commercial-use terms, training-data terms, output restrictions) before selection.
- Pen test / threat model review for the model-handling path.
