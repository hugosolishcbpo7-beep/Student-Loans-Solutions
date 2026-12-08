/**
 * Client File — the complete debt-relief / student-loan client record (staff side + consumer portal).
 *
 * Protections built in (not left to process):
 *  - SSN is encrypted (AES-256-GCM, bound to the client id); only the last 4 are ever returned. Revealing the full
 *    number needs `crm.pii` and is written to the tamper-evident audit log.
 *  - Full card / account numbers are never accepted: debts carry the last 4 digits only.
 *  - Advance-fee rule: client deposits accumulate in the client's own savings. A program fee is fixed and earned only
 *    when a settlement is accepted WITH a recorded client authorization, per settled debt, proportional to its
 *    enrolled balance.
 *  - A settlement cannot be accepted unless projected savings cover its first payment and the fee.
 *  - Enrollment checks the monthly deposit against the client's budget; overriding needs a written reason (audited).
 * Every change lands in the client's history (activities) and the audit chain. Tenant isolation is enforced by RLS.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { ah, AppError, badRequest, conflict, notFound } from '../lib/errors.js';
import { requirePerm, requireTenant } from '../auth/service.js';
import { withTenant, type Db } from '../db/pool.js';
import { audit } from '../sentinel/audit.js';
import { encrypt, decrypt } from '../sentinel/crypto.js';
import { resolveEffective, validateCustom, getLayout, layoutFields } from './designer/service.js';

export const clientFileRouter = Router();
clientFileRouter.use('/crm', requireTenant);
const P = (req: Request) => req.principal!;

const money = z.number().int().min(0).max(1e12);
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid date');
const uuid = z.string().uuid();
export const clientNo = (seq: number) => `CL-${String(seq).padStart(4, '0')}`;
const isoDate = (v: string | Date) => (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10));

export const FILE_TYPES = ['general', 'student_loan', 'debt_settlement', 'mca_financing', 'mca_debt_resolution', 'auto_refinance', 'medical_bills', 'personal_loan', 'debt_validation'] as const;
export const DEBT_KINDS = ['credit_card', 'medical', 'personal_loan', 'student_loan_federal', 'student_loan_private', 'auto', 'collection', 'mca', 'other'] as const;
export const INCOME_CATEGORIES = ['wages', 'self_employment', 'benefits', 'support', 'other_income'] as const;
export const EXPENSE_CATEGORIES = ['housing', 'utilities', 'food', 'transportation', 'insurance', 'medical', 'childcare', 'education', 'debt_payments', 'other_expense'] as const;

async function activity(db: Db, p: { tenantId: string | null; userId: string }, leadId: string, kind: string, body: string, actorType = 'user') {
  await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_type, actor_id) VALUES ($1,'lead',$2,$3,$4,$5,$6)`,
    [p.tenantId, leadId, kind, body.slice(0, 2000), actorType, p.userId]);
}
async function loadLead(db: Db, id: string, lock = false) {
  const l = (await db.query(`SELECT * FROM leads WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0];
  if (!l) throw notFound('Client not found');
  return l;
}
const fmt = (minor: number) => `$${(minor / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Monthly budget totals. */
/** Monthly Budget Analysis form lines → stored budget lines (category keeps the income/expense rule). */
export const BUDGET_FORM: Record<string, { direction: 'income' | 'expense'; category: string; label: string }> = {
  net_income: { direction: 'income', category: 'wages', label: 'Net income' },
  alimony: { direction: 'income', category: 'support', label: 'Alimony' },
  child_support: { direction: 'income', category: 'support', label: 'Child support' },
  rental_other_income: { direction: 'income', category: 'other_income', label: 'Rental / other income' },
  social_security: { direction: 'income', category: 'benefits', label: 'Social Security' },
  retirement_income: { direction: 'income', category: 'other_income', label: 'Retirement income' },
  housing: { direction: 'expense', category: 'housing', label: 'Housing' },
  transportation: { direction: 'expense', category: 'transportation', label: 'Transportation' },
  utilities: { direction: 'expense', category: 'utilities', label: 'Utilities' },
  groceries: { direction: 'expense', category: 'food', label: 'Groceries' },
  medical: { direction: 'expense', category: 'medical', label: 'Medical' },
  miscellaneous: { direction: 'expense', category: 'other_expense', label: 'Miscellaneous' },
};
async function budgetOf(db: Db, leadId: string) {
  const items = (await db.query(`SELECT * FROM budget_items WHERE lead_id = $1 ORDER BY direction DESC, created_at`, [leadId])).rows;
  const income = items.filter((i) => i.direction === 'income').reduce((s, i) => s + Number(i.amount_minor), 0);
  const expenses = items.filter((i) => i.direction === 'expense').reduce((s, i) => s + Number(i.amount_minor), 0);
  // Debt-to-income uses the client's current monthly payments on debts still open on the file.
  const debtPay = Number((await db.query(`SELECT coalesce(sum(monthly_payment_minor),0)::bigint n FROM client_debts WHERE lead_id = $1 AND status NOT IN ('excluded','withdrawn','paid_off','settled')`, [leadId])).rows[0].n);
  const form = Object.fromEntries(items.filter((i) => i.form_key).map((i) => [i.form_key, Number(i.amount_minor)]));
  // Budget lines an administrator added (System Designer → Modules & Fields → Budget lines), shown under Income / Expenses.
  const lay = await getLayout(db, (await db.query(`SELECT tenant_id FROM leads WHERE id = $1`, [leadId])).rows[0].tenant_id, 'budget');
  const custom_lines = (lay ? layoutFields(lay) : []).map((f) => ({ key: `x_${f.key}`, label: f.label, direction: f.budget_group ?? 'expense', help: f.help ?? null, required: !!f.required }));
  return { items, form, custom_lines, income_minor: income, expenses_minor: expenses, net_minor: income - expenses, debt_payments_minor: debtPay,
    expense_pct: income > 0 ? Math.round((expenses / income) * 10000) / 100 : 0, dti_pct: income > 0 ? Math.round((debtPay / income) * 10000) / 100 : 0 };
}

/** Projected savings on a date: deposits (cleared, or still scheduled and due by then) minus every accepted settlement's amount and fee. */
async function availableBy(db: Db, enrollmentId: string, leadId: string, on: string, excludeOfferId?: string) {
  const dep = (await db.query(`SELECT coalesce(sum(amount_minor),0)::bigint n FROM program_deposits WHERE enrollment_id = $1 AND (status = 'cleared' OR (status = 'scheduled' AND due_date <= $2::date))`, [enrollmentId, on])).rows[0].n;
  const committed = (await db.query(`SELECT coalesce(sum(amount_minor + coalesce(fee_minor,0)),0)::bigint n FROM settlement_offers WHERE lead_id = $1 AND status = 'accepted' AND id IS DISTINCT FROM $2::uuid`, [leadId, excludeOfferId ?? null])).rows[0].n;
  return dep - committed;
}
async function openEnrollment(db: Db, leadId: string) {
  return (await db.query(`SELECT * FROM program_enrollments WHERE lead_id = $1 AND status IN ('draft','active','paused')`, [leadId])).rows[0] ?? null;
}

/** Accept an offer. Shared by staff (recorded call / signed document) and the consumer portal (client clicks approve). */
async function acceptOffer(db: Db, p: { tenantId: string | null; userId: string }, offerId: string, method: 'portal' | 'recorded_call' | 'signed_document', authorizedBy: string, leadScope?: string) {
  const o = (await db.query(`SELECT * FROM settlement_offers WHERE id = $1 FOR UPDATE`, [offerId])).rows[0];
  if (!o || (leadScope && o.lead_id !== leadScope)) throw notFound('Offer not found');
  if (o.status !== 'proposed') throw conflict(`Offer is ${o.status}`);
  if (o.expires_on && isoDate(o.expires_on) < new Date().toISOString().slice(0, 10)) throw conflict('Offer has expired');
  const debt = (await db.query(`SELECT * FROM client_debts WHERE id = $1 FOR UPDATE`, [o.debt_id])).rows[0];
  const enr = await openEnrollment(db, o.lead_id);
  if (!enr || enr.status !== 'active') throw new AppError(409, 'enrollment_not_active', 'The client needs an active program enrollment before a settlement can be accepted');
  const basis = debt.enrolled_balance_minor ?? debt.current_balance_minor;
  const fee = Math.round((basis * enr.fee_bp) / 10000);
  const firstPayment = Math.ceil(o.amount_minor / o.installments);
  const available = await availableBy(db, enr.id, o.lead_id, isoDate(o.first_payment_date), o.id);
  if (available < firstPayment + fee) throw new AppError(409, 'insufficient_savings', `Projected savings by the first payment date (${fmt(Math.max(0, available))}) do not cover the first payment plus fee (${fmt(firstPayment + fee)})`, { available_minor: available, required_minor: firstPayment + fee });
  const r = (await db.query(`UPDATE settlement_offers SET status = 'accepted', fee_minor = $2, client_authorized_at = now(), client_authorization_method = $3, client_authorized_by = $4, decided_at = now() WHERE id = $1 RETURNING *`,
    [o.id, fee, method, authorizedBy])).rows[0];
  await db.query(`UPDATE settlement_offers SET status = 'withdrawn', decided_at = now() WHERE debt_id = $1 AND status = 'proposed' AND id <> $2`, [o.debt_id, o.id]);
  await db.query(`UPDATE client_debts SET status = 'settled', updated_at = now() WHERE id = $1`, [o.debt_id]);
  await activity(db, p, o.lead_id, 'settlement', `Settlement accepted with ${debt.creditor_name}: ${fmt(o.amount_minor)} in ${o.installments} payment(s); fee ${fmt(fee)}. Client authorization: ${method.replace('_', ' ')}.`, method === 'portal' ? 'customer' : 'user');
  await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.settlement.accepted', targetType: 'settlement_offer', targetId: o.id,
    detail: { debt_id: o.debt_id, amount_minor: o.amount_minor, fee_minor: fee, method } });
  return r;
}

