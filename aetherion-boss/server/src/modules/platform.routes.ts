import { Router } from 'express';
import { z } from 'zod';
import { ah, AppError, badRequest, forbidden, notFound } from '../lib/errors.js';
import { requirePerm, requireTenant } from '../auth/service.js';
import { withTenant, withPlatform, withScope, pingDb } from '../db/pool.js';
import { config } from '../config.js';
import { audit } from '../sentinel/audit.js';
import { bus } from '../events/bus.js';
import { keyStatus, rotateKey } from '../sentinel/crypto.js';
import { CONFIG_KINDS, SCOPE_ORDER, FIELD_TYPES, type ConfigKind } from './designer/schemas.js';
import { createDraft, publish, rollback, archive, validateDoc, dependencyCheck, resolveEffective, getPublishedEntity, validateRecord } from './designer/service.js';
import { runTriggered } from './designer/workflows.js';
import { TOOLS, requestSunStudio, syncAgentsFromSunStudio, SunStudioUnavailable } from './sunstudio/bridge.js';
import { sunStudioHealth, sunStudioComponents, publicSettings, updateGatewaySettings, bossProcessMetrics, chronosQuery, chronosWrite } from './sunstudio/gateway.js';
import { balances, postEntry, reverseEntry, createPayment, transitionPayment, reconciliation, TRANSITIONS, APPROVAL_REQUIRED, entityScope, type EntityScope } from './finance/service.js';
import { hasPerm } from '../auth/permissions.js';

export const platformRouter = Router();
const scopeOf = (req: any) => ({ tenantId: req.principal.tenantId, platform: req.principal.platform });

// ═════════ SYSTEM DESIGNER ═════════
platformRouter.get('/designer/meta', (_req, res) => res.json({ kinds: CONFIG_KINDS, scopes: SCOPE_ORDER, field_types: FIELD_TYPES }));

platformRouter.get('/designer/configs', requirePerm('designer.read'), ah(async (req, res) => {
  const kind = typeof req.query.kind === 'string' ? req.query.kind : null;
  res.json(await withScope(scopeOf(req), async (db) => (await db.query(
    `SELECT DISTINCT ON (coalesce(tenant_id::text,'platform'), scope_level, coalesce(scope_id::text,''), kind, key)
            id, tenant_id, scope_level, scope_id, kind, key, version, status, document, note, created_at, published_at,
            (SELECT max(version) FROM config_documents c2 WHERE c2.kind = c.kind AND c2.key = c.key AND c2.tenant_id IS NOT DISTINCT FROM c.tenant_id AND c2.scope_level = c.scope_level) latest_version
       FROM config_documents c WHERE ($1::text IS NULL OR kind = $1) AND status <> 'superseded'
      ORDER BY coalesce(tenant_id::text,'platform'), scope_level, coalesce(scope_id::text,''), kind, key, (status = 'published') DESC, version DESC`, [kind])).rows));
}));
platformRouter.get('/designer/configs/:kind/:key/history', requirePerm('designer.read'), ah(async (req, res) => {
  res.json(await withScope(scopeOf(req), async (db) => (await db.query(
    `SELECT c.id, c.tenant_id, c.scope_level, c.version, c.status, c.note, c.created_at, c.published_at, u.display_name author, c.document
       FROM config_documents c LEFT JOIN users u ON u.id = c.created_by WHERE kind = $1 AND key = $2 ORDER BY version DESC`, [req.params.kind, req.params.key])).rows));
}));
const draftIn = z.object({ kind: z.enum(CONFIG_KINDS as [ConfigKind, ...ConfigKind[]]), key: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/),
  scope_level: z.enum(SCOPE_ORDER).default('tenant'), scope_id: z.string().uuid().nullable().optional(), document: z.unknown(), note: z.string().max(300).optional() });
platformRouter.post('/designer/validate', requirePerm('designer.read'), ah(async (req, res) => {
  const b = draftIn.parse(req.body);
  const doc = validateDoc(b.kind, b.document);
  res.json({ valid: true, normalized: doc, ...(await withScope(scopeOf(req), (db) => dependencyCheck(db, b.scope_level === 'platform' ? null : req.principal!.tenantId, b.kind, b.key, doc))) });
}));
platformRouter.post('/designer/configs', requirePerm('designer.write'), ah(async (req, res) => {
  const b = draftIn.parse(req.body);
  res.status(201).json(await withScope(scopeOf(req), (db) => createDraft(db, req.principal!, b as any)));
}));
platformRouter.post('/designer/configs/:id/publish', requirePerm('designer.publish'), ah(async (req, res) => {
  res.json(await withScope(scopeOf(req), (db) => publish(db, req.principal!, req.params.id, { acknowledge_warnings: req.body?.acknowledge_warnings === true })));
}));
platformRouter.post('/designer/configs/:id/rollback', requirePerm('designer.publish'), ah(async (req, res) => {
  res.json(await withScope(scopeOf(req), (db) => rollback(db, req.principal!, req.params.id)));
}));
platformRouter.post('/designer/archive', requireTenant, requirePerm('designer.publish'), ah(async (req, res) => {
  const b = z.object({ kind: z.string(), key: z.string() }).parse(req.body);
  await withTenant(req.principal!.tenantId!, (db) => archive(db, req.principal!, b.kind, b.key));
  res.json({ ok: true });
}));
/** Presentation config (branding, navigation, 3D scene, workspace) is needed by every signed-in user to render the app;
 *  everything else (entities, forms, workflows, permissions, reports…) still requires designer.read. */
