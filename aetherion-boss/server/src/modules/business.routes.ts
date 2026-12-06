import { Router } from 'express';
import { z } from 'zod';
import fs from 'node:fs';
import path from 'node:path';
import { ah, AppError, badRequest, notFound } from '../lib/errors.js';
import { requirePerm, requireTenant } from '../auth/service.js';
import { hasPerm, type Permission } from '../auth/permissions.js';
import { withTenant, type Db } from '../db/pool.js';
import { audit } from '../sentinel/audit.js';
import { bus } from '../events/bus.js';
import { encrypt, decryptBuffer, sha256, currentKeyVersion } from '../sentinel/crypto.js';
import { runTriggered } from './designer/workflows.js';
import { validateCustom } from './designer/service.js';
import { config } from '../config.js';

export const businessRouter = Router();
businessRouter.use(requireTenant);

// ───── CRM: leads / prospects / customers ─────

/** Foreign keys are checked by PostgreSQL WITHOUT row-level security, so every referenced id from a request must be proven
 *  visible inside the caller's tenant before it is written (blocks forged cross-tenant references). */
async function assertInTenant(db: Db, refs: { account_id?: string | null; owner_user_id?: string | null; business_id?: string | null; campaign_id?: string | null }) {
  const checks: [string | null | undefined, string, string][] = [[refs.account_id, 'accounts', 'Account'], [refs.owner_user_id, 'users', 'Owner'], [refs.business_id, 'businesses', 'Business'], [refs.campaign_id, 'campaigns', 'Campaign']];
  for (const [id, table, label] of checks) if (id && !(await db.query(`SELECT 1 FROM ${table} WHERE id = $1`, [id])).rowCount) throw badRequest(`${label} not found in this tenant`);
}
const leadIn = z.object({
  first_name: z.string().min(1).max(80), last_name: z.string().max(80).default(''),
  email: z.string().email().max(200).optional().or(z.literal('').transform(() => undefined)),
  phone: z.string().max(30).optional(), company: z.string().max(120).optional(),
  source: z.string().max(60).default('manual'), business_id: z.string().uuid().optional(), campaign_id: z.string().uuid().optional(), account_id: z.string().uuid().optional(),
  consent_marketing: z.boolean().default(false), custom: z.record(z.string(), z.unknown()).default({}),
});

businessRouter.get('/crm/leads', requirePerm('crm.read'), ah(async (req, res) => {
  const q = z.object({ q: z.string().optional(), status: z.string().optional(), stage: z.string().optional(), business_id: z.string().uuid().optional(), account_id: z.string().uuid().optional(), owner: z.string().optional(), archived: z.enum(['true', 'false']).default('false'), limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(
    `SELECT l.*, b.name business_name, c.name campaign_name, a.name account_name, ou.display_name owner_name FROM leads l LEFT JOIN businesses b ON b.id = l.business_id LEFT JOIN campaigns c ON c.id = l.campaign_id
       LEFT JOIN accounts a ON a.id = l.account_id LEFT JOIN users ou ON ou.id = l.owner_user_id
      WHERE ($1::text IS NULL OR (l.first_name || ' ' || l.last_name || ' ' || coalesce(l.email,'') || ' ' || coalesce(l.company,'')) ILIKE '%' || $1 || '%')
        AND ($2::text IS NULL OR l.status = $2) AND ($3::text IS NULL OR l.stage = $3) AND ($4::uuid IS NULL OR l.business_id = $4)
        AND ($6::uuid IS NULL OR l.account_id = $6) AND ($7::text IS NULL OR ($7 = 'none' AND l.owner_user_id IS NULL) OR l.owner_user_id::text = $7)
        AND (l.archived_at IS NOT NULL) = $8
      ORDER BY l.created_at DESC LIMIT $5`, [q.q ?? null, q.status ?? null, q.stage ?? null, q.business_id ?? null, q.limit, q.account_id ?? null, q.owner ?? null, q.archived === 'true'])).rows));
}));