// ═════════ Client file (one call: everything the client dashboard shows) ═════════
clientFileRouter.get('/crm/clients/:id/file', requirePerm('crm.read'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const l = (await db.query(`SELECT l.*, b.name business_name, o.display_name owner_name, s.display_name secondary_owner_name, a.name account_name, cp.name campaign_name,
        EXISTS (SELECT 1 FROM portal_customers pc WHERE pc.lead_id = l.id) has_portal
      FROM leads l LEFT JOIN businesses b ON b.id = l.business_id LEFT JOIN users o ON o.id = l.owner_user_id LEFT JOIN users s ON s.id = l.secondary_owner_user_id
      LEFT JOIN accounts a ON a.id = l.account_id LEFT JOIN campaigns cp ON cp.id = l.campaign_id WHERE l.id = $1`, [id])).rows[0];
    if (!l) throw notFound('Client not found');
    const { ssn_enc: _omit, ...profile } = l;
    const debts = (await db.query(`SELECT * FROM client_debts WHERE lead_id = $1 ORDER BY (status IN ('withdrawn','excluded')), created_at`, [id])).rows;
    const enrollment = (await db.query(`SELECT * FROM program_enrollments WHERE lead_id = $1 ORDER BY created_at DESC LIMIT 1`, [id])).rows[0] ?? null;
    const deposits = enrollment ? (await db.query(`SELECT * FROM program_deposits WHERE enrollment_id = $1 ORDER BY seq`, [enrollment.id])).rows : [];
    const offers = (await db.query(`SELECT o.*, d.creditor_name FROM settlement_offers o JOIN client_debts d ON d.id = o.debt_id WHERE o.lead_id = $1 ORDER BY o.created_at DESC`, [id])).rows;
    const live = debts.filter((d) => !['withdrawn', 'excluded'].includes(d.status));
    const savings = enrollment ? {
      cleared_minor: deposits.filter((d) => d.status === 'cleared').reduce((s, d) => s + d.amount_minor, 0),
      scheduled_minor: deposits.filter((d) => d.status === 'scheduled').reduce((s, d) => s + d.amount_minor, 0),
      committed_minor: offers.filter((o) => o.status === 'accepted').reduce((s, o) => s + o.amount_minor + (o.fee_minor ?? 0), 0),
      fees_earned_minor: offers.filter((o) => o.status === 'accepted').reduce((s, o) => s + (o.fee_minor ?? 0), 0),
    } : null;
    // Funding preview for open offers so negotiators see, before asking the client, whether an offer can be accepted.
    const withFunding = [];
    for (const o of offers) {
      if (o.status !== 'proposed' || !enrollment) { withFunding.push({ ...o, funding: null }); continue; }
      const debt = debts.find((d) => d.id === o.debt_id);
      const fee = Math.round(((debt?.enrolled_balance_minor ?? debt?.current_balance_minor ?? 0) * enrollment.fee_bp) / 10000);
      const need = Math.ceil(o.amount_minor / o.installments) + fee;
      const have = await availableBy(db, enrollment.id, id, isoDate(o.first_payment_date));
      withFunding.push({ ...o, funding: { required_minor: need, projected_minor: have, fee_minor: fee, covered: have >= need,
        savings_pct_of_balance: debt ? Math.round((1 - o.amount_minor / Math.max(1, debt.current_balance_minor)) * 100) : null } });
    }
    return {
      client: { ...profile, client_no: clientNo(l.client_seq), ssn_masked: l.ssn_last4 ? `***-**-${l.ssn_last4}` : null },
      favorite: (await db.query(`SELECT 1 FROM client_favorites WHERE user_id = $1 AND lead_id = $2`, [p.userId, id])).rowCount === 1,
      totals: {
        debts: live.length,
        total_balance_minor: live.reduce((s, d) => s + d.current_balance_minor, 0),
        enrolled_balance_minor: live.filter((d) => ['enrolled', 'in_negotiation', 'settled'].includes(d.status)).reduce((s, d) => s + (d.enrolled_balance_minor ?? d.current_balance_minor), 0),
        settled: debts.filter((d) => d.status === 'settled').length,
        student_loans: live.filter((d) => d.kind.startsWith('student_loan')).length,
      },
      debts, budget: await budgetOf(db, id), enrollment, deposits, savings, offers: withFunding,
      alerts: (await db.query(`SELECT * FROM client_alerts WHERE lead_id = $1 AND dismissed_at IS NULL ORDER BY (severity = 'critical') DESC, (severity = 'warning') DESC, created_at DESC`, [id])).rows,
      history: (await db.query(`SELECT a.*, u.display_name actor_name FROM activities a LEFT JOIN users u ON u.id::text = a.actor_id WHERE a.subject_type = 'lead' AND a.subject_id = $1 ORDER BY a.created_at DESC LIMIT 300`, [id])).rows,
      tasks: (await db.query(`SELECT * FROM tasks WHERE related_type = 'lead' AND related_id = $1 ORDER BY (status IN ('done','cancelled')), due_at NULLS LAST`, [id])).rows,
      cases: (await db.query(`SELECT c.id, c.case_number, c.title, c.status, c.updated_at, t.name type_name FROM cases c JOIN case_types t ON t.id = c.case_type_id WHERE c.lead_id = $1 ORDER BY c.updated_at DESC`, [id])).rows,
      documents: (await db.query(`SELECT id, name, category, mime, size_bytes, version, created_at FROM documents WHERE related_type = 'lead' AND related_id = $1 ORDER BY created_at DESC`, [id])).rows,
      agreements: (await db.query(`SELECT p.id, p.title, p.status, p.created_at, p.sent_at, p.completed_at, p.signed_document_id IS NOT NULL has_signed, coalesce(u.display_name, (SELECT s.name FROM agreement_signers s WHERE s.packet_id = p.id AND s.role = 'company' LIMIT 1)) sent_by,
          (SELECT count(*)::int FROM agreement_signers s WHERE s.packet_id = p.id) signers,
          (SELECT count(*)::int FROM agreement_signers s WHERE s.packet_id = p.id AND s.signed_at IS NULL) signers_left,
          (SELECT bool_or(s.viewed_at IS NOT NULL) FROM agreement_signers s WHERE s.packet_id = p.id AND s.role = 'client') opened
        FROM agreement_packets p LEFT JOIN users u ON u.id = p.created_by WHERE p.lead_id = $1 ORDER BY p.created_at DESC`, [id])).rows,
      validation: {
        requested: debts.filter((d) => d.validation_status === 'requested').length,
        overdue: debts.filter((d) => d.validation_status === 'requested' && d.validation_due_on && isoDate(d.validation_due_on) < new Date().toISOString().slice(0, 10)).length,
        validated: debts.filter((d) => d.validation_status === 'validated').length,
        not_validated: debts.filter((d) => ['not_validated', 'no_response'].includes(d.validation_status)).length,
      },
    };
  }));
}));

// ═════════ Profile ═════════
const profileBody = z.object({
  first_name: z.string().min(1).max(80).optional(), last_name: z.string().max(80).optional(),
  email: z.string().email().max(200).nullable().optional(), phone: z.string().max(30).nullable().optional(),
  file_type: z.enum(FILE_TYPES).optional(),
  business_id: uuid.nullable().optional(),
  secondary_owner_user_id: uuid.nullable().optional(),
  dob: date.nullable().optional(),
  ssn: z.string().transform((v) => v.replace(/[\s-]/g, '')).pipe(z.string().regex(/^\d{9}$/, 'SSN must be 9 digits')).nullable().optional(),
  address_line1: z.string().max(120).nullable().optional(), address_line2: z.string().max(120).nullable().optional(),
  city: z.string().max(80).nullable().optional(), state: z.string().regex(/^[A-Za-z]{2}$/).transform((s) => s.toUpperCase()).nullable().optional(),
  postal_code: z.string().regex(/^\d{5}(-\d{4})?$/).nullable().optional(),
}).strict();
clientFileRouter.patch('/crm/clients/:id/profile', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id); const b = profileBody.parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    await loadLead(db, id, true);
    if (b.secondary_owner_user_id) {
      const ok = (await db.query(`SELECT 1 FROM users WHERE id = $1 AND tenant_id = $2 AND status = 'active'`, [b.secondary_owner_user_id, p.tenantId])).rowCount;
      if (!ok) throw badRequest('Secondary assignment must be an active user of this tenant');
    }
    if (b.business_id && !(await db.query(`SELECT 1 FROM businesses WHERE id = $1`, [b.business_id])).rowCount) throw badRequest('Company assignment must be a business of this tenant');   // RLS scopes to tenant
    const sets: [string, unknown][] = Object.entries(b).filter(([k, v]) => v !== undefined && k !== 'ssn');
    if (b.ssn !== undefined) {
      sets.push(['ssn_enc', b.ssn === null ? null : encrypt(b.ssn, `ssn:${id}`)]);
      sets.push(['ssn_last4', b.ssn === null ? null : b.ssn.slice(-4)]);
    }
    const changed = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
    if (sets.length) {
      // Column names come only from the strict zod schema above (plus the two SSN columns) — never from user input.
      await db.query(`UPDATE leads SET ${sets.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1`, [id, ...sets.map(([, v]) => v)]);
      await activity(db, p, id, 'profile', `Profile updated: ${changed.map((k) => k.replace(/_/g, ' ')).join(', ')}`);
      await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.client.profile_updated', targetType: 'lead', targetId: id, detail: { fields: changed } });
    }
    const { ssn_enc: _omit, ...l } = await loadLead(db, id);
    return { ...l, client_no: clientNo(l.client_seq), ssn_masked: l.ssn_last4 ? `***-**-${l.ssn_last4}` : null };
  }));
}));

