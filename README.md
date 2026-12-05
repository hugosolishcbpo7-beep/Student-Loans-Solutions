# Aetherion BOSS

> **One System. Every Business. Unlimited Possibilities.**

**Aetherion BOSS — Business Operating System Superplatform** is a unified, extensible business operating system developed by **Solis Software Development** and architected by **Hugo Solis**.

## Product architecture

- Aetherion BOSS Master Blueprint: docs/AETHERION_BOSS_MASTER_BLUEPRINT.md
- First-Party Platform Foundation: docs/first-party-platform-foundation.md
- Agreement Center backend foundation: docs/agreement-center-backend.md
- System Designer foundation: docs/system-designer-foundation.md

The binding backend decision is self-hosted PostgreSQL with Aetherion-owned identity, authorization, CRM, Agreement Center, System Designer, audit, workflow, reporting, and operational services. There is no third-party or secondary backend; Aetherion BOSS on PostgreSQL is the only system of record.

## Data preservation

Do not reset or delete customer records, signed documents, audit evidence or System Designer history. Production data changes and deployment require explicit owner authorization. Backups are encrypted and verified by restore (`aetherion-boss/docs/BACKUP_AND_RESTORE.md`).

## Engineering principles

- Server-managed identity and sessions; no browser-held bearer tokens.
- Explicit portfolio, tenant, legal-entity, brand, business-unit, and campaign boundaries.
- PostgreSQL row-level security plus server-side permissions and parameterized queries.
- Additive, checksummed migrations; immutable signed-document and audit evidence.
- Open-source dependency review, license allowlist, and software bill of materials.
- Local-first operation, encrypted backups, tested restore, and no committed secrets.
- No production deployment without explicit authorization.

## Current build slice

**Aetherion BOSS (`aetherion-boss/`)** is the application: Express and PostgreSQL 16 with forced row-level security, one migration system (`aetherion-boss/server/migrations`), and the React client. Setup, commands and test status are in `aetherion-boss/README.md`. The public website (`apps/web`) has no database: it forwards sign-in, the CRM and agreement signing to Aetherion and posts inquiries to Aetherion's intake API.