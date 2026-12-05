/** CRM modules: Guidelines, Calendar, Billing, SMS, Reports, client bank accounts — real PostgreSQL. */
import { describe, it, expect, beforeAll } from 'vitest';
import { getCtx, makeUser, ownerClient } from './helpers.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let admin: Agent, manager: Agent, staff: Agent, other: Agent;
let leadId: string; let offerId: string;
const day = (n: number) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);

beforeAll(async () => {
  const ctx = await getCtx();
  admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  manager = (await makeUser(ctx.holdingsId, 'manager')).agent;
  staff = (await makeUser(ctx.holdingsId, 'staff')).agent;
  other = (await makeUser(ctx.demoId, 'tenant_admin')).agent;
  // A client with an active program, a cleared deposit and one accepted settlement.
  leadId = (await staff.post('/api/crm/leads').send({ first_name: 'Modules', last_name: 'Client', phone: '(619) 555-0177' }).expect(201)).body.lead.id;
  await staff.post(`/api/crm/clients/${leadId}/budget`).send({ direction: 'income', category: 'wages', label: 'Pay', amount_minor: 600_000 }).expect(201);
  const debt = (await staff.post(`/api/crm/clients/${leadId}/debts`).send({ kind: 'credit_card', creditor_name: 'Module Bank', current_balance_minor: 200_000 }).expect(201)).body;
  const e = (await staff.post(`/api/crm/clients/${leadId}/enrollment`).send({ program: 'debt_settlement', term_months: 12, first_deposit_date: day(-40), monthly_deposit_minor: 100_000, fee_bp: 2000, debt_ids: [debt.id] }).expect(201)).body;
  await staff.post(`/api/crm/enrollments/${e.id}/activate`).send({}).expect(200);
  const file = (await staff.get(`/api/crm/clients/${leadId}/file`).expect(200)).body;
  await admin.post(`/api/crm/deposits/${file.deposits[0].id}/status`).send({ status: 'cleared' }).expect(200);
  await admin.post(`/api/crm/deposits/${file.deposits[1].id}/status`).send({ status: 'cleared' }).expect(200);
  const o = (await staff.post(`/api/crm/debts/${debt.id}/offers`).send({ amount_minor: 80_000, first_payment_date: day(5), expires_on: day(20) }).expect(201)).body;
  offerId = (await staff.post(`/api/crm/offers/${o.id}/accept`).send({ authorization_method: 'recorded_call', authorization_reference: 'rec-5521' }).expect(200)).body.id;
});

describe('Guidelines', () => {
  it('admins write playbooks per file type; staff read the ones for their file; other tenants see nothing', async () => {
    await staff.post('/api/crm/guidelines').send({ title: 'Nope', body: 'x' }).expect(403);
    const sl = (await admin.post('/api/crm/guidelines').send({ file_type: 'student_loan', title: 'SL intake script', body: 'Confirm servicer and loan types.', sort: 1 }).expect(201)).body;
    const all = (await admin.post('/api/crm/guidelines').send({ title: 'Compliance basics', body: 'Never collect FSA passwords.' }).expect(201)).body;
    const forSl = (await staff.get('/api/crm/guidelines?file_type=student_loan').expect(200)).body.map((g: any) => g.id);
    expect(forSl).toEqual(expect.arrayContaining([sl.id, all.id]));
    const forDv = (await staff.get('/api/crm/guidelines?file_type=debt_validation').expect(200)).body.map((g: any) => g.id);
    expect(forDv).toContain(all.id); expect(forDv).not.toContain(sl.id);
    expect((await admin.patch(`/api/crm/guidelines/${sl.id}`).send({ body: 'Confirm servicer, loan types and IDR plan.' }).expect(200)).body.body).toContain('IDR');
    expect((await other.get('/api/crm/guidelines').expect(200)).body.some((g: any) => g.id === sl.id)).toBe(false);
    await other.delete(`/api/crm/guidelines/${sl.id}`).expect(404);
    await admin.delete(`/api/crm/guidelines/${sl.id}`).expect(200);
  });
});

describe('Calendar', () => {
  it('shows appointments plus every dated obligation on client files', async () => {
    const start = new Date(Date.now() + 2 * 864e5); start.setUTCHours(17, 0, 0, 0);
    const end = new Date(start.getTime() + 30 * 60e3);
    await staff.post('/api/crm/appointments').send({ lead_id: leadId, title: 'Review offer', starts_at: end.toISOString(), ends_at: start.toISOString() }).expect(400);
    const a = (await staff.post('/api/crm/appointments').send({ lead_id: leadId, title: 'Review offer with client', kind: 'call', starts_at: start.toISOString(), ends_at: end.toISOString() }).expect(201)).body;
    const ev = (await staff.get(`/api/crm/calendar?from=${day(-45)}&to=${day(30)}&lead_id=${leadId}`).expect(200)).body;
    const sources = new Set(ev.map((e: any) => e.source));
    expect([...sources]).toEqual(expect.arrayContaining(['appointment', 'deposit', 'settlement_payment']));
    expect(ev.find((e: any) => e.id === a.id)).toMatchObject({ client_no: expect.stringMatching(/^CL-/), title: 'Review offer with client' });
    await staff.get(`/api/crm/calendar?from=${day(0)}&to=${day(200)}`).expect(400);
    await staff.patch(`/api/crm/appointments/${a.id}`).send({ status: 'done' }).expect(200);
    expect((await other.get(`/api/crm/calendar?from=${day(-45)}&to=${day(30)}`).expect(200)).body.some((e: any) => e.lead_id === leadId)).toBe(false);
  });
});

