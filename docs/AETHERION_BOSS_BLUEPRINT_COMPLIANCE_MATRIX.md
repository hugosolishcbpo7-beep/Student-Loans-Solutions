# Aetherion BOSS — Blueprint Compliance Matrix

Baseline: `docs/AETHERION_BOSS_MASTER_BLUEPRINT.md` (with the 2026-12-05 owner decision retiring PocketBase).
Branch: `aetherion/boss-sunstudio-postgres`. Application: `aetherion-boss/` (Express + PostgreSQL 16 + React).
Assessed: 2026-12-05. Supplements (does not replace) `aetherion-boss/docs/AETHERION_FUNCTIONAL_COMPLETION_AUDIT.md`,
which used a looser standard.

**Status definitions** (strict):

| Status | Meaning |
|---|---|
| VERIFIED | Implemented and covered by automated tests against real PostgreSQL (no mocks of database, signing, PDF, encryption or authorization) that pass locally and in CI (`.github/workflows/aetherion-boss.yml`). |
| IMPLEMENTED | Code exists and was exercised manually (browser/API) but lacks automated acceptance coverage for the requirement as written. |
| PARTIAL | Some of the requirement is built and tested; named parts are missing. |
| NOT IMPLEMENTED | No implementation. |
| BLOCKED | Cannot be completed without an external decision, provider, credential, source document or approval. |

No requirement is marked PRODUCTION-VERIFIED: nothing from this branch has been deployed.

## Summary

| Status | Count |
|---|---|
| VERIFIED | 10 |
| IMPLEMENTED | 2 |
| PARTIAL | 24 |
| NOT IMPLEMENTED | 8 |
| BLOCKED | 5 |
| **Total requirements tracked** | **49** |

## Matrix

### §2–4 Organization, BPO, architecture

| ID | Requirement | Implementation | Tables / migrations | Tests | Status | Evidence / remaining |
|---|---|---|---|---|---|---|
| BP-2.1 | Portfolio of operating identities | `core.routes.ts` tenant structure, businesses | `tenants`, `businesses`, `departments`, `teams` (001) | `isolation.test.ts`, `business.test.ts` | PARTIAL | Businesses per tenant work. Legal entities as a separate concept do not exist (no `legal_entities` table). |
| BP-2.2 | Distinct legal entity / brand / unit / campaign concepts | businesses, BPO campaigns | 001, 005 | `workforce-bpo.test.ts` | PARTIAL | Legal entity and brand are not modelled separately from business. |
| BP-2.3 | Portfolio and tenant boundaries | RLS on every business table; `withTenant` | all migrations (`FORCE ROW LEVEL SECURITY`) | `isolation.test.ts`; cross-tenant checks in client-file, crm-modules, intake, esign-acceptance | VERIFIED | Cross-tenant reads/writes return 404 across CRM, agreements, intake, billing. |
| BP-3 | BPO Help Center & external-client delivery | `workforce.routes.ts` (BPO clients, campaigns, queues), BPO client portal | 005 | `workforce-bpo.test.ts` | PARTIAL | Billable services, client invoicing and campaign profitability not built. |
| BP-4.1 | First-party architecture, no third-party backend | `aetherion-boss/` on PostgreSQL; PocketBase removed (Appendix A) | 001–013 | CI `aetherion-boss.yml` | VERIFIED | Appendix A. |
| BP-4.3 | Data-domain boundaries | module routers per domain | — | module test files | IMPLEMENTED | No formal domain-contract tests. |

### §5–6 Finance and payments

