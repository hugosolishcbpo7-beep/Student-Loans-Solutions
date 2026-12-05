/**
 * Aetherion ⇄ Sun Studio bridge (Aetherion side).
 *
 * Request flow (Blueprint §12, Project C):
 *   1. A user asks Sun Studio for something from inside Aetherion (POST /api/sunstudio/requests).
 *   2. Aetherion checks: user has ai.use; the named AI Swarm agent has an access grant in this tenant.
 *   3. Aetherion records the task and issues a short-lived capability token bound to
 *      {task, tenant, agent, user permission snapshot, granted tools}. Only its SHA-256 is stored.
 *   4. The task, tenant/user context and token go to the EXISTING Helios through the gateway.
 *   5. Helios's agent calls back POST /api/integration/tools/:tool with the token. Aetherion enforces:
 *      token valid → tool in grant → user permission → tenant-scoped transaction (RLS) → approval if required → audit.
 *   6. Helios posts the outcome to POST /api/integration/result. Aetherion labels it ai_suggestion.
 * Aetherion never runs models, stores AI memory or orchestrates agents itself.
 */
import { withTenant, withPlatform, type Db } from '../../db/pool.js';
import { AppError, forbidden, notFound } from '../../lib/errors.js';
import { audit } from '../../sentinel/audit.js';
import { bus } from '../../events/bus.js';
import { hasPerm, type Permission } from '../../auth/permissions.js';
import type { Principal } from '../../auth/service.js';
import { randomToken, sha256 } from '../../sentinel/crypto.js';
import { balances, transitionPayment } from '../finance/service.js';
import { submitToHelios, gatewaySettings, SunStudioUnavailable, discoverAgents } from './gateway.js';
import { GRANT_TEMPLATES } from './grant-templates.js';

export const TOKEN_TTL_MIN = 15;

export interface ToolCtx { tenantId: string; agentKey: string; taskId: string; userId: string; approvalId?: string }
interface Tool {
  description: string; permission: Permission; mode: 'read' | 'write' | 'approval';
  run: (db: Db, c: ToolCtx, input: any) => Promise<unknown>;
  commit?: (db: Db, c: ToolCtx & { approvalId: string }, input: any) => Promise<unknown>;
  summary?: (input: any) => string;
}
const mask = (e?: string | null) => (e ? e.replace(/^(.).*(@.*)$/, '$1***$2') : null);

