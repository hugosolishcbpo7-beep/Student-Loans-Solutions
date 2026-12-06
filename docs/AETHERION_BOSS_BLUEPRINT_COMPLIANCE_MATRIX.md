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
| VERIFIED | 18 |
| IMPLEMENTED | 4 |
| PARTIAL | 25 |
| NOT IMPLEMENTED | 5 |
| BLOCKED | 2 |
| **Total requirements tracked** | **54** |

## Matrix

### §2–4 Organization, BPO, architecture

| ID | Requirement | Implementation | Tables / migrations | Tests | Status | Evidence / remaining |
|---|---|---|---|---|---|---|
| BP-2.1 | Portfolio of operating identities | `portfolio.routes.ts`, Portfolio page; tenant structure, businesses | `legal_entities`, `entity_relationships` (016); `tenants`, `businesses`, `departments`, `teams` (001) | `portfolio.test.ts` (8 tests), `isolation.test.ts`, `business.test.ts` | VERIFIED | Legal entities are configured explicitly (no entities are pre-created from business names). Passes locally and in CI run 47604860918 (221/221). |
| BP-2.2 | Distinct legal entity / brand / unit / campaign concepts | legal entities; businesses = brands with an explicit operating entity; departments = units; campaigns | 001, 005, 016 | `portfolio.test.ts` (8 tests), `workforce-bpo.test.ts` | VERIFIED | Brand → entity assignment is explicit and audited and never moves past records; ownership/control/management with effective dates, no cycles, ≤ 100 % ownership. Passes locally and in CI run 47604860918 (221/221). |
| BP-2.3 | Portfolio and tenant boundaries | RLS on every business table; `withTenant` | all migrations (`FORCE ROW LEVEL SECURITY`) | `isolation.test.ts`; cross-tenant checks in client-file, crm-modules, intake, esign-acceptance | VERIFIED | Cross-tenant reads/writes return 404 across CRM, agreements, intake, billing. |
| BP-3 | BPO Help Center & external-client delivery | `workforce.routes.ts` (BPO clients, campaigns, queues), BPO client portal | 005 | `workforce-bpo.test.ts` | PARTIAL | Billable services, client invoicing and campaign profitability not built. |
| BP-4.1 | First-party architecture, no third-party backend | `aetherion-boss/` on PostgreSQL; one migration system; CI guard `scripts/check-no-pocketbase.sh` (Appendix A) | 001–014 | CI `aetherion-boss.yml`, website workflow | VERIFIED | Appendix A. |
| BP-4.3 | Data-domain boundaries | module routers per domain | — | module test files | IMPLEMENTED | No formal domain-contract tests. |

### §5–6 Finance and payments

