/** Loans tab (Forth-style "Retrieve Loans and Programs"): the aid file's full loan detail, editing and deleting loans, the
 *  year-by-year plan details, and the super admin's table customization. Real PostgreSQL, synthetic TEST data only. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import type pg from 'pg';
import { getCtx, makeUser, ownerClient, publishConfig } from './helpers.js';
import { parseNslds } from '../server/src/modules/finance/nslds.js';
import { planSchedule } from '../server/src/modules/finance/repayment.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let ctx: Awaited<ReturnType<typeof getCtx>>; let owner: Agent; let admin: Agent; let staff: Agent;

// Field names from the official "Download My Aid Data File Layout" (FSA, Oct. 2022). No real person.
const AID = [
  'Student First Name:TEST', 'Student Last Name:PERSON',
  'Loan Type Code:D2', 'Loan Type Description:DIRECT STAFFORD UNSUBSIDIZED', 'Loan Award ID:TESTLOANTAB0001', 'Loan Attending School Name:EXAMPLE COLLEGE',
  'Loan Date:08/18/2008', 'Loan Repayment Begin Date:11/17/2009', 'Loan Amount:$7,000', 'Loan Disbursed Amount:$7,000', 'Loan Canceled Amount:$0',
  'Loan Outstanding Principal Balance:$7,573', 'Loan Outstanding Interest Balance:$1,205', 'Loan Interest Rate Type Code:F', 'Loan Interest Rate Type Description:FIXED',
  'Loan Interest Rate:6.55%', 'Loan Repayment Plan Type Code Description:STANDARD', 'Loan Status:RP', 'Loan Status Description:IN REPAYMENT', 'Loan Contact Name:TEST SERVICER',
  'Loan Type Code:SF', 'Loan Type Description:FFEL STAFFORD SUBSIDIZED', 'Loan Award ID:TESTLOANTAB0002', 'Loan Attending School Name:EXAMPLE UNIVERSITY',
  'Loan Date:06/29/2001', 'Loan Repayment Begin Date:12/30/2001', 'Loan Amount:$1,773', 'Loan Disbursed Amount:$0', 'Loan Canceled Amount:$1,773',
  'Loan Outstanding Principal Balance:$0', 'Loan Outstanding Interest Balance:$0', 'Loan Interest Rate Type Description:VARIABLE', 'Loan Status:CA', 'Loan Status Description:CANCELLED',
].join('\n');

beforeAll(async () => {
  ctx = await getCtx();
  owner = (await makeUser(ctx.holdingsId, 'super_admin')).agent;
  admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  staff = (await makeUser(ctx.holdingsId, 'staff')).agent;
});
afterAll(async () => {
  const c: pg.Client = await ownerClient();
  try { await c.query(`UPDATE config_documents SET status = 'archived' WHERE ((kind IN ('grid','layout') AND key IN ('loans','debts')) OR (kind = 'plans' AND key = 'enrollment' AND document::text LIKE '%(TEST)%')) AND status = 'published' AND tenant_id = $1`, [ctx.holdingsId]); } finally { await c.end(); }
});
const newLead = async () => (await admin.post('/api/crm/leads').send({ first_name: 'Loans', last_name: `Tab ${crypto.randomUUID().slice(0, 6)} (TEST)` }).expect(201)).body.lead.id as string;

describe('Loans tab', () => {
  it('reads every column of the aid file and the consolidation type for the loan type', () => {
    const [a, b] = parseNslds(AID);
    expect(a.detail).toEqual({ type_code: 'D2', type: 'DIRECT STAFFORD UNSUBSIDIZED', school: 'EXAMPLE COLLEGE', loan_date: '2008-08-18', repayment_begin_date: '2009-11-17',
      amount_minor: 700_000, disbursed_minor: 700_000, canceled_minor: 0, principal_minor: 757_300, interest_minor: 120_500, rate_type: 'FIXED', interest_rate: '6.55%',
      status_code: 'RP', status: 'IN REPAYMENT', repayment_plan: 'STANDARD', consolidation_type: 'L-Direct Unsubsidized Loans' });
    expect(b.detail).toMatchObject({ type: 'FFEL STAFFORD SUBSIDIZED', canceled_minor: 177_300, rate_type: 'VARIABLE', status_code: 'CA', consolidation_type: 'A-Subsidized Federal Stafford Loans' });
    expect(b.open).toBe(false);
  });

  it('imports the detail, keeps a chosen consolidation type on re-import, edits and deletes loans', async () => {
    const lead = await newLead();
    expect((await admin.post(`/api/crm/clients/${lead}/nslds`).send({ text: AID }).expect(200)).body).toMatchObject({ added: 2, updated: 0 });
    let loans = (await admin.get(`/api/crm/clients/${lead}/file`).expect(200)).body.debts;
    const open = loans.find((d: any) => d.nslds_award_id === 'TESTLOANTAB0001'); const closed = loans.find((d: any) => d.nslds_award_id === 'TESTLOANTAB0002');
    expect(open).toMatchObject({ status: 'pending_review' });
    expect([Number(open.current_balance_minor), Number(open.original_balance_minor)]).toEqual([877_800, 700_000]);
    expect(open.nslds).toMatchObject({ school: 'EXAMPLE COLLEGE', repayment_begin_date: '2009-11-17', status_code: 'RP' });
    expect(closed).toMatchObject({ status: 'paid_off' });
    // staff choose another consolidation type: only that field changes
    const p = (await staff.patch(`/api/crm/debts/${open.id}`).send({ nslds: { consolidation_type: 'D-Direct Subsidized Loans' } }).expect(200)).body;
    expect(p.nslds).toMatchObject({ consolidation_type: 'D-Direct Subsidized Loans', school: 'EXAMPLE COLLEGE', principal_minor: 757_300 });
    await admin.post(`/api/crm/clients/${lead}/nslds`).send({ text: AID }).expect(200);
    loans = (await admin.get(`/api/crm/clients/${lead}/file`).expect(200)).body.debts;
    expect(loans.find((d: any) => d.id === open.id).nslds.consolidation_type).toBe('D-Direct Subsidized Loans');
    // add a loan by hand with the same detail, then delete it
    const manual = (await staff.post(`/api/crm/clients/${lead}/debts`).send({ kind: 'student_loan_federal', creditor_name: 'TEST HAND LOAN', current_balance_minor: 100_000, apr_bp: 500,
      nslds: { type: 'DIRECT PLUS GRADUATE', principal_minor: 90_000, interest_minor: 10_000, rate_type: 'FIXED', interest_rate: '5%' } }).expect(201)).body;
    expect(manual.nslds).toMatchObject({ type: 'DIRECT PLUS GRADUATE', principal_minor: 90_000 });
    await admin.patch(`/api/crm/debts/${manual.id}`).send({ nslds: { bogus: 1 } }).expect(400);
    await staff.delete(`/api/crm/debts/${manual.id}`).expect(200);
    await admin.delete(`/api/crm/debts/${manual.id}`).expect(404);
    const card = (await admin.post(`/api/crm/clients/${lead}/debts`).send({ kind: 'credit_card', creditor_name: 'TEST CARD', current_balance_minor: 50_000 }).expect(201)).body;
    expect((await admin.delete(`/api/crm/debts/${card.id}`).expect(409)).body.error.code).toBe('conflict');
  });

  it('details: the plan year by year with income and the poverty level growing each year', async () => {
    const loans = [{ balance_minor: 3_647_400, apr_bp: 644 }];
    const s = planSchedule(loans, { agi_minor: 2_500_000, family_size: 1, state: 'CA' }, 'paye', { agi_growth_pct: 5, poverty_growth_pct: 3.3 });
    expect(s.rows[0]).toMatchObject({ year: 1, agi_minor: 2_500_000, poverty_minor: 1_565_000, monthly_payment_minor: Math.round(((25_000 - 1.5 * 15_650) * 0.1 / 12) * 100) });
    expect(s.rows[1].agi_minor).toBe(2_625_000);
    expect(s.rows[1].poverty_minor).toBe(Math.round(15_650 * 1.033 * 100));
    expect(s.rows[1].monthly_payment_minor).toBe(Math.round(((26_250 - 1.5 * 15_650 * 1.033) * 0.1 / 12) * 100));
    expect(s.months).toBe(240); expect(s.rows).toHaveLength(20); expect(s.forgiven_minor).toBeGreaterThan(0);
    expect(s.rows[1].balance_minor).toBeGreaterThan(s.rows[0].balance_minor);          // payment below the interest: the balance grows
    const std = planSchedule(loans, { agi_minor: null, family_size: null, state: null }, 'standard', { agi_growth_pct: 5, poverty_growth_pct: 3.3 });
    expect(std).toMatchObject({ months: 240, forgiven_minor: 0, formula: null }); expect(std.rows[0].agi_minor).toBeNull();
    expect(std.rows[std.rows.length - 1].balance_minor).toBe(0);

    const lead = await newLead();
    await admin.post(`/api/crm/clients/${lead}/debts`).send({ kind: 'student_loan_federal', creditor_name: 'TEST SERVICER', current_balance_minor: 3_647_400, apr_bp: 644 }).expect(201);
    expect((await staff.get(`/api/crm/clients/${lead}/loan-programs/schedule?plan=paye`).expect(422)).body.error.code).toBe('income_missing');
    await admin.put(`/api/crm/clients/${lead}/service-info`).send({ annual_income_minor: 2_500_000, family_size: 1 }).expect(200);
    const api = (await staff.get(`/api/crm/clients/${lead}/loan-programs/schedule?plan=paye&agi_growth=0`).expect(200)).body;
    expect(api.rows[0].agi_minor).toBe(api.rows[5].agi_minor);                     // growth 0: income held flat
    expect(api).toMatchObject({ total_debt_minor: 3_647_400, weighted_rate_pct: 6.44, agi_growth_pct: 0 });
    await staff.get(`/api/crm/clients/${lead}/loan-programs/schedule?plan=nope`).expect(400);

    // fields created on the programs table: a value per program, kept when the programs are recalculated
    const progs = (await staff.post(`/api/crm/clients/${lead}/loan-programs/calculate`).send({}).expect(200)).body.programs;
    const paye = progs.find((x: any) => x.plan_key === 'paye');
    const r = (await staff.put(`/api/crm/loan-programs/${paye.id}/custom`).send({ x_qualifies: 'Yes (TEST)', x_notes: 'call back' }).expect(200)).body;
    expect(r).toMatchObject({ source: 'calculated', custom: { x_qualifies: 'Yes (TEST)', x_notes: 'call back' } });
    await staff.put(`/api/crm/loan-programs/${paye.id}/custom`).send({ x_notes: '' }).expect(200);                         // empty clears it
    await staff.put(`/api/crm/loan-programs/${paye.id}/custom`).send({ source: 'manual' }).expect(400);                    // only created fields
    const again = (await staff.post(`/api/crm/clients/${lead}/loan-programs/calculate`).send({}).expect(200)).body.programs;
    expect(again.find((x: any) => x.id === paye.id).custom).toEqual({ x_qualifies: 'Yes (TEST)' });
  });

  it('Enrollment: a student-loan service plan needs no debts or budget; each payment can have its own date and amount, charged to a card', async () => {
    const lead = await newLead();
    await admin.patch(`/api/crm/clients/${lead}/profile`).send({ file_type: 'student_loan' }).expect(200);
    const card = (await admin.post(`/api/crm/clients/${lead}/payment-cards`).send({ funding: 'credit', name_on_card: 'TEST PERSON', card_number: '4111111111111111', exp_month: 12, exp_year: 2030,
      billing_line1: '1 Test St', billing_city: 'San Diego', billing_state: 'CA', billing_postal_code: '92101' }).expect(201)).body;
    const today = new Date().toISOString().slice(0, 10);
    const plus = (n: number) => { const d = new Date(`${today}T12:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
    // debt settlement still needs debts
    expect((await admin.post(`/api/crm/clients/${lead}/enrollment`).send({ program: 'debt_settlement', term_months: 2, first_deposit_date: today, monthly_deposit_minor: 10_000, fee_bp: 2500 })).status).toBe(400);
    const e = (await admin.post(`/api/crm/clients/${lead}/enrollment`).send({ program: 'student_loan', term_months: 3, first_deposit_date: today, monthly_deposit_minor: 30_000, fee_bp: 0,
      custom_dates: [today, plus(20), plus(50)], custom_amounts: [30_000, 20_000, 19_900], payment_card_id: card.id }).expect(201)).body;
    expect(e).toMatchObject({ program: 'student_loan', term_months: 3 });
    const file = (await admin.get(`/api/crm/clients/${lead}/file`).expect(200)).body;
    expect(file.enrollment).toMatchObject({ payment_card_id: card.id });
    expect(file.deposits.map((d: any) => [String(d.due_date).slice(0, 10), Number(d.amount_minor)])).toEqual([[today, 30_000], [plus(20), 20_000], [plus(50), 19_900]]);
    // the agreement's draft schedule follows these payments
    const ag = (await admin.get(`/api/crm/clients/${lead}/agreement-data`).expect(200)).body;
    expect(ag.draft_schedule.map((r: any) => r.amount)).toEqual(['300.00', '200.00', '199.00']);
    expect((await admin.post(`/api/crm/clients/${lead}/enrollment`).send({ program: 'student_loan', term_months: 2, first_deposit_date: today, monthly_deposit_minor: 100, fee_bp: 0, custom_amounts: [1] })).status).toBe(400);
  });

  it('Enrolled accounts: an open enrollment adds and removes accounts; the enrolled total follows', async () => {
    const lead = await newLead();
    const a = (await admin.post(`/api/crm/clients/${lead}/debts`).send({ kind: 'credit_card', creditor_name: 'TEST BANK A', current_balance_minor: 100_000 }).expect(201)).body;
    const b2 = (await admin.post(`/api/crm/clients/${lead}/debts`).send({ kind: 'credit_card', creditor_name: 'TEST BANK B', current_balance_minor: 50_000 }).expect(201)).body;
    const today = new Date().toISOString().slice(0, 10);
    const e = (await admin.post(`/api/crm/clients/${lead}/enrollment`).send({ program: 'debt_settlement', term_months: 6, first_deposit_date: today, monthly_deposit_minor: 30_000, fee_bp: 2000,
      debt_ids: [a.id], affordability_override_reason: 'synthetic test enrollment' }).expect(201)).body;
    expect(Number(e.enrolled_debt_minor)).toBe(100_000);
    const r = (await staff.put(`/api/crm/enrollments/${e.id}/debts`).send({ debt_ids: [b2.id] }).expect(200)).body;
    expect(Number(r.enrolled_debt_minor)).toBe(50_000);
    const debts = (await admin.get(`/api/crm/clients/${lead}/file`).expect(200)).body.debts;
    expect(Object.fromEntries(debts.map((d: any) => [d.creditor_name, d.status]))).toEqual({ 'TEST BANK A': 'pending_review', 'TEST BANK B': 'enrolled' });
    await staff.put(`/api/crm/enrollments/${e.id}/debts`).send({ debt_ids: [crypto.randomUUID()] }).expect(400);
  });

  it('Base plans: only the super admin edits them (1 payment allowed); an enrollment can use a student-loan plan', async () => {
    const plans = { plans: [{ key: 'sl_paid_in_full_test', name: 'Student Loans — Paid in Full (TEST)', program: 'student_loan', term_months: 1, fee_pct: 0, active: true },
      { key: 'mca_6_months_test', name: 'MCA Debt Resolution — 6 Months (TEST)', program: 'mca_debt_resolution', term_months: 6, fee_pct: 20, active: true }], custodial_accounts: ['NMI (TEST)'] };
    expect((await admin.post('/api/designer/configs').send({ kind: 'plans', key: 'enrollment', scope_level: 'tenant', document: plans })).status).toBe(403);
    expect((await publishConfig(owner, 'plans', 'enrollment', plans, true)).publish.status).toBe(200);
    expect((await staff.get('/api/designer/effective/plans/enrollment').expect(200)).body.effective.plans.map((p: any) => p.key)).toEqual(['sl_paid_in_full_test', 'mca_6_months_test']);
    const lead = await newLead();
    const today = new Date().toISOString().slice(0, 10);
    const e = (await admin.post(`/api/crm/clients/${lead}/enrollment`).send({ program: 'student_loan', plan_key: 'sl_paid_in_full_test', term_months: 1, first_deposit_date: today, monthly_deposit_minor: 149_900, fee_bp: 0, custodial_account: 'NMI (TEST)' }).expect(201)).body;
    expect(e).toMatchObject({ plan_name: 'Student Loans — Paid in Full (TEST)', term_months: 1, custodial_account: 'NMI (TEST)' });
    // Edit plan on an open enrollment: switch the base plan (copies name, program, fee), then set fee, name, custodial by hand
    const sw = (await staff.patch(`/api/crm/enrollments/${e.id}`).send({ plan_key: 'mca_6_months_test' }).expect(200)).body;
    expect(sw).toMatchObject({ plan_key: 'mca_6_months_test', plan_name: 'MCA Debt Resolution — 6 Months (TEST)', program: 'mca_debt_resolution', fee_bp: 2000 });
    const hand = (await staff.patch(`/api/crm/enrollments/${e.id}`).send({ program: 'student_loan', fee_bp: 1250, plan_name: 'Custom plan (TEST)', custodial_account: null, include_in_budget: true }).expect(200)).body;
    expect(hand).toMatchObject({ program: 'student_loan', fee_bp: 1250, plan_name: 'Custom plan (TEST)', custodial_account: null, include_in_budget: true });
    await staff.patch(`/api/crm/enrollments/${e.id}`).send({ plan_key: 'no_such_plan' }).expect(400);
    await staff.patch(`/api/crm/enrollments/${e.id}`).send({ fee_bp: 9000 }).expect(400);
    await staff.post(`/api/crm/enrollments/${e.id}/cancel`).send({ reason: 'test (TEST)' }).expect(200);
    await staff.patch(`/api/crm/enrollments/${e.id}`).send({ fee_bp: 100 }).expect(409);
    // fields created on the Enrollment tab: values given at creation, changed later, cleared when empty
    const lead2 = await newLead();
    const e2 = (await admin.post(`/api/crm/clients/${lead2}/enrollment`).send({ program: 'student_loan', term_months: 1, first_deposit_date: today, monthly_deposit_minor: 50_000, fee_bp: 0,
      custom: { x_sales_rep: 'Ana (TEST)', x_source: '' } }).expect(201)).body;
    expect((await admin.get(`/api/crm/clients/${lead2}/file`).expect(200)).body.enrollment.custom).toEqual({ x_sales_rep: 'Ana (TEST)' });
    expect((await staff.put(`/api/crm/enrollments/${e2.id}/custom`).send({ x_sales_rep: '', x_source: 'Referral' }).expect(200)).body.custom).toEqual({ x_source: 'Referral' });
    await staff.put(`/api/crm/enrollments/${e2.id}/custom`).send({ status: 'active' }).expect(400);
  });

  it('only the super admin customizes the tables and the loan fields, for everyone', async () => {
    const doc = { columns: [{ key: 'school', label: 'School', order: 0 }, { key: 'canceled', hidden: true, order: 10 }], titles: { heading: 'Federal Loans' }, options: { consolidation_type: ['L-Direct Unsubsidized Loans', 'Other'] } };
    expect((await admin.post('/api/designer/configs').send({ kind: 'grid', key: 'loans', scope_level: 'tenant', document: doc })).status).toBe(403);
    const { publish } = await publishConfig(owner, 'grid', 'loans', doc, true);
    expect(publish.status).toBe(200);
    const eff = (await staff.get('/api/designer/effective/grid/loans').expect(200)).body.effective;      // every user sees it
    expect(eff).toMatchObject({ titles: { heading: 'Federal Loans' }, options: { consolidation_type: ['L-Direct Unsubsidized Loans', 'Other'] } });
    expect((await owner.post('/api/designer/configs').send({ kind: 'grid', key: 'loans', scope_level: 'tenant', document: { columns: [{ key: 'x', order: 1 }, { key: 'x', order: 2 }] } })).status).toBe(400);
    // a loan field: add, rename, delete (owner only)
    expect((await admin.post('/api/agreements/field-catalog/custom').send({ module: 'debts', label: 'PSLF Employer (TEST)' })).status).toBe(403);
    const f = (await owner.post('/api/agreements/field-catalog/custom').send({ module: 'debts', section: 'Loan fields', label: 'PSLF Employer (TEST)' }).expect(201)).body;
    expect(f.key).toBe('cf_debts_pslf_employer_test');
    await owner.patch(`/api/agreements/field-catalog/custom/${f.key}`).send({ label: 'PSLF Employer Name (TEST)' }).expect(200);
    const layout = (await staff.get('/api/designer/effective/layout/debts').expect(200)).body.effective;
    expect(layout.sections.flatMap((s: any) => s.fields).find((x: any) => x.key === 'pslf_employer_test').label).toBe('PSLF Employer Name (TEST)');
    await owner.delete(`/api/agreements/field-catalog/custom/${f.key}`).expect(200);
  });
});