describe('Billing', () => {
  it('a fee is earned on settlement, collectable only after the first settlement payment, and collected by finance', async () => {
    const b0 = (await admin.get('/api/crm/billing').expect(200)).body;
    expect(b0.rows.find((r: any) => r.id === offerId)).toMatchObject({ billing_status: 'earned', fee_minor: 40_000 });
    expect((await admin.post(`/api/crm/offers/${offerId}/collect-fee`).send({}).expect(409)).body.error.code).toBe('fee_not_collectable');
    await staff.post(`/api/crm/offers/${offerId}/first-payment`).send({ date: day(3) }).expect(400);     // future
    await staff.post(`/api/crm/offers/${offerId}/first-payment`).send({ date: day(0) }).expect(200);
    await staff.post(`/api/crm/offers/${offerId}/first-payment`).send({}).expect(409);                  // once
    await staff.post(`/api/crm/offers/${offerId}/collect-fee`).send({}).expect(403);                    // needs finance.post
    await staff.get('/api/crm/billing').expect(403);                                                     // needs finance.read
    expect((await admin.get('/api/crm/billing?status=collectable').expect(200)).body.rows.map((r: any) => r.id)).toContain(offerId);
    await admin.post(`/api/crm/offers/${offerId}/collect-fee`).send({}).expect(200);
    await admin.post(`/api/crm/offers/${offerId}/collect-fee`).send({}).expect(409);
    const b1 = (await admin.get('/api/crm/billing').expect(200)).body;
    expect(b1.rows.find((r: any) => r.id === offerId).billing_status).toBe('collected');
    expect(b1.totals.collected_minor).toBeGreaterThanOrEqual(40_000);
  });
});

describe('SMS', () => {
  it('needs a phone; messages are held in the encrypted local outbox and logged on the file', async () => {
    const noPhone = (await staff.post('/api/crm/leads').send({ first_name: 'No', last_name: 'Phone' }).expect(201)).body.lead.id;
    await staff.post(`/api/crm/clients/${noPhone}/sms`).send({ body: 'Hi' }).expect(400);
    const m = (await staff.post(`/api/crm/clients/${leadId}/sms`).send({ body: 'Your deposit cleared. Reply STOP to opt out.' }).expect(201)).body;
    expect(m.delivery_status).toBe('held_local');
    const list = (await staff.get('/api/crm/sms').expect(200)).body;
    expect(list.find((x: any) => x.id === m.id)).toMatchObject({ body: 'Your deposit cleared. Reply STOP to opt out.', recipient: '6195550177' });
    const c = await ownerClient();
    try { expect((await c.query(`SELECT body_enc FROM outbox_messages WHERE id = $1`, [m.id])).rows[0].body_enc).not.toContain('deposit'); } finally { await c.end(); }
    expect((await staff.get(`/api/crm/clients/${leadId}/file`).expect(200)).body.history.some((h: any) => h.kind === 'sms')).toBe(true);
    expect((await other.get('/api/crm/sms').expect(200)).body.some((x: any) => x.id === m.id)).toBe(false);
  });
});

describe('Reports & Insights', () => {
  it('rolls up clients, debts, programs, settlements, fees and validation', async () => {
    const r = (await staff.get('/api/crm/reports').expect(200)).body;
    expect(r.new_clients).toHaveLength(6);
    expect(r.settlements.accepted).toBeGreaterThanOrEqual(1);
    expect(r.settlements.fees_collected_minor).toBeGreaterThanOrEqual(40_000);
    expect(r.deposits.cleared).toBeGreaterThanOrEqual(2);
    expect(r.debts.debts).toBeGreaterThanOrEqual(1);
  });
});

describe('Client bank accounts', () => {
  it('checks the routing number, encrypts the account number, masks it, and audits every full view', async () => {
    const base = { holder_name: 'Modules Client', bank_name: 'Chase', account_type: 'checking', account_number: '000123456789' };
    expect((await staff.post(`/api/crm/clients/${leadId}/bank-accounts`).send({ ...base, routing_number: '123456789' }).expect(400)).body.error.message).toContain('checksum');
    const a = (await staff.post(`/api/crm/clients/${leadId}/bank-accounts`).send({ ...base, routing_number: '021000021' }).expect(201)).body;
    expect(a).toMatchObject({ account_last4: '6789', is_primary: true });
    expect(JSON.stringify(a)).not.toContain('000123456789');
    const c = await ownerClient();
    try { expect((await c.query(`SELECT account_enc FROM client_bank_accounts WHERE id = $1`, [a.id])).rows[0].account_enc).not.toContain('123456789'); } finally { await c.end(); }
    const b = (await staff.post(`/api/crm/clients/${leadId}/bank-accounts`).send({ ...base, account_number: '55550000', routing_number: '021000021', is_primary: true }).expect(201)).body;
    const list = (await staff.get(`/api/crm/clients/${leadId}/bank-accounts`).expect(200)).body;
    expect(list.filter((x: any) => x.is_primary).map((x: any) => x.id)).toEqual([b.id]);
    expect(JSON.stringify(list)).not.toMatch(/000123456789|55550000/);
    await staff.post(`/api/crm/bank-accounts/${a.id}/reveal`).send({ reason: 'set up draft' }).expect(403);
    const r = await manager.post(`/api/crm/bank-accounts/${a.id}/reveal`).send({ reason: 'Verify account for first draft' }).expect(200);
    expect(r.body.account_number).toBe('000123456789');
    await other.delete(`/api/crm/bank-accounts/${a.id}`).expect(404);
    await staff.delete(`/api/crm/bank-accounts/${a.id}`).expect(200);
    expect((await staff.get(`/api/crm/clients/${leadId}/bank-accounts`).expect(200)).body.map((x: any) => x.id)).toEqual([b.id]);
  });
});
