# Aetherion BOSS — PocketBase Capability Map and First-Party Replacement Register

**Authority:** Solis Software Development  
**Product:** Aetherion BOSS — Business Operating System  
**Branch:** `feature/aetherion-first-party-core`  
**Policy:** PocketBase is legacy migration source only. It is never an operational fallback.

This document makes the replacement boundary explicit. It supplements (and does not replace) `POCKETBASE_REPLACEMENT_MILESTONE_1_INVENTORY.md`. The inventory remains the source of detailed observed behavior and the exact tracked migration/hook file names.

## 1. Runtime capability map

| PocketBase capability | Existing source surface | Aetherion first-party owner | Required operational proof |
|---|---|---|---|
| Process/runtime and health | `apps/pocketbase/package.json`, root scripts | Aetherion Node server composition, PostgreSQL pool, liveness/readiness and shutdown lifecycle | Local clean start, DB outage fails closed, DB recovery, SIGTERM drain |
| Database/schema | 12 files under `apps/pocketbase/pb_migrations` | PostgreSQL schemas, checksummed forward migrations, repository layer, backup/restore | Apply/re-run/drift/rollback tests on real PostgreSQL; source-target reconciliation |
| Superuser/admin bootstrap | PB superuser migration and environment credentials | First-party platform bootstrap command with one-time setup token and explicit platform role | Cannot self-elevate tenant admin; bootstrap idempotency and audit |
| Authentication | `auth-session.server.ts`, `api.auth.ts`, PB users | First-party identity service, Argon2id credentials, sessions and MFA challenges | Password, lockout, challenge expiry/attempt/concurrency, recovery, session revocation |
| Authorization | PB collection rules and route checks | Tenant membership, roles, permissions, field/action policies, PostgreSQL RLS | Cross-tenant read/write/export denial and privilege-escalation tests |
| Generic record CRUD | PB admin/public clients | Domain-specific services/repositories; no generic superuser CRUD escape hatch | Per-resource authorization, validation, paging, filters and audit |
| Public inquiry intake | `api.inquiries.ts`, private-submissions hooks | Public intake service, consent evidence, anti-abuse, private-field serializers | PII never appears in public reads, logs or error responses |
| CRM | `api.crm.ts`, CRM UI and PB record hook | Tenant-aware accounts, contacts, leads, cases, activities, assignments, tasks and exports | Existing UI contract tests plus CRUD, paging, exports, permissions and tenant tests |
| Agreements/e-sign | `sign.tsx`, Agreement Center collections and UI | Packet, signer-token, document, signature and append-only audit services | Expiry, replay, revoke, concurrency, document hash and evidence integrity |
| Files | PB file APIs and protected collection files | Local object/file store, PostgreSQL metadata, version/hash, ACL and retention | Traversal, MIME, size, tenant access and immutable evidence tests |
| Realtime | First-party `realtime.server.ts` transport; PB subscription handler | Existing WebSocket transport plus PostgreSQL transactional outbox/event log | Session revalidation, tenant filtering, replay/reconnect and delivery authorization |
| Mail/MFA/reset | PB mail hooks and Builder Mailer hook | First-party notification templates, durable outbox, retry worker and local SMTP adapter | No secret leakage, idempotency, retries and local SMTP integration |
| SMS | Existing direct Twilio code in auth session service | Provider-neutral delivery interface; optional self-hosted gateway/provider adapter | Core login works without mandatory paid provider; SMS capability reports unconfigured if absent |
| Marketing sync | Reach hook | First-party consent-aware automation and optional connector interface | No external connector required for core lead persistence |
| Admin UI/logging | PB external dashboard and logs hook | First-party admin surfaces, structured redacted logs and local diagnostics | No Horizons CDN runtime dependency; PII/secret redaction |
| Preview promotion | Horizons promotion hooks | Explicit signed export/import packages, dry-run diff, checksums and reconciliation | Resume/idempotency, source preservation, target verification |
| Migration tooling | PB custom migration command | Aetherion forward-only migration CLI and separately gated legacy import tooling | No destructive automatic down migrations; checksum drift blocks apply |
| System Designer | 12 PB System Designer collections | Universal tenant/platform configuration service and versioned schema | Draft/validate/publish/clone/restore and tenant isolation |

## 2. Tracked PocketBase footprint to preserve during replacement

### 2.1 Runtime hooks (11 files)

- `apps/pocketbase/pb_hooks/builder-mailer.pb.js`
- `apps/pocketbase/pb_hooks/custom-migrations-cmd.pb.js`
- `apps/pocketbase/pb_hooks/external-dashboard.pb.js`
- `apps/pocketbase/pb_hooks/horizons-promote-lib.js`
- `apps/pocketbase/pb_hooks/horizons-promote.pb.js`
- `apps/pocketbase/pb_hooks/logs-forwarder.pb.js`
- `apps/pocketbase/pb_hooks/mfa-email.pb.js`
- `apps/pocketbase/pb_hooks/password-reset-email.pb.js`
- `apps/pocketbase/pb_hooks/private-submissions.js`
- `apps/pocketbase/pb_hooks/private-submissions.pb.js`
- `apps/pocketbase/pb_hooks/reach-contact-sync.pb.js`