/** Aetherion business tools that Sun Studio agents may be granted. All data access is tenant-scoped. */
export const TOOLS: Record<string, Tool> = {
  'crm.lead_summary': {
    description: 'Lead counts by status and source', permission: 'crm.read', mode: 'read',
    run: async (db, c) => {
      const s = (await db.query(`SELECT status, count(*)::int n FROM leads WHERE tenant_id = $1 GROUP BY status ORDER BY status`, [c.tenantId])).rows;
      const src = (await db.query(`SELECT source, count(*)::int n FROM leads WHERE tenant_id = $1 GROUP BY source ORDER BY n DESC LIMIT 10`, [c.tenantId])).rows;
      return { total_leads: s.reduce((a, r) => a + r.n, 0), by_status: s, by_source: src, as_of: new Date().toISOString() };
    },
  },
  'crm.find_leads': {
    description: 'Search leads by name/company (emails masked)', permission: 'crm.read', mode: 'read',
    run: async (db, c, i) => (await db.query(`SELECT id, first_name, last_name, company, status, source, email FROM leads WHERE tenant_id = $1
        AND (first_name || ' ' || last_name || ' ' || coalesce(company,'')) ILIKE '%' || $2 || '%' ORDER BY created_at DESC LIMIT 20`, [c.tenantId, String(i?.query ?? '')]))
      .rows.map((r) => ({ ...r, email: mask(r.email) })),
  },
  'marketing.attribution': {
    description: 'Leads and conversions by source', permission: 'crm.read', mode: 'read',
    run: async (db, c) => (await db.query(`SELECT source, count(*)::int leads, count(*) FILTER (WHERE status = 'converted')::int converted FROM leads WHERE tenant_id = $1 GROUP BY source`, [c.tenantId])).rows,
  },
  'tasks.create': {
    description: 'Create a task', permission: 'tasks.write', mode: 'write',
    run: async (db, c, i) => {
      if (!i?.title || String(i.title).length > 200) throw new AppError(400, 'bad_request', 'title required (≤200 chars)');
      return (await db.query(`INSERT INTO tasks (tenant_id, title, created_by_type, created_by) VALUES ($1,$2,'agent',$3) RETURNING id, title, status`, [c.tenantId, i.title, c.agentKey])).rows[0];
    },
  },
  'workforce.open_tasks': {
    description: 'Open tasks by assignee', permission: 'tasks.read', mode: 'read',
    run: async (db, c) => (await db.query(`SELECT coalesce(u.display_name,'Unassigned') assignee, count(*)::int open_tasks FROM tasks t LEFT JOIN users u ON u.id = t.assignee_user_id
        WHERE t.tenant_id = $1 AND t.status IN ('open','in_progress') GROUP BY 1 ORDER BY 2 DESC`, [c.tenantId])).rows,
  },
  'finance.ledger_balances': { description: 'Ledger account balances', permission: 'finance.read', mode: 'read', run: (db, c) => balances(db, c.tenantId) },
  'finance.refund_request': {
    description: 'Request a refund of a payment — always requires human (Phoenix) approval', permission: 'finance.read', mode: 'approval',
    summary: (i) => `Refund payment ${i?.payment_id}: ${i?.reason ?? 'no reason given'}`,
    run: async (db, _c, i) => {
      const p = await db.query(`SELECT id, state, amount_minor, currency FROM payments WHERE id = $1`, [i?.payment_id]);
      if (!p.rowCount) throw notFound('Payment not found in this tenant');
      return p.rows[0];
    },
    commit: (db, c, i) => transitionPayment(db, { tenantId: c.tenantId, type: 'agent', id: c.agentKey, perms: new Set() }, i.payment_id, 'refunded', { approvalId: c.approvalId, note: i.reason }),
  },
  'security.recent_events': {
    description: 'Recent security events for this tenant', permission: 'sentinel.read', mode: 'read',
    run: async (db, c) => (await db.query(`SELECT kind, severity, created_at FROM security_events WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 25`, [c.tenantId])).rows,
  },
  'docs.list': {
    description: 'Document inventory (metadata only)', permission: 'docs.read', mode: 'read',
    run: async (db, c) => (await db.query(`SELECT id, name, category, size_bytes, created_at FROM documents WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 50`, [c.tenantId])).rows,
  },
};

// ───────────── Grants (which existing AI Swarm agents may use which Aetherion tools) ─────────────
export async function syncAgentsFromSunStudio(p: Principal) {
  const agents = await discoverAgents();
  return withPlatform(async (db) => {
    const out = [];
    for (const a of agents) {
      if (!/^[a-z][a-z0-9_]{1,60}$/.test(a.key)) continue;
      const tools = GRANT_TEMPLATES[a.key] ?? [];
      const r = await db.query(
        `INSERT INTO sunstudio_agent_grants (tenant_id, agent_key, agent_name, agent_role, tools, source, last_seen_at)
         VALUES (NULL,$1,$2,$3,$4,'discovered', now())
         ON CONFLICT (coalesce(tenant_id,'00000000-0000-0000-0000-000000000000'::uuid), agent_key)
         DO UPDATE SET agent_name = EXCLUDED.agent_name, agent_role = EXCLUDED.agent_role, last_seen_at = now() RETURNING *`,
        [a.key, a.name ?? a.key, a.role ?? 'AI Swarm agent', tools]);
      out.push(r.rows[0]);
    }
    await audit(db, { tenantId: null, actorType: 'user', actorId: p.userId, action: 'sunstudio.agents.synced', detail: { count: out.length } });
    return out;
  });
}