| ID | Requirement | Implementation | Tables / migrations | Tests | Status | Evidence / remaining |
|---|---|---|---|---|---|---|
| BP-5.1a | Revenue/expense records, double-entry ledger | `finance/service.ts` | `ledger_accounts`, `journal_entries`, `journal_lines`, `payments`, `payment_events` (001) | `finance-sentinel.test.ts` | VERIFIED | Balanced postings, idempotency, payment state machine. |
| BP-5.1b | Invoices, credit notes, receipts, AR/AP | — | — | — | NOT IMPLEMENTED | |
| BP-5.1c | Fees and settlements (debt programs) | `crmops.routes.ts` billing, `clientfile.routes.ts` | `settlement_offers` (009, 011, 012) | `crm-modules.test.ts` | VERIFIED | Earned → eligible → recorded → verified (four-eyes) → collected → reconciled through payments + ledger. |
| BP-5.1d | Tax classification, intercompany, cost attribution, auditor access, exports | auditor role | — | — | PARTIAL | Auditor read-only role only. |
| BP-5.2 | Legal-entity / profitability / consolidated reporting | — | — | — | NOT IMPLEMENTED | Depends on BP-2.1. |
| BP-5.3 | Currency integrity | single-currency guard in `createPayment` | `ledger_accounts.currency` | `hardening.test.ts` | PARTIAL | Mixing currencies refused (verified); multi-currency books and FX records not built. |
| BP-5.4 | Separate fund flows per entity | — | — | — | NOT IMPLEMENTED | Needs legal entities + merchant accounts. |
| BP-6.2 | Provider-independent Payment Core | internal payments + ledger | 001 | `finance-sentinel.test.ts` | PARTIAL | Registry, provider configuration, orchestration not built. |
| BP-6.3/6.5/6.7 | Provider adapters, webhooks, recurring billing | — | — | — | BLOCKED | No provider approved (§6.10). |
| BP-6.4 | Normalized transaction lifecycle | `TRANSITIONS` in `finance/service.ts` | `payments`, `payment_events` | `finance-sentinel`, `crm-modules` | PARTIAL | No provider references, legal entity or merchant fields. |
| BP-6.6 | Refunds, disputes, reconciliation | refund/dispute states with approval; ledger reconciliation | 001 | `finance-sentinel.test.ts` | PARTIAL | No provider reconciliation. |
| BP-6.8 | No raw card numbers / CVV | agreement prohibited fields; debts last-4; bank accounts encrypted | 004, 009, 011 | `agreements`, `client-file`, `crm-modules` | VERIFIED | Card numbers refused; account numbers encrypted, masked, audited reveal. |

### §7 Module catalog

