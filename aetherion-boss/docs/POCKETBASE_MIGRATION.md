# PocketBase retirement plan

**Decision (owner, 2026-12-04):** Aetherion BOSS replaces PocketBase completely. PostgreSQL is the only system of record;
Aetherion Sentinel owns identity, sessions, MFA, encryption, isolation and audit. There is no permanent parallel backend.

## What exists today (audited repository `hugosolishcbpo7-beep/Student-Loans-Solutions`)

| Branch | Head | Notes |
|---|---|---|
| `main` | `58e7ebe` | 1 commit past the merge base: `0009_auth_proof_hardening.sql` (PIN/TOTP/recovery hardening) |
| `feature/aetherion-first-party-core` | `9f6e53b` | 98 commits past the merge base; `apps/web` + `apps/pocketbase` (live login, CRM and signing still use PocketBase) |
| `aetherion/boss-sunstudio-postgres` | new | this project, preserved under `aetherion-boss/` |

PocketBase collections (from `apps/pocketbase/pb_migrations`): `users` (+`role`, `phone`, `phone_verified`), `leads`,
`agreements` (legacy: plaintext `token`), `agreement_packets`, `agreement_audit_events`, `agreement_email_outbox`,
`app_sessions`, `auth_challenges`, `user_mfa`, plus System Designer foundation collections.

## Data mapping (implemented: `legacy-migration/pocketbase/importer.ts` — isolated, not loaded by the application)

| PocketBase | Aetherion (PostgreSQL) | Notes |
|---|---|---|
| `users` | `users` + `user_roles` in the Solis Holdings tenant | admin → `tenant_admin`, member → `staff`. Existing e-mail ⇒ linked, **never overwritten**. bcrypt hash kept as `legacy-bcrypt$…` and replaced by Argon2id on the first successful login (audited as `password.upgraded_from_legacy`). Accounts without a usable hash cannot log in until reset. |
| `user_mfa` (TOTP enabled) | `users.mfa_required = true` | TOTP secrets are encrypted with PocketBase's key and are not copied; users complete Aetherion's PIN MFA. |
| `leads` | `leads` (Student Loans Solutions business) + note activity + follow-up task | Name split into first/last; original status, loan type, balance range, employment, message and contact consent kept in `custom`. `In review` → `contacted`, `Closed` → `lost` (original value preserved). Original timestamps preserved. |
| `agreements` (legacy) | encrypted evidence document + lead timeline entry | Original body (legal text) preserved verbatim inside the encrypted evidence. **Plaintext signing tokens are dropped**; unsigned agreements get a "re-send through the Agreement Center" task. |
| `agreement_packets` + `agreement_audit_events` | encrypted evidence document (fields, signatures, events in order with their original hashes) + draft/signed PDFs in the encrypted document store | Missing files are reported, never invented. |
| `app_sessions`, `auth_challenges` | not migrated | Ephemeral. Every PocketBase session ends at cut-over. |
| anything else with data | left untouched, listed in the report | No silent loss. |

Every imported row is recorded in `legacy_import_map` with a sha256 fingerprint (platform-only under RLS). Re-runs import
nothing twice. `verifyImport` proves each source record maps to a live target and has not changed since import.

Tested in `tests/pocketbase-import.test.ts` (8 tests, real PostgreSQL, PocketBase-shaped SQLite fixture): dry run writes
nothing; full import; tokens never stored and evidence encrypted at rest; legal text preserved; legacy passwords work and are
upgraded; wrong passwords and missing hashes are refused; migrated TOTP users must pass MFA; idempotent re-run; verification
detects changed sources; bookkeeping is invisible to tenant users.

## Cut-over runbook (requires owner authorization at steps 3 and 6)

1. Back up PocketBase: stop it, copy `pb_data/` (database **and** `storage/`), and keep the copy offline.
2. Back up Aetherion: `npm run backup` (encrypted, restore-verified).
3. **Dry run** on a copy: `npm run legacy:pocketbase:import -- <copy>/data.db <copy>/storage --dry-run`. Review the report.
4. Freeze PocketBase writes (maintenance page on the old app).
5. Import: `npm run legacy:pocketbase:import -- <copy>/data.db <copy>/storage`.
6. Verify: `npm run legacy:pocketbase:verify -- <copy>/data.db` must report `ok: true`. Spot-check leads, agreements and logins.
7. Point the public routes (`/login`, `/crm`, `/sign/*`, inquiry form) at Aetherion. Re-send any open legacy agreements.
8. Keep PocketBase read-only for a defined rollback window (proposal: 14 days), then archive `pb_data` encrypted and remove
   `apps/pocketbase`, its scripts and the PocketBase client code from `apps/web`.

## Integration into the existing repository (next engineering step)

`aetherion-boss/` is a preservation step, not the final layout. The plan is to make Aetherion the `apps/` backend + web
client, port the public marketing pages (`home`, `privacy`, inquiry form → `POST /api/public/inquiries` creating leads),
reconcile `main`'s `0009_auth_proof_hardening` intent with Sentinel's PIN/MFA (already covering single-channel, 3-minute,
5-attempt, single-use PINs), then delete `apps/pocketbase` after step 8 above.
