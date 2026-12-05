# PocketBase Retirement — Aetherion BOSS

**Decision (2026-12-05): PocketBase is permanently retired. PostgreSQL is the sole database and backend persistence
layer.** There is no PocketBase fallback, optional backend, feature flag or secondary database.

- **Single application entry point:** `aetherion-boss/server/src/index.ts` (`npm start`), serving the API and the
  built client from one process.
- **Single migration system:** `aetherion-boss/server/migrations/*.sql` (`npm run migrate`, as `aetherion_owner`).
- **Public website (`apps/web`):** no database. It forwards `/login`, `/crm` and `/sign/:token` to Aetherion
  (`AETHERION_PUBLIC_URL`), posts inquiries to the Aetherion intake API (`AETHERION_URL` + `AETHERION_INTAKE_KEY`), and
  reports ready when Aetherion's `/api/health` answers.

## 1. PostgreSQL replacement for every retired PocketBase capability

| Retired PocketBase capability | First-party PostgreSQL implementation | Evidence (real PostgreSQL tests) |
|---|---|---|
| PocketBase runtime / workspace (`apps/pocketbase`) | Aetherion server process (`server/src/index.ts`) | smoke test in CI; `tests/resilience.test.ts` |
| JS SDK, browser and server clients | Aetherion REST API (`/api/*`) called by the Aetherion client; the website uses `fetch` to the intake API | bundle inspection (CI) |
| Users, password credentials | `users` (Argon2id; imported bcrypt hashes rehashed on first login) — `server/src/auth/service.ts` | `identity.test.ts` |
| Sessions | hashed session tokens, HTTP-only cookie — `auth/service.ts` | `identity.test.ts` |
| MFA, recovery | PIN challenges (email/SMS, HMAC, 3 min, 5 attempts), recovery codes — `auth/service.ts`, `auth/account.ts` | `identity.test.ts`, `account-security.test.ts` |
| Collection rules / access control | roles and permissions (`auth/permissions.ts`), tenant membership, forced row-level security (`db/pool.ts` `withTenant`) | `isolation.test.ts`, `academy-portals.test.ts` |
| CRM leads, customers, cases, activities, follow-ups | `modules/business.routes.ts`, `cases.routes.ts`, `clientfile.routes.ts`, `crmops.routes.ts` | `business.test.ts`, `cases-crm.test.ts`, `client-file.test.ts`, `crm-modules.test.ts` |
| Public inquiries (`leads` collection writes) and consent | `modules/intake.routes.ts` + migration `013` (hashed `aik_` keys, rate limit, audit, consent recorded) | `intake.test.ts`; browser run (section 5) |
| Agreements, signature packets, signer links, audit evidence | `modules/agreements/` (locked state checks, hash-chained events, signed PDF hash) | `agreements.test.ts`, `esign-acceptance.test.ts` |
| Files (`pb_data/storage`) and metadata | `modules/documents/store.ts` (AES-256-GCM encrypted, versioned, hashed) | `business.test.ts`, `esign-acceptance.test.ts` |
| Realtime subscriptions | tenant-scoped Server-Sent Events `GET /api/events/stream` (`events/bus.ts`) | `resilience.test.ts` (realtime) |
| Notifications, jobs, outbox | designer workflows (notify, tasks, approvals, retries — `modules/designer/workflows.ts`), encrypted local outbox (`outbox_messages`), backup scheduler | `designer.test.ts`, `crm-modules.test.ts`, `backup.test.ts` |
| Hooks (`pb_hooks`) and migrations (`pb_migrations`) | server modules and `server/migrations` | — |
| Admin UI, configuration | Platform/tenant administration and System Designer (`modules/platform.routes.ts`, `modules/designer/`) | `designer.test.ts`, `workforce-bpo.test.ts` |
| Environment variables (`POCKETBASE_URL` etc.) | none; Aetherion uses `DATABASE_OWNER_URL`, `DATABASE_APP_URL`, `AETHERION_KEY_DIR`, `STORAGE_DIR` | operational scan |

## 2. Files changed and removed in this milestone

Removed:
- `apps/web/db/` — 12 SQL migrations and `provision-roles.sql` (a second PostgreSQL design; its CI migration step never
  succeeded and no deployment of it is recorded).
- `apps/web/src/platform/` — pool, migration runner, tenant transactions, identity and lead repositories, 7 tests.
- `apps/web/scripts/verify-db-role.mjs`; `ops/postgres/provision-roles.sql`; `db:migrate` / `db:verify` scripts and
  the `pg` / `@types/pg` dependencies of the website (`bun.lock` updated).

Every capability of the removed layer exists in Aetherion (identity → `auth/`, leads → CRM + intake, tenant
transactions/RLS → `db/pool.ts`, System Designer → `modules/designer/`, agreements → `modules/agreements/`). It had no
live route other than the readiness check, which now probes Aetherion.

Changed:
- `aetherion-boss/server/src/ops/pocketbase-import.ts` → moved to `aetherion-boss/legacy-migration/pocketbase/importer.ts`
  with its own `cli.ts` and `tsconfig.json`; the ops CLI (`server/src/ops/cli.ts`) no longer references it.