/** Full SSN — separate permission, POST (never cached), a stated reason and an audit entry every time. */
clientFileRouter.post('/crm/clients/:id/ssn/reveal', requirePerm('crm.pii'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id);
  const b = z.object({ reason: z.string().trim().min(5).max(300) }).strict().parse(req.body);
  res.set('Cache-Control', 'no-store');
  res.json(await withTenant(p.tenantId!, async (db) => {
    const l = await loadLead(db, id);
    if (!l.ssn_enc) throw notFound('No SSN on file');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.pii.ssn_revealed', targetType: 'lead', targetId: id, detail: { reason: b.reason } });
    await activity(db, p, id, 'profile', `Full SSN viewed (reason: ${b.reason})`);
    const s = decrypt(l.ssn_enc, `ssn:${id}`);
    return { ssn: `${s.slice(0, 3)}-${s.slice(3, 5)}-${s.slice(5)}` };
  }));
}));

// ═════════ Debts & creditors ═════════
const debtFields = {
  kind: z.enum(DEBT_KINDS), creditor_name: z.string().trim().min(2).max(120), collector_name: z.string().trim().max(120).nullable().optional(),
  account_last4: z.string().regex(/^\d{4}$/, 'Enter only the last 4 digits — full account numbers are not stored').nullable().optional(),
  original_balance_minor: money.nullable().optional(), current_balance_minor: money,
  apr_bp: z.number().int().min(0).max(10000).nullable().optional(), monthly_payment_minor: money.nullable().optional(),
  delinquency_days: z.number().int().min(0).max(10000).nullable().optional(),
  servicer: z.string().max(120).nullable().optional(),
  loan_program: z.enum(['direct_subsidized', 'direct_unsubsidized', 'direct_plus', 'direct_consolidation', 'ffel', 'perkins', 'private']).nullable().optional(),
  repayment_plan: z.enum(['standard', 'graduated', 'extended', 'income_driven', 'other']).nullable().optional(),
  loan_status: z.enum(['in_school', 'grace', 'in_repayment', 'deferment', 'forbearance', 'delinquent', 'default']).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
  whose_debt: z.enum(['applicant', 'co_applicant', 'joint']).optional(),
  third_party_account_last4: z.string().regex(/^\d{4}$/, 'Enter only the last 4 digits').nullable().optional(),
  last_payment_date: date.nullable().optional(), has_summons: z.boolean().optional(),
  poa_sent_on: date.nullable().optional(), summons_on: date.nullable().optional(), court_on: date.nullable().optional(), discovery_on: date.nullable().optional(),
  /** Custom fields an administrator added to Debts/Loans (System Designer → Modules & Fields → Debts & loans). */
  custom: z.record(z.string(), z.unknown()).optional(),
  /** Student-loan detail from the StudentAid.gov aid file (Loans tab), editable by staff; a change merges into what is there. */
  nslds: z.object({
    type_code: z.string().max(10), type: z.string().max(120), school: z.string().max(160).nullable(), loan_date: date.nullable(), repayment_begin_date: date.nullable(),
    amount_minor: money, disbursed_minor: money, canceled_minor: money, principal_minor: money, interest_minor: money,
    rate_type: z.string().max(40).nullable(), interest_rate: z.string().max(20).nullable(), status_code: z.string().max(10).nullable(), status: z.string().max(120).nullable(),
    repayment_plan: z.string().max(120).nullable(), consolidation_type: z.string().max(80).nullable(),
  }).partial().strict().optional(),
};
const debtBody = z.object(debtFields).strict();
const debtPatch = z.object({ ...debtFields, status: z.enum(['pending_review', 'excluded', 'in_negotiation', 'paid_off', 'withdrawn']) }).partial().strict();
clientFileRouter.post('/crm/clients/:id/debts', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id); const b = debtBody.parse(req.body);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    await loadLead(db, id);
    if (b.custom) (b as any).custom = JSON.stringify(await validateCustom(db, p.tenantId!, 'debts', b.custom));
    if (b.nslds) (b as any).nslds = JSON.stringify(b.nslds);
    const cols = Object.keys(b);
    const d = (await db.query(`INSERT INTO client_debts (tenant_id, lead_id, created_by, ${cols.join(', ')}) VALUES ($1,$2,$3,${cols.map((_, i) => `$${i + 4}`).join(',')}) RETURNING *`,
      [p.tenantId, id, p.userId, ...cols.map((k) => (b as Record<string, unknown>)[k] ?? null)])).rows[0];
    await activity(db, p, id, 'debt', `Debt added: ${d.creditor_name}${d.account_last4 ? ` (…${d.account_last4})` : ''}, balance ${fmt(d.current_balance_minor)}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.debt.created', targetType: 'client_debt', targetId: d.id });
    return d;
  }));
}));
clientFileRouter.patch('/crm/debts/:debtId', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const debtId = uuid.parse(req.params.debtId); const b = debtPatch.parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const prev = (await db.query(`SELECT * FROM client_debts WHERE id = $1 FOR UPDATE`, [debtId])).rows[0];
    if (!prev) throw notFound('Debt not found');
    if (prev.status === 'settled') throw conflict('Settled debts are frozen; record changes as a note');
    if (b.status === 'in_negotiation' && !['enrolled', 'in_negotiation'].includes(prev.status)) throw conflict('Only enrolled debts can go into negotiation');
    if (b.custom) (b as any).custom = JSON.stringify(await validateCustom(db, p.tenantId!, 'debts', b.custom, prev.custom));
    if (b.nslds) (b as any).nslds = JSON.stringify({ ...(prev.nslds ?? {}), ...b.nslds });
    const sets = Object.entries(b).filter(([, v]) => v !== undefined);
    if (!sets.length) return prev;
    const d = (await db.query(`UPDATE client_debts SET ${sets.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, updated_at = now() WHERE id = $1 RETURNING *`, [debtId, ...sets.map(([, v]) => v)])).rows[0];
    await activity(db, p, d.lead_id, 'debt', `Debt updated: ${d.creditor_name} — ${sets.map(([k]) => k.replace(/_/g, ' ')).join(', ')}${b.status && b.status !== prev.status ? ` (${prev.status} → ${b.status})` : ''}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.debt.updated', targetType: 'client_debt', targetId: d.id, detail: { fields: sets.map(([k]) => k) } });
    return d;
  }));
}));

/** Delete a student loan from the Loans tab (e.g. imported by mistake). Loans in an enrollment or a settlement stay — they
 *  are part of that record; withdraw them there instead. */