| ID | Requirement | Implementation | Tables / migrations | Tests | Status | Evidence / remaining |
|---|---|---|---|---|---|---|
| BP-5.1a | Revenue/expense records, double-entry ledger | `finance/service.ts` | `ledger_accounts`, `journal_entries`, `journal_lines`, `payments`, `payment_events` (001) | `finance-sentinel.test.ts` | VERIFIED | Balanced postings, idempotency, payment state machine. |
| BP-5.1b | Invoices, credit notes, receipts, AR/AP | `invoices.routes.ts` (drafts, issue, void, credit notes/vendor credits, receipts/bill payments, aging); invoice-linked payments in `finance/service.ts`; Invoices & Bills page | `invoices`, `invoice_lines`, `invoice_counters`, `payments.invoice_id` (018) | `invoices.test.ts` (5 tests); `invoice-documents.test.ts` (3 tests) | VERIFIED | Per legal entity and currency; gap-free numbering per entity; accrual postings (AR/revenue/sales tax, expense/AP); issued documents locked by the database; voids by reversal only; receipts never recognise revenue twice; refunds of invoice-linked payments refused in favour of credit notes; entity-scoped access applies. Invoice PDFs (migration 019): generated and stored (encrypted, SHA-256) at issue, locked by the database, drafts only as watermarked previews; customer invoices can be emailed with the stored PDF attached through the configured SMTP provider, with delivery status and audit evidence. Not built: jurisdiction tax rules (tax is a per-line rate). Core invoicing passes locally and in CI run 47614060248 (230/230); the PDF/email tests pass locally (3/3) and in CI run 47616138165 (26/26 files, 233/233 tests). Live email: Appendix I. |
| BP-5.1c | Fees and settlements (debt programs) | `crmops.routes.ts` billing, `clientfile.routes.ts` | `settlement_offers` (009, 011, 012) | `crm-modules.test.ts` | VERIFIED | Earned → eligible → recorded → verified (four-eyes) → collected → reconciled through payments + ledger. |
| BP-5.1d | Tax classification, intercompany, cost attribution, auditor access, exports | entity-scoped finance access (`entity_access_grants`, `entityScope`/`assertCanPost`), intercompany flag on payments, brand attribution of journal entries | 016, 017 | `portfolio-access.test.ts` (4 tests), `portfolio.test.ts` | PARTIAL | Built: auditors/accountants limited to granted entities (read or post; enforced on every read and posting path; never the general book); intercompany marking; cost/revenue attribution to brand. Not built: tax classification by jurisdiction, financial exports. Known gap: Mission Control dashboards still show tenant-wide payment counts to scoped users. |
| BP-5.2 | Legal-entity / profitability / consolidated reporting | entity books, consolidated view, profitability (`/portfolio/profitability`) | 016, 017 | `portfolio.test.ts`, `portfolio-access.test.ts` (4 tests) | PARTIAL | Built: each entity's own book; derived consolidated view per currency (no conversion; intercompany listed, not eliminated); profitability by entity × brand × vertical with margin and period. Not built: campaign-level profitability (payments are not linked to campaigns), consolidation/elimination rules (need accounting design). |
| BP-5.3 | Currency integrity | single-currency guard in `createPayment` | `ledger_accounts.currency` | `hardening.test.ts` | PARTIAL | Mixing currencies refused (verified); multi-currency books and FX records not built. |
| BP-5.4 | Separate fund flows per entity | payments carry their legal entity (explicit or from the brand); postings go only to that entity's book; DB refuses cross-book journal lines | 016 | `portfolio.test.ts` (8 tests) | PARTIAL | Built: entity attribution, per-book currency, intercompany flag. Not built: merchant accounts per entity (no payment provider connected). |
| BP-6.2 | Provider-independent Payment Core | internal payments + ledger | 001 | `finance-sentinel.test.ts` | PARTIAL | Registry, provider configuration, orchestration not built. |
| BP-6.3/6.5/6.7 | Provider adapters, webhooks, recurring billing | — | — | — | BLOCKED | No provider approved (§6.10). |
| BP-6.4 | Normalized transaction lifecycle | `TRANSITIONS` in `finance/service.ts` | `payments`, `payment_events` | `finance-sentinel`, `crm-modules` | PARTIAL | No provider references, legal entity or merchant fields. |
| BP-6.6 | Refunds, disputes, reconciliation | refund/dispute states with approval; ledger reconciliation | 001 | `finance-sentinel.test.ts` | PARTIAL | No provider reconciliation. |
| BP-6.8 | No CVV ever; card numbers only under the owner decision of 2026-12-06 (§6.8) | `clientservice.routes.ts` payment cards (Luhn, expiry, CVV refused, encrypted number bound to the card id, masked responses, `crm.pii` + reason reveal, erase on removal); bank accounts encrypted; debts last-4 | 004, 009, 011, 021 | `client-service.test.ts`, `agreements`, `client-file`, `crm-modules` | VERIFIED | Requirement revised by the owner: the full card number is stored encrypted and printed on the signed agreement; the CVV is refused by the API and has no column. Passes locally (full local run 2026-12-06: 234 passed; the only 6 failures are the backup tests, which need pg_dump, not installed locally) and in CI run 47630373226 (29/29 files, 245/245 tests). Processor vaulting (Stripe, Mercado Pago, Clip) not built: needs the owner's processor account. PCI DSS obligations accepted by the owner. |

### §7 Module catalog

