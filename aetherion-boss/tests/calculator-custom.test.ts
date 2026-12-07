/** Student Loan Calculator facts (tax filing, spouse income and debt, state), NSLDS loan-file import, and custom fields on
 *  more client-file tabs (Agreement Info, Debts, Budget lines). Real PostgreSQL; synthetic TEST data only. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import pg from 'pg';
import { getCtx, makeUser, publishConfig, ownerClient, OWNER } from './helpers.js';
import { estimatePlans } from '../server/src/modules/finance/repayment.js';
import { parseNslds } from '../server/src/modules/finance/nslds.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let ctx: Awaited<ReturnType<typeof getCtx>>; let admin: Agent;
const newLead = async () => (await admin.post('/api/crm/leads').send({ first_name: 'Calc', last_name: `Custom ${crypto.randomUUID().slice(0, 6)} (TEST)` }).expect(201)).body.lead.id as string;

// A synthetic aid file in the StudentAid.gov "My Aid Data" text format (no real person).
const NSLDS = [
  'File Request Date:12/01/2026', 'Student First Name:TEST', 'Student Last Name:PERSON', 'Student Street Address 1:1 TEST ST',
  'Grant Type Code:P', 'Grant Type Description:FEDERAL PELL GRANT', 'Grant Amount:$5,000',
  'Loan Type Code:D1', 'Loan Type Description:DIRECT STAFFORD SUBSIDIZED', 'Loan Award ID:TESTAWARD0001', 'Loan Attending School Name:TEST UNIVERSITY', 'Loan Date:08/15/2018',
  'Loan Amount:$3,500', 'Loan Outstanding Principal Balance:$3,100', 'Loan Outstanding Interest Balance:$45', 'Loan Interest Rate:4.45%',
  'Loan Repayment Plan Description:STANDARD', 'Loan Status:RP', 'Loan Status Description:IN REPAYMENT', 'Loan Status:IG', 'Loan Status Description:IN GRACE PERIOD',
  'Loan Contact Name:TEST SERVICER A', 'Loan Contact Name:OLD SERVICER',
  'Loan Type Code:D2', 'Loan Type Description:DIRECT STAFFORD UNSUBSIDIZED', 'Loan Award ID:TESTAWARD0002', 'Loan Date:08/15/2019',
  'Loan Outstanding Principal Balance:$12,000.50', 'Loan Outstanding Interest Balance:$0', 'Loan Interest Rate:5.05%', 'Loan Status Description:FORBEARANCE', 'Loan Contact Name:TEST SERVICER A',
  'Loan Type Code:D1', 'Loan Type Description:DIRECT STAFFORD SUBSIDIZED', 'Loan Award ID:TESTAWARD0003', 'Loan Outstanding Principal Balance:$0', 'Loan Status Description:PAID IN FULL',
].join('\r\n');

beforeAll(async () => { ctx = await getCtx(); admin = (await makeUser(ctx.holdingsId, 'super_admin')).agent; });
afterAll(async () => {
  const c: pg.Client = await ownerClient();
  try { await c.query(`UPDATE config_documents SET status = 'archived' WHERE kind = 'layout' AND key IN ('service_info','debts','budget') AND status = 'published' AND tenant_id = $1`, [ctx.holdingsId]); } finally { await c.end(); }
});

describe('Student Loan Calculator', () => {
  it('married filing jointly counts the spouse income and splits the payment by share of the household federal debt; filing separately does not', () => {
    const loans = [{ balance_minor: 4_000_000, apr_bp: 600 }];
    const base = { agi_minor: 4_000_000, family_size: 2, state: 'CA', spouse_agi_minor: 3_000_000, spouse_debt_minor: 4_000_000 };
    const paye = (filing: string) => estimatePlans(loans, { ...base, filing }).plans.find((p) => p.plan_key === 'paye')!;
    const pg2 = 15_650 + 5_500;
    expect(paye('married_separate').initial_payment_minor).toBe(Math.round(((40_000 - 1.5 * pg2) * 0.10 / 12) * 100));
    expect(paye('married_joint').initial_payment_minor).toBe(Math.round(((70_000 - 1.5 * pg2) * 0.10 * 0.5 / 12) * 100));   // half the household debt is the client's
    const e = estimatePlans(loans, { ...base, filing: 'married_joint' });
    expect(e.assumptions).toMatchObject({ filing: 'married_joint', household_agi_minor: 7_000_000, spouse_debt_minor: 4_000_000 });
  });

  it('reads only the loans from an NSLDS aid file (current status and servicer) and imports them once', async () => {
    const loans = parseNslds(NSLDS);
    expect(loans.map((l) => [l.ref, l.loan_program, l.balance_minor, l.apr_bp, l.loan_status, l.servicer, l.open])).toEqual([
      ['TESTAWARD0001', 'direct_subsidized', 314_500, 445, 'in_repayment', 'TEST SERVICER A', true],
      ['TESTAWARD0002', 'direct_unsubsidized', 1_200_050, 505, 'forbearance', 'TEST SERVICER A', true],
      ['TESTAWARD0003', 'direct_subsidized', 0, null, null, null, false],
    ]);
    const lead = await newLead();
    expect((await admin.post(`/api/crm/clients/${lead}/nslds`).send({ text: 'Student First Name:NOBODY\nnothing else here' }).expect(422)).body.error.code).toBe('not_nslds');
    const dry = (await admin.post(`/api/crm/clients/${lead}/nslds`).send({ text: NSLDS, dry_run: true }).expect(200)).body;
    expect(dry).toMatchObject({ added: 0, updated: 0 }); expect(dry.loans).toHaveLength(3);
    const r = (await admin.post(`/api/crm/clients/${lead}/nslds`).send({ text: NSLDS }).expect(200)).body;
    expect(r).toMatchObject({ added: 3, updated: 0 });                                 // every loan, the paid-in-full one as history (owner request 2026-12-06)
    const again = (await admin.post(`/api/crm/clients/${lead}/nslds`).send({ text: NSLDS }).expect(200)).body;
    expect(again).toMatchObject({ added: 0, updated: 3 });                             // re-import refreshes, never duplicates
    const file = (await admin.get(`/api/crm/clients/${lead}/file`).expect(200)).body;
    const fed = file.debts.filter((d: any) => d.kind === 'student_loan_federal');
    expect(fed.map((d: any) => [d.creditor_name, Number(d.current_balance_minor), d.apr_bp, d.status]).sort()).toEqual([
      ['DIRECT STAFFORD SUBSIDIZED', 0, null, 'paid_off'], ['TEST SERVICER A', 1_200_050, 505, 'pending_review'], ['TEST SERVICER A', 314_500, 445, 'pending_review']]);
    expect(JSON.stringify(fed)).not.toMatch(/PERSON|1 TEST ST|PELL/);              // nothing but loan data is kept

    // calculator facts on the client record feed the programs
    await admin.put(`/api/crm/clients/${lead}/service-info`).send({ annual_income_minor: 5_000_000, tax_filing_status: 'married_joint', spouse_agi_minor: 2_000_000, spouse_federal_debt_minor: 1_514_550, family_size: 3, residence_state: 'Alaska' }).expect(400);
    const si = (await admin.put(`/api/crm/clients/${lead}/service-info`).send({ annual_income_minor: 5_000_000, tax_filing_status: 'married_joint', spouse_agi_minor: 2_000_000, spouse_federal_debt_minor: 1_514_550, family_size: 3, residence_state: 'AK' }).expect(200)).body;
    expect(si).toMatchObject({ residence_state: 'AK', tax_filing_status: 'married_joint' });
    const calc = (await admin.post(`/api/crm/clients/${lead}/loan-programs/calculate`).send({}).expect(200)).body;
    expect(calc.assumptions).toMatchObject({ state: 'AK', filing: 'married_joint', household_agi_minor: 7_000_000, spouse_debt_minor: 1_514_550, family_size: 3, balance_minor: 1_514_550 });
    const ag = (await admin.get(`/api/crm/clients/${lead}/agreement-data`).expect(200)).body;
    expect(ag.fields.find((f: any) => f.key === 'tax_filing_status').value).toBe('Married filing jointly');
  });
});

describe('Custom fields on every client-file tab', () => {
  it('Agreement Info, Debts and Budget lines accept fields added in System Designer, and budget lines count in the totals', async () => {
    expect((await publishConfig(admin, 'layout', 'service_info', { sections: [{ id: 'extra', title: 'Extra', columns: 2, fields: [{ key: 'preferred_language', label: 'Preferred language', type: 'dropdown', options: ['English', 'Español'] }] }], list_columns: [] })).publish.status).toBe(200);
    expect((await publishConfig(admin, 'layout', 'debts', { sections: [{ id: 'extra', title: 'Extra', columns: 2, fields: [{ key: 'collector_phone', label: 'Collector phone', type: 'phone' }] }], list_columns: [] })).publish.status).toBe(200);
    expect((await publishConfig(admin, 'layout', 'budget', { sections: [{ id: 'lines', title: 'Lines', columns: 2, fields: [{ key: 'pet_care', label: 'Pet care', type: 'text' }] }], list_columns: [] })).publish.status).toBe(422);   // budget lines must be money with a group
    expect((await publishConfig(admin, 'layout', 'budget', { sections: [{ id: 'lines', title: 'Lines', columns: 2, fields: [
      { key: 'pet_care', label: 'Pet care', type: 'currency', budget_group: 'expense' }, { key: 'side_job', label: 'Side job', type: 'currency', budget_group: 'income' }] }], list_columns: [] })).publish.status).toBe(200);
    const lead = await newLead();

    expect((await admin.put(`/api/crm/clients/${lead}/service-info`).send({ custom: { preferred_language: 'Klingon' } }).expect(400)).body.error.details).toHaveProperty('preferred_language');
    expect((await admin.put(`/api/crm/clients/${lead}/service-info`).send({ custom: { favourite: 'x' } }).expect(400)).body.error.details).toHaveProperty('favourite');
    expect((await admin.put(`/api/crm/clients/${lead}/service-info`).send({ custom: { preferred_language: 'Español' } }).expect(200)).body.custom).toEqual({ preferred_language: 'Español' });
    // custom fields can be placed on agreement templates
    expect((await admin.get('/api/agreements/field-catalog').expect(200)).body.find((f: any) => f.key === 'cf_service_info_preferred_language')).toMatchObject({ label: 'Preferred language' });

    const debt = (await admin.post(`/api/crm/clients/${lead}/debts`).send({ kind: 'credit_card', creditor_name: 'Test Bank (TEST)', current_balance_minor: 100_000, custom: { collector_phone: '(619) 555-0100' } }).expect(201)).body;
    expect(debt.custom).toEqual({ collector_phone: '(619) 555-0100' });
    expect((await admin.patch(`/api/crm/debts/${debt.id}`).send({ custom: { collector_phone: 'nope' } }).expect(400)).body.error.details).toHaveProperty('collector_phone');

    const b = (await admin.put(`/api/crm/clients/${lead}/budget-form`).send({ lines: { net_income: 400_000, x_side_job: 50_000, x_pet_care: 12_000, housing: 150_000 } }).expect(200)).body;
    expect(b.custom_lines.map((l: any) => [l.key, l.direction])).toEqual([['x_pet_care', 'expense'], ['x_side_job', 'income']]);
    expect(b).toMatchObject({ income_minor: 450_000, expenses_minor: 162_000, form: { x_side_job: 50_000, x_pet_care: 12_000 } });
    expect((await admin.put(`/api/crm/clients/${lead}/budget-form`).send({ lines: { x_unknown: 1 } }).expect(400)).body.error.details).toHaveProperty('x_unknown');
  });
});

describe('FSA login and the agent signature', () => {
  it('keeps the FSA password encrypted with an audited reveal, and the assigned agent signs for Student Loans Solutions', async () => {
    const staff = (await makeUser(ctx.holdingsId, 'staff')).agent;
    const mgr = await makeUser(ctx.holdingsId, 'manager');
    const mgrId = (await mgr.agent.get('/api/auth/me').expect(200)).body.user.id;
    const lead = await newLead();
    const saved = (await admin.put(`/api/crm/clients/${lead}/service-info`).send({ fsa_username: 'calc.test', fsa_password: 'TEST-Only-Pass-1' }).expect(200)).body;
    expect(saved).toMatchObject({ fsa_password_set: true });
    expect(JSON.stringify(saved)).not.toMatch(/TEST-Only-Pass-1|fsa_password_enc/);
    expect(JSON.stringify((await admin.get(`/api/crm/clients/${lead}/service-info`).expect(200)).body)).not.toMatch(/TEST-Only-Pass-1/);
    await staff.post(`/api/crm/clients/${lead}/service-info/reveal-fsa`).send({ reason: 'check loan status' }).expect(403);   // staff has no crm.pii
    await admin.post(`/api/crm/clients/${lead}/service-info/reveal-fsa`).send({}).expect(400);                                // a reason is required
    expect((await admin.post(`/api/crm/clients/${lead}/service-info/reveal-fsa`).send({ reason: 'check loan status (TEST)' }).expect(200)).body).toEqual({ fsa_password: 'TEST-Only-Pass-1' });
    const ag = (await admin.get(`/api/crm/clients/${lead}/agreement-data`).expect(200)).body;
    // the super admin (crm.pii) sees the value as the agreement prints it, in full; staff without crm.pii see it masked
    expect(ag.fields.find((f: any) => f.key === 'fsa_password')).toMatchObject({ value: 'TEST-Only-Pass-1', sensitive: true });
    expect((await staff.get(`/api/crm/clients/${lead}/agreement-data`).expect(200)).body.fields.find((f: any) => f.key === 'fsa_password')).toMatchObject({ value: '••••••••' });
    expect(ag.agent).toMatchObject({ signs: ['page 24'] });

    // the person who sends signs for the company — whoever the client is assigned to, or with no one assigned
    await admin.patch(`/api/crm/leads/${lead}`).send({ owner_user_id: null }).expect(200);
    const none = (await admin.get(`/api/crm/clients/${lead}/agreement-data`).expect(200)).body;
    expect(none.missing_required.map((m: any) => m.key)).not.toContain('assigned_agent');
    const adminMe = (await admin.get('/api/auth/me').expect(200)).body.user;
    expect(none.agent).toMatchObject({ name: adminMe.display_name, you: true });
    await admin.patch(`/api/crm/leads/${lead}`).send({ owner_user_id: mgrId }).expect(200);
    const tpl = (await admin.get('/api/agreements/templates').expect(200)).body.find((t: any) => t.key === 'slf_service_agreement' && t.status === 'approved');
    const name = (await admin.get(`/api/crm/clients/${lead}/file`).expect(200)).body.client;
    // Credit Card Authorization: "I, <client's full name>, authorize to charge…" — the client who signs it, card on file or not
    expect((await admin.get(`/api/crm/clients/${lead}/agreement-data`).expect(200)).body.fields.find((f: any) => f.key === 'card_authorizer_name')?.value).toBe(`${name.first_name} ${name.last_name}`.trim());
    const vals = { client_id: 'SLS-T1', client_full_name: `${name.first_name} ${name.last_name}`, agreement_date: '2026-12-06', street_address: '1 Test St, San Diego CA', primary_phone: '6195550100',
      client_email: 'agent.rule@example.test', client_ssn: '900-00-0002', client_dob: '1985-02-03', employer_name: 'Test Employer (TEST)', employer_address: '1 Test Way, San Diego CA', employer_phone: '6195550101',
      employer_for_income: 'Test Employer (TEST)', fee_total: '499.00', monthly_assurance_fee: '30.00' };
    const pk = (await admin.post('/api/agreements/packets').send({ template_id: tpl.id, lead_id: lead, values: vals, client: { name: vals.client_full_name } }).expect(201)).body;
    const d = (await admin.get(`/api/agreements/packets/${pk.id}`).expect(200)).body;
    expect(d.signers.find((x: any) => x.role === 'company')).toMatchObject({ user_id: adminMe.id, name: adminMe.display_name });   // not the assigned manager

    // assigned to the platform owner: still the sender signs; the platform owner signs what the platform owner sends
    const db = await ownerClient();
    try {
      const owner = (await db.query(`SELECT id, display_name FROM users WHERE lower(email) = lower($1)`, [OWNER.email])).rows[0];
      await db.query(`UPDATE leads SET owner_user_id = $2 WHERE id = $1`, [lead, owner.id]);
      const pk2 = (await admin.post('/api/agreements/packets').send({ template_id: tpl.id, lead_id: lead, values: vals, client: { name: vals.client_full_name } }).expect(201)).body;
      expect((await admin.get(`/api/agreements/packets/${pk2.id}`).expect(200)).body.signers.find((x: any) => x.role === 'company').user_id).toBe(adminMe.id);
    } finally { await db.end(); }
  });
});
