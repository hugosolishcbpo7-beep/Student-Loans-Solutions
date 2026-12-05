/**
 * Applications & Case Management.
 * Case types define a validated application form per business. Cases follow an enforced state machine; approving or
 * declining always goes through a four-eyes approval (requester ≠ decider, decider needs cases.decide). Every change is
 * written to the append-only case_events history and the hash-chained audit log. Supporting documents are encrypted.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { ah, AppError, badRequest, notFound } from '../lib/errors.js';
import { requirePerm, requireTenant } from '../auth/service.js';
import { withTenant, type Db } from '../db/pool.js';
import { audit } from '../sentinel/audit.js';
import { bus } from '../events/bus.js';
import { storeDocument } from './documents/store.js';

export const casesRouter = Router();
casesRouter.use('/cases', requireTenant);
const P = (req: Request) => req.principal!;

export const FIELD_TYPES = ['text', 'number', 'money', 'date', 'select', 'boolean'] as const;
const fieldDef = z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{0,40}$/), label: z.string().min(1).max(80), type: z.enum(FIELD_TYPES),
  required: z.boolean().default(false), options: z.array(z.string().min(1).max(80)).max(40).optional(), help: z.string().max(200).optional() });
type FieldDef = z.infer<typeof fieldDef>;

/** Transitions a user may perform directly. approved/declined are reachable ONLY through a four-eyes decision. */
const TRANSITIONS: Record<string, string[]> = {
  draft: ['submitted', 'withdrawn'], submitted: ['in_review', 'withdrawn'], in_review: ['pending_documents', 'withdrawn'],
  pending_documents: ['in_review', 'withdrawn'], approved: ['closed'], declined: ['closed'], withdrawn: [], closed: [],
};
const FINAL = new Set(['approved', 'declined', 'withdrawn', 'closed']);

/** Validates application data against the case type: unknown keys rejected, types enforced, required checked on submit. */
export function validateCaseData(fields: FieldDef[], data: Record<string, unknown>, requireAll: boolean) {
  const errors: Record<string, string> = {}; const out: Record<string, unknown> = {};
  const byKey = new Map(fields.map((f) => [f.key, f]));
  for (const k of Object.keys(data)) if (!byKey.has(k)) errors[k] = 'Unknown field';
  for (const f of fields) {
    const v = data[f.key];
    if (v === undefined || v === null || v === '') { if (requireAll && f.required) errors[f.key] = `${f.label} is required`; continue; }
    switch (f.type) {
      case 'text': if (typeof v !== 'string' || v.length > 2000) errors[f.key] = 'Must be text (max 2000)'; else out[f.key] = v.trim(); break;
      case 'number': { const n = Number(v); if (!Number.isFinite(n)) errors[f.key] = 'Must be a number'; else out[f.key] = n; break; }
      case 'money': { const n = Number(v); if (!Number.isFinite(n) || n < 0 || Math.round(n * 100) !== n * 100) errors[f.key] = 'Must be a non-negative amount with at most 2 decimals'; else out[f.key] = n; break; }
      case 'date': if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) errors[f.key] = 'Must be a date (YYYY-MM-DD)'; else out[f.key] = v; break;
      case 'select': if (typeof v !== 'string' || !(f.options ?? []).includes(v)) errors[f.key] = `Must be one of: ${(f.options ?? []).join(', ')}`; else out[f.key] = v; break;
      case 'boolean': if (typeof v !== 'boolean') errors[f.key] = 'Must be yes/no'; else out[f.key] = v; break;
    }
  }
  if (Object.keys(errors).length) throw new AppError(422, 'validation_failed', 'Some fields are invalid', { fields: errors });
  return out;
}

