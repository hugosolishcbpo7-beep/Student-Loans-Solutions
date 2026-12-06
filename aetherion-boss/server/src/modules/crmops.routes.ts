/**
 * CRM modules: Guidelines, Calendar, Billing, SMS, Reports & Insights, client bank accounts.
 * Tenant isolation is enforced by RLS; every change is written to the client history and the audit chain.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { ah, AppError, badRequest, conflict, notFound } from '../lib/errors.js';
import { requirePerm, requireTenant } from '../auth/service.js';
import { withTenant, type Db } from '../db/pool.js';
import { audit } from '../sentinel/audit.js';
import { encrypt, decrypt } from '../sentinel/crypto.js';
import { config } from '../config.js';
import { clientNo, FILE_TYPES } from './clientfile.routes.js';

export const crmOpsRouter = Router();
crmOpsRouter.use('/crm', requireTenant);
const P = (req: Request) => req.principal!;
const uuid = z.string().uuid();
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid date');
const today = () => new Date().toISOString().slice(0, 10);
const iso = (v: string | Date) => (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10));
const fmt = (minor: number) => `$${(minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
async function activity(db: Db, p: { tenantId: string | null; userId: string }, leadId: string, kind: string, body: string) {
  await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_type, actor_id) VALUES ($1,'lead',$2,$3,$4,'user',$5)`, [p.tenantId, leadId, kind, body.slice(0, 2000), p.userId]);
}
async function lead(db: Db, id: string) {
  const l = (await db.query(`SELECT * FROM leads WHERE id = $1`, [id])).rows[0];
  if (!l) throw notFound('Client not found');
  return l;
}

// ═════════ Guidelines ═════════
const guideBody = z.object({ file_type: z.enum(FILE_TYPES).nullable().optional(), title: z.string().trim().min(2).max(160), body: z.string().trim().min(1).max(20000), sort: z.number().int().min(0).max(10000).optional() }).strict();
crmOpsRouter.get('/crm/guidelines', requirePerm('crm.read'), ah(async (req, res) => {
  const ft = z.enum(FILE_TYPES).optional().parse(req.query.file_type || undefined);
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(
    `SELECT g.*, u.display_name updated_by_name FROM crm_guidelines g LEFT JOIN users u ON u.id = g.updated_by
      WHERE $1::text IS NULL OR g.file_type IS NULL OR g.file_type = $1 ORDER BY g.sort, g.title`, [ft ?? null])).rows));
}));
crmOpsRouter.post('/crm/guidelines', requirePerm('tenant.manage'), ah(async (req, res) => {
  const p = P(req); const b = guideBody.parse(req.body);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const g = (await db.query(`INSERT INTO crm_guidelines (tenant_id, file_type, title, body, sort, updated_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [p.tenantId, b.file_type ?? null, b.title, b.body, b.sort ?? 100, p.userId])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.guideline.created', targetType: 'crm_guideline', targetId: g.id });
    return g;
  }));
}));
crmOpsRouter.patch('/crm/guidelines/:gid', requirePerm('tenant.manage'), ah(async (req, res) => {
  const p = P(req); const gid = uuid.parse(req.params.gid); const b = guideBody.partial().strict().parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const sets = Object.entries(b).filter(([, v]) => v !== undefined);
    // Column names come only from the strict schema above.
    const g = (await db.query(`UPDATE crm_guidelines SET ${sets.map(([k], i) => `${k} = $${i + 2}`).join(', ')}${sets.length ? ',' : ''} updated_by = $${sets.length + 2}, updated_at = now() WHERE id = $1 RETURNING *`,
      [gid, ...sets.map(([, v]) => v), p.userId])).rows[0];
    if (!g) throw notFound('Guideline not found');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.guideline.updated', targetType: 'crm_guideline', targetId: gid, detail: { fields: sets.map(([k]) => k) } });
    return g;
  }));
}));
crmOpsRouter.delete('/crm/guidelines/:gid', requirePerm('tenant.manage'), ah(async (req, res) => {
  const p = P(req); const gid = uuid.parse(req.params.gid);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const g = (await db.query(`DELETE FROM crm_guidelines WHERE id = $1 RETURNING id, title`, [gid])).rows[0];
    if (!g) throw notFound('Guideline not found');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.guideline.deleted', targetType: 'crm_guideline', targetId: gid, detail: { title: g.title } });
    return { deleted: true };
  }));
}));

// ═════════ Calendar: appointments + every dated obligation on client files ═════════
crmOpsRouter.get('/crm/calendar', requirePerm('crm.read'), ah(async (req, res) => {
  const q = z.object({ from: date, to: date, lead_id: uuid.optional(), mine: z.enum(['true', 'false']).optional() }).parse(req.query);
  if (q.to < q.from) throw badRequest('to must be on or after from');
  if ((Date.parse(q.to) - Date.parse(q.from)) / 864e5 > 93) throw badRequest('The calendar range is limited to 93 days');
  const p = P(req);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const L = q.lead_id ?? null; const U = q.mine === 'true' ? p.userId : null;
    const who = `l.first_name || ' ' || l.last_name`;
    const rows = (await db.query(`
      SELECT 'appointment' source, a.id, a.kind, a.title, a.starts_at at, a.ends_at, a.status, a.lead_id, l.client_seq, ${who} client_name, u.display_name assigned_name
        FROM client_appointments a LEFT JOIN leads l ON l.id = a.lead_id LEFT JOIN users u ON u.id = a.assigned_user_id
        WHERE a.starts_at >= $1::date AND a.starts_at < $2::date + 1 AND ($3::uuid IS NULL OR a.lead_id = $3) AND ($4::uuid IS NULL OR a.assigned_user_id = $4 OR a.assigned_user_id IS NULL OR l.owner_user_id = $4)
      UNION ALL
      SELECT 'deposit', d.id, 'deposit', 'Deposit #' || d.seq || ' ' || to_char(d.amount_minor / 100.0, 'FM$999,999,990.00'), d.due_date::timestamptz, NULL, d.status, e.lead_id, l.client_seq, ${who}, NULL
        FROM program_deposits d JOIN program_enrollments e ON e.id = d.enrollment_id JOIN leads l ON l.id = e.lead_id
        WHERE d.due_date BETWEEN $1::date AND $2::date AND e.status IN ('active','paused') AND ($3::uuid IS NULL OR e.lead_id = $3) AND ($4::uuid IS NULL OR l.owner_user_id = $4 OR l.secondary_owner_user_id = $4 OR l.owner_user_id IS NULL)
      UNION ALL
      SELECT 'validation', c.id, 'deadline', 'Validation response due — ' || coalesce(c.collector_name, c.creditor_name), c.validation_due_on::timestamptz, NULL, c.validation_status, c.lead_id, l.client_seq, ${who}, NULL
        FROM client_debts c JOIN leads l ON l.id = c.lead_id
        WHERE c.validation_status = 'requested' AND c.validation_due_on BETWEEN $1::date AND $2::date AND ($3::uuid IS NULL OR c.lead_id = $3) AND ($4::uuid IS NULL OR l.owner_user_id = $4 OR l.secondary_owner_user_id = $4 OR l.owner_user_id IS NULL)
      UNION ALL
      SELECT 'offer_expiry', o.id, 'deadline', 'Offer expires — ' || d.creditor_name, o.expires_on::timestamptz, NULL, o.status, o.lead_id, l.client_seq, ${who}, NULL
        FROM settlement_offers o JOIN client_debts d ON d.id = o.debt_id JOIN leads l ON l.id = o.lead_id
        WHERE o.status = 'proposed' AND o.expires_on BETWEEN $1::date AND $2::date AND ($3::uuid IS NULL OR o.lead_id = $3) AND ($4::uuid IS NULL OR l.owner_user_id = $4 OR l.secondary_owner_user_id = $4 OR l.owner_user_id IS NULL)
      UNION ALL
      SELECT 'settlement_payment', o.id, 'deadline', 'First settlement payment — ' || d.creditor_name, o.first_payment_date::timestamptz, NULL, o.status, o.lead_id, l.client_seq, ${who}, NULL
        FROM settlement_offers o JOIN client_debts d ON d.id = o.debt_id JOIN leads l ON l.id = o.lead_id
        WHERE o.status = 'accepted' AND o.first_payment_made_on IS NULL AND o.first_payment_date BETWEEN $1::date AND $2::date AND ($3::uuid IS NULL OR o.lead_id = $3) AND ($4::uuid IS NULL OR l.owner_user_id = $4 OR l.secondary_owner_user_id = $4 OR l.owner_user_id IS NULL)
      UNION ALL
      SELECT 'task', t.id, 'task', t.title, t.due_at, NULL, t.status, CASE WHEN t.related_type = 'lead' THEN t.related_id END, l.client_seq, CASE WHEN l.id IS NOT NULL THEN ${who} END, u.display_name
        FROM tasks t LEFT JOIN leads l ON t.related_type = 'lead' AND l.id = t.related_id LEFT JOIN users u ON u.id = t.assignee_user_id
        WHERE t.due_at >= $1::date AND t.due_at < $2::date + 1 AND t.status NOT IN ('done','cancelled') AND ($3::uuid IS NULL OR (t.related_type = 'lead' AND t.related_id = $3)) AND ($4::uuid IS NULL OR t.assignee_user_id = $4 OR t.assignee_user_id IS NULL)
      ORDER BY at`, [q.from, q.to, L, U])).rows;
    return rows.map((r) => ({ ...r, client_no: r.client_seq ? clientNo(r.client_seq) : null }));
  }));
}));
const apptBody = z.object({ lead_id: uuid.nullable().optional(), title: z.string().trim().min(1).max(160), kind: z.enum(['call', 'meeting', 'follow_up', 'deadline']).default('call'),
  starts_at: z.string().datetime({ offset: true }), ends_at: z.string().datetime({ offset: true }), assigned_user_id: uuid.nullable().optional(), notes: z.string().max(2000).optional() }).strict();
crmOpsRouter.post('/crm/appointments', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const b = apptBody.parse(req.body);
  if (Date.parse(b.ends_at) <= Date.parse(b.starts_at)) throw badRequest('The appointment must end after it starts');
  if (Date.parse(b.ends_at) - Date.parse(b.starts_at) > 24 * 3.6e6) throw badRequest('An appointment can last at most 24 hours');
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    if (b.lead_id) await lead(db, b.lead_id);
    if (b.assigned_user_id && !(await db.query(`SELECT 1 FROM users WHERE id = $1 AND tenant_id = $2 AND status = 'active'`, [b.assigned_user_id, p.tenantId])).rowCount) throw badRequest('Assign to an active user of this tenant');
    const a = (await db.query(`INSERT INTO client_appointments (tenant_id, lead_id, title, kind, starts_at, ends_at, assigned_user_id, notes, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`,
      [p.tenantId, b.lead_id ?? null, b.title, b.kind, b.starts_at, b.ends_at, b.assigned_user_id ?? p.userId, b.notes ?? null, p.userId])).rows[0];
    if (b.lead_id) await activity(db, p, b.lead_id, 'meeting', `Scheduled ${b.kind.replace('_', ' ')}: ${b.title} (${new Date(b.starts_at).toISOString().replace('T', ' ').slice(0, 16)} UTC)`);
    return a;
  }));
}));
crmOpsRouter.patch('/crm/appointments/:aid', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const aid = uuid.parse(req.params.aid); const b = z.object({ status: z.enum(['scheduled', 'done', 'cancelled']) }).strict().parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const a = (await db.query(`UPDATE client_appointments SET status = $2 WHERE id = $1 RETURNING *`, [aid, b.status])).rows[0];
    if (!a) throw notFound('Appointment not found');
    if (a.lead_id) await activity(db, p, a.lead_id, 'meeting', `Appointment ${b.status}: ${a.title}`);
    return a;
  }));
}));

// ═════════ Billing ═════════
// earned → eligible (client's first settlement payment) → payment recorded → payment verified (four-eyes; revenue
// posted) → collected (cash posted) → reconciled. Every financial step goes through the payments state machine and
// the double-entry ledger; nothing becomes "collected" by flipping a flag.
export const BILLING_STATUSES = ['earned', 'eligible', 'payment_recorded', 'payment_verified', 'collected', 'reconciled', 'exception'] as const;
const BILLING_SQL = `CASE WHEN o.first_payment_made_on IS NULL THEN 'earned' WHEN o.fee_payment_id IS NULL THEN 'eligible'
  WHEN pm.state IN ('initiated','authorized') THEN 'payment_recorded' WHEN pm.state = 'captured' THEN 'payment_verified'
  WHEN pm.state IN ('settled','paid_out') THEN 'collected' WHEN pm.state = 'reconciled' THEN 'reconciled' ELSE 'exception' END`;
crmOpsRouter.get('/crm/billing', requirePerm('finance.read'), ah(async (req, res) => {
  const status = z.enum(BILLING_STATUSES).optional().parse(req.query.status || undefined);
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const rows = (await db.query(`SELECT o.id, o.lead_id, o.amount_minor, o.fee_minor, o.decided_at, o.first_payment_date, o.first_payment_made_on, o.fee_collected_at, o.fee_payment_id,
        pm.state payment_state, pm.reference payment_reference, pm.created_by payment_recorded_by, ru.display_name payment_recorded_by_name,
        d.creditor_name, l.first_name, l.last_name, l.client_seq, ${BILLING_SQL} billing_status
      FROM settlement_offers o JOIN client_debts d ON d.id = o.debt_id JOIN leads l ON l.id = o.lead_id
        LEFT JOIN payments pm ON pm.id = o.fee_payment_id LEFT JOIN users ru ON ru.id = pm.created_by
      WHERE o.status = 'accepted' AND coalesce(o.fee_minor, 0) > 0 ORDER BY o.decided_at DESC LIMIT 1000`)).rows.map((r) => ({ ...r, client_no: clientNo(r.client_seq) }));
    const totals = Object.fromEntries(BILLING_STATUSES.map((s) => [`${s}_minor`, rows.filter((r) => r.billing_status === s).reduce((t, r) => t + r.fee_minor, 0)]));
    return { totals, rows: status ? rows.filter((r) => r.billing_status === status) : rows };
  }));
}));

/** Lock the settlement and its fee payment; shared by the fee-payment steps. */
async function feeContext(db: Db, offerId: string) {
  const o = (await db.query(`SELECT o.*, d.creditor_name, l.first_name, l.last_name, l.client_seq, l.business_id lead_business_id FROM settlement_offers o JOIN client_debts d ON d.id = o.debt_id JOIN leads l ON l.id = o.lead_id
    WHERE o.id = $1 FOR UPDATE OF o`, [offerId])).rows[0];
  if (!o) throw notFound('Settlement not found');
  if (o.status !== 'accepted' || !(o.fee_minor > 0)) throw conflict('There is no fee on this settlement');
  const pay = o.fee_payment_id ? (await db.query(`SELECT * FROM payments WHERE id = $1 FOR UPDATE`, [o.fee_payment_id])).rows[0] : null;
  return { o, pay };
}
const actorOf = (p: NonNullable<Request['principal']>) => ({ tenantId: p.tenantId!, type: 'user' as const, id: p.userId, perms: p.permissions });