- `aetherion-boss/package.json` — `legacy:pocketbase:import` / `legacy:pocketbase:verify`; typecheck covers the utility.
- `aetherion-boss/server/src/db/pool.ts` — pool `'error'` listener and 5 s connect timeout (see section 5).
- `apps/web/server.ts`, `apps/web/src/routes/api.health.ready.ts`, three website comments.
- `ops/postgres/` — README, `.env.example` and compose file now set up Aetherion's own roles (`npm run setup`).
- `.github/workflows/aetherion-boss.yml`, `.github/workflows/aetherion-first-party-core.yml` (now the website workflow).
- New: `scripts/check-no-pocketbase.sh`, `aetherion-boss/tests/resilience.test.ts`, this document.

## 3. Remaining migration-only PocketBase code and why it remains

| Item | Why it remains |
|---|---|
| `aetherion-boss/legacy-migration/pocketbase/` | Moves PocketBase data into PostgreSQL and proves the result (`verify`). Reconciliation of production data has not happened (section 4). Not imported by the application; the scan enforces this. |
| `tests/pocketbase-import.test.ts` | Tests the utility against a synthetic SQLite export and real PostgreSQL. |
| `server/migrations/006_legacy_pocketbase_import.sql` | Creates `legacy_import_map`, the record-by-record reconciliation evidence. It is an applied migration; removing applied migrations breaks the migration history. After approval it can be superseded by a migration that drops the table once its evidence is archived. |
| bcrypt verification in `auth/service.ts` | Imported accounts keep their PocketBase bcrypt hash until first login, then are rehashed with Argon2id. Needed until every imported account has signed in or been reset. |

Removal plan after approval: delete `legacy-migration/`, `tests/pocketbase-import.test.ts` and the two
`legacy:pocketbase:*` scripts; add a migration archiving and dropping `legacy_import_map`; remove the bcrypt path once
no `legacy-bcrypt$` hashes remain.

## 4. Data preservation and reconciliation status

- **Not in Git:** no commit on any branch contains a `pb_data` path or a `.db` file (`git log --all -- '*pb_data*'` is
  empty); `.gitignore` keeps it that way.
- **Not on this development computer:** a read-only search of drives C: and D: for any `pb_data` folder and any
  `pocketbase` / `pocketbase.exe` binary found none.
- **Therefore not yet done:** export, record counts, reconciliation of users, leads, agreements, packets, audit events
  and attachments, and the discrepancy report. They require the original production `pb_data` (database and
  `storage/`), which must come from the production host.
- **Procedure when it is provided** (no production data is imported or modified without approval):
  1. Copy `pb_data` to secure storage; record SHA-256 of `data.db` and every storage file; never modify the original.
  2. `npm run legacy:pocketbase:import -- <copy>/data.db <copy>/storage --dry-run` against a restored scratch
     database → record counts and what would be created.
  3. With approval: run without `--dry-run` into the target database, then
     `npm run legacy:pocketbase:verify -- <copy>/data.db` → proves every source row maps to a live target with the
     same fingerprint and reports missing or changed rows (the discrepancy report).
  4. Signature evidence: packet audit events are imported with their original hashes; signed PDFs are stored encrypted
     with their SHA-256 recorded.

## 5. Verification (actual results)

Local runs are on this development computer against PostgreSQL 16.16. GitHub Actions results are reported separately
with their run links.

| Check | Command / method | Local result |
|---|---|---|
| Operational scan | `bash scripts/check-no-pocketbase.sh` | PASS — zero runtime, SDK, service, startup-script, API or application imports. Negative control: the same pattern flags 21 files at `dfc792e^` (before removal). |
| Clean install | fresh copy of the tree; `npm ci` (aetherion-boss), `bun install --frozen-lockfile` (root) | both exit 0; `pocketbase` and website `pg` not installed |
| Typecheck / lint | `npm run typecheck`, `npm run lint`; website `bun run typecheck`, `bun run lint` | pass / pass (0 warnings, 0 errors) |
| Aetherion tests | `npm test` | 191 passed; 6 backup tests failed only because `pg_dump` is not installed on this computer (they run in CI); `workforce-bpo` worker crashed from low memory and passed 12/12 alone |
| Outage and recovery | `tests/resilience.test.ts` | First run **failed**: the server process exited when PostgreSQL connections dropped (unhandled pool `'error'`). Fixed in `db/pool.ts`; now passes: survives, health 503, structured error, recovers without restart |
| Realtime | `tests/resilience.test.ts` | passes: event delivered to the same tenant only |
| Website tests | `bun run test` | 4/4 pass |
| Production builds | `npm run build`; website `bun run build` | pass; no `pocketbase`, `/api/collections/` or `pb_data` in `client/dist` or `dist/apps/web` |
| Production startup | Aetherion `NODE_ENV=production npm start`; website `node server.ts` | Aetherion health 200 (PostgreSQL 16.16); website ready 200 (Aetherion available); nothing listening on 8090 |
| Browser network inspection | Chrome DevTools: website → inquiry → Advisor login → Aetherion sign-in → CRM | requests only to the website, Aetherion, and the website's image/font hosts; realtime is `/api/events/stream`; the inquiry appeared as CRM lead (source `website`) |

## 6. Remaining blockers

- Production `pb_data` (database and storage) is required for export, reconciliation and the discrepancy report.
- Owner approval is required before any import into a production database and before removing the migration utility.
- Production hosting values (`AETHERION_URL`, `AETHERION_PUBLIC_URL`, `AETHERION_INTAKE_KEY`, `PUBLIC_BASE_URL`).