| ID | Requirement | Implementation | Tables / migrations | Tests | Status | Evidence / remaining |
|---|---|---|---|---|---|---|
| BP-7.1 | CRM & customer accounts | `business.routes.ts`, `clientfile.routes.ts`, `crmops.routes.ts`, `intake.routes.ts`; `CRM.tsx`, `ClientFile.tsx` | 001, 007, 009–013 | `cases-crm`, `client-file`, `crm-modules`, `intake`, `business` | PARTIAL | Leads, client files, accounts, cases, activities, assignment, consent, audit verified. No opportunity entity. |
| BP-7.2 | Multi-company portfolio management | tenants/businesses | 001 | `isolation.test.ts` | PARTIAL | See BP-2.1. |
| BP-7.3 | BPO client & campaign management | `workforce.routes.ts` | 005 | `workforce-bpo.test.ts` | PARTIAL | See BP-3. |
| BP-7.4a | Templates, versioned, hashed source | `agreements/service.ts` `importTemplate` | `agreement_templates` (004) | `agreements.test.ts` | VERIFIED | Source SHA-256 verified; 25-page PDF. |
| BP-7.4b | Packets, frozen content, encrypted values | `createPacket` | `agreement_packets` | `agreements.test.ts` | VERIFIED | Snapshot hash; values encrypted and masked. |
| BP-7.4c | Signer identity, consent, capture, hashed one-time links, expiry, revocation, replay, concurrency | `signerConsent`, `signerSign` (row-locked state re-check) | `agreement_signers` | `agreements`, `esign-acceptance` | VERIFIED | Appendix D. |
| BP-7.4d | Signing order | `countersign` requires all client signers first | — | `esign-acceptance` | PARTIAL | Fixed client → company order verified; configurable multi-signer order not built. |
| BP-7.4e | Evidence, hash chain, signed PDF integrity, certificate | `appendEvent`, `verifyEvents`, `finalizeIfComplete`, `readDocument` | `agreement_events` | `agreements`, `esign-acceptance` | VERIFIED | PDF hash = packet record = completion event; altered file refused; chain verifies. |
| BP-7.4f | Signature placement fidelity | `pdf.ts` `stampAgreement` | — | page and mark counts only | PARTIAL | Visual placement not machine-verified; needs review against the approved legal source. |
| BP-7.4g | Delivery, reminders, failure visibility | encrypted outbox (held locally) | `outbox_messages` | outbox assertions | BLOCKED | No SMTP/SMS provider authorized; nothing is sent or claimed as sent. Retries/reminders not built. |
| BP-7.4h | Legacy `agreements` preservation | PocketBase importer (isolated) | 006 | `pocketbase-import.test.ts` (sample data) | BLOCKED | Needs the production `pb_data` copy and owner approval. |
| BP-7.4i | Approved source legal packet (24-page DOCX vs 25-page PDF) | — | — | — | BLOCKED | Owner/legal must supply the approved source; no pages or coordinates are invented. |
| BP-7.5 | Client Portal | `portal.routes.ts`, `clientfile.routes.ts`, `Portals.tsx` | 005, 009 | `academy-portals`, `client-file`, `esign-acceptance` | PARTIAL | Profile, documents, agreements + signed PDF, messages, program, offer approval verified. Invoices and payment history not built. |
| BP-7.6 | Workforce Assurance | `workforce.routes.ts` | 005 | `workforce-bpo.test.ts` | PARTIAL | Activity tracking, disclosed screenshots, desktop agent not built. |
| BP-7.7 | Team communication | — | — | — | NOT IMPLEMENTED | Only staff ↔ client portal messages. |
| BP-7.8 | Email & webmail | encrypted outbox | `outbox_messages` | various | PARTIAL | No mailbox connection or sending. |
| BP-7.9 | SMS/MMS | `crmops.routes.ts` SMS (outbox; history without content) | 011, 012 | `crm-modules.test.ts` | PARTIAL | No provider; no opt-out/consent registry. |
| BP-7.10 | Dialer & contact center | — | — | — | NOT IMPLEMENTED | |
| BP-7.11 | Live call monitoring | — | — | — | NOT IMPLEMENTED | |
| BP-7.12 | QA & Call Intelligence | QA scorecards | 005 | `workforce-bpo.test.ts` | PARTIAL | Scorecards only. |
| BP-7.13 | Local speech-to-text | — | — | — | NOT IMPLEMENTED | |
| BP-7.14 | Workflow automation | `designer/workflows.ts` | 001 | `designer.test.ts` | PARTIAL | No scheduled triggers; retries run in-request. |
| BP-7.15 | Analytics & reporting | executive dashboard, CRM reports | — | `executive`, `crm-modules` | PARTIAL | No data lineage or export controls. |
| BP-7.16 | Licensing & subscriptions | — | — | — | NOT IMPLEMENTED | |
| BP-7.17 / §8 | System Designer | `designer/service.ts`, `Designer.tsx` | 001 | `designer.test.ts` | PARTIAL | Draft/validate/publish/rollback, entities, forms, workflows verified; layout/pipeline/template designers incomplete. |
| BP-7.18 | Backup & recovery | `ops/backup.ts` | `backup_runs` (005) | `backup.test.ts` (CI; needs `pg_dump`) | PARTIAL | Encrypted DB backup, signed manifest and verified restore pass in CI. File-asset coverage and recovery objectives not verified here. |
| BP-7.19 | Integrations & offline | intake API, Sun Studio gateway | 003, 013 | `intake`, `sunstudio` (stub) | PARTIAL | Intake verified; offline sync not built. |
| BP-7.20 / §17 | Sentinel: identity, MFA, sessions, authorization, encryption, audit | `auth/*`, `sentinel/*`, `keyguard.ts` | 001, 002, 008, 011 | `identity`, `account-security`, `finance-sentinel`, `hardening` | VERIFIED | Argon2id, server sessions, MFA + recovery codes, RLS, AES-256-GCM, hash-chained audit, key guard (server and CLI). |
| BP-17.4/17.8 | Key Management Vault, secrets management | file key ring + guard | 011 | `hardening.test.ts` | PARTIAL | No envelope/KMS or secret-rotation service. |
| BP-11 | Shared design system, 3D, reduced motion | `client/src/three/*`, `styles.css` | — | manual browser checks | IMPLEMENTED | No automated visual/accessibility regression suite. |
| BP-SS | Sun Studio integration | `sunstudio/gateway.ts` (contract) | 003 | `sunstudio.test.ts` (stub only) | BLOCKED | Sun Studio at `D:\AI` exposes only Mission Control `/api/status`, `/api/health`, `/api/integrations` (not running); no Helios/CHRONOS API exists yet. Not claimed operational. |

