# Aetherion BOSS

> **One System. Every Business. Unlimited Possibilities.**

**Aetherion BOSS — Business Operating System Superplatform** is a unified, extensible business operating system developed by **Solis Software Development** and architected by **Hugo Solis**.

## Product architecture

- Aetherion BOSS Master Blueprint: docs/AETHERION_BOSS_MASTER_BLUEPRINT.md
- First-Party Platform Foundation: docs/first-party-platform-foundation.md
- Agreement Center backend foundation: docs/agreement-center-backend.md
- System Designer foundation: docs/system-designer-foundation.md

The binding backend decision is self-hosted PostgreSQL with Aetherion-owned identity, authorization, CRM, Agreement Center, System Designer, audit, workflow, reporting, and operational services. PocketBase is a legacy source system only and is not the target for new features.

## Existing project preservation

Existing PocketBase CRM records, user identities, Agreement Center packets, legacy agreements, signed documents, audit evidence, System Designer configurations, migrations, hooks, and file assets must be inventoried, exported, checksummed, reconciled, and preserved before cutover. Do not reset or delete legacy data. Production/customer-data migration and deployment require explicit owner authorization.

## Engineering principles

- Server-managed identity and sessions; no browser-held bearer tokens.
- Explicit portfolio, tenant, legal-entity, brand, business-unit, and campaign boundaries.
- PostgreSQL row-level security plus server-side permissions and parameterized queries.
- Additive, checksummed migrations; immutable signed-document and audit evidence.
- Open-source dependency review, license allowlist, and software bill of materials.
- Local-first operation, encrypted backups, tested restore, and no committed secrets.
- No production deployment without explicit authorization.

## Current build slice

**First-party platform core — source foundation.** The PostgreSQL schema, tenant transaction helper, checksummed migration runner, scrypt password primitive, and tenant-scoped Student Loans lead repository are included on feature/aetherion-first-party-core. They are not yet wired to a live database or integrated into the existing UI/API. Do not treat these source files as a production-ready PocketBase replacement.