// tabs and layout (custom-field definitions) are presentation every user needs to render their screens.
const PUBLIC_EFFECTIVE = new Set(['branding', 'navigation', 'scene', 'workspace', 'tabs', 'layout', 'plans', 'grid']);
platformRouter.get('/designer/effective/:kind/:key', (req, res, next) => (PUBLIC_EFFECTIVE.has(req.params.kind) ? next() : requirePerm('designer.read')(req, res, next)), ah(async (req, res) => {
  const ctx: Record<string, string[]> = { user: [req.principal!.userId] };
  for (const lvl of ['business', 'department', 'team', 'role'] as const) if (typeof req.query[lvl] === 'string') ctx[lvl] = [req.query[lvl] as string];
  res.json(await withScope(scopeOf(req), async (db) => {
    // Role layers come from the caller's own role assignments (server-side), in addition to any requested role.
    const own = (await db.query(`SELECT role_id::text id FROM user_roles WHERE user_id = $1`, [req.principal!.userId])).rows.map((r) => r.id);
    ctx.role = [...new Set([...(ctx.role ?? []), ...own])];
    return resolveEffective(db, req.principal!.tenantId, req.params.kind as ConfigKind, req.params.key, ctx);
  }));
}));

// ═════════ REPORT ENGINE (backs Dashboard & Report designers; whitelisted, tenant-scoped, no free SQL) ═════════
const REPORT_SOURCES: Record<string, { table: string; groups: Record<string, string>; sum?: Record<string, string>; perm: any }> = {
  leads: { table: 'leads l LEFT JOIN businesses b ON b.id = l.business_id LEFT JOIN campaigns c ON c.id = l.campaign_id', perm: 'crm.read',
    groups: { status: 'l.status', stage: 'l.stage', source: 'l.source', business: "coalesce(b.name,'—')", campaign: "coalesce(c.name,'—')", day: "to_char(l.created_at,'YYYY-MM-DD')" } },
  tasks: { table: 'tasks t LEFT JOIN users u ON u.id = t.assignee_user_id', perm: 'tasks.read', groups: { status: 't.status', assignee: "coalesce(u.display_name,'Unassigned')", created_by: 't.created_by_type' } },
  payments: { table: 'payments p', perm: 'finance.read', groups: { state: 'p.state', direction: 'p.direction', currency: 'p.currency' }, sum: { amount: 'p.amount_minor' } },
  journal_lines: { table: 'journal_lines jl JOIN ledger_accounts a ON a.id = jl.account_id', perm: 'finance.read', groups: { account: "a.code || ' ' || a.name", type: 'a.type' }, sum: { debit: 'jl.debit_minor', credit: 'jl.credit_minor' } },
  ai_tasks: { table: 'ai_tasks x', perm: 'ai.use', groups: { status: 'x.status', agent: 'x.agent_key', result_kind: "coalesce(x.result_kind,'—')" } },
  workflow_runs: { table: 'workflow_runs w', perm: 'designer.read', groups: { status: 'w.status', workflow: 'w.workflow_key' } },
  audit: { table: 'audit_log z', perm: 'sentinel.read', groups: { action: 'z.action', actor_type: 'z.actor_type' } },
};
platformRouter.get('/reports/run', requireTenant, ah(async (req, res) => {
  const q = z.object({ source: z.string(), group_by: z.string(), metric: z.enum(['count', 'sum']).default('count'), sum_field: z.string().optional(), entity: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/).optional() }).parse(req.query);
  const p = req.principal!;
  if (q.source === 'records') {
    if (!hasPerm(p.permissions, 'records.read')) throw forbidden('Missing permission: records.read');
    if (!q.entity) throw badRequest('entity required');
    return res.json(await withTenant(p.tenantId!, async (db) => {
      const ent = await getPublishedEntity(db, p.tenantId!, q.entity!);
      if (!ent) throw notFound('Entity not published');
      const keys = new Set(['status', ...ent.doc.fields.map((f) => f.key)]);
      if (!keys.has(q.group_by)) throw badRequest('group_by must be a field of the entity');
      if (q.metric === 'sum' && (!q.sum_field || !ent.doc.fields.some((f) => f.key === q.sum_field && ['number', 'currency', 'percentage', 'formula'].includes(f.type)))) throw badRequest('sum_field must be a numeric field');
      const params: unknown[] = [q.entity];
      let g = `coalesce(status,'—')`;
      if (q.group_by !== 'status') { params.push(q.group_by); g = `coalesce(data->>$${params.length},'—')`; }
      let v = 'count(*)::int';
      if (q.metric === 'sum') { params.push(q.sum_field); v = `coalesce(sum((data->>$${params.length})::numeric),0)::float`; }
      const r = await db.query(`SELECT ${g} AS label, ${v} AS value FROM custom_records WHERE entity_key = $1 AND archived_at IS NULL GROUP BY 1 ORDER BY 2 DESC LIMIT 50`, params);
      return { rows: r.rows, generated_at: new Date().toISOString() };
    }));
  }
  const src = REPORT_SOURCES[q.source];
  if (!src) throw badRequest('Unknown source');
  if (!hasPerm(p.permissions, src.perm)) throw forbidden(`Missing permission: ${src.perm}`);
  const g = src.groups[q.group_by];
  if (!g) throw badRequest(`group_by must be one of: ${Object.keys(src.groups).join(', ')}`);
  const s = q.metric === 'sum' ? src.sum?.[q.sum_field ?? ''] : null;
  if (q.metric === 'sum' && !s) throw badRequest(`sum_field must be one of: ${Object.keys(src.sum ?? {}).join(', ') || '(none)'}`);
  res.json(await withTenant(p.tenantId!, async (db) => ({
    rows: (await db.query(`SELECT ${g} AS label, ${s ? `coalesce(sum(${s}),0)::bigint` : 'count(*)::int'} AS value FROM ${src.table} GROUP BY 1 ORDER BY 2 DESC LIMIT 50`)).rows,
    generated_at: new Date().toISOString(),
  })));
}));
platformRouter.get('/reports/sources', (_req, res) => res.json(Object.fromEntries(Object.entries(REPORT_SOURCES).map(([k, v]) => [k, { group_by: Object.keys(v.groups), sum: Object.keys(v.sum ?? {}) }]))));

