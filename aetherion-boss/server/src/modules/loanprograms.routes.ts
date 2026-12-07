/**
 * Student Loan Programs (client file): repayment-plan comparisons for the client's federal loans, either calculated as
 * estimates from the loans on file (finance/repayment.ts) or entered by hand from the official Loan Simulator.
 * Marking a program active fills the service agreement's Section 2 (new program, estimated term, estimated payment).
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { ah, AppError, badRequest, notFound } from '../lib/errors.js';
import { requirePerm, requireTenant } from '../auth/service.js';
import { withTenant, type Db } from '../db/pool.js';
import { audit } from '../sentinel/audit.js';
import { estimatePlans, planSchedule, SCHEDULE_PLANS, type Household } from './finance/repayment.js';
import { parseNslds } from './finance/nslds.js';

export const loanProgramsRouter = Router();
loanProgramsRouter.use('/crm', requireTenant);
const P = (req: Request) => req.principal!;
const uuid = z.string().uuid();
const money = z.number().int().min(0).max(1e12);
const fmt = (m: number) => `$${(m / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
/** The order of the plans in the Student Loan Programs table (calculated plans first, then manual ones by creation). */
const PLAN_ORDER = `coalesce(array_position(ARRAY['standard','graduated','extended_fixed','extended_graduated','paye','ibr','ibr_new','icr']::text[], plan_key), 99)`;
const COLS = 'id, plan_key, name, source, months, initial_payment_minor, final_payment_minor, total_paid_minor, interest_minor, forgiven_minor, assumptions, notes, is_active, updated_at, custom';

async function activity(db: Db, p: { tenantId: string | null; userId: string }, leadId: string, body: string) {
  await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_type, actor_id) VALUES ($1,'lead',$2,'profile',$3,'user',$4)`, [p.tenantId, leadId, body.slice(0, 2000), p.userId]);
}
async function leadOr404(db: Db, id: string) {
  const l = (await db.query(`SELECT * FROM leads WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!l) throw notFound('Client not found');
  return l;
}
const federalLoans = (db: Db, leadId: string) => db.query(`SELECT id, creditor_name, current_balance_minor, apr_bp FROM client_debts
  WHERE lead_id = $1 AND kind = 'student_loan_federal' AND status NOT IN ('excluded','withdrawn','paid_off','settled') AND current_balance_minor > 0`, [leadId]).then((r) => r.rows);

async function snapshot(db: Db, leadId: string) {
  const loans = await federalLoans(db, leadId);
  const active = (await db.query(`SELECT name, months, initial_payment_minor FROM client_loan_programs WHERE lead_id = $1 AND is_active`, [leadId])).rows[0] ?? null;
  const e = (await db.query(`SELECT plan_name, program, term_months, status FROM program_enrollments WHERE lead_id = $1 ORDER BY created_at DESC LIMIT 1`, [leadId])).rows[0] ?? null;
  return { repayment_plan: active?.name ?? null, monthly_payment_minor: active ? Number(active.initial_payment_minor) : null, months: active?.months ?? null,
    federal_debt_minor: loans.reduce((s, l) => s + Number(l.current_balance_minor), 0), federal_loans: loans.length,
    plan_name: e?.plan_name ?? null, plan_length_months: e && ['draft', 'active', 'paused'].includes(e.status) ? e.term_months : null };
}

loanProgramsRouter.get('/crm/clients/:id/loan-programs', requirePerm('crm.read'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id);
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    if (!(await db.query(`SELECT 1 FROM leads WHERE id = $1`, [id])).rowCount) throw notFound('Client not found');
    const programs = (await db.query(`SELECT ${COLS} FROM client_loan_programs WHERE lead_id = $1 ORDER BY source, ${PLAN_ORDER}, created_at`, [id])).rows;
    return { programs, snapshot: await snapshot(db, id) };
  }));
}));