businessRouter.post('/crm/leads', requirePerm('crm.write'), ah(async (req, res) => {
  const b = leadIn.parse(req.body);
  const force = req.query.allow_duplicate === 'true';
  const p = req.principal!;
  const out = await withTenant(p.tenantId!, async (db) => {
    if (b.email && !force) {
      const dup = await db.query(`SELECT id, first_name, last_name FROM leads WHERE lower(email) = lower($1) LIMIT 1`, [b.email]);
      if (dup.rowCount) throw new AppError(409, 'duplicate_lead', 'A lead with this email already exists', dup.rows[0]);
    }
    await assertInTenant(db, { account_id: b.account_id, business_id: b.business_id, campaign_id: b.campaign_id });
    b.custom = await validateCustom(db, p.tenantId!, 'leads', b.custom);
    const l = (await db.query(
      `INSERT INTO leads (tenant_id, business_id, campaign_id, first_name, last_name, email, phone, company, source, consent_marketing, custom, owner_user_id, account_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [p.tenantId, b.business_id ?? null, b.campaign_id ?? null, b.first_name, b.last_name, b.email ?? null, b.phone ?? null, b.company ?? null, b.source, b.consent_marketing, JSON.stringify(b.custom), p.userId, b.account_id ?? null])).rows[0];
    await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_id) VALUES ($1,'lead',$2,'system','Lead created',$3)`, [p.tenantId, l.id, p.userId]);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.lead.created', targetType: 'lead', targetId: l.id });
    const runs = await runTriggered(db, p.tenantId!, 'lead.created', { type: 'lead', id: l.id, data: { ...l } });
    return { lead: l, workflow_runs: runs.map((r) => ({ run_id: r.run_id, status: r.status })) };
  });
  bus.publish({ tenantId: p.tenantId, type: 'lead.created', payload: { source: b.source } });
  res.status(201).json(out);
}));

businessRouter.get('/crm/leads/:id', requirePerm('crm.read'), ah(async (req, res) => {
  const out = await withTenant(req.principal!.tenantId!, async (db) => {
    const l = (await db.query(`SELECT * FROM leads WHERE id = $1`, [req.params.id])).rows[0];
    if (!l) throw notFound('Lead not found');
    return { lead: l, activities: (await db.query(`SELECT * FROM activities WHERE subject_type = 'lead' AND subject_id = $1 ORDER BY created_at DESC`, [l.id])).rows,
      tasks: (await db.query(`SELECT * FROM tasks WHERE related_type = 'lead' AND related_id = $1 ORDER BY created_at DESC`, [l.id])).rows };
  });
  res.json(out);
}));

businessRouter.patch('/crm/leads/:id', requirePerm('crm.write'), ah(async (req, res) => {
  const b = z.object({ status: z.enum(['new', 'contacted', 'qualified', 'converted', 'lost']).optional(), stage: z.enum(['lead', 'prospect', 'customer']).optional(),
    owner_user_id: z.string().uuid().nullable().optional(), account_id: z.string().uuid().nullable().optional(), phone: z.string().max(30).optional(), company: z.string().max(120).optional(), consent_marketing: z.boolean().optional(),
    custom: z.record(z.string(), z.unknown()).optional() }).parse(req.body);
  const p = req.principal!;
  res.json(await withTenant(p.tenantId!, async (db) => {
    const prev = (await db.query(`SELECT * FROM leads WHERE id = $1 FOR UPDATE`, [req.params.id])).rows[0];
    if (!prev) throw notFound('Lead not found');
    await assertInTenant(db, { account_id: b.account_id, owner_user_id: b.owner_user_id });
    if (b.custom) b.custom = await validateCustom(db, p.tenantId!, 'leads', b.custom, prev.custom);
    const sets = Object.entries(b).filter(([, v]) => v !== undefined).map(([k, v]) => [k, k === 'custom' ? JSON.stringify(v) : v] as const);
    if (!sets.length) return prev;
    const l = (await db.query(`UPDATE leads SET ${sets.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`, [req.params.id, ...sets.map(([, v]) => v)])).rows[0];
    if (b.status && b.status !== prev.status) await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_id) VALUES ($1,'lead',$2,'status_change',$3,$4)`, [p.tenantId, l.id, `${prev.status} → ${b.status}`, p.userId]);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.lead.updated', targetType: 'lead', targetId: l.id, detail: b.custom ? { ...b, custom: Object.keys(req.body.custom ?? {}) } : b });
    return l;
  }));
}));

businessRouter.post('/crm/leads/:id/activities', requirePerm('crm.write'), ah(async (req, res) => {
  const b = z.object({ kind: z.enum(['note', 'call', 'email', 'meeting', 'sms']), body: z.string().min(1).max(5000) }).parse(req.body);
  const p = req.principal!;
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    if (!(await db.query(`SELECT 1 FROM leads WHERE id = $1`, [req.params.id])).rowCount) throw notFound('Lead not found');
    return (await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_id) VALUES ($1,'lead',$2,$3,$4,$5) RETURNING *`, [p.tenantId, req.params.id, b.kind, b.body, p.userId])).rows[0];
  }));
}));