// ───────────── Outbound request to Helios ─────────────
export async function requestSunStudio(p: Principal, input: { agent: string; instruction: string; tools?: string[] }) {
  const tenantId = p.tenantId!;
  // Phase 1 (committed before contacting Sun Studio so callbacks can find the token)
  const prep = await withTenant(tenantId, async (db) => {
    const g = (await db.query(`SELECT * FROM sunstudio_agent_grants WHERE agent_key = $1 AND enabled ORDER BY (tenant_id IS NULL) LIMIT 1`, [input.agent])).rows[0];
    if (!g) {
      const t = (await db.query(`INSERT INTO ai_tasks (tenant_id, agent_key, requested_by, instruction, status, error, finished_at) VALUES ($1,$2,$3,$4,'denied','agent has no access grant in this tenant', now()) RETURNING *`,
        [tenantId, input.agent, p.userId, input.instruction])).rows[0];
      await audit(db, { tenantId, actorType: 'user', actorId: p.userId, action: 'ai.request.denied', targetType: 'ai_task', targetId: t.id, detail: { agent: input.agent } });
      return { denied: t };
    }
    const requested = input.tools ?? g.tools;
    const tools = requested.filter((t: string) => g.tools.includes(t) && TOOLS[t] && hasPerm(p.permissions, TOOLS[t].permission));
    const task = (await db.query(`INSERT INTO ai_tasks (tenant_id, agent_key, requested_by, instruction, input, status) VALUES ($1,$2,$3,$4,$5,'dispatching') RETURNING *`,
      [tenantId, input.agent, p.userId, input.instruction, JSON.stringify({ tools })])).rows[0];
    const token = randomToken();
    await db.query(`INSERT INTO integration_tokens (tenant_id, ai_task_id, token_hash, agent_key, user_id, user_permissions, tools, expires_at)
                    VALUES ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(mins => $8))`,
      [tenantId, task.id, sha256(token), input.agent, p.userId, [...p.permissions], tools, TOKEN_TTL_MIN]);
    await audit(db, { tenantId, actorType: 'user', actorId: p.userId, action: 'ai.request.created', targetType: 'ai_task', targetId: task.id, detail: { agent: input.agent, tools } });
    return { task, token, tools };
  });
  if ('denied' in prep) return prep.denied;

  // Phase 2: hand to the existing Helios
  const s = gatewaySettings();
  let update: { status: string; helios_task_id?: string; error?: string };
  try {
    const r = await submitToHelios({
      aetherion_task_id: prep.task.id, agent: input.agent, instruction: input.instruction,
      context: { tenant_id: tenantId, user_id: p.userId, user_display_name: p.displayName },
      aetherion_tools: prep.tools.map((t: string) => ({ tool: t, description: TOOLS[t].description, mode: TOOLS[t].mode })),
      capability: { token: prep.token, expires_in_s: TOKEN_TTL_MIN * 60, tools_url: `${s.callback_url}/api/integration/tools`, result_url: `${s.callback_url}/api/integration/result` },
    });
    update = { status: 'submitted', helios_task_id: String(r.task_id ?? '') };
  } catch (e) {
    update = { status: 'unavailable', error: (e as Error).message };
  }
  return withTenant(tenantId, async (db) => {
    if (update.status === 'unavailable') await db.query(`UPDATE integration_tokens SET revoked_at = now() WHERE ai_task_id = $1`, [prep.task.id]);
    // Only advance from 'dispatching': Helios may already have reported a result through the callback.
    await db.query(`UPDATE ai_tasks SET status = $2, helios_task_id = coalesce($3, helios_task_id), error = $4, finished_at = CASE WHEN $2 = 'unavailable' THEN now() ELSE finished_at END
                     WHERE id = $1 AND status = 'dispatching'`, [prep.task.id, update.status, update.helios_task_id ?? null, update.error ?? null]);
    if (update.helios_task_id) await db.query(`UPDATE ai_tasks SET helios_task_id = $2 WHERE id = $1 AND helios_task_id IS NULL`, [prep.task.id, update.helios_task_id]);
    await audit(db, { tenantId, actorType: 'system', actorId: 'sunstudio-gateway', action: `ai.request.${update.status}`, targetType: 'ai_task', targetId: prep.task.id });
    bus.publish({ tenantId, type: 'ai.task', payload: { agent: input.agent, status: update.status } });
    return (await db.query(`SELECT * FROM ai_tasks WHERE id = $1`, [prep.task.id])).rows[0];
  });
}

