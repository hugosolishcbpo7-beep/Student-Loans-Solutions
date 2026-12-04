# Aetherion BOSS — First-Party Platform Foundation

**Decision date:** December 3, 2026  
**Product owner:** Solis Software Development  
**Product:** Aetherion BOSS — Business Operating System Superplatform

## Binding backend decision

Aetherion BOSS is a first-party application and domain platform. Its business rules, identity, authorization, tenant model, CRM, Agreement Center, System Designer, audit, automation, reporting, local files, and operator tooling belong to the Aetherion codebase and controlled deployment.

The primary relational database is self-hosted PostgreSQL. Aetherion owns the schema, migrations, repositories, business services, authorization policy, backups, and restore procedures. PostgreSQL is an open-source database engine, not a hosted SaaS dependency.

PocketBase is a legacy source system only. It is no longer authoritative and must not receive new product features. Existing PocketBase collections, files, IDs, user records, agreements, signed evidence, and System Designer configurations are preserved for controlled export and migration. The old data store remains untouched until a verified import, reconciliation, backup, and owner-approved cutover are complete.

## First-party ownership

Aetherion owns and controls identity, session/MFA/recovery, membership and authorization; organization and tenant models; CRM; Agreement Center; System Designer; Payment Core and accounting records; workflows, notifications and reporting; local file/object storage; key custody, backups, recovery, monitoring and operations.

Open-source libraries and infrastructure are permitted after license and maintenance review. They are replaceable implementation components, not sources of Aetherion business logic or mandatory hosted accounts. Maintain a dependency inventory, license allowlist, vulnerability review, and software bill of materials.

## Local operation and unavoidable external rails

The platform must be usable locally with self-hosted services and no required paid subscription. Email delivery still requires SMTP transport and mail networks; SMS and telephone require carrier connectivity or a local modem/SIM gateway; cards and bank transfers require participating financial institutions and regulated payment rails. Aetherion owns its messaging queues, consent, routing, internal ledger, invoices, authorization, reconciliation, and audit; it must not claim its local code replaces telecom or financial networks.

No SMS, email, payment, signature, hosted storage, CRM, or analytics vendor is a mandatory architectural dependency. Optional connectors require explicit approval and tenant/legal-entity isolation.

## Database and trust boundaries

The initial PostgreSQL migration establishes tenant, legal-entity, business identity and unit records; global identities, membership and distinct platform/tenant roles; Student Loans CRM accounts, contacts and leads; sessions, MFA factors, recovery hashes and auth challenges; Agreement Center templates, packets, documents, encrypted signature metadata; and append-only audit evidence.

Tenant-scoped records use tenant-bound foreign keys and PostgreSQL row-level security. The request context is set inside a transaction using transaction-local values for the authenticated actor and selected tenant. RLS is defense in depth; server-side permission checks remain mandatory. The runtime role must not own application tables, be superuser, or have BYPASSRLS. Migrations run under a separate controlled schema-owner role. Queries use parameters. No database credentials or SQL are exposed to browsers.

The transaction helper, checksummed migration runner, scrypt password primitive, and tenant-scoped CRM lead repository are source implementations. A concrete PostgreSQL pool adapter, least-privilege role provisioning, live schema tests, and application integration remain separate tasks; this build does not claim the SQL was applied to a running database.

## Data migration and preservation

1. Inventory every source collection, relation, record count, file reference, migration, hook, scheduled task, access rule, and environment setting.
2. Create a read-only, checksummed export of data and files. Keep the original backup outside the active application directory.
3. Map every source collection and relationship to a documented PostgreSQL target, preserving source-system/source-record IDs.
4. Resolve unsupported password hashes, duplicate identities, missing tenant ownership, malformed dates, and file conflicts explicitly. Never invent ownership or convert generic admin into Super Admin.
5. Import to a disposable local PostgreSQL database and reconcile counts, relationships, file hashes, agreement states, signer-token state, audit chains, and System Designer versions.
6. Run tenant-isolation, authentication, CRM, agreement, and restore tests against the migrated copy.
7. Keep the source database read-only until the owner approves cutover after reconciliation.

No production/customer-data migration is authorized by the presence of a SQL migration. No legacy records are deleted by this plan.

## Build sequence

1. First-party architecture and dependency/license inventory.
2. PostgreSQL connectivity, least-privilege roles, checksummed migrations, and automated schema tests.
3. First-party identity, sessions, PIN/TOTP, recovery, revocation, and security audit with atomic challenge consumption.
4. Tenant membership, permission checks, and cross-tenant isolation tests.
5. Student Loans CRM reads/writes, public intake, search, export, activities, and follow-up.
6. Agreement Center hashed signing tokens, immutable packet evidence, encrypted signatures, and tenant-scoped audit.
7. System Designer UI, validation, publish engine, immutable versions, and rollback.
8. Client portal, workforce/BPO, communications, Payment Core, automation, analytics, backups, licensing, and operations.

## Acceptance status

The initial schema, transaction helper, migration runner, scrypt password primitive, and tenant-scoped CRM repository are source implementations only. They are not yet database-applied, integration-tested, production-verified, or a completed PocketBase replacement. Do not mark any migration, module, security control, or cutover complete without test output and a verification record.