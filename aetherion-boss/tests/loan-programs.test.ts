/** Student Loan Programs: repayment-plan estimator (pure) and the client-file API (real PostgreSQL, no mocks).
 *  Synthetic TEST data only. */
import { describe, it, expect, beforeAll } from 'vitest';
import crypto from 'node:crypto';
import { getCtx, makeUser } from './helpers.js';
import { estimatePlans, consolidationTermMonths, povertyGuideline } from '../server/src/modules/finance/repayment.js';

const amort = (B: number, apr: number, n: number) => { const r = apr / 100 / 12; return (B * r) / (1 - Math.pow(1 + r, -n)); };

describe('Repayment estimator', () => {
  it('uses the consolidation term tiers and the weighted rate rounded up to 1/8 %', () => {
    expect([5_000, 8_000, 15_000, 36_474, 50_000, 90_000].map(consolidationTermMonths)).toEqual([120, 144, 180, 240, 300, 360]);
    const e = estimatePlans([{ balance_minor: 2_000_000, apr_bp: 653 }, { balance_minor: 1_647_400, apr_bp: 705 }], { agi_minor: null, family_size: null, state: 'CA' });
    // weighted = (20000×6.53 + 16474×7.05) / 36474 = 6.765 % → 6.875 %
    expect(e.assumptions).toMatchObject({ consolidation_rate_pct: 6.875, standard_term_months: 240, balance_minor: 3_647_400 });
    const std = e.plans.find((p) => p.plan_key === 'standard')!;
    expect(std.months).toBe(240);
    expect(Math.abs(std.initial_payment_minor - Math.round(amort(36_474, 6.875, 240) * 100))).toBeLessThanOrEqual(1);
    expect(std.forgiven_minor).toBe(0);
    expect(Math.abs(std.total_paid_minor - std.interest_minor - 3_647_400)).toBeLessThanOrEqual(2);   // principal fully repaid
    const grad = e.plans.find((p) => p.plan_key === 'graduated')!;
    expect(grad.initial_payment_minor).toBeLessThan(std.initial_payment_minor);
    expect(grad.forgiven_minor).toBe(0);
    expect(grad.months).toBe(240);                                      // finishes at the end of the term, not early
    expect(grad.initial_payment_minor).toBeGreaterThanOrEqual(Math.floor(36_474 * 0.06875 / 12 * 100));   // never below the interest
    expect(grad.final_payment_minor).toBeGreaterThan(grad.initial_payment_minor);
    expect(e.plans.find((p) => p.plan_key === 'extended_graduated')!.months).toBe(300);
    expect(grad.final_payment_minor).toBeLessThanOrEqual(grad.initial_payment_minor * 3 + 2);
    expect(e.plans.map((p) => p.plan_key)).toEqual(['standard', 'graduated', 'extended_fixed', 'extended_graduated']);
    expect(e.skipped).toEqual([{ plan: 'Income-driven plans', reason: 'add the current annual income in Agreement Info' }]);
  });

  it('computes income-driven payments from income above the poverty guideline, with forgiveness at the end of the term', () => {
    expect(povertyGuideline(1, 'CA')).toBe(15_650); expect(povertyGuideline(3, 'TX')).toBe(26_650); expect(povertyGuideline(2, 'AK')).toBe(26_430);
    const e = estimatePlans([{ balance_minor: 6_000_000, apr_bp: 600 }], { agi_minor: 3_000_000, family_size: 1, state: 'CA' });
    const paye = e.plans.find((p) => p.plan_key === 'paye')!;
    expect(paye.initial_payment_minor).toBe(Math.round(((30_000 - 1.5 * 15_650) * 0.10 / 12) * 100));   // $54.38
    expect(paye.months).toBe(240);
    expect(paye.forgiven_minor).toBeGreaterThan(6_000_000);          // payment below the interest: balance plus unpaid interest is forgiven
    const ibr = e.plans.find((p) => p.plan_key === 'ibr')!;
    expect(ibr.initial_payment_minor).toBe(Math.round(((30_000 - 1.5 * 15_650) * 0.15 / 12) * 100));
    expect(ibr.months).toBe(300);
    const icr = e.plans.find((p) => p.plan_key === 'icr')!;
    expect(icr.initial_payment_minor).toBe(Math.round(((30_000 - 15_650) * 0.20 / 12) * 100));
    // a high income pays off within the term: payment capped at the 10-year standard amount, nothing forgiven
    const rich = estimatePlans([{ balance_minor: 2_000_000, apr_bp: 500 }], { agi_minor: 30_000_000, family_size: 1, state: 'CA' }).plans.find((p) => p.plan_key === 'paye')!;
    expect(Math.abs(rich.initial_payment_minor - Math.round(amort(20_000, 5, 120) * 100))).toBeLessThanOrEqual(1);
    expect(rich.months).toBe(120); expect(rich.forgiven_minor).toBe(0);
  });
});

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let admin: Agent; let leadId: string;
beforeAll(async () => {
  const ctx = await getCtx();
  admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  leadId = (await admin.post('/api/crm/leads').send({ first_name: 'Loan', last_name: `Programs ${crypto.randomUUID().slice(0, 6)} (TEST)` }).expect(201)).body.lead.id;
});