async function event(db: Db, p: { tenantId: string | null; userId: string }, caseId: string, kind: string, e: { from?: string; to?: string; body?: string; detail?: unknown; actorType?: string } = {}) {
  await db.query(`INSERT INTO case_events (tenant_id, case_id, kind, from_status, to_status, body, detail, actor_type, actor_id) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [p.tenantId, caseId, kind, e.from ?? null, e.to ?? null, e.body ?? null, JSON.stringify(e.detail ?? {}), e.actorType ?? 'user', p.userId]);
}
async function loadCase(db: Db, id: string, lock = false) {
  const c = (await db.query(`SELECT c.*, t.fields, t.name type_name, t.key type_key FROM cases c JOIN case_types t ON t.id = c.case_type_id WHERE c.id = $1 ${lock ? 'FOR UPDATE OF c' : ''}`, [id])).rows[0];
  if (!c) throw notFound('Case not found');
  return c;
}

// ═════════ Case types (application forms) ═════════
casesRouter.get('/cases/types', requirePerm('cases.read'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(`SELECT t.*, b.name business_name FROM case_types t LEFT JOIN businesses b ON b.id = t.business_id ORDER BY t.name`)).rows));
}));
casesRouter.post('/cases/types', requirePerm('tenant.manage'), ah(async (req, res) => {
  const b = z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/), name: z.string().min(2).max(120), prefix: z.string().regex(/^[A-Z]{2,6}$/), business_id: z.string().uuid().optional(),
    fields: z.array(fieldDef).min(1).max(60) }).parse(req.body);
  if (new Set(b.fields.map((f) => f.key)).size !== b.fields.length) throw badRequest('Field keys must be unique');
  if (b.fields.some((f) => f.type === 'select' && !(f.options ?? []).length)) throw badRequest('Select fields need options');
  const p = P(req);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const t = (await db.query(`INSERT INTO case_types (tenant_id, business_id, key, name, prefix, fields) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [p.tenantId, b.business_id ?? null, b.key, b.name, b.prefix, JSON.stringify(b.fields)])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'cases.type.created', targetType: 'case_type', targetId: t.id });
    return t;
  }));
}));

casesRouter.patch('/cases/types/:id', requirePerm('tenant.manage'), ah(async (req, res) => {
  // Only activation and the display name change after creation: existing applications keep validating against their fields.
  const b = z.object({ active: z.boolean().optional(), name: z.string().min(2).max(120).optional() }).parse(req.body); const p = P(req);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const t = (await db.query(`UPDATE case_types SET active = coalesce($2, active), name = coalesce($3, name) WHERE id = $1 RETURNING *`, [req.params.id, b.active ?? null, b.name ?? null])).rows[0];
    if (!t) throw notFound('Application form not found');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'cases.type.updated', targetType: 'case_type', targetId: t.id, detail: b });
    return t;
  }));
}));

// ═════════ Cases ═════════
casesRouter.get('/cases', requirePerm('cases.read'), ah(async (req, res) => {
  const q = z.object({ status: z.string().optional(), type: z.string().uuid().optional(), assignee: z.string().optional(), q: z.string().max(100).optional(), lead_id: z.string().uuid().optional() }).parse(req.query);
  const p = P(req);
  res.json(await withTenant(p.tenantId!, async (db) => (await db.query(
    `SELECT c.id, c.case_number, c.title, c.status, c.priority, c.created_at, c.updated_at, c.decision, c.lead_id, t.name type_name, b.name business_name,
            u.display_name assignee_name, c.assignee_user_id, l.first_name || ' ' || l.last_name lead_name,
            EXISTS (SELECT 1 FROM approvals a WHERE a.kind = 'case.decision' AND a.status = 'pending' AND a.payload->>'case_id' = c.id::text) decision_pending
       FROM cases c JOIN case_types t ON t.id = c.case_type_id LEFT JOIN businesses b ON b.id = c.business_id LEFT JOIN users u ON u.id = c.assignee_user_id LEFT JOIN leads l ON l.id = c.lead_id
      WHERE ($1::text IS NULL OR c.status = $1) AND ($2::uuid IS NULL OR c.case_type_id = $2) AND ($3::text IS NULL OR ($3 = 'me' AND c.assignee_user_id = $6) OR ($3 = 'none' AND c.assignee_user_id IS NULL) OR c.assignee_user_id::text = $3)
        AND ($4::text IS NULL OR c.case_number ILIKE '%' || $4 || '%' OR c.title ILIKE '%' || $4 || '%' OR (l.first_name || ' ' || l.last_name) ILIKE '%' || $4 || '%')
        AND ($5::uuid IS NULL OR c.lead_id = $5)
      ORDER BY c.updated_at DESC LIMIT 300`, [q.status ?? null, q.type ?? null, q.assignee ?? null, q.q ?? null, q.lead_id ?? null, p.userId])).rows));
}));