/** Step 1 — record the client's fee payment (creates an 'initiated' payment; no revenue is recognised yet). */
crmOpsRouter.post('/crm/offers/:offerId/fee-payment', requirePerm('finance.post'), ah(async (req, res) => {
  const p = P(req); const offerId = uuid.parse(req.params.offerId);
  const b = z.object({ method: z.enum(['ach', 'check', 'wire', 'card_terminal', 'cash']), reference: z.string().trim().min(3).max(80), received_on: date }).strict().parse(req.body);
  if (b.received_on > today()) throw badRequest('The received date cannot be in the future');
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const { o, pay } = await feeContext(db, offerId);
    if (!o.first_payment_made_on) throw new AppError(409, 'fee_not_eligible', 'The fee becomes collectable only after the client has made at least one payment under the settlement');
    if (pay) throw conflict('A fee payment is already recorded for this settlement');
    if (b.received_on < iso(o.first_payment_made_on)) throw badRequest('The fee cannot be received before the client\'s first settlement payment');
    const { createPayment } = await import('./finance/service.js');
    const r = await createPayment(db, p, { reference: `FEE ${clientNo(o.client_seq)} ${b.method.toUpperCase()} ${b.reference}`.slice(0, 120), direction: 'inbound', amount_minor: o.fee_minor,
      currency: 'USD', counterparty: `${o.first_name} ${o.last_name}`.trim(), idempotency_key: `crm-fee:${offerId}`,
      business_id: o.lead_business_id ?? null });   // booked to the legal entity that operates the client's business (if assigned)
    await db.query(`UPDATE settlement_offers SET fee_payment_id = $2 WHERE id = $1`, [offerId, r.payment.id]);
    await activity(db, p, o.lead_id, 'settlement', `Fee payment of ${fmt(o.fee_minor)} recorded for the ${o.creditor_name} settlement (${b.method}, received ${b.received_on}) — awaiting verification`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.fee.payment_recorded', targetType: 'settlement_offer', targetId: offerId, detail: { payment_id: r.payment.id, method: b.method, received_on: b.received_on } });
    return { payment_id: r.payment.id, billing_status: 'payment_recorded' };
  }));
}));

