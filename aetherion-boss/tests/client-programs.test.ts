/** Client file: Monthly Budget Analysis form, debt system fields, enrollment base plans and custom payment dates.
 *  Real PostgreSQL through the real API; no mocks of application code. Synthetic TEST data. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';
import { getCtx, makeUser, publishConfig, ownerClient } from './helpers.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let ctx: Awaited<ReturnType<typeof getCtx>>; let admin: Agent; let leadId: string;
const addMonths = (iso: string, n: number) => { const d = new Date(`${iso.slice(0, 8)}01T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() + n); return `${d.toISOString().slice(0, 8)}${iso.slice(8, 10)}`; };
const start = `${addMonths(new Date().toISOString().slice(0, 10), 1).slice(0, 8)}05`;

beforeAll(async () => {
  ctx = await getCtx();
  admin = (await makeUser(ctx.holdingsId, 'super_admin')).agent;
  leadId = (await admin.post('/api/crm/leads').send({ first_name: 'Budget', last_name: `Plan ${crypto.randomUUID().slice(0, 6)} (TEST)` }).expect(201)).body.lead.id;
});
afterAll(async () => {
  const c = await ownerClient();
  try { await c.query(`UPDATE config_documents SET status = 'archived' WHERE kind = 'plans' AND status = 'published' AND tenant_id = $1`, [ctx.holdingsId]); } finally { await c.end(); }
});

describe('Monthly Budget Analysis', () => {
  it('saves the fixed form, computes expense %, DTI and cash flow, updates and clears lines', async () => {
    await admin.put(`/api/crm/clients/${leadId}/budget-form`).send({ lines: { salary: 100 } }).expect(400);
    const b = (await admin.put(`/api/crm/clients/${leadId}/budget-form`).send({ lines: { net_income: 400_000, social_security: 100_000, housing: 150_000, groceries: 50_000, medical: 0 } }).expect(200)).body;
    expect(b).toMatchObject({ income_minor: 500_000, expenses_minor: 200_000, net_minor: 300_000, expense_pct: 40, form: { net_income: 400_000, social_security: 100_000, housing: 150_000, groceries: 50_000 } });
    expect(b.form.medical).toBeUndefined();
    // DTI = current monthly payments on open debts / income
    await admin.post(`/api/crm/clients/${leadId}/debts`).send({ kind: 'credit_card', creditor_name: 'Test Bank (TEST)', current_balance_minor: 500_000, monthly_payment_minor: 25_000 }).expect(201);
    const after = (await admin.put(`/api/crm/clients/${leadId}/budget-form`).send({ lines: { housing: 160_000 } }).expect(200)).body;
    expect(after).toMatchObject({ debt_payments_minor: 25_000, dti_pct: 5, expenses_minor: 210_000 });
    expect(after.items.filter((i: any) => i.form_key === 'housing')).toHaveLength(1);     // updated in place, not duplicated
    const cleared = (await admin.put(`/api/crm/clients/${leadId}/budget-form`).send({ lines: { groceries: null } }).expect(200)).body;
    expect(cleared.form.groceries).toBeUndefined();
    const file = (await admin.get(`/api/crm/clients/${leadId}/file`).expect(200)).body;
    expect(file.budget.form).toMatchObject({ net_income: 400_000, housing: 160_000 });
  });
});

describe('Debt system fields', () => {
  it('stores whose debt, third-party account, last payment, summons and the POA / court / discovery dates', async () => {
    await admin.post(`/api/crm/clients/${leadId}/debts`).send({ kind: 'collection', creditor_name: 'Bad (TEST)', current_balance_minor: 1000, third_party_account_last4: '123456' }).expect(400);
    const d = (await admin.post(`/api/crm/clients/${leadId}/debts`).send({ kind: 'collection', creditor_name: 'Original Creditor (TEST)', collector_name: 'Debt Buyer (TEST)', current_balance_minor: 300_000,
      original_balance_minor: 250_000, monthly_payment_minor: 6_000, whose_debt: 'co_applicant', third_party_account_last4: '4321', last_payment_date: '2026-08-01',
      has_summons: true, poa_sent_on: '2026-09-01', summons_on: '2026-09-15', court_on: '2026-12-20', discovery_on: '2026-11-01' }).expect(201)).body;
    expect(d).toMatchObject({ whose_debt: 'co_applicant', third_party_account_last4: '4321', has_summons: true });
    const u = (await admin.patch(`/api/crm/debts/${d.id}`).send({ whose_debt: 'joint', has_summons: false, court_on: null }).expect(200)).body;
    expect(u).toMatchObject({ whose_debt: 'joint', has_summons: false, court_on: null });
  });
});

describe('Enrollment plans and custom payment dates', () => {
  it('a plan can be 1 payment (paid in full) up to 24 monthly payments, and the agreement draft schedule uses the plan payments', async () => {
    const lead = (await admin.post('/api/crm/leads').send({ first_name: 'Paid', last_name: `InFull ${Math.random().toString(36).slice(2, 7)} (TEST)` }).expect(201)).body.lead;
    const d = (await admin.post(`/api/crm/clients/${lead.id}/debts`).send({ kind: 'collection', creditor_name: 'Creditor (TEST)', current_balance_minor: 200_000 }).expect(201)).body;
    const when = new Date(Date.now() + 10 * 86_400_000).toISOString().slice(0, 10);
    const e = (await admin.post(`/api/crm/clients/${lead.id}/enrollment`).send({ program: 'debt_settlement', term_months: 1, first_deposit_date: when, monthly_deposit_minor: 1_499_00, fee_bp: 2500, debt_ids: [d.id],
      affordability_override_reason: 'paid in full by the client (TEST)' }).expect(201)).body;
    expect(e.term_months).toBe(1);
    const file = (await admin.get(`/api/crm/clients/${lead.id}/file`).expect(200)).body;
    expect(file.deposits.map((x: any) => [String(x.due_date).slice(0, 10), Number(x.amount_minor)])).toEqual([[when, 1_499_00]]);
    // the agreement's Draft Schedule page comes from the plan (Enrollment tab), not the Agreement Info rows
    const ag = (await admin.get(`/api/crm/clients/${lead.id}/agreement-data`).expect(200)).body;
    expect(ag.draft_schedule).toEqual([{ date: when, amount: '1499.00' }]);
    // adding a second payment updates the plan's count and the agreement schedule
    const later = new Date(Date.now() + 40 * 86_400_000).toISOString().slice(0, 10);
    await admin.patch(`/api/crm/enrollments/${e.id}/dates`).send({ add: [{ due_date: later, amount_minor: 500_00 }] }).expect(200);
    expect((await admin.get(`/api/crm/clients/${lead.id}/file`).expect(200)).body.enrollment.term_months).toBe(2);
    expect((await admin.get(`/api/crm/clients/${lead.id}/agreement-data`).expect(200)).body.draft_schedule).toEqual([{ date: when, amount: '1499.00' }, { date: later, amount: '500.00' }]);
  });

  it('enrolls from a configured base plan with custom dates, refuses bad dates, and edits only scheduled payments', async () => {
    const { publish } = await publishConfig(admin, 'plans', 'enrollment', {
      plans: [{ key: 'dv_3', name: 'Debt Validation 3 (TEST)', program: 'debt_settlement', term_months: 3, fee_pct: 20 }, { key: 'old', name: 'Old plan', program: 'debt_settlement', term_months: 12, fee_pct: 25, active: false }],
      custodial_accounts: ['NMI'] });
    expect(publish.status).toBe(200);
    const eff = (await admin.get('/api/designer/effective/plans/enrollment').expect(200)).body.effective;
    expect(eff.custodial_accounts).toEqual(['NMI']);
    const debts = (await admin.get(`/api/crm/clients/${leadId}/file`).expect(200)).body.debts.filter((x: any) => x.status === 'pending_review').map((x: any) => x.id);
    const base = { program: 'debt_settlement', term_months: 3, first_deposit_date: start, monthly_deposit_minor: 30_000, fee_bp: 2000, debt_ids: debts, custodial_account: 'NMI', include_in_budget: true };
    await admin.post(`/api/crm/clients/${leadId}/enrollment`).send({ ...base, plan_key: 'old' }).expect(400);                                                       // inactive plan
    await admin.post(`/api/crm/clients/${leadId}/enrollment`).send({ ...base, plan_key: 'dv_3', custom_dates: [start, addMonths(start, 1)] }).expect(400);           // wrong count
    await admin.post(`/api/crm/clients/${leadId}/enrollment`).send({ ...base, plan_key: 'dv_3', custom_dates: [start, addMonths(start, 2), addMonths(start, 1)] }).expect(400);   // out of order
    const custom = [start, `${addMonths(start, 1).slice(0, 8)}15`, `${addMonths(start, 2).slice(0, 8)}03`];
    const e = (await admin.post(`/api/crm/clients/${leadId}/enrollment`).send({ ...base, plan_key: 'dv_3', custom_dates: custom }).expect(201)).body;
    expect(e).toMatchObject({ plan_key: 'dv_3', plan_name: 'Debt Validation 3 (TEST)', custodial_account: 'NMI', include_in_budget: true, custom_dates: true });
    let file = (await admin.get(`/api/crm/clients/${leadId}/file`).expect(200)).body;
    expect(file.deposits.map((x: any) => String(x.due_date).slice(0, 10))).toEqual(custom);
    // edit dates: at most one payment per day; a payment that already cleared cannot move
    await admin.patch(`/api/crm/enrollments/${e.id}/dates`).send({ dates: [{ seq: 2, due_date: custom[2] }] }).expect(400);
    await admin.post(`/api/crm/enrollments/${e.id}/activate`).send({}).expect(200);
    await admin.post(`/api/crm/deposits/${file.deposits[0].id}/status`).send({ status: 'cleared' }).expect(200);
    await admin.patch(`/api/crm/enrollments/${e.id}/dates`).send({ dates: [{ seq: 1, due_date: `${start.slice(0, 8)}02` }] }).expect(409);
    const moved = `${addMonths(start, 1).slice(0, 8)}20`;
    const deps = (await admin.patch(`/api/crm/enrollments/${e.id}/dates`).send({ dates: [{ seq: 2, due_date: moved }] }).expect(200)).body;
    expect(String(deps[1].due_date).slice(0, 10)).toBe(moved);
    file = (await admin.get(`/api/crm/clients/${leadId}/file`).expect(200)).body;
    expect(file.history.some((h: any) => /Payment schedule updated/.test(h.body))).toBe(true);

    // the client calls: change an amount, add a payment, remove one — cleared payments never change
    await admin.patch(`/api/crm/enrollments/${e.id}/dates`).send({ dates: [{ seq: 1, due_date: start, amount_minor: 99_00 }] }).expect(409);
    const extra = `${addMonths(start, 4).slice(0, 8)}10`;
    let s2 = (await admin.patch(`/api/crm/enrollments/${e.id}/dates`).send({ dates: [{ seq: 2, due_date: moved, amount_minor: 450_00 }], add: [{ due_date: extra, amount_minor: 125_00 }], remove: [3] }).expect(200)).body;
    const live = s2.filter((x: any) => x.status !== 'cancelled');
    expect(live.map((x: any) => [x.seq, String(x.due_date).slice(0, 10), Number(x.amount_minor), x.status])).toEqual([[1, start, 30_000, 'cleared'], [2, moved, 450_00, 'scheduled'], [3, extra, 125_00, 'scheduled']]);
    expect(s2.find((x: any) => x.status === 'cancelled')).toBeTruthy();
    await admin.patch(`/api/crm/enrollments/${e.id}/dates`).send({ add: [{ due_date: '2020-01-01', amount_minor: 100 }] }).expect(400);   // never in the past

    // "let's change the payment date": next payment on a new date, then monthly on a recurring day, one new amount
    const first = `${addMonths(start, 2).slice(0, 8)}05`;
    s2 = (await admin.post(`/api/crm/enrollments/${e.id}/reschedule`).send({ first_date: first, recurring_day: 31, amount_minor: 300_00 }).expect(200)).body;
    const sched = s2.filter((x: any) => x.status === 'scheduled');
    expect(String(sched[0].due_date).slice(0, 10)).toBe(first);
    const second = String(sched[1].due_date).slice(0, 10);
    expect(Number(second.slice(8))).toBe(new Date(Date.UTC(Number(second.slice(0, 4)), Number(second.slice(5, 7)), 0)).getUTCDate());   // day 31 → the month's last day
    expect(sched.every((x: any) => Number(x.amount_minor) === 300_00)).toBe(true);
    await admin.post(`/api/crm/enrollments/${e.id}/reschedule`).send({ first_date: start, recurring_day: 5 }).expect(400);   // not before the cleared payment
    // Undo a cleared payment (reason required): it is scheduled again, so its date and amount can change — e.g. to today
    const paid = s2.find((x: any) => x.status === 'cleared');
    await admin.post(`/api/crm/deposits/${paid.id}/reopen`).send({}).expect(400);
    expect((await admin.post(`/api/crm/deposits/${paid.id}/reopen`).send({ reason: 'marked cleared by mistake (TEST)' }).expect(200)).body.status).toBe('scheduled');
    await admin.post(`/api/crm/deposits/${paid.id}/reopen`).send({ reason: 'again (TEST)' }).expect(409);
    const today = new Date().toISOString().slice(0, 10);
    s2 = (await admin.patch(`/api/crm/enrollments/${e.id}/dates`).send({ dates: [{ seq: paid.seq, due_date: today, amount_minor: 275_00 }] }).expect(200)).body;
    expect(s2.find((x: any) => x.id === paid.id)).toMatchObject({ status: 'scheduled', amount_minor: expect.anything() });
    expect(String(s2.find((x: any) => x.id === paid.id).due_date).slice(0, 10)).toBe(today);

    // "I have a different card": switch the payment method on the spot
    const card = (await admin.post(`/api/crm/clients/${leadId}/payment-cards`).send({ funding: 'debit', name_on_card: 'Plan Client (TEST)', card_number: '4111111111111111', exp_month: 12, exp_year: new Date().getFullYear() + 3,
      billing_line1: '1 Test St', billing_city: 'San Diego', billing_state: 'CA', billing_postal_code: '92101' }).expect(201)).body;
    expect((await admin.put(`/api/crm/enrollments/${e.id}/payment-method`).send({ card_id: card.id }).expect(200)).body).toMatchObject({ payment_card_id: card.id, payment_bank_id: null });
    // …and edit that card later (new expiration), without re-entering the number
    expect((await admin.put(`/api/crm/payment-cards/${card.id}`).send({ exp_month: 6, exp_year: new Date().getFullYear() + 4, name_on_card: 'Plan Client Updated (TEST)' }).expect(200)).body).toMatchObject({ exp_month: 6, name_on_card: 'Plan Client Updated (TEST)', last4: '1111' });
    await admin.put(`/api/crm/payment-cards/${card.id}`).send({ card_number: '4111111111111112' }).expect(400);   // fails the card checksum
    file = (await admin.get(`/api/crm/clients/${leadId}/file`).expect(200)).body;
    expect(file.history.some((h: any) => /Payment method changed to visa debit …1111/.test(h.body))).toBe(true);
    // bank account: add, edit (blank number keeps it), switch the plan to it; its details are available to the agreement
    const ba = (await admin.post(`/api/crm/clients/${leadId}/bank-accounts`).send({ holder_name: 'Plan Client (TEST)', bank_name: 'Test Bank (TEST)', account_type: 'checking', routing_number: '011000015', account_number: '123456789' }).expect(201)).body;
    expect((await admin.put(`/api/crm/bank-accounts/${ba.id}`).send({ bank_name: 'Renamed Bank (TEST)', account_type: 'savings' }).expect(200)).body).toMatchObject({ bank_name: 'Renamed Bank (TEST)', account_type: 'savings', account_last4: '6789' });
    await admin.put(`/api/crm/bank-accounts/${ba.id}`).send({ routing_number: '011000016' }).expect(400);   // fails the ABA checksum
    expect((await admin.put(`/api/crm/enrollments/${e.id}/payment-method`).send({ bank_id: ba.id }).expect(200)).body).toMatchObject({ payment_card_id: null, payment_bank_id: ba.id });
    // offered in the template builder's field list (Bank account group), so the super admin can tag them on an agreement
    const cat = (await admin.get('/api/agreements/field-catalog').expect(200)).body;
    expect(cat.filter((x: any) => x.group === 'Bank account').map((x: any) => x.key)).toEqual(['bank_name', 'bank_account_holder', 'bank_account_type', 'bank_routing_number', 'bank_account_number']);
    expect(cat.find((x: any) => x.key === 'bank_account_number')).toMatchObject({ sensitive: true });

    // client-file tabs: the super admin renames, hides and adds a tab (System Designer document tabs/clientfile)
    const d = (await admin.post('/api/designer/configs').send({ kind: 'tabs', key: 'clientfile', scope_level: 'tenant', document: { items: [{ path: '/cf/sms', hidden: true, order: 10 }, { path: '/cf/cards', label: 'Payment Cards', order: 0 }, { path: '/cf/x-co-signer', label: 'Co-signer', order: 20 }] } }).expect(201)).body;
    await admin.post(`/api/designer/configs/${d.id}/publish`).send({ acknowledge_warnings: true }).expect(200);
    const tabsNow = (await admin.get('/api/designer/effective/tabs/clientfile').expect(200)).body.effective.items;
    expect(tabsNow).toEqual(expect.arrayContaining([expect.objectContaining({ path: '/cf/x-co-signer', label: 'Co-signer' }), expect.objectContaining({ path: '/cf/sms', hidden: true })]));
  });
});