// ───────────── Inbound calls from Sun Studio agents (capability token) ─────────────
export interface Capability { tokenId: string; tenantId: string; taskId: string; agentKey: string; userId: string; perms: Set<string>; tools: string[] }

export async function resolveCapability(token: string): Promise<Capability | null> {
  return withPlatform(async (db) => {
    const r = (await db.query(`SELECT it.*, t.status task_status FROM integration_tokens it JOIN ai_tasks t ON t.id = it.ai_task_id WHERE it.token_hash = $1`, [sha256(token)])).rows[0];
    if (!r || r.revoked_at || new Date(r.expires_at) <= new Date() || !['dispatching', 'submitted', 'running'].includes(r.task_status)) return null;
    return { tokenId: r.id, tenantId: r.tenant_id, taskId: r.ai_task_id, agentKey: r.agent_key, userId: r.user_id, perms: new Set(r.user_permissions), tools: r.tools };
  });
}

export async function executeToolForAgent(cap: Capability, tool: string, input: unknown) {
  const out = await withTenant(cap.tenantId, async (db): Promise<Record<string, unknown>> => {
    const t = TOOLS[tool] as Tool | undefined;
    const log = async (entry: Record<string, unknown>) => {
      await db.query(`UPDATE ai_tasks SET tool_calls = tool_calls || $2::jsonb, status = CASE WHEN status IN ('dispatching','submitted') THEN 'running' ELSE status END WHERE id = $1`,
        [cap.taskId, JSON.stringify([{ tool, at: new Date().toISOString(), ...entry }])]);
      await audit(db, { tenantId: cap.tenantId, actorType: 'agent', actorId: cap.agentKey, action: `ai.tool.${entry.outcome}`, targetType: 'ai_task', targetId: cap.taskId, detail: { tool, reason: entry.reason } });
    };
    // Grant may have been revoked or narrowed since the token was issued — re-check live.
    const g = (await db.query(`SELECT tools, enabled FROM sunstudio_agent_grants WHERE agent_key = $1 ORDER BY (tenant_id IS NULL) LIMIT 1`, [cap.agentKey])).rows[0];
    const reason = !t ? 'unknown tool' : !cap.tools.includes(tool) || !g?.enabled || !g.tools.includes(tool) ? 'tool not granted to this agent for this task'
      : !hasPerm(cap.perms, t.permission) ? `requesting user lacks ${t.permission}` : null;
    if (reason || !t) { await log({ outcome: 'denied', reason }); return { __denied: reason ?? 'unknown tool' }; }  // commit the denial record, then refuse
    const ctx: ToolCtx = { tenantId: cap.tenantId, agentKey: cap.agentKey, taskId: cap.taskId, userId: cap.userId };
    const data = await t.run(db, ctx, input);
    if (t.mode === 'approval') {
      const a = (await db.query(`INSERT INTO approvals (tenant_id, kind, requested_by_type, requested_by, summary, payload) VALUES ($1,'ai.tool','agent',$2,$3,$4) RETURNING id`,
        [cap.tenantId, cap.agentKey, t.summary?.(input) ?? tool, JSON.stringify({ task_id: cap.taskId, tool, input })])).rows[0];
      await log({ outcome: 'pending_approval', approval_id: a.id });
      bus.publish({ tenantId: cap.tenantId, type: 'approval.requested', payload: { kind: 'ai.tool', tool } });
      return { result_kind: 'pending_approval', approval_id: a.id, verified_context: data, note: 'No action taken. A human with authority must approve.' };
    }
    await log({ outcome: 'succeeded', mode: t.mode });
    return { result_kind: t.mode === 'write' ? 'executed_action' : 'verified_data', data };
  });
  if (out.__denied) throw forbidden(String(out.__denied));
  return out;
}