/** Step 2 — a second person verifies the payment: initiated → authorized → captured (revenue posted to the ledger). */
crmOpsRouter.post('/crm/offers/:offerId/fee-payment/verify', requirePerm('finance.approve'), ah(async (req, res) => {
  const p = P(req); const offerId = uuid.parse(req.params.offerId);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const { o, pay } = await feeContext(db, offerId);
    if (!pay) throw conflict('Record the fee payment first');
    if (pay.state !== 'initiated') throw conflict(`The payment is already ${pay.state}`);
    if (pay.created_by === p.userId) throw new AppError(403, 'four_eyes', 'The person who recorded the payment cannot verify it');
    const { transitionPayment } = await import('./finance/service.js');
    await transitionPayment(db, actorOf(p), pay.id, 'authorized', { note: 'Fee payment verified' });
    await transitionPayment(db, actorOf(p), pay.id, 'captured', { note: 'Fee payment verified — revenue recognised' });
    await activity(db, p, o.lead_id, 'settlement', `Fee payment of ${fmt(o.fee_minor)} verified for the ${o.creditor_name} settlement`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.fee.payment_verified', targetType: 'settlement_offer', targetId: offerId, detail: { payment_id: pay.id } });
    return { payment_id: pay.id, billing_status: 'payment_verified' };
  }));
}));

