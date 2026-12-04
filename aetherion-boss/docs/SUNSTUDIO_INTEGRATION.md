# Sun Studio ⇄ Aetherion integration

## Ownership boundary (Blueprint §10)

| Sun Studio (existing, `D:\AI`) owns | Aetherion owns |
|---|---|
| AETHER CORE inference, model selection, GPU execution | Business data, tenants, users, permissions |
| Helios orchestration, task decomposition | Which agents may use which business tools, per tenant (grants) |
| CHRONOS memory | Business records; it stores **no** AI memory |
| Sol resource and GPU monitoring | BOSS server process metrics only |
| AI Swarm agent identities | Human approvals (Phoenix authority), audit of every request and tool call |

Aetherion has no model runtime, no agent definitions and no memory store. Migration `003_sunstudio_boundary.sql` removed
the earlier copies, and a test checks that they are gone.

## Request flow

1. A user with `ai.use` sends an instruction to a discovered agent (`POST /api/sunstudio/requests`).
2. Aetherion checks the agent's grant in this tenant and works out the tools offered: the agent's granted tools ∩ tools the
   user's own permissions allow.
3. Aetherion stores the task and a **capability token** (SHA-256 only, 15 minutes, single task) bound to tenant, agent,
   a snapshot of the user's permissions, and the tools.
4. The gateway sends the task to Helios with tenant/user context, the tool list, the token and the callback URLs.
5. The Helios agent calls `POST /api/integration/tools/:tool` with `Authorization: Bearer <token>`. Every call re-checks
   the live grant, the user's permission and tenant scope (RLS). Approval-mode tools such as `finance.refund_request` only
   create a pending approval.
6. Helios posts the result to `POST /api/integration/result`. It is stored labelled `ai_suggestion` and the token is revoked.

If Sun Studio is offline, the task is marked `unavailable` and its token revoked. CRM, finance and everything else keep working.

## Proposed gateway contract (to be mapped in step C1)

All requests from Aetherion carry `Authorization: Bearer <SUNSTUDIO_TOKEN>`. The paths can be changed in
**Sun Studio → Gateway → Endpoint mapping** (stored in `var/sunstudio.json`), so mapping them onto the real Helios/Mission
Control endpoints needs no code changes.

| Key | Default | Purpose |
|---|---|---|
| health | `GET /health` | reachability |
| components | `GET /components` → `[{ key, status, detail }]` | status of phoenix, helios, sol, aether_core, chronos, sky_citadel, mission_control, ai_swarm (Aetherion never invents values; missing keys show `not_reported`) |
| agents | `GET /agents` → `[{ key, name, role }]` | AI Swarm discovery |
| submit | `POST /helios/tasks` → `{ task_id }` | body: `aetherion_task_id, agent, instruction, context{tenant_id,user_id}, aetherion_tools[], capability{token, tools_url, result_url, expires_in_s}` |
| task | `GET /helios/tasks/{id}` | status lookup |
| memory_query / memory_write | `POST /chronos/query`, `POST /chronos/write` | CHRONOS access, always with `tenant_id` |

## Connecting the real installation

This build was made in a cloud workspace that could not reach `D:\AI`. To finish Project C:

1. Inventory Sun Studio's actual endpoints (Mission Control :5050, the Helios service, CHRONOS `memory.db` access path).
2. Add a thin adapter on the Sun Studio side, or adjust the endpoint mapping, so the contract above is served.
3. Set the URL and service token in **Sun Studio → Gateway**, then click **Discover agents**.
4. Review each agent's tool grants per tenant.