clientFileRouter.delete('/crm/debts/:debtId', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const debtId = uuid.parse(req.params.debtId);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const prev = (await db.query(`SELECT * FROM client_debts WHERE id = $1 FOR UPDATE`, [debtId])).rows[0];
    if (!prev) throw notFound('Loan not found');
    if (!String(prev.kind).startsWith('student_loan')) throw conflict('Only student loans can be deleted here; exclude or withdraw other debts');
    if (['enrolled', 'in_negotiation', 'settled'].includes(prev.status)) throw conflict('This loan is in an enrollment or settlement; withdraw it there first');
    if ((await db.query(`SELECT 1 FROM settlement_offers WHERE debt_id = $1 LIMIT 1`, [debtId])).rowCount) throw conflict('This loan has settlement offers; it cannot be deleted');
    await db.query(`DELETE FROM client_debts WHERE id = $1`, [debtId]);
    await activity(db, p, prev.lead_id, 'debt', `Loan deleted: ${prev.creditor_name}${prev.nslds?.type ? ` (${prev.nslds.type})` : ''}, balance ${fmt(prev.current_balance_minor)}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.debt.deleted', targetType: 'client_debt', targetId: debtId, detail: { creditor: prev.creditor_name } });
    return { ok: true };
  }));
}));

// ═════════ Debt validation (request → 30-day window → response / no response) ═════════
clientFileRouter.post('/crm/debts/:debtId/validation', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const debtId = uuid.parse(req.params.debtId);
  const today = new Date().toISOString().slice(0, 10);
  const b = z.discriminatedUnion('action', [
    z.object({ action: z.literal('request'), date: date.optional(), notes: z.string().max(2000).optional() }).strict(),
    z.object({ action: z.literal('response'), result: z.enum(['validated', 'not_validated']), date: date.optional(), notes: z.string().max(2000).optional() }).strict(),
    z.object({ action: z.literal('no_response'), notes: z.string().max(2000).optional() }).strict(),
  ]).parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const d = (await db.query(`SELECT * FROM client_debts WHERE id = $1 FOR UPDATE`, [debtId])).rows[0];
    if (!d) throw notFound('Debt not found');
    const on = 'date' in b && b.date ? b.date : today;
    if (on > today) throw badRequest('The date cannot be in the future');
    let sql: string; let args: unknown[]; let note: string;
    if (b.action === 'request') {
      if (!['not_requested', 'no_response'].includes(d.validation_status)) throw conflict(`Validation is already ${d.validation_status.replace('_', ' ')}`);
      sql = `validation_status = 'requested', validation_requested_on = $2, validation_response_on = NULL`; args = [on];
      note = `Validation requested from ${d.collector_name ?? d.creditor_name} on ${on}; response due ${isoDate(new Date(Date.parse(on) + 30 * 864e5))}`;
    } else if (b.action === 'response') {
      if (!['requested', 'no_response'].includes(d.validation_status)) throw conflict('Request validation before recording a response');
      if (on < isoDate(d.validation_requested_on)) throw badRequest('The response cannot predate the request');
      sql = `validation_status = $2, validation_response_on = $3`; args = [b.result, on];
      note = `Validation response from ${d.collector_name ?? d.creditor_name} on ${on}: ${b.result.replace('_', ' ')}`;
    } else {
      if (d.validation_status !== 'requested') throw conflict('Only an open validation request can lapse');
      if (isoDate(d.validation_due_on) >= today) throw conflict(`The response window is open until ${isoDate(d.validation_due_on)}`);
      sql = `validation_status = 'no_response'`; args = [];
      note = `No validation response from ${d.collector_name ?? d.creditor_name} by ${isoDate(d.validation_due_on)}`;
    }
    const notes = b.notes?.trim();
    const r = (await db.query(`UPDATE client_debts SET ${sql}${notes ? `, validation_notes = $${args.length + 2}` : ''}, updated_at = now() WHERE id = $1 RETURNING *`, [debtId, ...args, ...(notes ? [notes] : [])])).rows[0];
    await activity(db, p, d.lead_id, 'debt', note + (notes ? ` — ${notes}` : ''));
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: `crm.debt.validation_${b.action}`, targetType: 'client_debt', targetId: debtId });
    return r;
  }));
}));

// ═════════ Budget ═════════
clientFileRouter.post('/crm/clients/:id/budget', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id);
  const b = z.object({ direction: z.enum(['income', 'expense']), category: z.enum([...INCOME_CATEGORIES, ...EXPENSE_CATEGORIES]), label: z.string().trim().min(1).max(80), amount_minor: money }).strict().parse(req.body);
  if ((b.direction === 'income') !== (INCOME_CATEGORIES as readonly string[]).includes(b.category)) throw badRequest(`Category ${b.category} does not belong to ${b.direction}`);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    await loadLead(db, id);
    await db.query(`INSERT INTO budget_items (tenant_id, lead_id, direction, category, label, amount_minor) VALUES ($1,$2,$3,$4,$5,$6)`, [p.tenantId, id, b.direction, b.category, b.label, b.amount_minor]);
    await activity(db, p, id, 'budget', `Budget ${b.direction} added: ${b.label} ${fmt(b.amount_minor)}/mo`);
    return budgetOf(db, id);
  }));
}));
/** Save the Monthly Budget Analysis form in one step (blank or 0 removes the line). */
clientFileRouter.put('/crm/clients/:id/budget-form', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id);
  const b = z.object({ lines: z.record(z.string().max(70), money.nullable()) }).strict().parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const lead = await loadLead(db, id, true);
    const lay = await getLayout(db, lead.tenant_id, 'budget');
    const extra: typeof BUDGET_FORM = Object.fromEntries((lay ? layoutFields(lay) : []).map((f) => [`x_${f.key}`,
      { direction: f.budget_group ?? 'expense', category: f.budget_group === 'income' ? 'other_income' : 'other_expense', label: f.label.slice(0, 80) }]));
    const unknown = Object.keys(b.lines).filter((k) => !(k in BUDGET_FORM) && !(k in extra));
    if (unknown.length) throw new AppError(400, 'validation_failed', 'Unknown budget line', Object.fromEntries(unknown.map((k) => [k, 'not a line of the budget form'])));
    const changed: string[] = [];
    for (const [k, v] of Object.entries(b.lines)) {
      const f = BUDGET_FORM[k] ?? extra[k];
      const prev = (await db.query(`SELECT amount_minor FROM budget_items WHERE lead_id = $1 AND form_key = $2`, [id, k])).rows[0];
      if (!v) { if (prev) { await db.query(`DELETE FROM budget_items WHERE lead_id = $1 AND form_key = $2`, [id, k]); changed.push(`${f.label} removed`); } continue; }
      if (prev && Number(prev.amount_minor) === v) continue;
      await db.query(`INSERT INTO budget_items (tenant_id, lead_id, direction, category, label, amount_minor, form_key) VALUES ($1,$2,$3,$4,$5,$6,$7)
        ON CONFLICT (lead_id, form_key) WHERE form_key IS NOT NULL DO UPDATE SET amount_minor = EXCLUDED.amount_minor`, [p.tenantId, id, f.direction, f.category, f.label, v, k]);
      changed.push(`${f.label} ${fmt(v)}`);
    }
    if (changed.length) {
      await activity(db, p, id, 'budget', `Budget analysis saved: ${changed.join(', ')}`);
      await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.budget.saved', targetType: 'lead', targetId: id, detail: { lines: Object.keys(b.lines) } });
    }
    return budgetOf(db, id);
  }));
}));
clientFileRouter.delete('/crm/budget/:itemId', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const itemId = uuid.parse(req.params.itemId);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const it = (await db.query(`DELETE FROM budget_items WHERE id = $1 RETURNING *`, [itemId])).rows[0];
    if (!it) throw notFound('Budget line not found');
    await activity(db, p, it.lead_id, 'budget', `Budget ${it.direction} removed: ${it.label} ${fmt(it.amount_minor)}/mo`);
    return budgetOf(db, it.lead_id);
  }));
}));

// ═════════ Program enrollment & deposit schedule ═════════
const enrollmentCustom = z.record(z.string().regex(/^x_[a-z0-9_]{1,60}$/), z.string().max(500)).refine((v) => Object.keys(v).length <= 50, 'Too many fields');
/** Edit plan (owner request 2026-12-07): change an open enrollment's base plan, plan name, program, fee %, custodial
 *  account and "include in budget" on the spot. Picking a base plan copies its name, program and fee % (each can still be
 *  set by hand). Payments, their dates and amounts change in "Change dates & amounts"; fees already earned on settled
 *  debts keep the fee they were earned at. Recorded on the client's timeline and in the audit log. */
clientFileRouter.patch('/crm/enrollments/:eid', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const eid = uuid.parse(req.params.eid);
  const b = z.object({
    plan_key: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/).nullable().optional(), plan_name: z.string().trim().min(1).max(120).nullable().optional(),
    program: z.enum(['debt_settlement', 'student_loan', 'mca_debt_resolution']).optional(), fee_bp: z.number().int().min(0).max(3500).optional(),
    custodial_account: z.string().trim().min(1).max(80).nullable().optional(), include_in_budget: z.boolean().optional(),
  }).strict().refine((x) => Object.keys(x).length > 0, 'Nothing to change').parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const e = (await db.query(`SELECT * FROM program_enrollments WHERE id = $1 FOR UPDATE`, [eid])).rows[0];
    if (!e) throw notFound('Enrollment not found');
    if (!['draft', 'active', 'paused'].includes(e.status)) throw conflict(`A ${e.status} enrollment cannot change`);
    const sets: Record<string, unknown> = {};
    if (b.plan_key !== undefined) {
      if (b.plan_key === null) { sets.plan_key = null; }
      else {
        const eff = (await resolveEffective(db, p.tenantId, 'plans', 'enrollment')).effective as { plans?: { key: string; name: string; program: string; fee_pct: number; active?: boolean }[] };
        const plan = eff.plans?.find((x) => x.key === b.plan_key);
        if (!plan) throw badRequest('Unknown enrollment plan');
        Object.assign(sets, { plan_key: plan.key, plan_name: plan.name, program: plan.program, fee_bp: Math.round(plan.fee_pct * 100) });
      }
    }
    if (b.plan_name !== undefined) sets.plan_name = b.plan_name;
    if (b.program !== undefined) sets.program = b.program;
    if (b.fee_bp !== undefined) sets.fee_bp = b.fee_bp;
    if (b.custodial_account !== undefined) sets.custodial_account = b.custodial_account;
    if (b.include_in_budget !== undefined) sets.include_in_budget = b.include_in_budget;
    const keys = Object.keys(sets);
    const r = (await db.query(`UPDATE program_enrollments SET ${keys.map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING *`, [eid, ...keys.map((k) => sets[k])])).rows[0];
    const show = (k: string, v: unknown) => (k === 'fee_bp' ? `fee ${(Number(v) / 100).toFixed(2)}%` : `${k.replace(/_/g, ' ')} ${v ?? '—'}`);
    await activity(db, p, e.lead_id, 'enrollment', `Enrollment plan edited: ${keys.filter((k) => String(e[k] ?? '') !== String(r[k] ?? '')).map((k) => `${show(k, e[k])} → ${show(k, r[k])}`).join('; ') || 'no change'}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.enrollment.edited', targetType: 'program_enrollment', targetId: eid, detail: { fields: keys } });
    return r;
  }));
}));

/** Enrolled accounts of an open enrollment (owner request 2026-12-07: see every account and choose which are enrolled):
 *  ticked accounts pending review are enrolled, unticked enrolled accounts go back to pending review. Accounts in
 *  negotiation or settled, or with settlement offers, stay enrolled. The enrolled total is recalculated. */