casesRouter.post('/cases', requirePerm('cases.write'), ah(async (req, res) => {
  const b = z.object({ case_type_id: z.string().uuid(), lead_id: z.string().uuid().optional(), account_id: z.string().uuid().optional(), title: z.string().min(2).max(200).optional(),
    data: z.record(z.string(), z.unknown()).default({}), priority: z.number().int().min(1).max(5).default(3) }).parse(req.body);
  const p = P(req);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const t = (await db.query(`SELECT * FROM case_types WHERE id = $1 AND active`, [b.case_type_id])).rows[0];
    if (!t) throw badRequest('Unknown or inactive case type');
    const lead = b.lead_id ? (await db.query(`SELECT id, first_name, last_name, account_id FROM leads WHERE id = $1`, [b.lead_id])).rows[0] : null;
    if (b.lead_id && !lead) throw badRequest('Lead not found in this tenant');
    if (b.account_id && !(await db.query(`SELECT 1 FROM accounts WHERE id = $1`, [b.account_id])).rowCount) throw badRequest('Account not found in this tenant');
    const data = validateCaseData(t.fields, b.data, false);
    const seq = (await db.query(`SELECT nextval('case_number_seq') n`)).rows[0].n;
    const number = `${t.prefix}-${new Date().getFullYear()}-${String(seq).padStart(6, '0')}`;
    const c = (await db.query(`INSERT INTO cases (tenant_id, case_type_id, business_id, lead_id, account_id, case_number, title, priority, data, created_by, assignee_user_id)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10) RETURNING *`,
      [p.tenantId, t.id, t.business_id, lead?.id ?? null, b.account_id ?? lead?.account_id ?? null, number, b.title ?? `${t.name}${lead ? ` — ${lead.first_name} ${lead.last_name}`.trimEnd() : ''}`, b.priority, JSON.stringify(data), p.userId])).rows[0];
    await event(db, p, c.id, 'created', { to: 'draft', body: `${t.name} created` });
    if (lead) await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_id) VALUES ($1,'lead',$2,'system',$3,$4)`, [p.tenantId, lead.id, `Application ${number} created`, p.userId]);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'cases.created', targetType: 'case', targetId: c.id, detail: { case_number: number } });
    bus.publish({ tenantId: p.tenantId, type: 'case.created', payload: { case_number: number } });
    return c;
  }));
}));

casesRouter.get('/cases/:id', requirePerm('cases.read'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const c = await loadCase(db, req.params.id);
    const events = (await db.query(`SELECT e.*, u.display_name actor_name FROM case_events e LEFT JOIN users u ON u.id::text = e.actor_id WHERE e.case_id = $1 ORDER BY e.id`, [c.id])).rows;
    const documents = (await db.query(`SELECT id, name, mime, size_bytes, sha256, version, category, created_at FROM documents WHERE related_type = 'case' AND related_id = $1 ORDER BY created_at DESC`, [c.id])).rows;
    const lead = c.lead_id ? (await db.query(`SELECT id, first_name, last_name, email, phone, status FROM leads WHERE id = $1`, [c.lead_id])).rows[0] : null;
    const pending = (await db.query(`SELECT id, payload, requested_by, created_at FROM approvals WHERE kind = 'case.decision' AND status = 'pending' AND payload->>'case_id' = $1`, [c.id])).rows[0] ?? null;
    const { fields, ...rest } = c;
    return { case: rest, fields, events, documents, lead, pending_decision: pending, allowed_transitions: TRANSITIONS[c.status] };
  }));
}));

casesRouter.patch('/cases/:id', requirePerm('cases.write'), ah(async (req, res) => {
  const b = z.object({ data: z.record(z.string(), z.unknown()).optional(), title: z.string().min(2).max(200).optional(), priority: z.number().int().min(1).max(5).optional() }).parse(req.body);
  const p = P(req);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const c = await loadCase(db, req.params.id, true);
    if (FINAL.has(c.status)) throw new AppError(409, 'case_final', `A ${c.status} case can no longer be edited`);
    const merged = b.data ? validateCaseData(c.fields, { ...c.data, ...b.data }, c.status !== 'draft') : c.data;
    const changed = b.data ? Object.keys(b.data).filter((k) => JSON.stringify(c.data[k]) !== JSON.stringify(merged[k])) : [];
    const u = (await db.query(`UPDATE cases SET data = $2, title = coalesce($3, title), priority = coalesce($4, priority), updated_at = now() WHERE id = $1 RETURNING *`,
      [c.id, JSON.stringify(merged), b.title ?? null, b.priority ?? null])).rows[0];
    if (changed.length || b.title || b.priority) await event(db, p, c.id, 'fields_updated', { detail: { fields: changed, title: !!b.title, priority: b.priority } });
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'cases.updated', targetType: 'case', targetId: c.id, detail: { fields: changed } });
    return u;
  }));
}));

casesRouter.post('/cases/:id/status', requirePerm('cases.write'), ah(async (req, res) => {
  const b = z.object({ to: z.enum(['draft', 'submitted', 'in_review', 'pending_documents', 'approved', 'declined', 'withdrawn', 'closed']), note: z.string().max(2000).optional() }).parse(req.body);
  const p = P(req);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const c = await loadCase(db, req.params.id, true);
    if (b.to === 'approved' || b.to === 'declined') throw new AppError(409, 'decision_required', 'Approving or declining requires a four-eyes decision request');
    if (!TRANSITIONS[c.status].includes(b.to)) throw new AppError(409, 'invalid_transition', `Cannot move a ${c.status} case to ${b.to}`);
    if (b.to === 'submitted') validateCaseData(c.fields, c.data, true);       // all required fields before submission
    if (b.to === 'withdrawn' && !b.note) throw badRequest('A reason is required to withdraw');
    const u = (await db.query(`UPDATE cases SET status = $2, updated_at = now() WHERE id = $1 RETURNING *`, [c.id, b.to])).rows[0];
    await event(db, p, c.id, 'status_change', { from: c.status, to: b.to, body: b.note });
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'cases.status', targetType: 'case', targetId: c.id, detail: { from: c.status, to: b.to } });
    bus.publish({ tenantId: p.tenantId, type: 'case.status', payload: { case_number: c.case_number, to: b.to } });
    return u;
  }));
}));

casesRouter.post('/cases/:id/assign', requirePerm('cases.write'), ah(async (req, res) => {
  const b = z.object({ user_id: z.string().uuid().nullable() }).parse(req.body); const p = P(req);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const c = await loadCase(db, req.params.id, true);
    let name = 'nobody';
    if (b.user_id) {
      const u = (await db.query(`SELECT u.display_name FROM users u WHERE u.id = $1 AND u.status = 'active'
        AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = u.id AND ('cases.write' = ANY(r.permissions) OR '*' = ANY(r.permissions)))`, [b.user_id])).rows[0];
      if (!u) throw badRequest('Assignee must be an active user in this tenant who can work cases');
      name = u.display_name;
    }
    const r = (await db.query(`UPDATE cases SET assignee_user_id = $2, updated_at = now() WHERE id = $1 RETURNING *`, [c.id, b.user_id])).rows[0];
    await event(db, p, c.id, 'assigned', { body: `Assigned to ${name}`, detail: { user_id: b.user_id } });
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'cases.assigned', targetType: 'case', targetId: c.id, detail: { user_id: b.user_id } });
    return r;
  }));
}));

casesRouter.post('/cases/:id/notes', requirePerm('cases.write'), ah(async (req, res) => {
  const b = z.object({ body: z.string().min(1).max(5000) }).parse(req.body); const p = P(req);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => { const c = await loadCase(db, req.params.id); await event(db, p, c.id, 'note', { body: b.body }); await db.query(`UPDATE cases SET updated_at = now() WHERE id = $1`, [c.id]); return { ok: true }; }));
}));

const ALLOWED_MIME: Record<string, (m: string) => boolean> = { 'application/pdf': (m) => m.startsWith('25504446'), 'image/png': (m) => m === '89504e47', 'image/jpeg': (m) => m.startsWith('ffd8ff') };
export function checkUpload(name: string, mime: string, b64: string) {
  const buf = Buffer.from(b64, 'base64');
  if (!buf.length) throw badRequest('Empty file');
  if (buf.length > 10 * 1024 * 1024) throw badRequest('File larger than 10 MB');
  const check = ALLOWED_MIME[mime];
  if (!check || !check(buf.subarray(0, 4).toString('hex'))) throw new AppError(415, 'unsupported_file', 'Only PDF, PNG or JPEG files whose content matches their type are accepted');
  return buf;
}
casesRouter.post('/cases/:id/documents', requirePerm('cases.write'), ah(async (req, res) => {
  const b = z.object({ name: z.string().min(1).max(200), mime: z.string().max(100), content_base64: z.string().max(14_000_000) }).parse(req.body); const p = P(req);
  const buf = checkUpload(b.name, b.mime, b.content_base64);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const c = await loadCase(db, req.params.id);
    const d = await storeDocument(db, p.tenantId!, { name: b.name, mime: b.mime, buf, category: 'case_document', related_type: 'case', related_id: c.id, uploaded_by: p.userId });
    await event(db, p, c.id, 'document', { body: b.name, detail: { document_id: d.id, sha256: d.sha256 } });
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'cases.document', targetType: 'case', targetId: c.id, detail: { document_id: d.id } });
    return d;
  }));
}));

casesRouter.post('/cases/:id/decision-request', requirePerm('cases.write'), ah(async (req, res) => {
  const b = z.object({ decision: z.enum(['approved', 'declined']), reason: z.string().min(3).max(2000) }).parse(req.body); const p = P(req);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const c = await loadCase(db, req.params.id, true);
    if (c.status !== 'in_review') throw new AppError(409, 'not_in_review', 'Only a case in review can be sent for a decision');
    if ((await db.query(`SELECT 1 FROM approvals WHERE kind = 'case.decision' AND status = 'pending' AND payload->>'case_id' = $1`, [c.id])).rowCount) throw new AppError(409, 'decision_pending', 'A decision is already awaiting approval');
    const a = (await db.query(`INSERT INTO approvals (tenant_id, kind, requested_by_type, requested_by, summary, payload) VALUES ($1,'case.decision','user',$2,$3,$4) RETURNING id`,
      [p.tenantId, p.userId, `${b.decision === 'approved' ? 'Approve' : 'Decline'} ${c.case_number} — ${c.title}`, JSON.stringify({ case_id: c.id, decision: b.decision, reason: b.reason })])).rows[0];
    await event(db, p, c.id, 'decision_requested', { body: b.reason, detail: { decision: b.decision, approval_id: a.id } });
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'cases.decision_requested', targetType: 'case', targetId: c.id, detail: { decision: b.decision, approval_id: a.id } });
    bus.publish({ tenantId: p.tenantId, type: 'approval.requested', payload: { kind: 'case.decision', case_number: c.case_number } });
    return { approval_id: a.id };
  }));
}));

/** Called from the approval engine after a second person decides. decision=null means the request itself was rejected. */
export async function applyCaseDecision(db: Db, p: { tenantId: string | null; userId: string }, caseId: string, decision: 'approved' | 'declined' | null, reason: string, approvalId: string) {
  const c = await loadCase(db, caseId, true);
  if (decision === null) { await event(db, p, c.id, 'note', { body: `Decision request rejected by approver: ${reason}`, detail: { approval_id: approvalId } }); return { case_id: c.id, status: c.status }; }
  if (c.status !== 'in_review') throw new AppError(409, 'not_in_review', `Case is ${c.status}; decision not applied`);
  await db.query(`UPDATE cases SET status = $2, decision = $2, decision_reason = $3, decided_by = $4, decided_at = now(), updated_at = now() WHERE id = $1`, [c.id, decision, reason, p.userId]);
  await event(db, p, c.id, 'decision', { from: c.status, to: decision, body: reason, detail: { approval_id: approvalId } });
  if (c.lead_id) await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_id) VALUES ($1,'lead',$2,'status_change',$3,$4)`, [p.tenantId, c.lead_id, `Application ${c.case_number} ${decision}`, p.userId]);
  await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: `cases.${decision}`, targetType: 'case', targetId: c.id, detail: { approval_id: approvalId } });
  return { case_id: c.id, status: decision };
}