## Appendix A — PocketBase removal verification (release blocker G)

Commands (repository root):

```
git grep -l -i -E "pocketbase|pb_data|PB_URL|VITE_POCKETBASE|pb_hooks|pb_migrations" -- .
grep -ci pocketbase bun.lock aetherion-boss/package-lock.json        → 0 / 0
ls node_modules/pocketbase ; ls apps/web/node_modules/pocketbase     → not present (fresh bun install)
(cd aetherion-boss && npm ls pocketbase)                             → (empty)
git grep -n -i pocketbase -- .github                                 → no matches
git ls-files | grep -iE "dockerfile|compose|\.env"                   → ops/postgres/docker-compose.yml (PostgreSQL only); .env.example files have no PocketBase variables
```

Removed: `apps/pocketbase/` (25 files); the website's PocketBase client, auth, CRM, signing, realtime handler and password
reset (44 files, commit `dfc792e`); the `pocketbase` npm package; PocketBase lint rules; PocketBase error parsing in
`use-form-submission.ts`; PocketBase API URL patterns in `plugins/horizons-runtime/client.ts` (commit `2c7ee31`).

Removed in the retirement milestone (see `docs/POCKETBASE_RETIREMENT.md`): the competing website database layer
`apps/web/db/` (12 migrations, role script) and `apps/web/src/platform/` (pool, migration runner, identity and lead
repositories, 7 tests), `apps/web/scripts/verify-db-role.mjs`, `ops/postgres/provision-roles.sql`, the website `pg`
dependency, and the PocketBase importer commands in the ops CLI. The operational scan is `scripts/check-no-pocketbase.sh`
and runs in both workflows.

| Remaining reference | Classification | Reason |
|---|---|---|
| `aetherion-boss/legacy-migration/pocketbase/` (`importer.ts`, `cli.ts`), `package.json` (`legacy:pocketbase:*`), `migrations/006_legacy_pocketbase_import.sql`, `tests/pocketbase-import.test.ts`, `docs/POCKETBASE_MIGRATION.md` | LEGACY MIGRATION ONLY | Isolated one-time utility reading a copied `pb_data/data.db` (SQLite, read-only). Not imported by the server, client, ops CLI or website (enforced by the scan). Kept until the import is reconciled and approved. |
| `aetherion-boss/server/src/auth/service.ts` (comment) | LEGACY MIGRATION ONLY | Imported accounts keep their bcrypt hash until first login, then are rehashed with Argon2id. |
| `.gitignore` (`apps/pocketbase/pb_data/`) | LEGACY MIGRATION ONLY | Safeguard so a local copy of customer data is never committed. |
| `aetherion-boss/server/src/modules/intake.routes.ts`, `013_public_intake.sql`, `client/src/pages/Tenants.tsx`, `tests/intake.test.ts` | DOCUMENTATION ONLY | Comments stating first-party code replaces PocketBase; no executable use. |
| `README.md`, `aetherion-boss/README.md`, `docs/*.md`, `ops/postgres/README.md` | DOCUMENTATION ONLY | History and migration documentation; the master blueprint records the retirement decision. |
| `apps/web` (all files) | — | No mentions remain. |
| — | ACTIVE DEPENDENCY | **None found.** |

## Appendix B — Encryption key dependency inventory (part C)

