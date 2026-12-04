# Database & API

PostgreSQL 16, two roles: `aetherion_owner` (migrations, owns tables) and `aetherion_app` (runtime, DML only, RLS enforced).

Main tables:
* **Identity:** `tenants`, `businesses`, `departments`, `teams`, `users`, `roles`, `user_roles`, `sessions`, `pin_challenges`
* **Communications and security:** `outbox_messages`, `audit_log`, `security_events`
* **Designer and workflows:** `config_documents`, `custom_records`, `workflow_runs`, `approvals`
* **Business:** `campaigns`, `leads`, `activities`, `tasks`, `documents`
* **Sun Studio boundary:** `sunstudio_agent_grants`, `ai_tasks`, `integration_tokens`
* **Finance:** `ledger_accounts`, `journal_entries`, `journal_lines`, `payments`, `payment_events`
* **Agreement Center:** `agreement_templates`, `agreement_packets`, `agreement_signers`, `agreement_signature_marks`, `agreement_events`

Every API error has the shape `{ "error": { "code", "message", "details?", "event_id" } }`. Responses carry `X-Event-Id`.

Route groups (all under `/api`):

| Group | Auth |
|---|---|
| `health` | none |
| `auth/*` | session (PIN flow allowed before verification) |
| `platform/*` | `platform.admin` |
| `tenant/*`, `crm/*`, `marketing/*`, `tasks/*`, `documents/*`, `approvals/*` | session + tenant + permission |
| `designer/*`, `records/*`, `workflows/*`, `reports/*` | session + permission |
| `agreements/*` | session + tenant + `agreements.*` |
| `sign/:token/*` | one-time signing link only |
| `finance/*`, `sentinel/*`, `mission/*`, `events/*`, `sunstudio/*` | session + permission |
| `integration/*` | Sun Studio capability token only |

Platform owners act inside a tenant with the `X-Aetherion-Tenant` header. Tenant users cannot switch tenants.