/** Step 3 — funds are in the bank: captured → settled (cash posted). Only now is the fee "collected". */
crmOpsRouter.post('/crm/offers/:offerId/fee-payment/collect', requirePerm('finance.post'), ah(async (req, res) => {
  const p = P(req); const offerId = uuid.parse(req.params.offerId);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const { o, pay } = await feeContext(db, offerId);
    if (!pay || pay.state !== 'captured') throw new AppError(409, 'payment_not_verified', 'Only a verified fee payment can be marked collected');
    const { transitionPayment } = await import('./finance/service.js');
    await transitionPayment(db, actorOf(p), pay.id, 'settled', { note: 'Fee funds received' });
    await db.query(`UPDATE settlement_offers SET fee_collected_at = now(), fee_collected_by = $2 WHERE id = $1`, [offerId, p.userId]);
    await activity(db, p, o.lead_id, 'settlement', `Fee ${fmt(o.fee_minor)} collected for the ${o.creditor_name} settlement`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.fee.collected', targetType: 'settlement_offer', targetId: offerId, detail: { payment_id: pay.id } });
    return { payment_id: pay.id, billing_status: 'collected' };
  }));
}));

/** Step 4 — reconcile: confirm the ledger holds exactly the expected postings, then settled → reconciled. */
crmOpsRouter.post('/crm/offers/:offerId/fee-payment/reconcile', requirePerm('finance.approve'), ah(async (req, res) => {
  const p = P(req); const offerId = uuid.parse(req.params.offerId);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const { o, pay } = await feeContext(db, offerId);
    if (!pay || pay.state !== 'settled') throw new AppError(409, 'payment_not_collected', 'Only a collected fee can be reconciled');
    const posted = (await db.query(`SELECT idempotency_key FROM journal_entries WHERE idempotency_key = ANY($1::text[])`, [[`payment:${pay.id}:captured`, `payment:${pay.id}:settled`]])).rows.map((r) => r.idempotency_key);
    if (posted.length !== 2) throw new AppError(409, 'ledger_mismatch', `Ledger postings missing for this payment (found ${posted.length} of 2); investigate before reconciling`);
    const { transitionPayment } = await import('./finance/service.js');
    await transitionPayment(db, actorOf(p), pay.id, 'reconciled', { note: 'Fee reconciled against ledger' });
    await activity(db, p, o.lead_id, 'settlement', `Fee ${fmt(o.fee_minor)} for the ${o.creditor_name} settlement reconciled`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.fee.reconciled', targetType: 'settlement_offer', targetId: offerId, detail: { payment_id: pay.id } });
    return { payment_id: pay.id, billing_status: 'reconciled' };
  }));
}));
crmOpsRouter.post('/crm/offers/:offerId/first-payment', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const offerId = uuid.parse(req.params.offerId); const b = z.object({ date: date.optional() }).strict().parse(req.body ?? {});
  const on = b.date ?? today();
  if (on > today()) throw badRequest('The payment date cannot be in the future');
  res.json(await withTenant(p.tenantId!, async (db) => {
    const o = (await db.query(`SELECT o.*, d.creditor_name FROM settlement_offers o JOIN client_debts d ON d.id = o.debt_id WHERE o.id = $1 FOR UPDATE OF o`, [offerId])).rows[0];
    if (!o) throw notFound('Settlement not found');
    if (o.status !== 'accepted') throw conflict('Only accepted settlements have payments');
    if (o.first_payment_made_on) throw conflict(`First payment already recorded on ${iso(o.first_payment_made_on)}`);
    if (on < iso(o.decided_at)) throw badRequest('The first payment cannot predate the settlement');
    const r = (await db.query(`UPDATE settlement_offers SET first_payment_made_on = $2 WHERE id = $1 RETURNING *`, [offerId, on])).rows[0];
    await activity(db, p, o.lead_id, 'settlement', `First payment to ${o.creditor_name} made on ${on}; fee ${fmt(o.fee_minor ?? 0)} is now collectable`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.settlement.first_payment', targetType: 'settlement_offer', targetId: offerId, detail: { date: on } });
    return r;
  }));
}));