### 2.2 Historical schema migrations (12 files)

- `1759383931_initial_app_settings.js`
- `1764579159_create_superuser.js`
- `1769159103_disable_auth_alert_superusers.js`
- `1769164585_set_rate_limits.js`
- `1775709407_disable_auth_alert_users.js`
- `1795640286_create_clearpath_crm.js`
- `1795650900_create_agreements.js`
- `1795653036_seed_admin_user.js`
- `1795655000_create_agreement_center.js`
- `1795900000_create_system_designer_foundation.js`
- `1796000000_create_server_auth_foundation.js`
- `1796000100_protect_phone_verification.js`

Never execute destructive PB down migrations against the original data. These files are migration evidence and remain in Git until migration and legal-record reconciliation is signed off.

### 2.3 SDK and application call surfaces

- `apps/web/src/lib/pocketbase-client.ts` — browser SDK transport.
- `apps/web/src/lib/pocketbase-client.server.ts` — privileged superuser SDK wrapper.
- `apps/web/src/lib/pocketbase-public.server.ts` — anonymous/public SDK wrapper.
- `apps/web/src/hooks/use-pocketbase-records.ts` — PB-specific UI data hook and RecordModel types.
- `apps/web/src/lib/auth-session.server.ts` — password authentication and identity/session/MFA persistence.
- `apps/web/src/routes/api.auth.ts` — authentication routes.
- `apps/web/src/routes/api.crm.ts` — CRM API.
- `apps/web/src/routes/api.inquiries.ts` — public inquiry intake.
- `apps/web/src/routes/sign.tsx` — legacy signing route.
- `apps/web/src/realtime/handler.server.ts` — PB collection subscriptions feeding first-party WebSocket rooms.

The full repository-wide reference scan must be repeated before each SDK-removal commit. No file is removed merely because a replacement interface exists.

## 3. Replacement ownership and local-first open-source stack

| Layer | First-party Aetherion implementation | Open-source/local component boundary |
|---|---|---|
| Application runtime | Node.js server and React Router integration | Node.js; existing React Router app |
| Database | Aetherion schema, SQL, repositories, RLS and transactions | PostgreSQL 16+ |
| Driver/pool | Aetherion lifecycle, config validation and role separation | `pg` (node-postgres) |
| Identity | Aetherion identity, challenge and session services | Node crypto; Argon2id library selected and pinned after review |
| API | Aetherion domain routes, validation and authorization | Existing Node/React Router server |
| Realtime | Aetherion event log/outbox and authorized channels | Existing `ws` transport; PostgreSQL NOTIFY only as wake-up |
| Files | Aetherion metadata, access rules, hash and lifecycle | Local filesystem/object directory adapter; no hosted storage requirement |
| Jobs | Aetherion durable queue, retry, lease and scheduler | PostgreSQL-backed job tables and Node worker process |
| Email | Aetherion templates, outbox, retry and audit | Local SMTP/MTA adapter such as a self-hosted mail server; external delivery is optional |
| SMS | Aetherion provider-neutral interface | Optional self-hosted gateway or user-selected carrier; never mandatory for core runtime |
| Observability | Aetherion redacted logs, health and diagnostics | stdout/local log files and optional open-source metrics stack |
| Development/CI | Reproducible local commands and CI service database | Bun/Node, GitHub Actions, PostgreSQL service container |

No Supabase, Firebase, AWS-managed backend, hosted CRM, paid backend runtime, Builder Mailer, or PocketBase fallback is permitted.

## 4. Required migration order and completion gates

1. **Runtime/database:** real pool, role provisioning, startup composition, readiness/liveness, shutdown, migrations, real PostgreSQL CI.
2. **Identity/security:** users/passwords, sessions, MFA, recovery, revocation, CSRF/origin, tenant membership and authorization.
3. **CRM/public intake:** domain DTOs and tenant-scoped repositories, privacy serializers and consent.
4. **Agreement Center/documents/files:** preserve legal evidence, token safety, file hashes, local storage and retention.
5. **Realtime/jobs/notifications:** transactional event outbox, tenant authorization, durable work queue and local delivery adapters.
6. **System Designer:** executable configuration services and UI wiring for drafts, validation, publish, immutable versions, clone and restore.
7. **Legacy extraction and reconciliation:** verified read-only source snapshot, counts, identifiers, relationships, attachment hashes, orphan report and signed reconciliation.
8. **Retirement:** remove active SDK/runtime/scripts only after dependency scans, test suite, migration reconciliation and explicit product-owner approval.

Every slice must be reported as **PLANNED**, **SPECIFIED**, **IMPLEMENTED**, **TESTED**, or **PRODUCTION-VERIFIED**. A schema or unused helper is not a working replacement.

## 5. Data protection and deployment boundaries

- The original PocketBase database and file directory are not yet located or verified. The configured production mount path is not proof of the actual storage location.
- Never delete, reset, overwrite, migrate in place, or decommission the source.
- Build and run locally with open-source dependencies. GitHub stores source and runs CI; it is not itself a persistent production database or private file store.
- Keep credentials outside Git; commit only validated `.env.example` names and documentation, never values.
- No production deployment, DNS edit, production configuration change, data cutover, main merge, or legacy decommission without explicit approval.