clientFileRouter.put('/crm/enrollments/:eid/debts', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const eid = uuid.parse(req.params.eid);
  const b = z.object({ debt_ids: z.array(uuid).max(200) }).strict().parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const e = (await db.query(`SELECT * FROM program_enrollments WHERE id = $1 FOR UPDATE`, [eid])).rows[0];
    if (!e) throw notFound('Enrollment not found');
    if (!['draft', 'active', 'paused'].includes(e.status)) throw conflict(`A ${e.status} enrollment cannot change`);
    const debts = (await db.query(`SELECT d.*, EXISTS (SELECT 1 FROM settlement_offers o WHERE o.debt_id = d.id) has_offers FROM client_debts d WHERE d.lead_id = $1 FOR UPDATE OF d`, [e.lead_id])).rows;
    const want = new Set(b.debt_ids);
    for (const id of want) if (!debts.some((d) => d.id === id)) throw badRequest('Every account must belong to this client');
    const add = debts.filter((d) => want.has(d.id) && d.status === 'pending_review');
    const cannot = debts.filter((d) => want.has(d.id) && !['pending_review', 'enrolled', 'in_negotiation', 'settled'].includes(d.status));
    if (cannot.length) throw conflict(`These accounts cannot be enrolled (${cannot.map((d) => `${d.creditor_name}: ${d.status.replace(/_/g, ' ')}`).join(', ')})`);
    const drop = debts.filter((d) => !want.has(d.id) && d.status === 'enrolled' && !d.has_offers);
    const locked = debts.filter((d) => !want.has(d.id) && (['in_negotiation', 'settled'].includes(d.status) || (d.status === 'enrolled' && d.has_offers)));
    if (locked.length) throw conflict(`These accounts are in negotiation or settled and stay enrolled (${locked.map((d) => d.creditor_name).join(', ')})`);
    if (add.length) await db.query(`UPDATE client_debts SET status = 'enrolled', enrolled_balance_minor = current_balance_minor, updated_at = now() WHERE id = ANY($1::uuid[])`, [add.map((d) => d.id)]);
    if (drop.length) await db.query(`UPDATE client_debts SET status = 'pending_review', enrolled_balance_minor = NULL, updated_at = now() WHERE id = ANY($1::uuid[])`, [drop.map((d) => d.id)]);
    const total = Number((await db.query(`SELECT coalesce(sum(coalesce(enrolled_balance_minor, current_balance_minor)), 0)::bigint n FROM client_debts WHERE lead_id = $1 AND status IN ('enrolled','in_negotiation','settled')`, [e.lead_id])).rows[0].n);
    const r = (await db.query(`UPDATE program_enrollments SET enrolled_debt_minor = $2 WHERE id = $1 RETURNING *`, [eid, total])).rows[0];
    await activity(db, p, e.lead_id, 'enrollment', `Enrolled accounts updated: ${add.length} added${add.length ? ` (${add.map((d) => d.creditor_name).join(', ')})` : ''}, ${drop.length} removed${drop.length ? ` (${drop.map((d) => d.creditor_name).join(', ')})` : ''}; enrolled total ${fmt(total)}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.enrollment.debts_updated', targetType: 'program_enrollment', targetId: eid, detail: { added: add.map((d) => d.id), removed: drop.map((d) => d.id) } });
    return r;
  }));
}));

/** Save the values of the fields the super admin created on the Enrollment tab. An empty value clears the field. */
clientFileRouter.put('/crm/enrollments/:eid/custom', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const eid = uuid.parse(req.params.eid);
  const b = enrollmentCustom.refine((v) => Object.keys(v).length > 0, 'Nothing to save').parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const e = (await db.query(`SELECT id, lead_id, custom FROM program_enrollments WHERE id = $1 FOR UPDATE`, [eid])).rows[0];
    if (!e) throw notFound('Enrollment not found');
    const next: Record<string, string> = { ...(e.custom ?? {}) };
    for (const [k, v] of Object.entries(b)) { if (v.trim()) next[k] = v.trim(); else delete next[k]; }
    const r = (await db.query(`UPDATE program_enrollments SET custom = $2 WHERE id = $1 RETURNING *`, [eid, JSON.stringify(next)])).rows[0];
    await activity(db, p, e.lead_id, 'enrollment', `Enrollment details updated: ${Object.keys(b).map((k) => k.slice(2).replace(/_/g, ' ')).join(', ')}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.enrollment.custom_updated', targetType: 'program_enrollment', targetId: eid, detail: { fields: Object.keys(b) } });
    return r;
  }));
}));
clientFileRouter.post('/crm/clients/:id/enrollment', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id);
  const b = z.object({
    program: z.enum(['debt_settlement', 'student_loan', 'mca_debt_resolution']), term_months: z.number().int().min(1).max(84),   // 1 = paid in full
    first_deposit_date: date, monthly_deposit_minor: money.refine((v) => v > 0, 'Deposit must be positive'), fee_bp: z.number().int().min(0).max(3500),
    // debts are optional: a student-loan service plan is the client's payments to us, not deposits for enrolled debts
    debt_ids: z.array(uuid).max(100).default([]), affordability_override_reason: z.string().trim().min(10).max(500).optional(),
    plan_key: z.string().regex(/^[a-z][a-z0-9_]{1,60}$/).optional(), custodial_account: z.string().trim().min(1).max(80).optional(),
    include_in_budget: z.boolean().default(false), custom_dates: z.array(date).max(84).optional(),
    /** a different amount for each payment (same order as the dates); otherwise every payment is monthly_deposit_minor */
    custom_amounts: z.array(z.number().int().min(1).max(100_000_000)).max(84).optional(),
    /** the card or bank account the payments are drawn from (Credit Cards / Bank Accounts tabs) */
    payment_card_id: uuid.optional(), payment_bank_id: uuid.optional(),
    /** values of the fields the super admin created on the Enrollment tab (⚙ Customize → + New field) */
    custom: enrollmentCustom.optional(),
  }).strict().parse(req.body);
  if (b.custom_amounts && b.custom_amounts.length !== b.term_months) throw badRequest(`Payment amounts: enter exactly ${b.term_months} amounts (one per payment)`);
  if (b.payment_card_id && b.payment_bank_id) throw badRequest('Choose a card or a bank account, not both');
  if (b.program !== 'student_loan' && !b.debt_ids.length) throw badRequest('Choose at least one debt to enroll');
  if (b.custom_dates && b.custom_dates.length !== b.term_months) throw badRequest(`Custom payment dates: enter exactly ${b.term_months} dates (one per payment)`);
  if (b.custom_dates && b.custom_dates.some((d, i) => i > 0 && d <= b.custom_dates![i - 1])) throw badRequest('Custom payment dates must be in order, one per day at most');
  if (b.custom_dates && b.custom_dates[0] !== b.first_deposit_date) throw badRequest('The first custom date must be the first deposit date');
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    await loadLead(db, id, true);
    if (await openEnrollment(db, id)) throw conflict('This client already has an open program enrollment');
    const debts = (await db.query(`SELECT * FROM client_debts WHERE id = ANY($1::uuid[]) AND lead_id = $2 FOR UPDATE`, [b.debt_ids, id])).rows;
    if (debts.length !== new Set(b.debt_ids).size) throw badRequest('Every debt must belong to this client');
    const bad = debts.filter((d) => d.status !== 'pending_review');
    if (bad.length) throw conflict(`Only debts pending review can be enrolled (${bad.map((d) => d.creditor_name).join(', ')})`);
    const budget = await budgetOf(db, id);
    // the budget test applies to savings deposits (debt settlement / MCA); a student-loan service plan is not blocked by it
    const affordable = b.program === 'student_loan' || (budget.items.length > 0 && budget.net_minor >= b.monthly_deposit_minor);
    if (!affordable && !b.affordability_override_reason)
      throw new AppError(422, 'not_affordable', budget.items.length ? `The monthly deposit (${fmt(b.monthly_deposit_minor)}) exceeds the client's budget surplus (${fmt(budget.net_minor)})` : 'Complete the client budget before enrolling', { net_minor: budget.net_minor });
    let plan: { key: string; name: string; active?: boolean } | null = null;
    if (b.plan_key) {
      const eff = (await resolveEffective(db, p.tenantId, 'plans', 'enrollment')).effective as { plans?: { key: string; name: string; active?: boolean }[] };
      plan = eff.plans?.find((x) => x.key === b.plan_key) ?? null;
      if (!plan || plan.active === false) throw badRequest('Unknown or inactive enrollment plan');
    }
    const enrolled = debts.reduce((s, d) => s + Number(d.current_balance_minor), 0);
    const e = (await db.query(`INSERT INTO program_enrollments (tenant_id, lead_id, program, term_months, first_deposit_date, monthly_deposit_minor, fee_bp, enrolled_debt_minor, created_by,
        plan_key, plan_name, custodial_account, include_in_budget, custom_dates)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`, [p.tenantId, id, b.program, b.term_months, b.first_deposit_date, b.monthly_deposit_minor, b.fee_bp, enrolled, p.userId,
        plan?.key ?? null, plan?.name ?? null, b.custodial_account ?? null, b.include_in_budget, !!b.custom_dates])).rows[0];
    if (b.custom_dates) await db.query(`INSERT INTO program_deposits (tenant_id, enrollment_id, seq, due_date, amount_minor)
      SELECT $1, $2, ord::int, d::date, $4 FROM unnest($3::date[]) WITH ORDINALITY AS t(d, ord)`, [p.tenantId, e.id, b.custom_dates, b.monthly_deposit_minor]);
    else await db.query(`INSERT INTO program_deposits (tenant_id, enrollment_id, seq, due_date, amount_minor)
      SELECT $1, $2, g, ($3::date + (g - 1) * interval '1 month')::date, $4 FROM generate_series(1, $5::int) g`, [p.tenantId, e.id, b.first_deposit_date, b.monthly_deposit_minor, b.term_months]);
    if (b.custom) { const vals = Object.fromEntries(Object.entries(b.custom).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v)); if (Object.keys(vals).length) await db.query(`UPDATE program_enrollments SET custom = $2 WHERE id = $1`, [e.id, JSON.stringify(vals)]); }
    if (b.custom_amounts) await db.query(`UPDATE program_deposits d SET amount_minor = a.amt FROM unnest($2::bigint[]) WITH ORDINALITY AS a(amt, ord) WHERE d.enrollment_id = $1 AND d.seq = a.ord`, [e.id, b.custom_amounts]);
    if (b.payment_card_id || b.payment_bank_id) {
      const ok = b.payment_card_id
        ? (await db.query(`SELECT 1 FROM client_payment_cards WHERE id = $1 AND lead_id = $2 AND removed_at IS NULL`, [b.payment_card_id, id])).rowCount
        : (await db.query(`SELECT 1 FROM client_bank_accounts WHERE id = $1 AND lead_id = $2 AND removed_at IS NULL`, [b.payment_bank_id, id])).rowCount;
      if (!ok) throw badRequest('That card or bank account is not on this client\'s file');
      await db.query(`UPDATE program_enrollments SET payment_card_id = $2, payment_bank_id = $3 WHERE id = $1`, [e.id, b.payment_card_id ?? null, b.payment_bank_id ?? null]);
    }
    if (b.debt_ids.length) await db.query(`UPDATE client_debts SET status = 'enrolled', enrolled_balance_minor = current_balance_minor, updated_at = now() WHERE id = ANY($1::uuid[])`, [b.debt_ids]);
    await activity(db, p, id, 'enrollment', `Enrollment drafted: ${b.program.replace(/_/g, ' ')}, ${debts.length} debt(s) totalling ${fmt(enrolled)}, ${b.term_months} × ${fmt(b.monthly_deposit_minor)} deposits from ${b.first_deposit_date}${affordable ? '' : ` — affordability override: ${b.affordability_override_reason}`}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.enrollment.created', targetType: 'program_enrollment', targetId: e.id,
      detail: { debts: debts.length, enrolled_minor: enrolled, affordability_override: affordable ? null : b.affordability_override_reason } });
    return e;
  }));
}));
/** Edit Custom Payment Dates: change the due dates of deposits that are still scheduled. Dates stay in order. */
/** Edit the payment schedule on the spot (client calls to change dates or amounts): change the date and/or amount of any
 *  scheduled payment, add payments, remove scheduled ones. Cleared/returned/skipped payments never change. Payments are
 *  renumbered in date order; at most one per day. */
const payAmount = z.number().int().min(1).max(100_000_000);
clientFileRouter.patch('/crm/enrollments/:eid/dates', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const eid = uuid.parse(req.params.eid);
  const b = z.object({
    dates: z.array(z.object({ seq: z.number().int().min(1), due_date: date, amount_minor: payAmount.optional() })).max(84).default([]),
    add: z.array(z.object({ due_date: date, amount_minor: payAmount })).max(84).default([]),
    remove: z.array(z.number().int().min(1)).max(84).default([]),
  }).strict().refine((x) => x.dates.length + x.add.length + x.remove.length > 0, 'Nothing to change').parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const e = (await db.query(`SELECT * FROM program_enrollments WHERE id = $1 FOR UPDATE`, [eid])).rows[0];
    if (!e) throw notFound('Enrollment not found');
    if (!['draft', 'active', 'paused'].includes(e.status)) throw conflict(`Payments of a ${e.status} enrollment cannot change`);
    const deps = (await db.query(`SELECT id, seq, status, to_char(due_date, 'YYYY-MM-DD') due, amount_minor::bigint amount FROM program_deposits WHERE enrollment_id = $1 ORDER BY seq`, [eid])).rows
      .map((d) => ({ ...d, amount: Number(d.amount), changed: false, isNew: false }));
    const bySeq = new Map(deps.map((d) => [d.seq, d]));
    for (const x of b.dates) {
      const d = bySeq.get(x.seq);
      if (!d) throw badRequest(`Payment ${x.seq} does not exist`);
      const same = d.due === x.due_date && (x.amount_minor === undefined || x.amount_minor === d.amount);
      if (d.status !== 'scheduled' && !same) throw conflict(`Payment ${x.seq} is ${d.status}; it cannot change`);
      if (!same) { d.due = x.due_date; if (x.amount_minor !== undefined) d.amount = x.amount_minor; d.changed = true; }
    }
    for (const seq of b.remove) {
      const d = bySeq.get(seq); if (!d) throw badRequest(`Payment ${seq} does not exist`);
      if (d.status !== 'scheduled') throw conflict(`Payment ${seq} is ${d.status}; it cannot be removed`);
      d.status = 'cancelled'; d.changed = true;
    }
    const all = [...deps, ...b.add.map((x) => ({ id: null as string | null, seq: 0, status: 'scheduled', due: x.due_date, amount: x.amount_minor, changed: true, isNew: true }))];
    const live = all.filter((d) => d.status !== 'cancelled').sort((x, y) => x.due.localeCompare(y.due));
    if (live.some((d, i) => i > 0 && d.due === live[i - 1].due)) throw badRequest('Two payments fall on the same day — at most one payment per day');
    if (live.length < 1 || live.length > 84) throw badRequest('A plan has between 1 and 84 payments');
    const today = new Date().toISOString().slice(0, 10);
    if (all.some((d) => d.changed && d.status === 'scheduled' && d.due < today)) throw badRequest('A scheduled payment cannot be dated in the past');
    // renumber in date order (cancelled ones after), through a temporary range so the unique (enrollment, seq) holds
    await db.query(`UPDATE program_deposits SET seq = seq + 1000 WHERE enrollment_id = $1`, [eid]);
    const ordered = [...live, ...all.filter((d) => d.status === 'cancelled')];
    for (const [i, d] of ordered.entries()) {
      if (d.isNew) await db.query(`INSERT INTO program_deposits (tenant_id, enrollment_id, seq, due_date, amount_minor) VALUES ($1,$2,$3,$4,$5)`, [e.tenant_id, eid, i + 1, d.due, d.amount]);
      else await db.query(`UPDATE program_deposits SET seq = $2, due_date = $3, amount_minor = $4, status = $5, status_at = CASE WHEN $5 = 'cancelled' AND status <> 'cancelled' THEN now() ELSE status_at END WHERE id = $1`, [d.id, i + 1, d.due, d.amount, d.status]);
    }
    await db.query(`UPDATE program_enrollments SET custom_dates = true, first_deposit_date = (SELECT min(due_date) FROM program_deposits WHERE enrollment_id = $1 AND status <> 'cancelled'),
        term_months = (SELECT count(*) FROM program_deposits WHERE enrollment_id = $1 AND status <> 'cancelled') WHERE id = $1`, [eid]);
    const what = [b.dates.length && `${b.dates.length} changed`, b.add.length && `${b.add.length} added`, b.remove.length && `${b.remove.length} removed`].filter(Boolean).join(', ');
    await activity(db, p, e.lead_id, 'enrollment', `Payment schedule updated (${what})`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.enrollment.dates', targetType: 'program_enrollment', targetId: eid, detail: { changed: b.dates.map((x) => x.seq), added: b.add.length, removed: b.remove } });
    return (await db.query(`SELECT * FROM program_deposits WHERE enrollment_id = $1 ORDER BY seq`, [eid])).rows;
  }));
}));

/** "Change the payment date": the next scheduled payment moves to `first_date`, the rest follow monthly on `recurring_day`
 *  (the last day of a shorter month when needed); optionally one new amount for every remaining payment. */
clientFileRouter.post('/crm/enrollments/:eid/reschedule', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const eid = uuid.parse(req.params.eid);
  const b = z.object({ first_date: date, recurring_day: z.number().int().min(1).max(31), amount_minor: payAmount.optional() }).strict().parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const e = (await db.query(`SELECT * FROM program_enrollments WHERE id = $1 FOR UPDATE`, [eid])).rows[0];
    if (!e) throw notFound('Enrollment not found');
    if (!['draft', 'active', 'paused'].includes(e.status)) throw conflict(`Payments of a ${e.status} enrollment cannot change`);
    const deps = (await db.query(`SELECT id, seq, status, to_char(due_date, 'YYYY-MM-DD') due FROM program_deposits WHERE enrollment_id = $1 AND status <> 'cancelled' ORDER BY seq`, [eid])).rows;
    const sched = deps.filter((d) => d.status === 'scheduled'); const done = deps.filter((d) => d.status !== 'scheduled');
    if (!sched.length) throw conflict('There are no scheduled payments left to move');
    if (b.first_date < new Date().toISOString().slice(0, 10)) throw badRequest('The first payment date cannot be in the past');
    const lastDone = done.map((d) => d.due).sort().pop();
    if (lastDone && b.first_date <= lastDone) throw badRequest(`The first payment must come after the last processed payment (${lastDone})`);
    const [y0, m0] = b.first_date.split('-').map(Number);
    const dueFor = (i: number) => {
      if (i === 0) return b.first_date;
      const m = (m0 - 1 + i) % 12; const y = y0 + Math.floor((m0 - 1 + i) / 12); const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
      return `${y}-${String(m + 1).padStart(2, '0')}-${String(Math.min(b.recurring_day, last)).padStart(2, '0')}`;
    };
    for (const [i, d] of sched.entries()) await db.query(`UPDATE program_deposits SET due_date = $2${b.amount_minor ? ', amount_minor = $3' : ''} WHERE id = $1`, [d.id, dueFor(i), ...(b.amount_minor ? [b.amount_minor] : [])]);
    await db.query(`UPDATE program_enrollments SET custom_dates = true, recurring_day = $2, first_deposit_date = (SELECT min(due_date) FROM program_deposits WHERE enrollment_id = $1 AND status <> 'cancelled')${b.amount_minor ? ', monthly_deposit_minor = $3' : ''} WHERE id = $1`,
      [eid, b.recurring_day, ...(b.amount_minor ? [b.amount_minor] : [])]);
    await activity(db, p, e.lead_id, 'enrollment', `Payments rescheduled: next on ${b.first_date}, then every month on day ${b.recurring_day}${b.amount_minor ? `, $${(b.amount_minor / 100).toFixed(2)} each` : ''}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.enrollment.rescheduled', targetType: 'program_enrollment', targetId: eid, detail: { first_date: b.first_date, recurring_day: b.recurring_day, amount_minor: b.amount_minor ?? null, payments: sched.length } });
    return (await db.query(`SELECT * FROM program_deposits WHERE enrollment_id = $1 ORDER BY seq`, [eid])).rows;
  }));
}));