// ═════════ SMS (outbox: held locally until external delivery is authorized) ═════════
crmOpsRouter.post('/crm/clients/:id/sms', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id); const b = z.object({ body: z.string().trim().min(1).max(480) }).strict().parse(req.body);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const l = await lead(db, id);
    const phone = String(l.phone ?? '').replace(/[^\d+]/g, '');
    if (phone.replace(/\D/g, '').length < 10) throw badRequest('The client needs a valid phone number before you can text them');
    const status = config.EXTERNAL_DELIVERY_ENABLED ? 'queued_external' : 'held_local';
    const m = (await db.query(`INSERT INTO outbox_messages (tenant_id, channel, recipient, subject, body_enc, delivery_status, lead_id, sent_by) VALUES ($1,'sms',$2,NULL,$3,$4,$5,$6) RETURNING id, delivery_status, created_at`,
      [p.tenantId, phone, encrypt(b.body, `outbox:${phone}`), status, id, p.userId])).rows[0];
    // History records a reference, masked recipient and delivery status — never the message text (kept encrypted in the outbox).
    await activity(db, p, id, 'sms', `SMS ${String(m.id).slice(0, 8)} to …${phone.slice(-4)} — ${status === 'held_local' ? 'held in the encrypted local outbox (external delivery not enabled)' : 'queued for delivery'} · ${b.body.length} characters`);
    return m;
  }));
}));
crmOpsRouter.get('/crm/sms', requirePerm('crm.read'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(
    `SELECT m.id, m.recipient, m.body_enc, m.delivery_status, m.created_at, m.lead_id, l.first_name, l.last_name, l.client_seq, u.display_name sent_by_name
      FROM outbox_messages m LEFT JOIN leads l ON l.id = m.lead_id LEFT JOIN users u ON u.id = m.sent_by
      WHERE m.channel = 'sms' ORDER BY m.created_at DESC LIMIT 300`)).rows
    .map(({ body_enc, ...m }) => { let body = ''; try { body = decrypt(body_enc, `outbox:${m.recipient}`); } catch { body = '(unreadable)'; } return { ...m, body, client_no: m.client_seq ? clientNo(m.client_seq) : null }; })));
}));