/** The household facts the estimates use (Agreement Info / Student Loan Calculator). */
async function household(db: Db, leadId: string, lead: any): Promise<Household> {
  const si = (await db.query(`SELECT annual_income_minor, family_size, tax_filing_status, spouse_agi_minor, spouse_federal_debt_minor, residence_state FROM client_service_info WHERE lead_id = $1`, [leadId])).rows[0];
  const n = (v: unknown) => (v == null ? null : Number(v));
  return { agi_minor: n(si?.annual_income_minor), family_size: si?.family_size ?? null, state: si?.residence_state ?? lead.state ?? null,
    filing: si?.tax_filing_status ?? null, spouse_agi_minor: n(si?.spouse_agi_minor), spouse_debt_minor: n(si?.spouse_federal_debt_minor) };
}

/** "details »" on the Loans tab: one plan year by year (income and poverty guideline growing each year), like the PAYE
 *  worksheet — total debt, weighted rate, poverty level, AGI growth (editable, then Recalculate), payments, balance,
 *  forgiveness. Read-only; nothing is saved. */
loanProgramsRouter.get('/crm/clients/:id/loan-programs/schedule', requirePerm('crm.read'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id);
  const q = z.object({ plan: z.enum(Object.keys(SCHEDULE_PLANS) as [string, ...string[]]),
    agi_growth: z.coerce.number().min(-20).max(50).default(5), poverty_growth: z.coerce.number().min(-20).max(50).default(3.3) }).parse(req.query);
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const l = (await db.query(`SELECT * FROM leads WHERE id = $1`, [id])).rows[0];
    if (!l) throw notFound('Client not found');
    const loans = await federalLoans(db, id);
    if (!loans.length) throw new AppError(422, 'no_federal_loans', 'Add the client\'s federal student loans (Loans tab) with their balances first');
    if (loans.some((x) => x.apr_bp == null)) throw new AppError(422, 'missing_interest_rate', 'Add the interest rate of every federal loan first');
    try {
      return planSchedule(loans.map((x) => ({ balance_minor: Number(x.current_balance_minor), apr_bp: x.apr_bp })), await household(db, id, l), q.plan,
        { agi_growth_pct: q.agi_growth, poverty_growth_pct: q.poverty_growth });
    } catch (e) {
      if ((e as Error).message === 'income_missing') throw new AppError(422, 'income_missing', 'Add the client\'s annual income (Student Loan Calculator or Agreement Info) for income-driven plans');
      throw e;
    }
  }));
}));

/** Retrieve Loans and Programs: estimate every plan from the federal loans on file and the household on the client record. */
loanProgramsRouter.post('/crm/clients/:id/loan-programs/calculate', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const l = await leadOr404(db, id);
    const loans = await federalLoans(db, id);
    if (!loans.length) throw new AppError(422, 'no_federal_loans', 'Add the client\'s federal student loans (Loans tab) with their balances first');
    const noRate = loans.filter((x) => x.apr_bp == null);
    if (noRate.length) throw new AppError(422, 'missing_interest_rate', 'Add the interest rate of every federal loan first', { loans: noRate.map((x) => x.creditor_name) });
    const est = estimatePlans(loans.map((x) => ({ balance_minor: Number(x.current_balance_minor), apr_bp: x.apr_bp })), await household(db, id, l));
    const keys = est.plans.map((x) => x.plan_key);
    // Calculated plans that no longer apply are removed (unless the client's active plan); manual programs are untouched.
    await db.query(`DELETE FROM client_loan_programs WHERE lead_id = $1 AND source = 'calculated' AND NOT is_active AND NOT (plan_key = ANY($2::text[]))`, [id, keys]);
    for (const x of est.plans) {
      await db.query(`INSERT INTO client_loan_programs (tenant_id, lead_id, plan_key, name, source, months, initial_payment_minor, final_payment_minor, total_paid_minor, interest_minor, forgiven_minor, assumptions, created_by)
        VALUES ($1,$2,$3,$4,'calculated',$5,$6,$7,$8,$9,$10,$11,$12)
        ON CONFLICT (lead_id, plan_key) DO UPDATE SET name = EXCLUDED.name, months = EXCLUDED.months, initial_payment_minor = EXCLUDED.initial_payment_minor,
          final_payment_minor = EXCLUDED.final_payment_minor, total_paid_minor = EXCLUDED.total_paid_minor, interest_minor = EXCLUDED.interest_minor, forgiven_minor = EXCLUDED.forgiven_minor,
          assumptions = EXCLUDED.assumptions, updated_at = now()
        WHERE client_loan_programs.source = 'calculated'`,
        [p.tenantId, id, x.plan_key, x.name, x.months, x.initial_payment_minor, x.final_payment_minor, x.total_paid_minor, x.interest_minor, x.forgiven_minor, JSON.stringify(est.assumptions), p.userId]);
    }
    const act = (await db.query(`SELECT * FROM client_loan_programs WHERE lead_id = $1 AND is_active AND source = 'calculated'`, [id])).rows[0];
    if (act) await applyToAgreement(db, p, id, act);   // keep the agreement in step with the recalculated active plan
    await activity(db, p, id, `Loan programs calculated: ${est.plans.length} plan(s) for ${fmt(Number(est.assumptions.balance_minor))} in federal loans`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.loan_programs.calculated', targetType: 'lead', targetId: id, detail: { plans: keys } });
    const programs = (await db.query(`SELECT ${COLS} FROM client_loan_programs WHERE lead_id = $1 ORDER BY source, ${PLAN_ORDER}, created_at`, [id])).rows;
    return { programs, skipped: est.skipped, assumptions: est.assumptions, snapshot: await snapshot(db, id) };
  }));
}));