export async function recordHeliosResult(cap: Capability, body: { status: 'succeeded' | 'failed'; output?: unknown; error?: string; model?: string; helios_task_id?: string }) {
  return withTenant(cap.tenantId, async (db) => {
    await db.query(`UPDATE ai_tasks SET status = $2, result_kind = 'ai_suggestion', result = $3, error = $4, model = $5, helios_task_id = coalesce(helios_task_id, $6), finished_at = now(),
                      duration_ms = (extract(epoch FROM now() - created_at) * 1000)::int WHERE id = $1 AND status IN ('dispatching','submitted','running')`,
      [cap.taskId, body.status, JSON.stringify(body.output ?? null), body.error ?? null, body.model ?? null, body.helios_task_id ?? null]);
    await db.query(`UPDATE integration_tokens SET revoked_at = now() WHERE id = $1`, [cap.tokenId]);   // token is single-task
    await audit(db, { tenantId: cap.tenantId, actorType: 'agent', actorId: cap.agentKey, action: `ai.result.${body.status}`, targetType: 'ai_task', targetId: cap.taskId });
    bus.publish({ tenantId: cap.tenantId, type: 'ai.task', payload: { agent: cap.agentKey, status: body.status } });
    return { ok: true };
  });
}

// ───────────── Human decisions (Phoenix authority) ─────────────
export async function decideApproval(p: Principal, approvalId: string, decision: 'approved' | 'rejected', reason?: string) {
  const { resumeRun, rejectRun } = await import('../designer/workflows.js');
  return withTenant(p.tenantId!, async (db) => {
    const a = (await db.query(`SELECT * FROM approvals WHERE id = $1 FOR UPDATE`, [approvalId])).rows[0];
    if (!a) throw notFound('Approval not found');
    if (a.status !== 'pending') throw new AppError(409, 'already_decided', `Approval already ${a.status}`);
    const needed: Permission = a.kind === 'finance.payment' || a.payload?.tool === 'finance.refund_request' ? 'finance.approve' : a.kind === 'ai.tool' ? 'ai.approve' : a.kind === 'case.decision' ? 'cases.decide' : 'approvals.decide';
    if (!hasPerm(p.permissions, needed)) throw forbidden(`Deciding this approval requires ${needed}`);
    if (a.requested_by_type === 'user' && a.requested_by === p.userId) throw forbidden('Requester cannot approve their own request');
    await db.query(`UPDATE approvals SET status = $2, decided_by = $3, decided_at = now(), reason = $4 WHERE id = $1`, [approvalId, decision, p.userId, reason ?? null]);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: `approval.${decision}`, targetType: 'approval', targetId: approvalId, detail: { kind: a.kind } });
    let outcome: unknown = null;
    if (a.kind === 'ai.tool') {
      const t = TOOLS[a.payload.tool];
      if (decision === 'approved' && t?.commit) {
        outcome = await t.commit(db, { tenantId: p.tenantId!, agentKey: a.requested_by, taskId: a.payload.task_id, userId: p.userId, approvalId }, a.payload.input);
      }
      await db.query(`UPDATE ai_tasks SET tool_calls = tool_calls || $2::jsonb WHERE id = $1`, [a.payload.task_id,
        JSON.stringify([{ tool: a.payload.tool, at: new Date().toISOString(), outcome: decision === 'approved' ? 'executed_after_approval' : 'rejected_by_human', decided_by: p.userId }])]);
    } else if (a.kind === 'finance.payment' && decision === 'approved') {
      outcome = await transitionPayment(db, { tenantId: p.tenantId!, type: 'user', id: p.userId, perms: p.permissions }, a.payload.payment_id, a.payload.to, { approvalId, note: a.payload.note });
    } else if (a.kind === 'case.decision') {
      const { applyCaseDecision } = await import('../cases.routes.js');
      outcome = await applyCaseDecision(db, p, a.payload.case_id, decision === 'approved' ? a.payload.decision : null, decision === 'approved' ? a.payload.reason : reason ?? 'Decision request rejected', approvalId);
    } else if (a.kind === 'workflow.step') {
      outcome = decision === 'approved' ? await resumeRun(db, p.tenantId!, a.payload.run_id) : await rejectRun(db, p.tenantId!, a.payload.run_id, reason ?? '');
    }
    bus.publish({ tenantId: p.tenantId, type: 'approval.decided', payload: { decision, kind: a.kind } });
    return { approval_id: approvalId, decision, outcome };
  });
}

export { SunStudioUnavailable };