/** Which saved card or bank account the enrollment's payments are drawn from; switched on the spot when the client asks. */
clientFileRouter.put('/crm/enrollments/:eid/payment-method', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const eid = uuid.parse(req.params.eid);
  const b = z.object({ card_id: uuid.nullable().optional(), bank_id: uuid.nullable().optional() }).strict().refine((x) => !(x.card_id && x.bank_id), 'Choose a card or a bank account, not both').parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const e = (await db.query(`SELECT * FROM program_enrollments WHERE id = $1 FOR UPDATE`, [eid])).rows[0];
    if (!e) throw notFound('Enrollment not found');
    let desc = 'none';
    if (b.card_id) { const c = (await db.query(`SELECT brand, funding, last4 FROM client_payment_cards WHERE id = $1 AND lead_id = $2 AND removed_at IS NULL`, [b.card_id, e.lead_id])).rows[0]; if (!c) throw badRequest('That card is not on this client\'s file'); desc = `${c.brand} ${c.funding} …${c.last4}`; }
    if (b.bank_id) { const a = (await db.query(`SELECT bank_name, account_last4 FROM client_bank_accounts WHERE id = $1 AND lead_id = $2 AND removed_at IS NULL`, [b.bank_id, e.lead_id])).rows[0]; if (!a) throw badRequest('That bank account is not on this client\'s file'); desc = `${a.bank_name} …${a.account_last4}`; }
    const out = (await db.query(`UPDATE program_enrollments SET payment_card_id = $2, payment_bank_id = $3 WHERE id = $1 RETURNING id, payment_card_id, payment_bank_id`, [eid, b.card_id ?? null, b.bank_id ?? null])).rows[0];
    await activity(db, p, e.lead_id, 'enrollment', `Payment method changed to ${desc}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.enrollment.payment_method', targetType: 'program_enrollment', targetId: eid, detail: { card: !!b.card_id, bank: !!b.bank_id } });
    return out;
  }));
}));
const ENROLLMENT_ACTIONS: Record<string, { from: string[]; to: string }> = {
  activate: { from: ['draft'], to: 'active' }, pause: { from: ['active'], to: 'paused' }, resume: { from: ['paused'], to: 'active' }, cancel: { from: ['draft', 'active', 'paused'], to: 'cancelled' },
};
clientFileRouter.post('/crm/enrollments/:eid/:action', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const eid = uuid.parse(req.params.eid);
  const action = z.enum(['activate', 'pause', 'resume', 'cancel']).parse(req.params.action);
  const b = z.object({ reason: z.string().trim().min(3).max(500).optional() }).strict().parse(req.body ?? {});
  res.json(await withTenant(p.tenantId!, async (db) => {
    const e = (await db.query(`SELECT * FROM program_enrollments WHERE id = $1 FOR UPDATE`, [eid])).rows[0];
    if (!e) throw notFound('Enrollment not found');
    const { from, to } = ENROLLMENT_ACTIONS[action];
    if (!from.includes(e.status)) throw conflict(`Cannot ${action} an enrollment that is ${e.status}`);
    if (action === 'cancel' && !b.reason) throw badRequest('A cancellation reason is required');
    const r = (await db.query(`UPDATE program_enrollments SET status = $2, activated_at = CASE WHEN $2 = 'active' THEN coalesce(activated_at, now()) ELSE activated_at END,
      cancelled_at = CASE WHEN $2 = 'cancelled' THEN now() ELSE cancelled_at END, cancel_reason = coalesce($3, cancel_reason) WHERE id = $1 RETURNING *`, [eid, to, b.reason ?? null])).rows[0];
    if (to === 'cancelled') {
      await db.query(`UPDATE program_deposits SET status = 'cancelled', status_at = now() WHERE enrollment_id = $1 AND status = 'scheduled'`, [eid]);
      await db.query(`UPDATE client_debts SET status = 'pending_review', updated_at = now() WHERE lead_id = $1 AND status IN ('enrolled','in_negotiation')`, [e.lead_id]);
      await db.query(`UPDATE settlement_offers SET status = 'withdrawn', decided_at = now() WHERE lead_id = $1 AND status = 'proposed'`, [e.lead_id]);
    }
    await activity(db, p, e.lead_id, 'enrollment', `Enrollment ${e.status} → ${to}${b.reason ? ` (${b.reason})` : ''}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: `crm.enrollment.${action}`, targetType: 'program_enrollment', targetId: eid, detail: b.reason ? { reason: b.reason } : {} });
    return r;
  }));
}));
/** Record what happened to a scheduled deposit (cleared / returned / skipped). Money movement is a finance action. */
clientFileRouter.post('/crm/deposits/:depId/status', requirePerm('finance.post'), ah(async (req, res) => {
  const p = P(req); const depId = uuid.parse(req.params.depId);
  const b = z.object({ status: z.enum(['cleared', 'returned', 'skipped']) }).strict().parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const d = (await db.query(`SELECT d.*, e.lead_id, e.status enrollment_status FROM program_deposits d JOIN program_enrollments e ON e.id = d.enrollment_id WHERE d.id = $1 FOR UPDATE OF d`, [depId])).rows[0];
    if (!d) throw notFound('Deposit not found');
    if (d.status !== 'scheduled') throw conflict(`Deposit is already ${d.status}`);
    if (d.enrollment_status !== 'active') throw conflict('Deposits can only be recorded on an active enrollment');
    const r = (await db.query(`UPDATE program_deposits SET status = $2, status_at = now() WHERE id = $1 RETURNING *`, [depId, b.status])).rows[0];
    await activity(db, p, d.lead_id, 'enrollment', `Deposit #${d.seq} (${fmt(d.amount_minor)}, due ${isoDate(d.due_date)}) ${b.status}`);
    if (b.status === 'returned') await db.query(`INSERT INTO client_alerts (tenant_id, lead_id, body, severity, created_by) VALUES ($1,$2,$3,'warning',$4)`,
      [p.tenantId, d.lead_id, `Deposit #${d.seq} was returned — contact the client`, p.userId]);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.deposit.recorded', targetType: 'program_deposit', targetId: depId, detail: { status: b.status } });
    return r;
  }));
}));
/** Undo a recorded payment (cleared / returned / skipped → scheduled), e.g. it was marked by mistake or the client wants
 *  that payment moved. Recording a deposit posts nothing to the ledger, so undoing it is a status change only; the reason
 *  is required and kept on the client's timeline and in the audit log. Then its date and amount can be edited or removed. */