/** Upload NSLDS Loan File: read the StudentAid.gov aid file and add (or refresh) the client's federal loans on the Loans tab.
 *  `dry_run` returns what was found so staff choose the loans to add; the file is never stored. */
loanProgramsRouter.post('/crm/clients/:id/nslds', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id);
  const b = z.object({ text: z.string().min(20).max(3_000_000), dry_run: z.boolean().default(false), refs: z.array(z.string().max(80)).max(200).optional() }).strict().parse(req.body);
  const loans = parseNslds(b.text);
  if (!loans.length) throw new AppError(422, 'not_nslds', 'No loans were found. Upload the text file from StudentAid.gov → "Download My Aid Data".');
  res.json(await withTenant(p.tenantId!, async (db) => {
    await leadOr404(db, id);
    const existing = new Map((await db.query(`SELECT id, nslds_award_id, nslds, status FROM client_debts WHERE lead_id = $1 AND nslds_award_id IS NOT NULL`, [id])).rows.map((r) => [r.nslds_award_id, r]));
    const found = loans.map((l) => ({ ...l, on_file: existing.has(l.ref) }));
    if (b.dry_run) return { loans: found, added: 0, updated: 0 };
    // Every loan in the file by default — closed ones (paid in full, cancelled, consolidated) too, as history on the Loans tab;
    // they are marked paid off, so they never count in balances, estimates or enrollments.
    const pick = new Set(b.refs ?? loans.map((l) => l.ref));
    let added = 0; let updated = 0;
    for (const l of loans.filter((x) => pick.has(x.ref))) {
      const creditor = (l.servicer ?? l.type).slice(0, 120).padEnd(2, '.');
      const notes = [l.type, l.school, l.loan_date && `disbursed ${l.loan_date}`, l.status && `NSLDS status: ${l.status}`, l.repayment_plan && `plan: ${l.repayment_plan}`].filter(Boolean).join(' · ').slice(0, 2000);
      const prev = existing.get(l.ref);
      // a Consolidation Type staff already chose is kept when the file is read again
      const detail = { ...l.detail, ...(prev?.nslds?.consolidation_type ? { consolidation_type: prev.nslds.consolidation_type } : {}) };
      if (prev) {
        await db.query(`UPDATE client_debts SET current_balance_minor = $2, interest_balance_minor = $3, apr_bp = coalesce($4, apr_bp), loan_status = coalesce($5, loan_status), servicer = coalesce($6, servicer), notes = $7, nslds = $8,
            status = CASE WHEN NOT $9 AND status IN ('pending_review','excluded') THEN 'paid_off' ELSE status END, updated_at = now() WHERE id = $1`,
          [prev.id, l.balance_minor, l.interest_minor, l.apr_bp, l.loan_status, l.servicer?.slice(0, 120) ?? null, notes, JSON.stringify(detail), l.open]);
        updated++;
      } else {
        await db.query(`INSERT INTO client_debts (tenant_id, lead_id, kind, creditor_name, original_balance_minor, current_balance_minor, interest_balance_minor, apr_bp, servicer, loan_program, loan_status, notes, nslds_award_id, created_by, nslds, status)
          VALUES ($1,$2,'student_loan_federal',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,
          [p.tenantId, id, creditor, l.detail.amount_minor || null, l.balance_minor, l.interest_minor, l.apr_bp, l.servicer?.slice(0, 120) ?? null, l.loan_program, l.loan_status, notes, l.ref, p.userId,
            JSON.stringify(detail), l.open ? 'pending_review' : 'paid_off']);
        added++;
      }
    }
    await activity(db, p, id, `NSLDS loan file read: ${loans.length} loan(s) found, ${added} added, ${updated} refreshed`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.nslds.imported', targetType: 'lead', targetId: id, detail: { found: loans.length, added, updated } });
    return { loans: found, added, updated };
  }));
}));

const programIn = z.object({
  name: z.string().trim().min(2).max(120), months: z.number().int().min(1).max(600),
  initial_payment_minor: money, final_payment_minor: money, total_paid_minor: money, interest_minor: money, forgiven_minor: money.default(0),
  notes: z.string().trim().max(500).nullable().optional(),
}).strict();

/** Manually Add Program (e.g. figures from the official Loan Simulator, or a plan the estimator does not model). */
loanProgramsRouter.post('/crm/clients/:id/loan-programs', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id); const b = programIn.parse(req.body);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    await leadOr404(db, id);
    const base = b.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 40) || 'program';
    let key = `m_${base}`; let n = 2;
    while ((await db.query(`SELECT 1 FROM client_loan_programs WHERE lead_id = $1 AND plan_key = $2`, [id, key])).rowCount) key = `m_${base}_${n++}`;
    const r = (await db.query(`INSERT INTO client_loan_programs (tenant_id, lead_id, plan_key, name, source, months, initial_payment_minor, final_payment_minor, total_paid_minor, interest_minor, forgiven_minor, notes, created_by)
      VALUES ($1,$2,$3,$4,'manual',$5,$6,$7,$8,$9,$10,$11,$12) RETURNING ${COLS}`,
      [p.tenantId, id, key, b.name, b.months, b.initial_payment_minor, b.final_payment_minor, b.total_paid_minor, b.interest_minor, b.forgiven_minor, b.notes ?? null, p.userId])).rows[0];
    await activity(db, p, id, `Loan program added manually: ${b.name}, ${b.months} months, ${fmt(b.initial_payment_minor)}/mo`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.loan_program.added', targetType: 'client_loan_program', targetId: r.id });
    return r;
  }));
}));

/** Edit a program's figures. Editing a calculated estimate turns it into a manual program (it is no longer recalculated). */
loanProgramsRouter.patch('/crm/loan-programs/:pid', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const pid = uuid.parse(req.params.pid); const b = programIn.partial().parse(req.body);
  const sets = Object.entries(b).filter(([, v]) => v !== undefined);
  if (!sets.length) throw badRequest('Nothing to update');
  res.json(await withTenant(p.tenantId!, async (db) => {
    const prev = (await db.query(`SELECT * FROM client_loan_programs WHERE id = $1 FOR UPDATE`, [pid])).rows[0];
    if (!prev) throw notFound('Program not found');
    const r = (await db.query(`UPDATE client_loan_programs SET ${sets.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, source = 'manual', updated_at = now() WHERE id = $1 RETURNING ${COLS}`, [pid, ...sets.map(([, v]) => v)])).rows[0];
    if (r.is_active) await applyToAgreement(db, p, prev.lead_id, r);
    await activity(db, p, prev.lead_id, `Loan program edited: ${r.name} (${sets.map(([k]) => k.replace(/_minor$/, '').replace(/_/g, ' ')).join(', ')})`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.loan_program.edited', targetType: 'client_loan_program', targetId: pid, detail: { fields: sets.map(([k]) => k) } });
    return r;
  }));
}));

/** Values of the fields the super admin created on the programs table (⚙ Customize → + New field). Saving them does not
 *  turn a calculated program into a manual one, and recalculating keeps them. An empty value clears the field. */
loanProgramsRouter.put('/crm/loan-programs/:pid/custom', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const pid = uuid.parse(req.params.pid);
  const b = z.record(z.string().regex(/^x_[a-z0-9_]{1,60}$/), z.string().max(500)).refine((v) => Object.keys(v).length > 0 && Object.keys(v).length <= 50, 'Nothing to save').parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const prev = (await db.query(`SELECT id, lead_id, name, custom FROM client_loan_programs WHERE id = $1 FOR UPDATE`, [pid])).rows[0];
    if (!prev) throw notFound('Program not found');
    const next: Record<string, string> = { ...(prev.custom ?? {}) };
    for (const [k, v] of Object.entries(b)) { if (v.trim()) next[k] = v.trim(); else delete next[k]; }
    const r = (await db.query(`UPDATE client_loan_programs SET custom = $2, updated_at = now() WHERE id = $1 RETURNING ${COLS}`, [pid, JSON.stringify(next)])).rows[0];
    await activity(db, p, prev.lead_id, `Loan program ${prev.name}: ${Object.keys(b).map((k) => k.slice(2).replace(/_/g, ' ')).join(', ')} updated`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.loan_program.custom_updated', targetType: 'client_loan_program', targetId: pid, detail: { fields: Object.keys(b) } });
    return r;
  }));
}));

loanProgramsRouter.delete('/crm/loan-programs/:pid', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const pid = uuid.parse(req.params.pid);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const prev = (await db.query(`SELECT * FROM client_loan_programs WHERE id = $1 FOR UPDATE`, [pid])).rows[0];
    if (!prev) throw notFound('Program not found');
    if (prev.is_active) throw new AppError(409, 'program_active', 'Choose another active program before removing this one');
    await db.query(`DELETE FROM client_loan_programs WHERE id = $1`, [pid]);
    await activity(db, p, prev.lead_id, `Loan program removed: ${prev.name}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.loan_program.removed', targetType: 'client_loan_program', targetId: pid });
    return { ok: true };
  }));
}));

/** The active program fills the service agreement's Section 2. */
async function applyToAgreement(db: Db, p: { tenantId: string | null; userId: string }, leadId: string, prog: any) {
  const loans = await federalLoans(db, leadId);
  await db.query(`INSERT INTO client_service_info (lead_id, tenant_id, updated_by) VALUES ($1,$2,$3) ON CONFLICT (lead_id) DO NOTHING`, [leadId, p.tenantId, p.userId]);
  await db.query(`UPDATE client_service_info SET new_program = $2, estimated_term = $3, estimated_new_payment_minor = $4,
      estimated_total_balance_minor = coalesce($5, estimated_total_balance_minor), number_of_loans = coalesce($6, number_of_loans), updated_by = $7, updated_at = now() WHERE lead_id = $1`,
    [leadId, prog.name.slice(0, 120), `${prog.months} months`, Number(prog.initial_payment_minor),
      loans.length ? loans.reduce((s, l) => s + Number(l.current_balance_minor), 0) : null, loans.length || null, p.userId]);
}
loanProgramsRouter.post('/crm/loan-programs/:pid/activate', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const pid = uuid.parse(req.params.pid);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const prog = (await db.query(`SELECT * FROM client_loan_programs WHERE id = $1`, [pid])).rows[0];
    if (!prog) throw notFound('Program not found');
    await leadOr404(db, prog.lead_id);
    await db.query(`UPDATE client_loan_programs SET is_active = false, updated_at = now() WHERE lead_id = $1 AND is_active AND id <> $2`, [prog.lead_id, pid]);
    const r = (await db.query(`UPDATE client_loan_programs SET is_active = true, updated_at = now() WHERE id = $1 RETURNING ${COLS}`, [pid])).rows[0];
    await applyToAgreement(db, p, prog.lead_id, r);
    await activity(db, p, prog.lead_id, `Active repayment program: ${r.name} — ${r.months} months at ${fmt(Number(r.initial_payment_minor))}/mo (service agreement Section 2 updated)`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.loan_program.activated', targetType: 'client_loan_program', targetId: pid });
    return { program: r, snapshot: await snapshot(db, prog.lead_id) };
  }));
}));