const csvCell = (v: unknown) => { const s = v === null || v === undefined ? '' : String(v); const safe = /^[=+\-@]/.test(s) ? `'${s}` : s; return /[",\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe; };
businessRouter.get('/crm/leads.csv', requirePerm('crm.read'), ah(async (req, res) => {
  const p = req.principal!;
  const rows = await withTenant(p.tenantId!, async (db) => {
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.export', targetType: 'leads' });
    return (await db.query(`SELECT first_name, last_name, email, phone, company, source, status, stage, created_at FROM leads ORDER BY created_at`)).rows;
  });
  const cols = ['first_name', 'last_name', 'email', 'phone', 'company', 'source', 'status', 'stage', 'created_at'];
  res.type('text/csv').attachment('leads.csv').send([cols.join(','), ...rows.map((r) => cols.map((c) => csvCell(c === 'created_at' ? new Date(r[c]).toISOString() : r[c])).join(','))].join('\n'));
}));

businessRouter.post('/crm/leads/import', requirePerm('crm.write'), ah(async (req, res) => {
  const rows = z.array(leadIn).max(5000).parse(req.body?.leads);
  const p = req.principal!;
  res.json(await withTenant(p.tenantId!, async (db) => {
    let created = 0; const skipped: string[] = [];
    for (const b of rows) {
      if (b.email && (await db.query(`SELECT 1 FROM leads WHERE lower(email) = lower($1)`, [b.email])).rowCount) { skipped.push(b.email); continue; }
      await db.query(`INSERT INTO leads (tenant_id, business_id, first_name, last_name, email, phone, company, source, consent_marketing) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [p.tenantId, b.business_id ?? null, b.first_name, b.last_name, b.email ?? null, b.phone ?? null, b.company ?? null, b.source || 'import', b.consent_marketing]);
      created++;
    }
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.import', detail: { created, skipped_duplicates: skipped.length } });
    return { created, skipped_duplicates: skipped };
  }));
}));

// ───── Marketing ─────
businessRouter.get('/marketing/campaigns', requirePerm('crm.read'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(
    `SELECT c.*, b.name business_name, (SELECT count(*)::int FROM leads l WHERE l.campaign_id = c.id) leads,
            (SELECT count(*)::int FROM leads l WHERE l.campaign_id = c.id AND l.status = 'converted') converted
       FROM campaigns c LEFT JOIN businesses b ON b.id = c.business_id ORDER BY c.created_at DESC`)).rows));
}));
businessRouter.post('/marketing/campaigns', requirePerm('marketing.write'), ah(async (req, res) => {
  const b = z.object({ name: z.string().min(1), channel: z.string().min(1), business_id: z.string().uuid().optional() }).parse(req.body);
  res.status(201).json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(`INSERT INTO campaigns (tenant_id, business_id, name, channel) VALUES ($1,$2,$3,$4) RETURNING *`, [req.principal!.tenantId, b.business_id ?? null, b.name, b.channel])).rows[0]));
}));
businessRouter.get('/marketing/attribution', requirePerm('crm.read'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(
    `SELECT source, count(*)::int leads, count(*) FILTER (WHERE status = 'qualified')::int qualified, count(*) FILTER (WHERE status = 'converted')::int converted,
            round(100.0 * count(*) FILTER (WHERE status = 'converted') / nullif(count(*),0), 1) conversion_pct
       FROM leads GROUP BY source ORDER BY leads DESC`)).rows));
}));

// ───── Tasks ─────
businessRouter.get('/tasks', requirePerm('tasks.read'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(`SELECT t.*, u.display_name assignee FROM tasks t LEFT JOIN users u ON u.id = t.assignee_user_id ORDER BY (t.status IN ('done','cancelled')), t.due_at NULLS LAST, t.created_at DESC LIMIT 300`)).rows));
}));
businessRouter.post('/tasks', requirePerm('tasks.write'), ah(async (req, res) => {
  const b = z.object({ title: z.string().min(1).max(200), assignee_user_id: z.string().uuid().optional(), due_at: z.string().datetime().optional(), related_type: z.string().optional(), related_id: z.string().uuid().optional() }).parse(req.body);
  const p = req.principal!;
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    if (b.assignee_user_id && !(await db.query(`SELECT 1 FROM users WHERE id = $1`, [b.assignee_user_id])).rowCount) throw badRequest('Assignee not in this tenant');
    const t = (await db.query(`INSERT INTO tasks (tenant_id, title, assignee_user_id, due_at, related_type, related_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`, [p.tenantId, b.title, b.assignee_user_id ?? null, b.due_at ?? null, b.related_type ?? null, b.related_id ?? null, p.userId])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'tasks.created', targetType: 'task', targetId: t.id });
    return t;
  }));
}));
businessRouter.patch('/tasks/:id', requirePerm('tasks.write'), ah(async (req, res) => {
  const b = z.object({ status: z.enum(['open', 'in_progress', 'done', 'cancelled']).optional(), assignee_user_id: z.string().uuid().nullable().optional() }).parse(req.body);
  res.json(await withTenant(req.principal!.tenantId!, async (db) => {
    const t = (await db.query(`UPDATE tasks SET status = coalesce($2, status), assignee_user_id = CASE WHEN $4 THEN $3 ELSE assignee_user_id END WHERE id = $1 RETURNING *`, [req.params.id, b.status ?? null, b.assignee_user_id ?? null, b.assignee_user_id !== undefined])).rows[0];
    if (!t) throw notFound('Task not found');
    return t;
  }));
}));

// ───── Approvals inbox ─────
// Deciders (any approval authority) see the whole queue; other staff see only requests they raised. Portal-only accounts get nothing.
const APPROVAL_DECIDERS: Permission[] = ['approvals.decide', 'finance.approve', 'ai.approve', 'cases.decide'];
businessRouter.get('/approvals', ah(async (req, res) => {
  const p = req.principal!;
  const decider = APPROVAL_DECIDERS.some((x) => hasPerm(p.permissions, x));
  res.json(await withTenant(p.tenantId!, async (db) => (await db.query(
    `SELECT * FROM approvals WHERE $1::boolean OR (requested_by_type = 'user' AND requested_by = $2) ORDER BY (status <> 'pending'), created_at DESC LIMIT 200`,
    [decider, p.userId])).rows));
}));
businessRouter.post('/approvals/:id/decide', ah(async (req, res) => {
  const b = z.object({ decision: z.enum(['approved', 'rejected']), reason: z.string().max(500).optional() }).parse(req.body);
  const { decideApproval } = await import('./sunstudio/bridge.js');
  res.json(await decideApproval(req.principal!, req.params.id, b.decision, b.reason));
}));

// ───── People who can own/work records (for owner and assignee pickers; no emails or roles exposed) ─────
businessRouter.get('/crm/assignees', requirePerm('crm.read'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(
    `SELECT u.id, u.display_name, bool_or('cases.write' = ANY(r.permissions)) can_work_cases FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id
      WHERE u.status = 'active' AND r.key NOT IN ('customer','bpo_client','student') GROUP BY u.id ORDER BY u.display_name`)).rows));
}));

// ───── Lead archive / restore (soft; history and audit retained) ─────
businessRouter.post('/crm/leads/:id/archive', requirePerm('crm.write'), ah(async (req, res) => {
  const b = z.object({ archived: z.boolean(), reason: z.string().max(500).optional() }).parse(req.body); const p = req.principal!;
  res.json(await withTenant(p.tenantId!, async (db) => {
    const l = (await db.query(`UPDATE leads SET archived_at = CASE WHEN $2 THEN now() ELSE NULL END, updated_at = now() WHERE id = $1 RETURNING id, archived_at`, [req.params.id, b.archived])).rows[0];
    if (!l) throw notFound('Lead not found');
    await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_id) VALUES ($1,'lead',$2,'system',$3,$4)`, [p.tenantId, l.id, b.archived ? `Archived${b.reason ? `: ${b.reason}` : ''}` : 'Restored from archive', p.userId]);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: b.archived ? 'crm.lead.archived' : 'crm.lead.restored', targetType: 'lead', targetId: l.id });
    return l;
  }));
}));

// ───── Accounts (companies) ─────
const accountIn = z.object({ name: z.string().min(2).max(160), business_id: z.string().uuid().nullable().optional(), industry: z.string().max(80).nullable().optional(), website: z.string().max(200).nullable().optional(),
  phone: z.string().max(30).nullable().optional(), notes: z.string().max(5000).nullable().optional(), owner_user_id: z.string().uuid().nullable().optional(),
  custom: z.record(z.string(), z.unknown()).optional() });
businessRouter.get('/crm/accounts', requirePerm('crm.read'), ah(async (req, res) => {
  const q = z.object({ q: z.string().max(100).optional(), status: z.enum(['active', 'archived']).default('active') }).parse(req.query);
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(
    `SELECT a.*, b.name business_name, u.display_name owner_name, (SELECT count(*)::int FROM leads l WHERE l.account_id = a.id AND l.archived_at IS NULL) contacts,
            (SELECT count(*)::int FROM cases c WHERE c.account_id = a.id) cases
       FROM accounts a LEFT JOIN businesses b ON b.id = a.business_id LEFT JOIN users u ON u.id = a.owner_user_id
      WHERE a.status = $2 AND ($1::text IS NULL OR a.name ILIKE '%' || $1 || '%' OR coalesce(a.industry,'') ILIKE '%' || $1 || '%') ORDER BY a.name LIMIT 500`, [q.q ?? null, q.status])).rows));
}));
businessRouter.post('/crm/accounts', requirePerm('crm.write'), ah(async (req, res) => {
  const b = accountIn.parse(req.body); const p = req.principal!;
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    if ((await db.query(`SELECT 1 FROM accounts WHERE lower(name) = lower($1)`, [b.name])).rowCount) throw new AppError(409, 'duplicate_account', 'An account with this name already exists');
    await assertInTenant(db, { owner_user_id: b.owner_user_id, business_id: b.business_id });
    const custom = await validateCustom(db, p.tenantId!, 'accounts', b.custom ?? {});
    const a = (await db.query(`INSERT INTO accounts (tenant_id, name, business_id, industry, website, phone, notes, owner_user_id, custom) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [p.tenantId, b.name, b.business_id ?? null, b.industry ?? null, b.website ?? null, b.phone ?? null, b.notes ?? null, b.owner_user_id ?? null, JSON.stringify(custom)])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.account.created', targetType: 'account', targetId: a.id });
    return a;
  }));
}));
businessRouter.get('/crm/accounts/:id', requirePerm('crm.read'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => {
    const a = (await db.query(`SELECT a.*, u.display_name owner_name FROM accounts a LEFT JOIN users u ON u.id = a.owner_user_id WHERE a.id = $1`, [req.params.id])).rows[0];
    if (!a) throw notFound('Account not found');
    const contacts = (await db.query(`SELECT id, first_name, last_name, email, phone, status FROM leads WHERE account_id = $1 AND archived_at IS NULL ORDER BY first_name`, [a.id])).rows;
    const cases = (await db.query(`SELECT id, case_number, title, status FROM cases WHERE account_id = $1 ORDER BY created_at DESC`, [a.id])).rows;
    return { account: a, contacts, cases };
  }));
}));
businessRouter.patch('/crm/accounts/:id', requirePerm('crm.write'), ah(async (req, res) => {
  const b = accountIn.partial().extend({ status: z.enum(['active', 'archived']).optional() }).parse(req.body); const p = req.principal!;
  res.json(await withTenant(p.tenantId!, async (db) => {
    if (b.custom) {
      const prev = (await db.query(`SELECT custom FROM accounts WHERE id = $1 FOR UPDATE`, [req.params.id])).rows[0];
      if (!prev) throw notFound('Account not found');
      b.custom = await validateCustom(db, p.tenantId!, 'accounts', b.custom, prev.custom);
    }
    const sets = Object.entries(b).filter(([, v]) => v !== undefined).map(([k, v]) => [k, k === 'custom' ? JSON.stringify(v) : v] as const);
    if (!sets.length) throw badRequest('Nothing to update');
    await assertInTenant(db, { owner_user_id: b.owner_user_id, business_id: b.business_id });
    if (b.name && (await db.query(`SELECT 1 FROM accounts WHERE lower(name) = lower($1) AND id <> $2`, [b.name, req.params.id])).rowCount) throw new AppError(409, 'duplicate_account', 'An account with this name already exists');
    const a = (await db.query(`UPDATE accounts SET ${sets.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`, [req.params.id, ...sets.map(([, v]) => v)])).rows[0];
    if (!a) throw notFound('Account not found');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: b.status === 'archived' ? 'crm.account.archived' : 'crm.account.updated', targetType: 'account', targetId: a.id, detail: { fields: sets.map(([k]) => k) } });
    return a;
  }));
}));

// ───── Documents: encrypted, tenant-separated, integrity-checked ─────
const storageRoot = () => config.STORAGE_DIR;
businessRouter.get('/documents', requirePerm('docs.read'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(`SELECT id, name, category, mime, size_bytes, sha256, version, related_type, related_id, created_at FROM documents ORDER BY created_at DESC`)).rows));
}));
businessRouter.post('/documents', requirePerm('docs.write'), ah(async (req, res) => {
  const b = z.object({ name: z.string().min(1).max(200), category: z.string().max(60).default('general'), mime: z.string().max(100), content_base64: z.string().max(14_000_000),
    related_type: z.string().optional(), related_id: z.string().uuid().optional() }).parse(req.body);
  const buf = Buffer.from(b.content_base64, 'base64');
  if (!buf.length) throw badRequest('Empty file');
  const p = req.principal!;
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const prior = await db.query(`SELECT max(version)::int v FROM documents WHERE name = $1 AND coalesce(related_id::text,'') = coalesce($2,'')`, [b.name, b.related_id ?? null]);
    const id = crypto.randomUUID();
    const dir = path.join(storageRoot(), p.tenantId!);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const ref = `${p.tenantId}/${id}.enc`;
    fs.writeFileSync(path.join(storageRoot(), ref), encrypt(buf, `doc:${p.tenantId}:${id}`, 'file'), { mode: 0o600 });
    const d = (await db.query(
      `INSERT INTO documents (id, tenant_id, name, category, mime, size_bytes, sha256, storage_ref, key_version, version, related_type, related_id, uploaded_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id, name, version, sha256, size_bytes`,
      [id, p.tenantId, b.name, b.category, b.mime, buf.length, sha256(buf), ref, currentKeyVersion('file'), (prior.rows[0].v ?? 0) + 1, b.related_type ?? null, b.related_id ?? null, p.userId])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'docs.uploaded', targetType: 'document', targetId: id, detail: { sha256: d.sha256 } });
    return d;
  }));
}));
businessRouter.get('/documents/:id/download', requirePerm('docs.read'), ah(async (req, res) => {
  const p = req.principal!;
  const d = await withTenant(p.tenantId!, async (db) => {
    const row = (await db.query(`SELECT * FROM documents WHERE id = $1`, [req.params.id])).rows[0];
    if (!row) throw notFound('Document not found');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'docs.downloaded', targetType: 'document', targetId: row.id });
    return row;
  });
  const buf = decryptBuffer(fs.readFileSync(path.join(storageRoot(), d.storage_ref), 'utf8'), `doc:${d.tenant_id}:${d.id}`, 'file');
  if (sha256(buf) !== d.sha256) throw new AppError(500, 'integrity_failure', 'Stored document failed integrity verification');
  res.type(d.mime).attachment(d.name).send(buf);
}));