// ═════════ Reports & Insights ═════════
crmOpsRouter.get('/crm/reports', requirePerm('crm.read'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const q = async (sql: string) => (await db.query(sql)).rows;
    return {
      generated_at: new Date().toISOString(),
      file_types: await q(`SELECT file_type, count(*)::int n FROM leads WHERE archived_at IS NULL GROUP BY 1 ORDER BY 2 DESC`),
      pipeline: await q(`SELECT status, count(*)::int n FROM leads WHERE archived_at IS NULL GROUP BY 1`),
      new_clients: await q(`SELECT to_char(g.m, 'YYYY-MM') AS month, count(l.id)::int AS n FROM generate_series(date_trunc('month', now()) - interval '5 months', date_trunc('month', now()), interval '1 month') g(m)
        LEFT JOIN leads l ON date_trunc('month', l.created_at) = g.m GROUP BY g.m ORDER BY g.m`),
      debts: (await q(`SELECT count(*)::int debts, coalesce(sum(current_balance_minor) FILTER (WHERE status NOT IN ('withdrawn','excluded')),0)::bigint balance_minor,
        count(*) FILTER (WHERE kind LIKE 'student_loan%')::int student_loans, count(*) FILTER (WHERE status = 'settled')::int settled FROM client_debts`))[0],
      enrollments: await q(`SELECT status, count(*)::int n, coalesce(sum(enrolled_debt_minor),0)::bigint enrolled_minor FROM program_enrollments GROUP BY 1`),
      deposits: (await q(`SELECT count(*) FILTER (WHERE status = 'cleared')::int cleared, count(*) FILTER (WHERE status = 'returned')::int returned,
        coalesce(sum(amount_minor) FILTER (WHERE status = 'cleared'),0)::bigint saved_minor FROM program_deposits`))[0],
      settlements: (await q(`SELECT count(*) FILTER (WHERE o.status = 'accepted')::int accepted, count(*) FILTER (WHERE o.status = 'proposed')::int open,
        round(avg(100 * (1 - o.amount_minor::numeric / nullif(coalesce(d.enrolled_balance_minor, d.current_balance_minor), 0))) FILTER (WHERE o.status = 'accepted'))::int avg_reduction_pct,
        coalesce(sum(o.fee_minor) FILTER (WHERE o.status = 'accepted'),0)::bigint fees_earned_minor, coalesce(sum(o.fee_minor) FILTER (WHERE o.fee_collected_at IS NOT NULL),0)::bigint fees_collected_minor,
        count(*) FILTER (WHERE o.client_authorization_method = 'portal')::int approved_in_portal
        FROM settlement_offers o JOIN client_debts d ON d.id = o.debt_id`))[0],
      validation: await q(`SELECT validation_status status, count(*)::int n FROM client_debts WHERE validation_status <> 'not_requested' GROUP BY 1`),
    };
  }));
}));