clientFileRouter.post('/crm/deposits/:depId/reopen', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const depId = uuid.parse(req.params.depId);
  const b = z.object({ reason: z.string().trim().min(3).max(300) }).strict().parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const d = (await db.query(`SELECT d.*, e.lead_id, e.status enrollment_status FROM program_deposits d JOIN program_enrollments e ON e.id = d.enrollment_id WHERE d.id = $1 FOR UPDATE OF d`, [depId])).rows[0];
    if (!d) throw notFound('Payment not found');
    if (!['cleared', 'returned', 'skipped'].includes(d.status)) throw conflict(`Payment is ${d.status}; there is nothing to undo`);
    if (!['draft', 'active', 'paused'].includes(d.enrollment_status)) throw conflict(`The enrollment is ${d.enrollment_status}`);
    const r = (await db.query(`UPDATE program_deposits SET status = 'scheduled', status_at = now() WHERE id = $1 RETURNING *`, [depId])).rows[0];
    await activity(db, p, d.lead_id, 'enrollment', `Payment #${d.seq} (${fmt(d.amount_minor)}, due ${isoDate(d.due_date)}) set back from ${d.status} to scheduled — ${b.reason}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.deposit.reopened', targetType: 'program_deposit', targetId: depId, detail: { from: d.status, reason: b.reason } });
    return r;
  }));
}));

// ═════════ Settlement offers ═════════
clientFileRouter.post('/crm/debts/:debtId/offers', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const debtId = uuid.parse(req.params.debtId);
  const b = z.object({ amount_minor: money.refine((v) => v > 0, 'Amount must be positive'), installments: z.number().int().min(1).max(60).default(1), first_payment_date: date,
    expires_on: date.optional(), notes: z.string().max(2000).optional() }).strict().parse(req.body);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const d = (await db.query(`SELECT * FROM client_debts WHERE id = $1 FOR UPDATE`, [debtId])).rows[0];
    if (!d) throw notFound('Debt not found');
    if (!['enrolled', 'in_negotiation'].includes(d.status)) throw conflict('Offers can only be recorded on enrolled debts');
    if (b.amount_minor > d.current_balance_minor) throw badRequest('An offer cannot exceed the current balance');
    const o = (await db.query(`INSERT INTO settlement_offers (tenant_id, lead_id, debt_id, amount_minor, installments, first_payment_date, expires_on, notes, created_by)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *`, [p.tenantId, d.lead_id, debtId, b.amount_minor, b.installments, b.first_payment_date, b.expires_on ?? null, b.notes ?? null, p.userId])).rows[0];
    if (d.status === 'enrolled') await db.query(`UPDATE client_debts SET status = 'in_negotiation', updated_at = now() WHERE id = $1`, [debtId]);
    await activity(db, p, d.lead_id, 'settlement', `Offer recorded from ${d.creditor_name}: ${fmt(b.amount_minor)} (${Math.round((1 - b.amount_minor / Math.max(1, d.current_balance_minor)) * 100)}% off ${fmt(d.current_balance_minor)}) in ${b.installments} payment(s)`);
    return o;
  }));
}));
clientFileRouter.post('/crm/offers/:offerId/accept', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const offerId = uuid.parse(req.params.offerId);
  const b = z.object({ authorization_method: z.enum(['recorded_call', 'signed_document']), authorization_reference: z.string().trim().min(3).max(200) }).strict().parse(req.body);
  res.json(await withTenant(p.tenantId!, (db) => acceptOffer(db, p, offerId, b.authorization_method, `staff:${p.userId} ref:${b.authorization_reference}`)));
}));
clientFileRouter.post('/crm/offers/:offerId/reject', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const offerId = uuid.parse(req.params.offerId);
  const b = z.object({ reason: z.string().max(500).optional() }).strict().parse(req.body ?? {});
  res.json(await withTenant(p.tenantId!, async (db) => {
    const o = (await db.query(`UPDATE settlement_offers SET status = 'rejected', decided_at = now(), notes = CASE WHEN $2::text IS NULL THEN notes ELSE concat_ws(E'\\n', notes, $2::text) END
      WHERE id = $1 AND status = 'proposed' RETURNING *`, [offerId, b.reason ?? null])).rows[0];
    if (!o) throw conflict('Offer not found or no longer open');
    await activity(db, p, o.lead_id, 'settlement', `Offer of ${fmt(o.amount_minor)} rejected${b.reason ? `: ${b.reason}` : ''}`);
    return o;
  }));
}));

// ═════════ Alerts & favourites ═════════
clientFileRouter.post('/crm/clients/:id/alerts', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id);
  const b = z.object({ body: z.string().trim().min(1).max(500), severity: z.enum(['info', 'warning', 'critical']).default('info'), due_at: z.string().datetime({ offset: true }).optional() }).strict().parse(req.body);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    await loadLead(db, id);
    const a = (await db.query(`INSERT INTO client_alerts (tenant_id, lead_id, body, severity, due_at, created_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`, [p.tenantId, id, b.body, b.severity, b.due_at ?? null, p.userId])).rows[0];
    await activity(db, p, id, 'alert', `Alert (${b.severity}): ${b.body}`);
    return a;
  }));
}));
clientFileRouter.post('/crm/alerts/:alertId/dismiss', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const alertId = uuid.parse(req.params.alertId);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const a = (await db.query(`UPDATE client_alerts SET dismissed_at = now(), dismissed_by = $2 WHERE id = $1 AND dismissed_at IS NULL RETURNING *`, [alertId, p.userId])).rows[0];
    if (!a) throw notFound('Alert not found or already dismissed');
    await activity(db, p, a.lead_id, 'alert', `Alert dismissed: ${a.body}`);
    return a;
  }));
}));
clientFileRouter.put('/crm/clients/:id/favorite', requirePerm('crm.read'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id); const on = z.object({ favorite: z.boolean() }).strict().parse(req.body).favorite;
  res.json(await withTenant(p.tenantId!, async (db) => {
    await loadLead(db, id);
    if (on) await db.query(`INSERT INTO client_favorites (tenant_id, user_id, lead_id) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [p.tenantId, p.userId, id]);
    else await db.query(`DELETE FROM client_favorites WHERE user_id = $1 AND lead_id = $2`, [p.userId, id]);
    return { favorite: on };
  }));
}));
clientFileRouter.get('/crm/favorites', requirePerm('crm.read'), ah(async (req, res) => {
  const p = P(req);
  res.json(await withTenant(p.tenantId!, async (db) => (await db.query(`SELECT l.id, l.client_seq, l.first_name, l.last_name, l.status, l.file_type FROM client_favorites f JOIN leads l ON l.id = f.lead_id WHERE f.user_id = $1 ORDER BY f.created_at DESC`, [p.userId])).rows
    .map((l) => ({ ...l, client_no: clientNo(l.client_seq) }))));
}));