// ═════════ CUSTOM RECORDS (entities built in the Designer) ═════════
platformRouter.get('/records/:entity', requireTenant, requirePerm('records.read'), ah(async (req, res) => {
  const p = req.principal!;
  res.json(await withTenant(p.tenantId!, async (db) => {
    const ent = await getPublishedEntity(db, p.tenantId!, req.params.entity);
    if (!ent) throw notFound('Entity not published');
    const q = typeof req.query.q === 'string' ? req.query.q : null;
    const searchable = ent.doc.fields.filter((f) => f.searchable || f.key === ent.doc.title_field).map((f) => f.key);
    const rows = (await db.query(
      `SELECT * FROM custom_records WHERE entity_key = $1 AND archived_at IS NULL
         AND ($2::text IS NULL OR EXISTS (SELECT 1 FROM unnest($3::text[]) k WHERE data->>k ILIKE '%' || $2 || '%')) ORDER BY created_at DESC LIMIT 500`, [req.params.entity, q, searchable])).rows;
    const canInternal = hasPerm(p.permissions, 'records.write');
    const hidden = ent.doc.fields.filter((f) => f.internal_only).map((f) => f.key);
    return { entity: ent, records: canInternal ? rows : rows.map((r) => ({ ...r, data: Object.fromEntries(Object.entries(r.data).filter(([k]) => !hidden.includes(k))) })) };
  }));
}));
platformRouter.post('/records/:entity', requireTenant, requirePerm('records.write'), ah(async (req, res) => {
  const p = req.principal!;
  const out = await withTenant(p.tenantId!, async (db) => {
    const ent = await getPublishedEntity(db, p.tenantId!, req.params.entity);
    if (!ent) throw notFound('Entity not published');
    const data = await validateRecord(db, p.tenantId!, req.params.entity, ent.doc, z.record(z.string(), z.unknown()).parse(req.body?.data ?? {}));
    const status = ent.doc.statuses[0] ?? null;
    const r = (await db.query(`INSERT INTO custom_records (tenant_id, entity_key, entity_version, data, status, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [p.tenantId, req.params.entity, ent.version, JSON.stringify(data), status, p.userId])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'records.created', targetType: req.params.entity, targetId: r.id });
    const runs = await runTriggered(db, p.tenantId!, 'record.created', { type: 'record', id: r.id, entity: req.params.entity, data: { ...data } });
    const fresh = (await db.query(`SELECT * FROM custom_records WHERE id = $1`, [r.id])).rows[0];
    return { record: fresh, workflow_runs: runs };
  });
  bus.publish({ tenantId: p.tenantId, type: 'record.created', payload: { entity: req.params.entity } });
  res.status(201).json(out);
}));
platformRouter.patch('/records/:entity/:id', requireTenant, requirePerm('records.write'), ah(async (req, res) => {
  const p = req.principal!;
  res.json(await withTenant(p.tenantId!, async (db) => {
    const ent = await getPublishedEntity(db, p.tenantId!, req.params.entity);
    if (!ent) throw notFound('Entity not published');
    const cur = (await db.query(`SELECT * FROM custom_records WHERE id = $1 AND entity_key = $2 FOR UPDATE`, [req.params.id, req.params.entity])).rows[0];
    if (!cur) throw notFound('Record not found');
    const merged = { ...cur.data, ...(req.body?.data ?? {}) };
    const data = await validateRecord(db, p.tenantId!, req.params.entity, ent.doc, merged, cur.id);
    const kept = Object.fromEntries(Object.entries(cur.data).filter(([k]) => !ent.doc.fields.some((f) => f.key === k))); // retain values of removed fields
    const status = req.body?.status !== undefined ? String(req.body.status) : cur.status;
    if (req.body?.status !== undefined && ent.doc.statuses.length && !ent.doc.statuses.includes(status)) throw badRequest('Unknown status');
    const r = (await db.query(`UPDATE custom_records SET data = $2, status = $3, entity_version = $4, updated_at = now() WHERE id = $1 RETURNING *`, [cur.id, JSON.stringify({ ...kept, ...data }), status, ent.version])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'records.updated', targetType: req.params.entity, targetId: r.id });
    const runs = await runTriggered(db, p.tenantId!, 'record.updated', { type: 'record', id: r.id, entity: req.params.entity, data: { ...data } });
    return { record: r, workflow_runs: runs };
  }));
}));
platformRouter.post('/records/:entity/:id/archive', requireTenant, requirePerm('records.write'), ah(async (req, res) => {
  const p = req.principal!;
  await withTenant(p.tenantId!, async (db) => {
    const r = await db.query(`UPDATE custom_records SET archived_at = now() WHERE id = $1 AND entity_key = $2 AND archived_at IS NULL`, [req.params.id, req.params.entity]);
    if (!r.rowCount) throw notFound('Record not found');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'records.archived', targetType: req.params.entity, targetId: req.params.id });
  });
  res.json({ ok: true });
}));

// ═════════ WORKFLOWS ═════════
platformRouter.get('/workflows/runs', requireTenant, requirePerm('designer.read'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(`SELECT * FROM workflow_runs ORDER BY started_at DESC LIMIT 200`)).rows));
}));
platformRouter.post('/workflows/:key/run', requireTenant, requirePerm('workflow.run'), ah(async (req, res) => {
  const b = z.object({ record_id: z.string().uuid() }).parse(req.body);
  const p = req.principal!;
  res.json(await withTenant(p.tenantId!, async (db) => {
    const r = (await db.query(`SELECT * FROM custom_records WHERE id = $1`, [b.record_id])).rows[0];
    if (!r) throw notFound('Record not found');
    return runTriggered(db, p.tenantId!, 'manual', { type: 'record', id: r.id, entity: r.entity_key, data: r.data }, req.params.key);
  }));
}));

// ═════════ SUN STUDIO (gateway to the existing installation — no AI runs inside Aetherion) ═════════
platformRouter.get('/sunstudio/status', ah(async (_req, res) => {
  res.json({ gateway: publicSettings(), sunstudio: await sunStudioHealth(), boss_process: bossProcessMetrics() });
}));
platformRouter.get('/sunstudio/components', ah(async (_req, res) => res.json(await sunStudioComponents())));
platformRouter.get('/sunstudio/settings', requirePerm('ai.admin'), (_req, res) => res.json(publicSettings()));
platformRouter.put('/sunstudio/settings', requirePerm('platform.admin'), ah(async (req, res) => {
  const b = z.object({ url: z.string().url().or(z.literal('')).optional(), service_token: z.string().max(400).optional(), callback_url: z.string().url().optional(),
    timeout_ms: z.number().int().min(500).max(60000).optional(),
    paths: z.record(z.enum(['health', 'components', 'agents', 'submit', 'task', 'memory_query', 'memory_write']), z.string().regex(/^\/[A-Za-z0-9_\-/{}.]*$/)).optional() }).parse(req.body);
  const out = updateGatewaySettings(b as any);
  await withPlatform((db) => audit(db, { tenantId: null, actorType: 'user', actorId: req.principal!.userId, action: 'sunstudio.gateway.updated', detail: { ...b, service_token: b.service_token ? '[changed]' : undefined } }));
  res.json(out);
}));
platformRouter.post('/sunstudio/agents/sync', requirePerm('platform.admin'), ah(async (req, res) => {
  try { res.json(await syncAgentsFromSunStudio(req.principal!)); }
  catch (e) { if (e instanceof SunStudioUnavailable) throw new AppError(503, 'sunstudio_unavailable', e.message); throw e; }
}));
platformRouter.get('/sunstudio/agents', requireTenant, ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(
    `SELECT g.*, (SELECT count(*)::int FROM ai_tasks t WHERE t.agent_key = g.agent_key) tasks, (SELECT max(created_at) FROM ai_tasks t WHERE t.agent_key = g.agent_key) last_task_at
       FROM sunstudio_agent_grants g ORDER BY g.agent_name`)).rows.map((a) => ({ ...a, tool_details: a.tools.map((t: string) => ({ tool: t, ...(TOOLS[t] ? { permission: TOOLS[t].permission, mode: TOOLS[t].mode, description: TOOLS[t].description } : {}) })) }))));
}));
/** Change which Aetherion tools an existing Sun Studio agent may use in this tenant (creates a tenant-level grant override). */
platformRouter.put('/sunstudio/agents/:key/grant', requireTenant, requirePerm('ai.admin'), ah(async (req, res) => {
  const b = z.object({ tools: z.array(z.string()), enabled: z.boolean().default(true) }).parse(req.body);
  const unknown = b.tools.filter((t) => !TOOLS[t]);
  if (unknown.length) throw new AppError(400, 'unknown_tools', 'Unknown tools', unknown);
  const p = req.principal!;
  res.json(await withTenant(p.tenantId!, async (db) => {
    const base = (await db.query(`SELECT * FROM sunstudio_agent_grants WHERE agent_key = $1 ORDER BY (tenant_id IS NULL) LIMIT 1`, [req.params.key])).rows[0];
    if (!base) throw notFound('Agent not discovered from Sun Studio');
    const r = (await db.query(`INSERT INTO sunstudio_agent_grants (tenant_id, agent_key, agent_name, agent_role, tools, enabled, source) VALUES ($1,$2,$3,$4,$5,$6,'manual')
      ON CONFLICT (coalesce(tenant_id,'00000000-0000-0000-0000-000000000000'::uuid), agent_key) DO UPDATE SET tools = EXCLUDED.tools, enabled = EXCLUDED.enabled RETURNING *`,
      [p.tenantId, base.agent_key, base.agent_name, base.agent_role, b.tools, b.enabled])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'access.ai_grant.changed', targetType: 'agent', targetId: base.agent_key, detail: b });
    return r;
  }));
}));
platformRouter.get('/sunstudio/tasks', requireTenant, ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(`SELECT t.*, u.display_name requested_by_name FROM ai_tasks t LEFT JOIN users u ON u.id = t.requested_by ORDER BY t.created_at DESC LIMIT 100`)).rows));
}));
platformRouter.post('/sunstudio/requests', requireTenant, requirePerm('ai.use'), ah(async (req, res) => {
  const b = z.object({ agent: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/), instruction: z.string().min(1).max(4000), tools: z.array(z.string()).optional() }).parse(req.body);
  const t = await requestSunStudio(req.principal!, b);
  res.status(t.status === 'denied' ? 403 : t.status === 'unavailable' ? 503 : 202).json(t);
}));
/** CHRONOS memory access through Sun Studio — Aetherion stores none of it. Tenant context is always attached. */
platformRouter.post('/sunstudio/memory/query', requireTenant, requirePerm('ai.use'), ah(async (req, res) => {
  const b = z.object({ query: z.string().min(1).max(500) }).parse(req.body);
  const p = req.principal!;
  await withTenant(p.tenantId!, (db) => audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'ai.memory.query' }));
  try { res.json(await chronosQuery({ tenant_id: p.tenantId, user_id: p.userId, query: b.query })); }
  catch (e) { if (e instanceof SunStudioUnavailable) throw new AppError(503, 'sunstudio_unavailable', e.message); throw e; }
}));
platformRouter.post('/sunstudio/memory/write', requireTenant, requirePerm('ai.use'), ah(async (req, res) => {
  const b = z.object({ content: z.string().min(1).max(4000) }).parse(req.body);
  const p = req.principal!;
  await withTenant(p.tenantId!, (db) => audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'ai.memory.write' }));
  try { res.json(await chronosWrite({ tenant_id: p.tenantId, user_id: p.userId, content: b.content, source: 'aetherion-boss' })); }
  catch (e) { if (e instanceof SunStudioUnavailable) throw new AppError(503, 'sunstudio_unavailable', e.message); throw e; }
}));
platformRouter.get('/sunstudio/tools', (_req, res) => res.json(Object.entries(TOOLS).map(([k, t]) => ({ tool: k, description: t.description, permission: t.permission, mode: t.mode }))));

// ═════════ FINANCE ═════════
// Entity-scoped users (active entity_access_grants) only see their granted books; the general book is outside their
// scope. Posting checks live in the finance service so every path (Finance page, CRM fees, approvals) is covered.
const scopeIds = (s: EntityScope) => (s ? [...s.read] : null);

/** ?entity=<legal entity id> for that entity's own book; omitted = the tenant's general book. */
platformRouter.get('/finance/accounts', requireTenant, requirePerm('finance.read'), ah(async (req, res) => {
  const entity = req.query.entity ? z.string().uuid().parse(req.query.entity) : null;
  const p = req.principal!;
  res.json(await withTenant(p.tenantId!, async (db) => {
    const s = await entityScope(db, p.userId);
    if (s && (!entity || !s.read.has(entity))) throw new AppError(403, 'entity_scope', 'Your finance access does not include this book');
    return balances(db, p.tenantId!, entity);
  }));
}));
platformRouter.get('/finance/entries', requireTenant, requirePerm('finance.read'), ah(async (req, res) => {
  const p = req.principal!;
  res.json(await withTenant(p.tenantId!, async (db) => (await db.query(
    `SELECT e.*, (SELECT json_agg(json_build_object('code', a.code, 'name', a.name, 'debit_minor', l.debit_minor, 'credit_minor', l.credit_minor)) FROM journal_lines l JOIN ledger_accounts a ON a.id = l.account_id WHERE l.entry_id = e.id) lines,
            EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of = e.id) reversed
       FROM journal_entries e WHERE ($1::uuid[] IS NULL OR e.legal_entity_id = ANY($1::uuid[])) ORDER BY e.posted_at DESC LIMIT 200`, [scopeIds(await entityScope(db, p.userId))])).rows));
}));
platformRouter.post('/finance/entries', requireTenant, requirePerm('finance.post'), ah(async (req, res) => {
  const b = z.object({ memo: z.string().min(1).max(300), period: z.string().regex(/^\d{4}-\d{2}$/).optional(), idempotency_key: z.string().max(120).optional(),
    legal_entity_id: z.string().uuid().nullish(), business_id: z.string().uuid().nullish(),
    lines: z.array(z.object({ account_code: z.string(), debit_minor: z.number().int().min(0).optional(), credit_minor: z.number().int().min(0).optional() })).min(2) }).parse(req.body);
  const p = req.principal!;
  const r = await withTenant(p.tenantId!, async (db) => {
    let entityId = b.legal_entity_id ?? null;
    if (b.business_id) {   // the brand decides the book; an explicit entity must agree with it
      const biz = (await db.query(`SELECT legal_entity_id FROM businesses WHERE id = $1`, [b.business_id])).rows[0];
      if (!biz) throw badRequest('Business not found in this tenant');
      if (entityId && biz.legal_entity_id && biz.legal_entity_id !== entityId) throw new AppError(409, 'entity_mismatch', 'This business is operated by a different legal entity than the one selected');
      entityId = entityId ?? biz.legal_entity_id ?? null;
    }
    if (entityId && !(await db.query(`SELECT 1 FROM legal_entities WHERE id = $1`, [entityId])).rowCount) throw badRequest('Legal entity not found in this tenant');
    return postEntry(db, p.tenantId!, { type: 'user', id: p.userId, userId: p.userId },
      { memo: b.memo, period: b.period, idempotency_key: b.idempotency_key, lines: b.lines, entity_id: entityId, business_id: b.business_id ?? null });
  });
  res.status(r.replayed ? 200 : 201).json(r);
}));
platformRouter.post('/finance/entries/:id/reverse', requireTenant, requirePerm('finance.approve'), ah(async (req, res) => {
  res.status(201).json(await withTenant(req.principal!.tenantId!, (db) => reverseEntry(db, req.principal!, req.params.id)));
}));
platformRouter.get('/finance/payments', requireTenant, requirePerm('finance.read'), ah(async (req, res) => {
  const pr = req.principal!;
  res.json(await withTenant(pr.tenantId!, async (db) => (await db.query(
    `SELECT p.*, (SELECT json_agg(e ORDER BY e.created_at) FROM payment_events e WHERE e.payment_id = p.id) events FROM payments p
      WHERE ($1::uuid[] IS NULL OR p.legal_entity_id = ANY($1::uuid[])) ORDER BY p.created_at DESC LIMIT 200`, [scopeIds(await entityScope(db, pr.userId))])).rows
    .map((p) => ({ ...p, allowed_transitions: TRANSITIONS[p.state], approval_required: TRANSITIONS[p.state].filter((s) => APPROVAL_REQUIRED.has(s)) }))));
}));
platformRouter.post('/finance/payments', requireTenant, requirePerm('finance.post'), ah(async (req, res) => {
  const b = z.object({ reference: z.string().min(1).max(120), direction: z.enum(['inbound', 'outbound']), amount_minor: z.number().int().positive().max(1e13),
    currency: z.string().length(3), counterparty: z.string().min(1).max(200), idempotency_key: z.string().min(8).max(120),
    legal_entity_id: z.string().uuid().nullish(), business_id: z.string().uuid().nullish(), counterparty_entity_id: z.string().uuid().nullish() }).parse(req.body);
  const r = await withTenant(req.principal!.tenantId!, (db) => createPayment(db, req.principal!, b));
  res.status(r.replayed ? 200 : 201).json(r);
}));
platformRouter.post('/finance/payments/:id/transition', requireTenant, requirePerm('finance.post'), ah(async (req, res) => {
  const b = z.object({ to: z.string(), note: z.string().max(300).optional() }).parse(req.body);
  const p = req.principal!;
  const r = await withTenant(p.tenantId!, (db) => transitionPayment(db, { tenantId: p.tenantId!, type: 'user', id: p.userId, perms: p.permissions }, req.params.id, b.to, { note: b.note }));
  res.status('pending_approval' in r ? 202 : 200).json(r);
}));
platformRouter.get('/finance/reconciliation', requireTenant, requirePerm('finance.read'), ah(async (req, res) => {
  const p = req.principal!;
  res.json(await withTenant(p.tenantId!, async (db) => {
    if (await entityScope(db, p.userId)) throw new AppError(403, 'entity_scope', 'Tenant-wide reconciliation needs unrestricted finance access; use each entity\'s books instead');
    return reconciliation(db, p.tenantId!);
  }));
}));

// ═════════ SENTINEL ═════════
platformRouter.get('/sentinel/audit', requirePerm('sentinel.read'), ah(async (req, res) => {
  res.json(await withScope(scopeOf(req), async (db) => (await db.query(`SELECT seq, tenant_id, actor_type, actor_id, action, target_type, target_id, detail, created_at, left(hash, 16) hash_prefix FROM audit_log ORDER BY seq DESC LIMIT 200`)).rows));
}));
platformRouter.get('/sentinel/audit/verify', requirePerm('sentinel.admin'), ah(async (req, res) => {
  if (!req.principal!.platform) throw forbidden('Chain verification spans all tenants and requires platform scope');
  res.json(await withPlatform(async (db) => (await db.query(`SELECT * FROM audit_verify()`)).rows[0]));
}));
platformRouter.get('/sentinel/security-events', requirePerm('sentinel.read'), ah(async (req, res) => {
  res.json(await withScope(scopeOf(req), async (db) => (await db.query(`SELECT * FROM security_events ORDER BY created_at DESC LIMIT 200`)).rows));
}));
platformRouter.get('/sentinel/keys', requirePerm('sentinel.read'), (_req, res) => res.json({ algorithm: 'AES-256-GCM', password_hashing: 'Argon2id (m=64MiB, t=3)', pin_protection: 'HMAC-SHA256 (separate key)', keys: keyStatus() }));
platformRouter.post('/sentinel/keys/:purpose/rotate', requirePerm('sentinel.admin', 'platform.admin'), ah(async (req, res) => {
  const purpose = z.enum(['data', 'pin', 'file']).parse(req.params.purpose);
  const v = rotateKey(purpose);
  await withPlatform((db) => audit(db, { tenantId: null, actorType: 'user', actorId: req.principal!.userId, action: 'sentinel.key.rotated', targetType: 'key', targetId: `${purpose}-v${v}` }));
  res.json({ purpose, current_version: v });
}));

// ═════════ MISSION CONTROL ═════════
/**
 * Executive command dashboard — every figure is a live query against tenant-scoped data (RLS applies).
 * Series are zero-filled per day so charts never interpolate invented points.
 */
let chainCache: { at: number; v: any } | null = null;
platformRouter.get('/mission/executive', ah(async (req, res) => {
  const p = req.principal!; const platform = !p.tenantId;
  const range = Number(z.enum(['7', '30', '90']).default('30').parse(req.query.days ?? '30'));   // whitelisted → safe to inline
  const data = await withScope(scopeOf(req), async (d) => {
    const q = async (sql: string, args: unknown[] = []) => (await d.query(sql, args)).rows;
    const tz = config.REPORTING_TIMEZONE; const todaySql = `(now() AT TIME ZONE '${tz}')::date`;
    const days = `generate_series((${todaySql} - ${range - 1})::timestamp, ${todaySql}::timestamp, interval '1 day') g(day)`;
    const revenue = await q(`SELECT to_char(g.day,'YYYY-MM-DD') AS day,
        coalesce(sum(pm.amount_minor) FILTER (WHERE pm.direction='inbound' AND pm.state IN ('settled','reconciled','paid_out','captured')),0)::bigint inbound_minor,
        coalesce(sum(pm.amount_minor) FILTER (WHERE pm.direction='outbound' AND pm.state IN ('settled','paid_out')),0)::bigint outbound_minor
      FROM ${days} LEFT JOIN payments pm ON date_trunc('day', pm.created_at AT TIME ZONE '${tz}') = g.day GROUP BY g.day ORDER BY g.day`);
    const leadsDaily = await q(`SELECT to_char(g.day,'YYYY-MM-DD') AS day, count(l.id)::int created, count(l.id) FILTER (WHERE l.status='converted')::int converted
      FROM ${days} LEFT JOIN leads l ON date_trunc('day', l.created_at AT TIME ZONE '${tz}') = g.day GROUP BY g.day ORDER BY g.day`);
    const pipeline = await q(`SELECT s status, count(l.id)::int n FROM unnest(ARRAY['new','contacted','qualified','converted','lost']) s LEFT JOIN leads l ON l.status = s GROUP BY s ORDER BY array_position(ARRAY['new','contacted','qualified','converted','lost'], s)`);
    const agreements = await q(`SELECT status, count(*)::int n FROM agreement_packets GROUP BY status`);
    const portfolio = await q(`SELECT b.id, b.name, b.vertical, b.slug, t.name tenant_name,
        (SELECT count(*)::int FROM leads l WHERE l.business_id = b.id) leads,
        (SELECT count(*)::int FROM leads l WHERE l.business_id = b.id AND l.created_at > now() - make_interval(days => ${range})) leads_30d,
        (SELECT count(*)::int FROM agreement_packets a WHERE a.business_id = b.id AND a.status = 'completed') agreements_completed
      FROM businesses b JOIN tenants t ON t.id = b.tenant_id ORDER BY leads DESC, b.name LIMIT 24`);
    const today = await q(`SELECT count(*)::int shifts, count(*) FILTER (WHERE EXISTS (SELECT 1 FROM time_entries te WHERE te.employee_id = s.employee_id AND te.clock_in BETWEEN s.starts_at - interval '2 hours' AND s.ends_at))::int clocked_in
      FROM shifts s WHERE s.status <> 'cancelled' AND s.starts_at < ((${todaySql} + 1)::timestamp AT TIME ZONE '${tz}') AND s.ends_at > (${todaySql}::timestamp AT TIME ZONE '${tz}')`);
    const bpo = (await q(`SELECT count(*) FILTER (WHERE status NOT IN ('resolved'))::int open, count(*) FILTER (WHERE status NOT IN ('resolved') AND due_at < now())::int breached,
        count(*) FILTER (WHERE status = 'resolved' AND resolved_at > now() - interval '7 days')::int resolved_7d,
        count(*) FILTER (WHERE status = 'resolved' AND resolved_at > now() - interval '7 days' AND resolved_at <= due_at)::int within_sla_7d FROM queue_items`))[0];
    const academy = (await q(`SELECT (SELECT count(*)::int FROM enrollments) enrolled, (SELECT count(*)::int FROM enrollments WHERE status = 'completed') completed, (SELECT count(*)::int FROM certificates) certificates`))[0];
    const approvals = await q(`SELECT id, kind, summary, requested_by_type, created_at FROM approvals WHERE status = 'pending' ORDER BY created_at LIMIT 6`);
    const tasks = await q(`SELECT id, title, due_at, status FROM tasks WHERE status IN ('open','in_progress') ORDER BY due_at NULLS LAST, created_at LIMIT 6`);
    const activity = await q(`SELECT seq, action, actor_type, target_type, created_at FROM audit_log ORDER BY seq DESC LIMIT 12`);
    const finance = (await q(`SELECT count(*)::int payments, count(*) FILTER (WHERE external_network = 'none')::int internal_only FROM payments`))[0];
    // ── Sentinel posture: concrete, checkable controls (no opaque score) ──
    const sec = (await q(`SELECT count(*) FILTER (WHERE severity = 'critical' AND created_at > now() - interval '24 hours')::int critical_24h,
        count(*) FILTER (WHERE kind LIKE 'login.failed%' AND created_at > now() - interval '24 hours')::int failed_logins_24h FROM security_events`))[0];
    const mfa = (await q(`SELECT count(*)::int staff, count(*) FILTER (WHERE mfa_required)::int with_mfa FROM users u WHERE u.status = 'active'
        AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND r.key NOT IN ('customer','bpo_client','student'))`))[0];
    return { revenue, leadsDaily, pipeline, agreements, portfolio, today: today[0], bpo, academy, approvals, tasks, activity, finance, sec, mfa };
  });
  // audit_log is RLS-enabled but deliberately not FORCED: it is written only through the owner-run SECURITY DEFINER
  // audit_append() and is append-only by trigger; the runtime role is still bound by its policy. It is checked separately.
  const rls = (await withPlatform((d) => d.query(`SELECT count(*) FILTER (WHERE c.relname <> 'audit_log')::int total,
        count(*) FILTER (WHERE c.relname <> 'audit_log' AND c.relrowsecurity AND c.relforcerowsecurity)::int forced,
        bool_and(c.relrowsecurity) FILTER (WHERE c.relname = 'audit_log') audit_rls
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind = 'r' AND c.relname NOT IN ('schema_migrations')`))).rows[0];
  const backup = (await withPlatform((d) => d.query(`SELECT finished_at, verify_status, verified_at FROM backup_runs WHERE status = 'succeeded' ORDER BY started_at DESC LIMIT 1`))).rows[0];
  if (platform && (!chainCache || Date.now() - chainCache.at > 60_000)) chainCache = { at: Date.now(), v: (await withPlatform((d) => d.query(`SELECT * FROM audit_verify()`))).rows[0] };
  const keys = keyStatus();
  const controls = [
    { key: 'tenant_isolation', label: 'Tenant isolation (forced RLS)', ok: rls.forced === rls.total && rls.audit_rls === true, detail: `${rls.forced}/${rls.total} business tables force row-level security; audit_log: RLS + append-only, written only via audit_append()` },
    { key: 'audit_chain', label: 'Tamper-evident audit chain', ok: platform ? !!chainCache?.v.ok : null, detail: platform ? `${chainCache?.v.checked} entries verified` : 'verified at platform scope' },
    { key: 'backups', label: 'Verified backup (48 h)', ok: !!backup && backup.verify_status === 'passed' && Date.now() - new Date(backup.verified_at).getTime() < 48 * 3.6e6, detail: backup ? `last verified ${backup.verified_at ?? 'never'}` : 'no successful backup' },
    { key: 'mfa', label: 'Staff MFA coverage', ok: data.mfa.staff > 0 && data.mfa.with_mfa === data.mfa.staff, detail: `${data.mfa.with_mfa}/${data.mfa.staff} staff accounts require MFA` },
    { key: 'threats', label: 'No critical security events (24 h)', ok: data.sec.critical_24h === 0, detail: `${data.sec.critical_24h} critical · ${data.sec.failed_logins_24h} failed logins` },
    { key: 'encryption', label: 'Encryption keys loaded (AES-256-GCM)', ok: keys.every((k) => k.current_version >= 1), detail: keys.map((k) => `${k.purpose} v${k.current_version}`).join(' · ') },
  ];
  const scored = controls.filter((c) => c.ok !== null);
  res.json({ generated_at: new Date().toISOString(), scope: platform ? 'platform' : 'tenant', range_days: range, timezone: config.REPORTING_TIMEZONE, ...data,
    posture: { score: Math.round((scored.filter((c) => c.ok).length / Math.max(1, scored.length)) * 100), passed: scored.filter((c) => c.ok).length, total: scored.length, controls } });
}));

platformRouter.get('/mission/overview', ah(async (req, res) => {
  const p = req.principal!;
  const [db, sunstudio] = await Promise.all([pingDb(), sunStudioHealth()]);
  const counts = await withScope(scopeOf(req), async (d) => {
    const q = async (sql: string) => (await d.query(sql)).rows[0];
    return {
      tenants: (await q(`SELECT count(*)::int n FROM tenants WHERE status = 'active'`)).n,
      businesses: (await q(`SELECT count(*)::int n FROM businesses`)).n,
      users: (await q(`SELECT count(*)::int n FROM users`)).n,
      active_sessions: (await q(`SELECT count(*)::int n FROM sessions WHERE revoked_at IS NULL AND expires_at > now()`)).n,
      leads: await q(`SELECT count(*)::int total, count(*) FILTER (WHERE created_at > now() - interval '24 hours')::int last_24h, count(*) FILTER (WHERE status = 'converted')::int converted FROM leads`),
      tasks_open: (await q(`SELECT count(*)::int n FROM tasks WHERE status IN ('open','in_progress')`)).n,
      approvals_pending: (await q(`SELECT count(*)::int n FROM approvals WHERE status = 'pending'`)).n,
      workflows: await q(`SELECT count(*)::int total, count(*) FILTER (WHERE status = 'failed')::int failed, count(*) FILTER (WHERE status = 'waiting_approval')::int waiting FROM workflow_runs`),
      ai_tasks: await q(`SELECT count(*)::int total, count(*) FILTER (WHERE status = 'succeeded')::int succeeded, count(*) FILTER (WHERE status IN ('submitted','running','dispatching'))::int in_flight, count(*) FILTER (WHERE status = 'denied')::int denied, count(*) FILTER (WHERE status = 'unavailable')::int unavailable FROM ai_tasks`),
      security: await q(`SELECT count(*) FILTER (WHERE severity = 'critical' AND created_at > now() - interval '24 hours')::int critical_24h, count(*) FILTER (WHERE severity = 'warning' AND created_at > now() - interval '24 hours')::int warning_24h FROM security_events`),
      finance: await q(`SELECT count(*)::int payments, coalesce(sum(amount_minor) FILTER (WHERE direction = 'inbound' AND state IN ('settled','reconciled','paid_out')),0)::bigint settled_inbound_minor FROM payments`),
      documents: await q(`SELECT count(*)::int n, coalesce(sum(size_bytes),0)::bigint bytes FROM documents`),
      published_configs: (await q(`SELECT count(*)::int n FROM config_documents WHERE status = 'published'`)).n,
      audit_entries: (await q(`SELECT count(*)::int n FROM audit_log`)).n,
    };
  });
  // Backups are platform-level (backup_runs is platform-only under RLS); tenants see only the protection state.
  const last = db.ok ? (await withPlatform(async (d) => (await d.query(
    `SELECT status, finished_at, verify_status, verified_at FROM backup_runs ORDER BY started_at DESC LIMIT 1`)).rows[0])) : null;
  const backups = !last ? { status: 'none', detail: config.BACKUP_INTERVAL_HOURS ? `scheduled every ${config.BACKUP_INTERVAL_HOURS} h — no backup yet` : 'no backup yet; scheduler off' }
    : { status: last.status === 'succeeded' ? (last.verify_status === 'passed' ? 'verified' : last.verify_status === 'failed' ? 'verify_failed' : 'unverified') : last.status,
        last_at: p.tenantId ? undefined : last.finished_at, verified_at: p.tenantId ? undefined : last.verified_at, interval_hours: config.BACKUP_INTERVAL_HOURS };
  res.json({ generated_at: new Date().toISOString(), scope: p.tenantId ? 'tenant' : 'platform', database: db, sunstudio, boss_process: bossProcessMetrics(), counts, backups });
}));

/** Data for the 3D business network. Every node is a real entity with a navigation destination. */
platformRouter.get('/mission/network', ah(async (req, res) => {
  const p = req.principal!;
  const nodes = await withScope(scopeOf(req), async (db) => {
    const out: any[] = [];
    for (const t of (await db.query(`SELECT id, name, is_demo FROM tenants WHERE status = 'active'`)).rows)
      out.push({ id: t.id, kind: 'tenant', label: t.name + (t.is_demo ? ' (DEMO)' : ''), to: '/tenants', tenant_id: t.id });
    for (const b of (await db.query(`SELECT b.id, b.name, b.tenant_id, b.vertical, (SELECT count(*)::int FROM leads l WHERE l.business_id = b.id) leads FROM businesses b`)).rows)
      out.push({ id: b.id, kind: 'business', label: b.name, to: `/crm?business_id=${b.id}`, tenant_id: b.tenant_id, metric: b.leads, sub: b.vertical });
    for (const a of (await db.query(`SELECT DISTINCT ON (agent_key) agent_key, agent_name FROM sunstudio_agent_grants WHERE enabled ORDER BY agent_key, (tenant_id IS NULL)`)).rows)
      out.push({ id: `agent:${a.agent_key}`, kind: 'agent', label: a.agent_name, to: '/sun-studio', sub: 'Sun Studio AI Swarm' });
    const mods = [['crm', 'CRM', '/crm'], ['marketing', 'Marketing', '/marketing'], ['finance', 'Finance', '/finance'], ['workforce', 'Workforce', '/tasks'],
      ['security', 'Sentinel', '/sentinel'], ['automation', 'Automation', '/designer'], ['documents', 'Documents', '/documents']];
    for (const [id, label, to] of mods) out.push({ id: `service:${id}`, kind: 'service', label, to });
    return out;
  });
  res.json({ nodes, generated_at: new Date().toISOString(), scope: p.tenantId ? 'tenant' : 'platform' });
}));