// ═════════ Client bank accounts (program deposits) ═════════
/** ABA routing-number checksum (3-7-1 weights). */
export const validRouting = (r: string) => /^\d{9}$/.test(r) && [...r].reduce((s, d, i) => s + Number(d) * [3, 7, 1][i % 3], 0) % 10 === 0;
crmOpsRouter.get('/crm/clients/:id/bank-accounts', requirePerm('crm.read'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id);
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(
    `SELECT id, holder_name, bank_name, account_type, routing_number, account_last4, is_primary, created_at FROM client_bank_accounts WHERE lead_id = $1 AND removed_at IS NULL ORDER BY is_primary DESC, created_at`, [id])).rows));
}));
crmOpsRouter.post('/crm/clients/:id/bank-accounts', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id);
  const b = z.object({ holder_name: z.string().trim().min(2).max(120), bank_name: z.string().trim().min(2).max(120), account_type: z.enum(['checking', 'savings']),
    routing_number: z.string().regex(/^\d{9}$/, 'Routing number must be 9 digits'), account_number: z.string().regex(/^\d{4,17}$/, 'Account number must be 4–17 digits'), is_primary: z.boolean().default(false) }).strict().parse(req.body);
  if (!validRouting(b.routing_number)) throw badRequest('That routing number fails the ABA checksum — check it with the client');
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    await lockClient(db, id);   // serializes concurrent account changes for this client
    const first = !(await db.query(`SELECT 1 FROM client_bank_accounts WHERE lead_id = $1 AND removed_at IS NULL`, [id])).rowCount;
    const primary = b.is_primary || first;
    if (primary) await db.query(`UPDATE client_bank_accounts SET is_primary = false WHERE lead_id = $1 AND is_primary`, [id]);
    const baId = crypto.randomUUID();
    const a = (await db.query(`INSERT INTO client_bank_accounts (id, tenant_id, lead_id, holder_name, bank_name, account_type, routing_number, account_enc, account_last4, is_primary, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id, holder_name, bank_name, account_type, routing_number, account_last4, is_primary, created_at`,
      [baId, p.tenantId, id, b.holder_name, b.bank_name, b.account_type, b.routing_number, encrypt(b.account_number, `bank:${baId}`), b.account_number.slice(-4), primary, p.userId])).rows[0];
    await activity(db, p, id, 'profile', `Bank account added: ${b.bank_name} ${b.account_type} …${a.account_last4}${primary ? ' (primary)' : ''}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.bank_account.added', targetType: 'client_bank_account', targetId: a.id });
    return a;
  }));
}));
/** Edit a saved bank account; a new account number replaces the stored (encrypted) one. */
crmOpsRouter.put('/crm/bank-accounts/:baId', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const baId = uuid.parse(req.params.baId);
  const b = z.object({ holder_name: z.string().trim().min(2).max(120).optional(), bank_name: z.string().trim().min(2).max(120).optional(), account_type: z.enum(['checking', 'savings']).optional(),
    routing_number: z.string().regex(/^\d{9}$/, 'Routing number must be 9 digits').optional(), account_number: z.string().regex(/^\d{4,17}$/, 'Account number must be 4–17 digits').optional() }).strict().parse(req.body);
  if (b.routing_number && !validRouting(b.routing_number)) throw badRequest('That routing number fails the ABA checksum — check it with the client');
  res.json(await withTenant(p.tenantId!, async (db) => {
    const a = (await db.query(`SELECT * FROM client_bank_accounts WHERE id = $1 AND removed_at IS NULL FOR UPDATE`, [baId])).rows[0];
    if (!a) throw notFound('Bank account not found');
    const sets: [string, unknown][] = [];
    for (const k of ['holder_name', 'bank_name', 'account_type', 'routing_number'] as const) if (b[k] !== undefined) sets.push([k, b[k]]);
    if (b.account_number) sets.push(['account_enc', encrypt(b.account_number, `bank:${baId}`)], ['account_last4', b.account_number.slice(-4)]);
    if (!sets.length) throw badRequest('Nothing to change');
    const out = (await db.query(`UPDATE client_bank_accounts SET ${sets.map(([k], i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING id, holder_name, bank_name, account_type, routing_number, account_last4, is_primary, created_at`, [baId, ...sets.map(([, v]) => v)])).rows[0];
    await activity(db, p, a.lead_id, 'profile', `Bank account updated: ${out.bank_name} ${out.account_type} …${out.account_last4}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.bank_account.updated', targetType: 'client_bank_account', targetId: baId, detail: { fields: sets.map(([k]) => k).filter((k) => k !== 'account_enc') } });
    return out;
  }));
}));
crmOpsRouter.post('/crm/bank-accounts/:baId/reveal', requirePerm('crm.pii'), ah(async (req, res) => {
  const p = P(req); const baId = uuid.parse(req.params.baId); const b = z.object({ reason: z.string().trim().min(5).max(300) }).strict().parse(req.body);
  res.set('Cache-Control', 'no-store');
  res.json(await withTenant(p.tenantId!, async (db) => {
    const a = (await db.query(`SELECT * FROM client_bank_accounts WHERE id = $1 AND removed_at IS NULL`, [baId])).rows[0];
    if (!a) throw notFound('Bank account not found');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.pii.bank_account_revealed', targetType: 'client_bank_account', targetId: baId, detail: { reason: b.reason } });
    await activity(db, p, a.lead_id, 'profile', `Full bank account number viewed (…${a.account_last4}; reason: ${b.reason})`);
    return { account_number: decrypt(a.account_enc, `bank:${a.id}`) };
  }));
}));
/** Row lock on the client: concurrent add / remove / make-primary requests for one client run one at a time. */
async function lockClient(db: Db, leadId: string) {
  if (!(await db.query(`SELECT 1 FROM leads WHERE id = $1 FOR UPDATE`, [leadId])).rowCount) throw notFound('Client not found');
}
async function activeAccount(db: Db, baId: string) {
  const a = (await db.query(`SELECT id, lead_id, bank_name, account_last4, is_primary FROM client_bank_accounts WHERE id = $1 AND removed_at IS NULL`, [baId])).rows[0];
  if (!a) throw notFound('Bank account not found');
  await lockClient(db, a.lead_id);
  return (await db.query(`SELECT id, lead_id, bank_name, account_last4, is_primary FROM client_bank_accounts WHERE id = $1 AND removed_at IS NULL`, [baId])).rows[0] ?? (() => { throw notFound('Bank account not found'); })();
}
crmOpsRouter.post('/crm/bank-accounts/:baId/primary', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const baId = uuid.parse(req.params.baId);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const a = await activeAccount(db, baId);
    if (!a.is_primary) {
      await db.query(`UPDATE client_bank_accounts SET is_primary = false WHERE lead_id = $1 AND is_primary`, [a.lead_id]);
      await db.query(`UPDATE client_bank_accounts SET is_primary = true WHERE id = $1`, [baId]);
      await activity(db, p, a.lead_id, 'profile', `Primary bank account changed to ${a.bank_name} …${a.account_last4}`);
      await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.bank_account.primary', targetType: 'client_bank_account', targetId: baId });
    }
    return { primary: baId };
  }));
}));
crmOpsRouter.delete('/crm/bank-accounts/:baId', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const baId = uuid.parse(req.params.baId);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const a = await activeAccount(db, baId);
    await db.query(`UPDATE client_bank_accounts SET removed_at = now(), removed_by = $2, is_primary = false WHERE id = $1`, [baId, p.userId]);
    // Removing the primary promotes the most recently added remaining account, so the client is never left without one.
    let promoted: any = null;
    if (a.is_primary) promoted = (await db.query(`UPDATE client_bank_accounts SET is_primary = true WHERE id = (SELECT id FROM client_bank_accounts WHERE lead_id = $1 AND removed_at IS NULL ORDER BY created_at DESC, id LIMIT 1) RETURNING id, bank_name, account_last4`, [a.lead_id])).rows[0] ?? null;
    await activity(db, p, a.lead_id, 'profile', `Bank account removed: ${a.bank_name} …${a.account_last4}${promoted ? `; ${promoted.bank_name} …${promoted.account_last4} is now primary` : ''}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.bank_account.removed', targetType: 'client_bank_account', targetId: baId, detail: { promoted: promoted?.id ?? null } });
    return { removed: true, new_primary: promoted?.id ?? null };
  }));
}));
