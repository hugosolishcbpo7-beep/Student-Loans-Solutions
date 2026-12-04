# Aetherion BOSS — Business Operating System

**Solis Software Development** · integrated with the existing **Sun Studio** installation through one controlled gateway.

Aetherion BOSS is a first-party, multi-tenant business operating system: a cinematic WebGL command environment, a
no-code System Designer, native CRM / marketing / tasks / documents / e-signature / finance, Aetherion Sentinel security,
and Mission Control. It runs entirely on owner-controlled infrastructure (Node.js + PostgreSQL). No SaaS account,
hosted database, CDN or external AI API is needed.

> Sun Studio is **not** rebuilt inside Aetherion. Helios, AETHER CORE, CHRONOS, Sol, SKY CITADEL and the AI Swarm stay in
> `D:\AI`. Aetherion supplies business data, authorization, approvals and audit, and talks to Sun Studio only through the
> gateway described in [docs/SUNSTUDIO_INTEGRATION.md](docs/SUNSTUDIO_INTEGRATION.md).

## Quick start (Windows, PowerShell)

Requirements: Node.js 20+ (22 recommended) and PostgreSQL 15/16 installed locally.

```powershell
cd Aetherion-BOSS-SunStudio
npm install
npm run setup -- "postgres://postgres:<YOUR_POSTGRES_PASSWORD>@127.0.0.1:5432/postgres"
npm run migrate
npm run seed          # prints where the platform-owner password was written (.secrets\initial-owner.txt)
npm run build
npm start             # http://127.0.0.1:4100
```

Sign in as `phoenix@aetherion.local` with the password from `.secrets\initial-owner.txt`, then change it.
Pick **Solis Holdings** in the top bar to work inside the business tenant.

| Command | Purpose |
|---|---|
| `npm run setup -- <superuser-url>` | Create DB roles (`aetherion_owner`, `aetherion_app` with NOBYPASSRLS), dev + test DBs, `.env`, key directory |
| `npm run migrate` | Apply SQL migrations as the schema owner |
| `npm run seed` | Platform owner, Solis Holdings tenant + 9 business workspaces, demo tenant (labelled DEMO), platform defaults, SLS Service Agreement template |
| `npm run build` / `npm start` | Build the client and serve everything from one local process |
| `npm run dev` | Server with reload (run `npx vite --config client/vite.config.ts` for client hot reload on :5173) |
| `npm test` | 97 automated tests against the real PostgreSQL test database |
| `npm run typecheck` | TypeScript checks (server + client) |
| `npm run outbox` | Read the encrypted local outbox (PIN codes, signing links) while external delivery is disabled |

## What is in this build

| Area | Status | Evidence |
|---|---|---|
| Foundation: Express + TypeScript, React 19, PostgreSQL 16, migrations, health, logging, errors | Working | `tests/identity.test.ts` |
| Identity: Argon2id, hashed session tokens, PIN (email **or** SMS, 3 min, 5 attempts, single use), rate limits, lockout | Working | identity tests |
| Tenant isolation: PostgreSQL Row-Level Security + API checks + scoped AI tokens | Working | `tests/isolation.test.ts` |
| Sentinel: AES-256-GCM key ring + rotation, keys outside DB/storage, tamper-evident audit chain, redaction | Working | `tests/finance-sentinel.test.ts` |
| 3D command environment: gold globe with real coastlines, configurable orbital rings, data-bound selectable nodes, live event pulses, quality levels, reduced motion, 2D fallback, 3D glyphs throughout | Working | browser-verified (see report) |
| System Designer: entities/fields (21 types, formulas), forms (multi-step, conditional), workflows (conditions, tasks, notifications, approvals, retries), modules, workspaces, dashboards (drag grid, live widgets), reports, navigation, branding, 3D scenes; draft → validate → publish → compare → rollback; inheritance | Working | `tests/designer.test.ts` + browser run |
| CRM, marketing attribution, tasks/kanban, documents (encrypted, versioned), approvals | Working | `tests/business.test.ts` |
| **Agreement Center / e-sign** with the Student Loan Solutions Service Agreement installed in the Student Loans Solutions workspace | Working | `tests/agreements.test.ts` + browser run |
| Finance: double-entry ledger (DB-enforced balance, immutable), payment state machine, approvals, idempotency, reconciliation | Working | finance tests |
| Sun Studio gateway: discovery, grants, Helios task hand-off, capability-token callbacks, CHRONOS access, status | Working against the documented contract; **not yet mapped to the real D:\AI interfaces** | `tests/sunstudio.test.ts` |

Not built yet (planned): customer and employee portals, workforce schedules/shifts/attendance, BPO queues, the MCA Academy
LMS, scheduled backups, TLS termination for non-local exposure. See [docs/MILESTONE_REPORT.md](docs/MILESTONE_REPORT.md).

## Documentation

[Architecture](docs/ARCHITECTURE.md) · [Sun Studio integration](docs/SUNSTUDIO_INTEGRATION.md) · [Security](docs/SECURITY.md) ·
[Agreement Center](docs/AGREEMENT_CENTER.md) · [System Designer](docs/SYSTEM_DESIGNER.md) · [3D environment](docs/3D.md) ·
[Database & API](docs/DATABASE_AND_API.md) · [Milestone report](docs/MILESTONE_REPORT.md)