| Stored value | Key purpose | Location | Detected by `encryptedDataInventory()` |
|---|---|---|---|
| Client SSN | data (AES-256-GCM, AAD `ssn:<lead>`) | `leads.ssn_enc` | Yes (catalog `*_enc`) |
| Client bank account number | data (AAD `bank:<id>`) | `client_bank_accounts.account_enc` | Yes |
| Outbox email/SMS bodies | data (AAD `outbox:<recipient>`) | `outbox_messages.body_enc` | Yes |
| Agreement packet values | data (AAD `agreement:<packet>`) | `agreement_packets.values_enc` | Yes |
| Phone-enrollment target | data (AAD `phone:<user>`) | `pin_challenges.target_enc` | Yes |
| Stored documents (templates, uploads, signed PDFs) | file (AAD `doc:<tenant>:<id>`) | files under `STORAGE_DIR` | Yes (`documents` rows) |
| Database backups + manifest HMAC | backup | `BACKUP_DIR` | Yes (`backup_runs` succeeded) |
| MFA recovery codes | pin (HMAC-SHA256) | `mfa_recovery_codes.code_hash` | Yes (unused codes) |
| Login / phone-verification PINs | pin (HMAC-SHA256) | `pin_challenges.pin_hash` | No, by design: 3-minute lifetime; losing the pin key invalidates only pending PINs. |
| Signing, portal-activation, session, intake tokens | none (SHA-256 of a random token) | `*token_hash`, `intake_keys.key_hash` | Not key-dependent |

Recorded-fingerprint behaviour: the fingerprint covers all four v1 key files and is recorded only after `initKeys()` has
created any missing keys, so a recorded fingerprint always describes a complete ring. On later starts, a missing or
different key file changes the fingerprint and startup is refused, even if no current data uses that key, because a ring
that changes after recording is never expected. Before a fingerprint exists (fresh install or upgrade), a missing key is
accepted only when no existing data depends on that purpose (for example, a seed that stored only documents has only the
file key). The server and the ops CLI both run the guard; key generation is then locked for the process.

## Appendix C — Website workflow (`aetherion-first-party-core.yml`) (part D)

- History: manual run <https://github.com/hugosolishcbpo7-beep/Student-Loans-Solutions/actions/runs/47497576275>
  **failed** at "Apply first-party database migrations" (`role "aetherion_owner" does not exist`); later steps were
  **skipped**. The migrations it applied belonged to `apps/web/db`, a second PostgreSQL design whose only live use was
  `/api/health/ready`.
- Resolution: every capability of `apps/web/db` was accounted for in Aetherion BOSS (see `docs/POCKETBASE_RETIREMENT.md`),
  the health check now probes Aetherion, and the layer was removed. The workflow now runs the operational PocketBase
  scan, a frozen-lockfile install, the website tests, typecheck, lint, production build and a bundle inspection, and runs
  on this branch when website files change.

## Appendix D — E-signature acceptance coverage (part B)

| Scenario | Test |
|---|---|
| Client signing with valid consent | `agreements.test.ts`, `esign-acceptance.test.ts` |
| Signing without consent | `agreements.test.ts` (`consent_required`) |
| Wrong client name | `agreements.test.ts` (`name_mismatch`) |
| Wrong company signer name | `esign-acceptance` "Signing order and company signer identity" |
| Unassigned company user countersigning | `agreements.test.ts`, `esign-acceptance` (403) |
| Company countersigning before the client | `esign-acceptance` (`client_signature_required`) |
| Signing a voided packet (link opened before the void) | `esign-acceptance` |
| Signing an expired packet/link | `agreements.test.ts`, `esign-acceptance` |
| Signing after link revocation | `esign-acceptance` |
| Reusing a completed signing link | `agreements.test.ts`, `esign-acceptance` |
| Simultaneous signing requests | `esign-acceptance` (exactly one succeeds) |
| Simultaneous void and signing | `esign-acceptance` (no signature event after the void) |
| Missing required signature points | `agreements.test.ts`, `esign-acceptance` |
| Invalid and oversized signature images | `esign-acceptance` |
| PDF generation failure and rollback | `esign-acceptance` (countersign rolls back; recovers afterwards) |
| Signature placement and date stamping | PARTIAL: marks per point and page count verified; visual coordinates not machine-verified (BP-7.4f) |
| Completed customer PDF retrieval | `esign-acceptance` (portal copy = staff copy; others refused) |
| Cross-tenant access | `esign-acceptance` |
| Event-chain integrity after completion | `esign-acceptance` (`verifyEvents`); tamper detection in `agreements.test.ts` |
| Server restart during an incomplete workflow | `esign-acceptance` (a fresh app instance completes the packet) |

Consent wording: the completion certificate records the SHA-256 of the exact consent text (`ESIGN_CONSENT`) the signer
accepted. That is evidence of what was shown, not a claim of legal sufficiency; legal review remains required.