describe('Student Loan Programs on the client file', () => {
  it('calculates programs from the loans on file, the active program fills the agreement, manual programs survive recalculation', async () => {
    expect((await admin.post(`/api/crm/clients/${leadId}/loan-programs/calculate`).send({}).expect(422)).body.error.code).toBe('no_federal_loans');
    const noRate = (await admin.post(`/api/crm/clients/${leadId}/debts`).send({ kind: 'student_loan_federal', creditor_name: 'Servicer A (TEST)', current_balance_minor: 2_000_000 }).expect(201)).body;
    expect((await admin.post(`/api/crm/clients/${leadId}/loan-programs/calculate`).send({}).expect(422)).body.error.code).toBe('missing_interest_rate');
    await admin.patch(`/api/crm/debts/${noRate.id}`).send({ apr_bp: 653 }).expect(200);
    await admin.post(`/api/crm/clients/${leadId}/debts`).send({ kind: 'student_loan_federal', creditor_name: 'Servicer B (TEST)', current_balance_minor: 1_647_400, apr_bp: 705 }).expect(201);
    await admin.put(`/api/crm/clients/${leadId}/service-info`).send({ annual_income_minor: 4_500_000, family_size: 2 }).expect(200);
    const c = (await admin.post(`/api/crm/clients/${leadId}/loan-programs/calculate`).send({}).expect(200)).body;
    expect(c.programs.map((p: any) => p.name)).toEqual(['Standard', 'Graduated', 'Extended Fixed', 'Extended Graduated', 'Pay As You Earn (PAYE)', 'Income-Based Repayment (IBR)', 'IBR For New Borrowers', 'Income-Contingent Repayment (ICR)']);
    expect(c.snapshot).toMatchObject({ federal_debt_minor: 3_647_400, federal_loans: 2, repayment_plan: null });
    const paye = c.programs.find((p: any) => p.plan_key === 'paye');
    const act = (await admin.post(`/api/crm/loan-programs/${paye.id}/activate`).send({}).expect(200)).body;
    expect(act.snapshot.repayment_plan).toBe('Pay As You Earn (PAYE)');
    const si = (await admin.get(`/api/crm/clients/${leadId}/service-info`).expect(200)).body;
    expect(si).toMatchObject({ new_program: 'Pay As You Earn (PAYE)', estimated_term: `${paye.months} months`, estimated_new_payment_minor: Number(paye.initial_payment_minor), number_of_loans: 2, estimated_total_balance_minor: 3_647_400 });
    const ag = (await admin.get(`/api/crm/clients/${leadId}/agreement-data`).expect(200)).body;
    expect(ag.fields.find((f: any) => f.key === 'new_program').value).toBe('Pay As You Earn (PAYE)');
    // manual program (e.g. official Loan Simulator figures)
    const manual = (await admin.post(`/api/crm/clients/${leadId}/loan-programs`).send({ name: 'Repayment Assistance Plan (RAP)', months: 360, initial_payment_minor: 25_000, final_payment_minor: 25_000,
      total_paid_minor: 9_000_000, interest_minor: 5_352_600, forgiven_minor: 0, notes: 'Loan Simulator (TEST)' }).expect(201)).body;
    expect(manual).toMatchObject({ source: 'manual', plan_key: 'm_repayment_assistance_plan_rap' });
    // editing an estimate makes it manual; the active program cannot be removed
    const grad = c.programs.find((p: any) => p.plan_key === 'graduated');
    expect((await admin.patch(`/api/crm/loan-programs/${grad.id}`).send({ initial_payment_minor: 19_562 }).expect(200)).body).toMatchObject({ source: 'manual', initial_payment_minor: 19562 });
    expect((await admin.delete(`/api/crm/loan-programs/${paye.id}`).expect(409)).body.error.code).toBe('program_active');
    const again = (await admin.post(`/api/crm/clients/${leadId}/loan-programs/calculate`).send({}).expect(200)).body;
    expect(again.programs.find((p: any) => p.id === manual.id)).toBeTruthy();
    expect(again.programs.find((p: any) => p.id === grad.id).initial_payment_minor).toBe(19562);     // manual edit kept
    expect(again.programs.find((p: any) => p.plan_key === 'paye').is_active).toBe(true);
    await admin.delete(`/api/crm/loan-programs/${manual.id}`).expect(200);
  });
});