| ID | Requirement | Implementation | Tables / migrations | Tests | Status | Evidence / remaining |
|---|---|---|---|---|---|---|
| BP-7.1 | CRM & customer accounts | `business.routes.ts`, `clientfile.routes.ts`, `crmops.routes.ts`, `intake.routes.ts`; `CRM.tsx`, `ClientFile.tsx` | 001, 007, 009–013 | `cases-crm`, `client-file`, `crm-modules`, `intake`, `business` | PARTIAL | Leads, client files, accounts, cases, activities, assignment, consent, audit verified. No opportunity entity. |
| BP-7.1b | Client file: Monthly Budget Analysis, debts system fields, Enrollment Plan | `ClientPrograms.tsx` (`BudgetAnalysis`, `DebtsBoard`, `EnrollmentPlan`); `clientfile.routes.ts` (`PUT /crm/clients/:id/budget-form`, debt fields, enrollment `plan_key` / `custom_dates`, `PATCH /crm/enrollments/:id/dates`); System Designer → Enrollment Plans | 022 | `client-programs.test.ts` | IMPLEMENTED | Budget: fixed income/expense form, Expense %, DTI (current debt payments ÷ income), Cash Flow, Save / Clear / Export CSV. Debts: whose debt, third-party account, last payment, summons, POA / summons / court / discovery dates, Enrolled / Not Enrolled, totals, column chooser, CSV export. Enrollment: configurable base plans and custodial accounts, program snapshot, custom payment dates on creation and afterwards (only scheduled payments; order enforced). Live run: Appendix K. Passes locally (2026-12-06: 231 passed in the full run; the only failures are the 6 backup tests that need pg_dump; two files whose Windows worker process crashed were re-run separately and passed 24/24); CI pending. |
| BP-7.1c | Student Loan Programs (repayment-plan comparison) | `finance/repayment.ts` (estimator), `loanprograms.routes.ts`, Loan Programs tab, Client Snapshot, "Retrieve Loans and Programs" | `client_loan_programs` (023) | `loan-programs.test.ts` | IMPLEMENTED | Estimates for Standard, Graduated, Extended Fixed/Graduated, PAYE, IBR, IBR for new borrowers and ICR from the federal loans on file and the household (assumptions shown with every result; HHS 2025 poverty guidelines); manual programs for official Loan Simulator figures and plans not modelled (e.g. RAP); the active program fills the service agreement's Section 2. These are estimates, not official amounts. Live run: Appendix K. Passes locally (2026-12-06: 231 passed in the full run; the only failures are the 6 backup tests that need pg_dump; two files whose Windows worker process crashed were re-run separately and passed 24/24); CI pending. |
| BP-7.2 | Multi-company portfolio management | Portfolio page (entities, brands → entity, ownership, finance access, books, profitability, consolidated) | 016, 017 | `portfolio.test.ts`, `portfolio-access.test.ts` (4 tests), `isolation.test.ts` | PARTIAL | Built: see BP-2.1/2.2/5.1d/5.2, including delegated entity-scoped finance access. Not built: projects; delegated access for non-finance modules. |
| BP-7.3 | BPO client & campaign management | `workforce.routes.ts` | 005 | `workforce-bpo.test.ts` | PARTIAL | See BP-3. |
| BP-7.4a | Templates, versioned, hashed source | `agreements/service.ts` `importTemplate` | `agreement_templates` (004) | `agreements.test.ts` | VERIFIED | Source SHA-256 verified; 25-page PDF. |
| BP-7.4b | Packets, frozen content, encrypted values | `createPacket` | `agreement_packets` | `agreements.test.ts` | VERIFIED | Snapshot hash; values encrypted and masked. |
| BP-7.4c | Signer identity, consent, capture, hashed one-time links, expiry, revocation, replay, concurrency | `signerConsent`, `signerSign` (row-locked state re-check) | `agreement_signers` | `agreements`, `esign-acceptance` | VERIFIED | Appendix D. |
| BP-7.4d | Signing order | `countersign` requires all client signers first | — | `esign-acceptance` | PARTIAL | Fixed client → company order verified; configurable multi-signer order not built. |
| BP-7.4e | Evidence, hash chain, signed PDF integrity, certificate | `appendEvent`, `verifyEvents`, `finalizeIfComplete`, `readDocument` | `agreement_events` | `agreements`, `esign-acceptance` | VERIFIED | PDF hash = packet record = completion event; altered file refused; chain verifies. |
| BP-7.4f | Signature placement fidelity | `pdf.ts` `stampAgreement` | — | page and mark counts only | PARTIAL | Visual placement not machine-verified; needs review against the approved legal source. |
| BP-7.4g | Delivery, reminders, failure visibility | `ops/delivery.ts` (SMTP via the business's own mail server, retries with backoff, provider answer recorded); `npm run mail:test` | `outbox_messages` delivery evidence (015) | `esign-workflow` (real SMTP conversation: accepted → Sent; 550 refusal → never Sent) | PARTIAL | Email delivery and failure visibility work and were proven live through Hostinger (Appendix E). Not built: reminders; SMS (no provider). |
| BP-7.4j | Student Loans Solutions workflow end to end: website application → client record → agreement bound to that record → email → public signing link → signature → preserved PDF → CRM status → admin retrieval | `intake.routes.ts`, `createPacket` (server-side client-record binding), `sendPacket`, `ops/delivery.ts`, `signerSign`, `countersign`, packet detail/retrieval | 013, 015 | `esign-workflow` (6 tests); live run (Appendix E) | VERIFIED | Passes locally and in CI run 47604860918 (221/221). Website cannot collect SSN/DOB/fees by design; staff complete them in the prefilled agreement. |
| BP-7.4k | CRM agreement status on the client record (Draft, Pending Signature, Sent, Signed, Declined, Expired, Voided) | `syncLeadAgreement` on every transition; CRM list column; client file badge and timeline | `leads.agreement_status` (015) | `esign-workflow` | VERIFIED | "Sent" only after the mail server accepted the message. Passes locally and in CI run 47604860918 (221/221). |
| BP-7.4l | Client decline; automatic expiry | `signerDecline` (`POST /sign/:token/decline`), `expireStalePackets` (delivery worker) | `agreement_packets.declined_at` (015) | `esign-workflow` | VERIFIED | Links stop working; events and audit recorded. Passes locally and in CI run 47604860918 (221/221). |
| BP-7.4i | Approved source legal packet | `installSlfTemplate` (installs the current version, retires older ones); `npm run agreements:install` | `agreement_templates` (004) | `agreement-template.test.ts`, `agreements.test.ts` | VERIFIED | Owner supplied the agreement to use on 2026-12-06 (25-page PDF, SHA-256 `06a7c435…`); pages 2–25 match the earlier PDF in text and position, so the field map was reused. Older versions are retired; existing packets keep their own document. The PDF's own text still says "Student Loan Solutions" / "Student Loan Services" in places (see `aetherion-boss/docs/AGREEMENT_CENTER.md`); the platform does not edit the owner's legal text. Passes locally and in CI run 47630373226 (29/29 files, 245/245 tests). |
| BP-7.4m | Service agreement generated from the CRM | `clientservice.routes.ts` (`agreement-data` readiness check, `POST /crm/clients/:id/agreement` generate + send); client file Agreement Info, Credit Cards and Docs tabs | `client_service_info`, `client_payment_cards` (021) | `client-service.test.ts` | VERIFIED | All 46 agreement fields come from the client record (profile, agreement information, primary payment card, federal loans on file, latest case); required gaps block sending and are listed with links; sensitive values masked in the CRM, full in the encrypted packet and signed PDF. Live run: Appendix J. Passes locally and in CI run 47630373226 (29/29 files, 245/245 tests). |
| BP-7.5 | Client Portal | `portal.routes.ts`, `clientfile.routes.ts`, `Portals.tsx` | 005, 009 | `academy-portals`, `client-file`, `esign-acceptance` | PARTIAL | Profile, documents, agreements + signed PDF, messages, program, offer approval verified. Invoices and payment history not built. |
| BP-7.6 | Workforce Assurance | `workforce.routes.ts` | 005 | `workforce-bpo.test.ts` | PARTIAL | Activity tracking, disclosed screenshots, desktop agent not built. |
| BP-7.7 | Team communication | — | — | — | NOT IMPLEMENTED | Only staff ↔ client portal messages. |
| BP-7.8 | Email & webmail | encrypted outbox; `ops/delivery.ts` (SMTP); client file Emails tab (`POST/GET /crm/clients/:id/emails`) | `outbox_messages` (015) | `client-service.test.ts`, `esign-workflow`, `invoice-documents` | PARTIAL | Sending to clients from the CRM through the business's mail server works, with provider-confirmed status (live: Appendix J). Not built: reading the mailbox (inbound/webmail), templates, attachments from the Emails tab. |
| BP-7.9 | SMS/MMS | `crmops.routes.ts` SMS (outbox; history without content) | 011, 012 | `crm-modules.test.ts` | PARTIAL | No provider; no opt-out/consent registry. |
| BP-7.10 | Dialer & contact center | — | — | — | NOT IMPLEMENTED | |
| BP-7.11 | Live call monitoring | — | — | — | NOT IMPLEMENTED | |
| BP-7.12 | QA & Call Intelligence | QA scorecards | 005 | `workforce-bpo.test.ts` | PARTIAL | Scorecards only. |
| BP-7.13 | Local speech-to-text | — | — | — | NOT IMPLEMENTED | |
| BP-7.14 | Workflow automation | `designer/workflows.ts` | 001 | `designer.test.ts` | PARTIAL | No scheduled triggers; retries run in-request. |
| BP-7.15 | Analytics & reporting | executive dashboard, CRM reports | — | `executive`, `crm-modules` | PARTIAL | No data lineage or export controls. |
| BP-7.16 | Licensing & subscriptions | — | — | — | NOT IMPLEMENTED | |
| BP-7.17 / §8 | System Designer | `designer/service.ts`, `Designer.tsx`, `components/CustomFields.tsx`, `nav.ts` | 001, 020 | `designer.test.ts`, `customization.test.ts` | PARTIAL | Draft/validate/publish/rollback, entities, forms, workflows verified. Added: Modules & Fields (custom fields in sections on Leads and Accounts, server-validated, list columns) and Tabs (rename/regroup/reorder/hide per tenant or role); passes locally and in CI run 47630373226 (29/29 files, 245/245 tests). Still incomplete: pipeline/status designer for built-in modules, document-template designer, field-level permissions. |
| BP-7.18 | Backup & recovery | `ops/backup.ts` | `backup_runs` (005) | `backup.test.ts` (CI; needs `pg_dump`) | PARTIAL | Encrypted DB backup, signed manifest and verified restore pass in CI. File-asset coverage and recovery objectives not verified here. |
| BP-7.19 | Integrations & offline | intake API, Sun Studio gateway | 003, 013 | `intake`, `sunstudio` (stub) | PARTIAL | Intake verified; offline sync not built. |
| BP-7.20 / §17 | Sentinel: identity, MFA, sessions, authorization, encryption, audit | `auth/*`, `sentinel/*`, `keyguard.ts` | 001, 002, 008, 011, 014 | `identity`, `account-security`, `password-reset`, `resilience`, `finance-sentinel`, `hardening` | VERIFIED | Argon2id only, server sessions, self-service password reset (hashed single-use token, sessions revoked), MFA + recovery codes, RLS, AES-256-GCM, hash-chained audit, key guard (server and CLI). |
| BP-17.4/17.8 | Key Management Vault, secrets management | file key ring + guard | 011 | `hardening.test.ts` | PARTIAL | No envelope/KMS or secret-rotation service. |
| BP-11 | Shared design system, 3D, reduced motion | `client/src/three/*`, `styles.css` | — | manual browser checks | IMPLEMENTED | No automated visual/accessibility regression suite. |
| BP-SS | Sun Studio integration | `sunstudio/gateway.ts` (contract) | 003 | `sunstudio.test.ts` (stub only) | BLOCKED | Sun Studio at `D:\AI` exposes only Mission Control `/api/status`, `/api/health`, `/api/integrations` (not running); no Helios/CHRONOS API exists yet. Not claimed operational. |

## Appendix A — PocketBase retirement (decision record)

Owner decisions, 2026-12-05: PocketBase is permanently retired, and the retired system held no real customer records,
so no data migration is required. BP-7.4h (legacy agreements preservation) is withdrawn for that reason.

Removed across the branch: `apps/pocketbase/` and every PocketBase client, auth, CRM, signing and realtime path in
`apps/web` (commits `dfc792e`, `2c7ee31`); the competing website database layer `apps/web/db`, `apps/web/src/platform`
and its scripts (`a9ba58d`); and finally the one-time importer (`aetherion-boss/legacy-migration/`), its test, migration
`006_legacy_pocketbase_import.sql` (tables dropped by `014`, which refuses if they hold rows), the bcrypt compatibility
path and the `bcryptjs` dependency (accounts are Argon2id only; anything else must use password reset), and all
PocketBase operational, migration and milestone documents.

Enforcement: `scripts/check-no-pocketbase.sh` runs first in both workflows and fails on any PocketBase dependency,
import, API call, configuration or service; on any mention outside this decision record, the master blueprint's
decision note and the guard itself; on any SQL migration outside `aetherion-boss/server/migrations`; and on any
database driver, ORM or hosted-backend package outside `aetherion-boss`.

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
- Resolution: every capability of `apps/web/db` was accounted for in Aetherion BOSS (Appendix A),
  the health check now probes Aetherion, and the layer was removed. The workflow now runs the operational backend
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

## Appendix E — Student Loans Solutions e-signature: live end-to-end run (2026-12-05)

Environment: local test copy of `aetherion-boss` (production mode, PostgreSQL 16.16) and the public website (`apps/web`,
production build), email through the business's own Hostinger mailbox (`smtp.hostinger.com:465`, TLS). Test identity:
**Testclient Eversign-E2E** using the business's own mailbox `info@studentloanssolutions.com` — no real client was contacted.
All values entered by staff were marked TEST (test SSN 987-65-4321, test address, test fees).

| Step | Evidence |
|---|---|
| Provider check (`npm run mail:test`) | Hostinger `250 2.0.0 OK`; message `<5b80943b-3e5f-034b-bb61-be8a3d1c9194@studentloanssolutions.com>` found in INBOX (UID 11). A first attempt failed with `535 Authentication failed` and was recorded as a failure, not as sent. |
| Application submission | Website form → `POST /api/inquiries` → Aetherion intake → client record `557eb08c-…` (source `website`). |
| Agreement population | Client file → "Prepare Service Agreement" → form prefilled from the record; name and email read-only (server also enforces). Packet `91158bde-0bfe-4f55-87c6-9eb456e75ba0`; CRM **Draft**. |
| Email delivery | "Issue signing link" → Hostinger `250 2.0.0 OK ids=d54032f0f11811f19e5bbc24111db075`, message `<5db6b559-a0e8-01f3-8796-996f71e28d09@studentloanssolutions.com>`; arrived in INBOX (UID 15) with the client's name and personal link; CRM **Pending Signature → Sent**. The link was not displayed to staff. |
| Signing link | Opened in a separate browser profile with no login: disclosures, 25-page masked PDF, consent, 10 required sections signed (2 optional left unsigned), typed name and drawn signature; CRM **Signed**. |
| Preservation | Company countersignature → `completed`; signed PDF 612,442 bytes; SHA-256 `839f12f79882b0d7e34047837aa662006cfb34cb59e0a012624d5ff11f371b76` — the file downloaded by the administrator hashes to exactly this value. |
| Audit | Event chain intact (17 events: created, link issued, email delivered, viewed, consent, 11 signature marks, completed); CRM timeline Draft → Pending Signature → Sent → Signed. |
| Access control | Re-used link, forged link, tampered link: 401. Staff packet, signed PDF and CRM without a login: 401. |

## Appendix F — Legal Entity and Portfolio Architecture: UI run (2026-12-05)

Local test copy, production mode, migration 016 applied to an existing database (existing accounts, payments and
agreements kept). All entities below are TEST data created through the Portfolio page.

| Step | Result |
|---|---|
| Create two legal entities through the form | "TEST Parent Holdings LLC" (tax ID shown only as `•••• 0123`) and "TEST Student Loan Services LLC", each with its own USD book. |
| Ownership | Parent owns 100 % of the subsidiary — recorded; subsidiary *controls* parent — refused: "This relationship would create an ownership/control cycle". |
| Brand → entity | "Student Loans Solutions" assigned to the subsidiary; message confirms past records stay in their book. |
| Payment from the Finance page | New "Book" selector (General book + both entities); TEST-PORTFOLIO-001 $499.00 recorded into the subsidiary's book, authorized, captured. |
| Entity books | Subsidiary: revenue $499.00, trial balance balanced; parent: $0. |
| Consolidated view | USD: 2 books, revenue $499.00; per-entity rows separate; basis text states nothing is merged or converted. |
| Defect found and fixed | Relationship form defaulted to the UTC date (showed "future" in the evening); now uses the local date. |

## Appendix G — Entity-scoped finance access and profitability: UI run (2026-12-05)

Migration 017 applied to the existing test database (journal entries are immutable and were not modified; older payment
postings are attributed to their brand through the payment). On the Portfolio page: the new "Finance access" tab granted
read access on "TEST Student Loan Services LLC" to a bench user with a recorded purpose, listed it, then revoked it (kept
under "Revoked grants"). The "Profitability" tab showed the TEST payment as "Not attributed to a brand" (it was recorded
against the entity only), $499.00 revenue, 100 % margin, with the basis text stating that currencies are never converted.

## Appendix H — Invoices and AR/AP: UI run (2026-12-05)

On the Invoices & Bills page, in the book of "TEST Student Loan Services LLC" (TEST data): a customer invoice with two lines
(one at 7.25 % tax) previewed $559.00 + $36.18 = $595.18 and was issued as INV-000001; a $200.00 receipt left $395.18 open;
a $20.00 credit note was issued as CN-000001, leaving $375.18 open. The entity's book then showed AR $1,074.18, revenue
$1,038.00 and sales tax payable $36.18 (including an earlier $499.00 TEST payment) — matching a hand calculation; the
receipt correctly posts only when it settles. Tenant reconciliation: balanced, no missing postings. Aging: $375.18 current.

## Appendix I — Invoice PDF and email: live delivery run (2026-12-05)

Migration 019 applied to the existing test database. TEST invoice INV-000001 (issued before PDFs existed) received its
PDF once, on first use (2,155 bytes, SHA-256 `26dfad98…fee3dbf`); repeated downloads returned the same file. From the
invoice drawer, "Send with PDF" emailed it to the business's own mailbox `info@studentloanssolutions.com` through the
configured Hostinger SMTP server; the delivery row turned "delivered" only after the server accepted the recipient. The
message was then found in that mailbox's INBOX (UID 16, subject "Invoice INV-000001 from TEST Student Loan Services LLC")
with the attachment `INV-000001.pdf`; the downloaded attachment's SHA-256 equals the stored `document_sha256` byte for
byte. No client received this email; all data is TEST data. Local suite at this point: typecheck and lint clean; 203
tests passed, 6 failed (`backup.test.ts`, `pg_dump` not installed on this machine — these pass in CI).

## Appendix J — Client file: agreement data, payment card, email and CRM-generated agreement: live run (2026-12-06)

Bench (local PostgreSQL, Hostinger SMTP), TEST data only, client "Layout Uitest (TEST)" with the owner's own mailbox as its email:

| Step | Result |
|---|---|
| Agreement Info tab filled through the UI (loan summary, ID, employer, household, references, fee $999.00 split into 3 drafts) | Saved; ID shown as `••••4567` |
| Credit Cards tab: Debit, issuer, Visa test number 4111 1111 1111 1111, 12/29; billing address pre-filled from the client | Saved, shown `•••• •••• •••• 1111`; Reveal with a reason returned the full number |
| Docs tab readiness | 46/46 fields from the CRM, no required gaps |
| Generate & send for signature | Packet created from agreement v3; signing email status "delivered"; Hostinger INBOX UID 17 "Please review and sign: Student Loans Solutions — Service Agreement Packet — Layout Uitest (TEST)" |
| Staff preview PDF | Page 3 shows the full SSN (900-12-3456, test value) and ID; page 13 shows card type, cardholder, full card number, expiry and billing address at their labels; page 15 shows the three drafts |
| Emails tab: message to the client | Status "Delivered"; Hostinger INBOX UID 18 "CRM email test (TEST) — please ignore" |

## Appendix K — Budget, debts, enrollment and loan programs: live run (2026-12-06)

Bench, TEST client "Layout Uitest (TEST)", through the UI:

| Step | Result |
|---|---|
| Budget Analysis: Net Income 4,500, Social Security 300, Housing 1,800, Transportation 450, Utilities 250, Groceries 600, Medical 150, Miscellaneous 200 | Total Net Income $4,800.00, Total Expenses $3,450.00, Expense % 71.88 %, Cash Flow $1,350.00; saved |
| Debts: two debts through System Fields (one co-applicant collection with summons and court dates) | Totals 2 accounts / $10,664.00 / current payments $329.00; Customize added the Court Date column |
| System Designer → Enrollment Plans: "Debt Validation 6 months (TEST)", 6 payments, 20 %, custodial account NMI | Published v1 |
| Enrollment Plan: plan selected (term, fee and custodial filled), custom dates for payments 3–4 | Suggested $2,132.80 was refused as above the $1,350 available; $1,300 fit; saved with the plan name and custom dates; payment 6 later moved to 2027-06-20 |
| Loan Programs: two federal TEST loans ($20,000 at 6.53 %, $16,474 at 7.05 %), income $54,000, family of 3, CA; Retrieve Loans and Programs | 8 plans; consolidated rate 6.875 %; Standard 240 months at $280.05; Graduated 240 months $208.97 → $425.24; PAYE $116.88 with $58,575.75 forgiven after 240 months |
| Graduated marked active | Client Snapshot shows Graduated; Agreement Info Section 2 = Graduated, 240 months, $208.97, $36,474.00, 2 loans |
| Tab order | … Tasks, Loan Programs, Credit Cards, Bank Accounts, Debts, Loans, Lenders, Servicing, Alerts |