// ═════════ Portfolio views (across all clients of the tenant) ═════════
clientFileRouter.get('/crm/portfolio/creditors', requirePerm('crm.read'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(
    `SELECT min(d.creditor_name) creditor_name, count(DISTINCT d.lead_id)::int clients, count(*)::int debts,
        coalesce(sum(d.current_balance_minor) FILTER (WHERE d.status NOT IN ('withdrawn','excluded')),0)::bigint balance_minor,
        count(*) FILTER (WHERE d.status = 'settled')::int settled,
        count(*) FILTER (WHERE d.status = 'in_negotiation')::int negotiating,
        count(*) FILTER (WHERE d.validation_status = 'requested')::int validation_open,
        round(avg(100 * (1 - o.amount_minor::numeric / nullif(coalesce(d.enrolled_balance_minor, d.current_balance_minor), 0))))::int avg_reduction_pct
      FROM client_debts d LEFT JOIN settlement_offers o ON o.debt_id = d.id AND o.status = 'accepted'
      GROUP BY lower(d.creditor_name) ORDER BY balance_minor DESC LIMIT 500`)).rows));
}));
clientFileRouter.get('/crm/portfolio/enrollments', requirePerm('crm.read'), ah(async (req, res) => {
  const status = z.enum(['draft', 'active', 'paused', 'completed', 'cancelled']).optional().parse(req.query.status || undefined);
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(
    `SELECT e.id, e.lead_id, e.program, e.status, e.term_months, e.monthly_deposit_minor, e.enrolled_debt_minor, e.first_deposit_date, e.created_at,
        l.first_name, l.last_name, l.client_seq, l.file_type,
        count(dp.*) FILTER (WHERE dp.status = 'cleared')::int cleared, count(dp.*) FILTER (WHERE dp.status = 'returned')::int returned,
        coalesce(sum(dp.amount_minor) FILTER (WHERE dp.status = 'cleared'),0)::bigint saved_minor,
        min(dp.due_date) FILTER (WHERE dp.status = 'scheduled') next_due
      FROM program_enrollments e JOIN leads l ON l.id = e.lead_id LEFT JOIN program_deposits dp ON dp.enrollment_id = e.id
      WHERE $1::text IS NULL OR e.status = $1 GROUP BY e.id, l.id ORDER BY e.created_at DESC LIMIT 500`, [status ?? null])).rows
    .map((r) => ({ ...r, client_no: clientNo(r.client_seq) }))));
}));
clientFileRouter.get('/crm/portfolio/settlements', requirePerm('crm.read'), ah(async (req, res) => {
  const status = z.enum(['proposed', 'accepted', 'rejected', 'expired', 'withdrawn']).optional().parse(req.query.status || undefined);
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(
    `SELECT o.id, o.lead_id, o.amount_minor, o.installments, o.first_payment_date, o.expires_on, o.status, o.fee_minor, o.client_authorization_method, o.created_at,
        d.creditor_name, d.current_balance_minor, l.first_name, l.last_name, l.client_seq
      FROM settlement_offers o JOIN client_debts d ON d.id = o.debt_id JOIN leads l ON l.id = o.lead_id
      WHERE $1::text IS NULL OR o.status = $1 ORDER BY (o.status = 'proposed') DESC, o.expires_on NULLS LAST, o.created_at DESC LIMIT 500`, [status ?? null])).rows
    .map((r) => ({ ...r, client_no: clientNo(r.client_seq) }))));
}));

// ═════════ Consumer portal: the client's own program ═════════
async function myLead(db: Db, userId: string) {
  const pc = (await db.query(`SELECT lead_id FROM portal_customers WHERE user_id = $1`, [userId])).rows[0];
  if (!pc) throw new AppError(403, 'forbidden', 'No client record is linked to this account');
  return pc.lead_id as string;
}
clientFileRouter.get('/portal/customer/program', requireTenant, requirePerm('portal.customer'), ah(async (req, res) => {
  const p = P(req);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const leadId = await myLead(db, p.userId);
    const l = (await db.query(`SELECT client_seq FROM leads WHERE id = $1`, [leadId])).rows[0];
    // Customer-safe projection: no internal notes, no staff identities, no SSN.
    const debts = (await db.query(`SELECT id, kind, creditor_name, account_last4, current_balance_minor, enrolled_balance_minor, status, servicer, loan_program, loan_status FROM client_debts
      WHERE lead_id = $1 AND status <> 'withdrawn' ORDER BY created_at`, [leadId])).rows;
    const enrollment = (await db.query(`SELECT id, program, status, term_months, first_deposit_date, monthly_deposit_minor, fee_bp, enrolled_debt_minor FROM program_enrollments WHERE lead_id = $1 AND status <> 'cancelled' ORDER BY created_at DESC LIMIT 1`, [leadId])).rows[0] ?? null;
    const deposits = enrollment ? (await db.query(`SELECT seq, due_date, amount_minor, status FROM program_deposits WHERE enrollment_id = $1 ORDER BY seq`, [enrollment.id])).rows : [];
    const offers = (await db.query(`SELECT o.id, o.debt_id, d.creditor_name, d.current_balance_minor, o.amount_minor, o.installments, o.first_payment_date, o.expires_on, o.status, o.fee_minor, o.client_authorized_at
      FROM settlement_offers o JOIN client_debts d ON d.id = o.debt_id WHERE o.lead_id = $1 AND o.status IN ('proposed','accepted') ORDER BY o.created_at DESC`, [leadId])).rows;
    return { client_no: clientNo(l.client_seq), debts, enrollment, deposits, offers,
      saved_minor: deposits.filter((d) => d.status === 'cleared').reduce((s, d) => s + d.amount_minor, 0) };
  }));
}));
clientFileRouter.post('/portal/customer/offers/:offerId/approve', requireTenant, requirePerm('portal.customer'), ah(async (req, res) => {
  const p = P(req); const offerId = uuid.parse(req.params.offerId);
  z.object({ confirm: z.literal(true) }).strict().parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const leadId = await myLead(db, p.userId);
    const o = await acceptOffer(db, p, offerId, 'portal', `customer:${p.userId}`, leadId);
    return { id: o.id, status: o.status, fee_minor: o.fee_minor, client_authorized_at: o.client_authorized_at };
  }));
}));
