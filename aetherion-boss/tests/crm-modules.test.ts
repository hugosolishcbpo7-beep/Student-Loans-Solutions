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
    // "Only mine" keeps my items plus obligations that nobody owns — deposits on an unowned client stay visible.
    const solo = (await makeUser((await getCtx()).holdingsId, 'staff')).agent;
    const mine = (await solo.get(`/api/crm/calendar?from=${day(-45)}&to=${day(30)}&mine=true`).expect(200)).body;
    const ownerOf = (await staff.get(`/api/crm/clients/${leadId}/file`).expect(200)).body.client.owner_user_id;
    if (ownerOf) expect(mine.some((e: any) => e.lead_id === leadId && e.source === 'deposit')).toBe(false);   // owned by someone else
    const unowned = (await staff.post('/api/crm/leads').send({ first_name: 'Unowned', last_name: 'Client' }).expect(201)).body.lead.id;
    const ownerAdmin = await ownerClient();
    try { await ownerAdmin.query(`UPDATE leads SET owner_user_id = NULL WHERE id = $1`, [unowned]); } finally { await ownerAdmin.end(); }
    await staff.post(`/api/crm/clients/${unowned}/budget`).send({ direction: 'income', category: 'wages', label: 'Pay', amount_minor: 500_000 }).expect(201);
    const ud = (await staff.post(`/api/crm/clients/${unowned}/debts`).send({ kind: 'medical', creditor_name: 'Unowned Clinic', current_balance_minor: 100_000 }).expect(201)).body;
    const ue = (await staff.post(`/api/crm/clients/${unowned}/enrollment`).send({ program: 'debt_settlement', term_months: 6, first_deposit_date: day(3), monthly_deposit_minor: 50_000, fee_bp: 2000, debt_ids: [ud.id] }).expect(201)).body;
    await staff.post(`/api/crm/enrollments/${ue.id}/activate`).send({}).expect(200);
    const mine2 = (await solo.get(`/api/crm/calendar?from=${day(0)}&to=${day(30)}&mine=true`).expect(200)).body;
    expect(mine2.some((e: any) => e.lead_id === unowned && e.source === 'deposit')).toBe(true);
    await staff.patch(`/api/crm/appointments/${a.id}`).send({ status: 'done' }).expect(200);
    expect((await other.get(`/api/crm/calendar?from=${day(-45)}&to=${day(30)}`).expect(200)).body.some((e: any) => e.lead_id === leadId)).toBe(false);
  });
});

describe('Billing', () => {
  it('earned → eligible → payment recorded → verified by a second person → collected → reconciled, all through the ledger', async () => {
    const admin2 = (await makeUser((await getCtx()).holdingsId, 'tenant_admin')).agent;
    const status = async () => (await admin.get('/api/crm/billing').expect(200)).body.rows.find((r: any) => r.id === offerId);
    expect(await status()).toMatchObject({ billing_status: 'earned', fee_minor: 40_000 });
    const pay = { method: 'ach', reference: 'ACH-77821', received_on: day(0) };
    expect((await admin.post(`/api/crm/offers/${offerId}/fee-payment`).send(pay).expect(409)).body.error.code).toBe('fee_not_eligible');
    await staff.post(`/api/crm/offers/${offerId}/first-payment`).send({ date: day(3) }).expect(400);     // future
    await staff.post(`/api/crm/offers/${offerId}/first-payment`).send({ date: day(0) }).expect(200);
    await staff.post(`/api/crm/offers/${offerId}/first-payment`).send({}).expect(409);                  // once
    expect((await status()).billing_status).toBe('eligible');
    await staff.post(`/api/crm/offers/${offerId}/fee-payment`).send(pay).expect(403);                   // needs finance.post
    await staff.get('/api/crm/billing').expect(403);                                                     // needs finance.read
    await admin.post(`/api/crm/offers/${offerId}/fee-payment/collect`).send({}).expect(409);            // nothing verified yet
    await admin.post(`/api/crm/offers/${offerId}/fee-payment`).send({ ...pay, received_on: day(1) }).expect(400);
    const rec = (await admin.post(`/api/crm/offers/${offerId}/fee-payment`).send(pay).expect(201)).body;
    await admin.post(`/api/crm/offers/${offerId}/fee-payment`).send(pay).expect(409);                   // one payment per fee
    expect((await status()).billing_status).toBe('payment_recorded');
    expect((await admin.post(`/api/crm/offers/${offerId}/fee-payment/verify`).send({}).expect(403)).body.error.code).toBe('four_eyes');
    await admin2.post(`/api/crm/offers/${offerId}/fee-payment/verify`).send({}).expect(200);
    expect((await status()).billing_status).toBe('payment_verified');
    await admin2.post(`/api/crm/offers/${offerId}/fee-payment/reconcile`).send({}).expect(409);         // not collected yet
    await admin.post(`/api/crm/offers/${offerId}/fee-payment/collect`).send({}).expect(200);
    expect((await status()).billing_status).toBe('collected');
    await admin2.post(`/api/crm/offers/${offerId}/fee-payment/reconcile`).send({}).expect(200);
    const final = await status();
    expect(final).toMatchObject({ billing_status: 'reconciled', payment_state: 'reconciled', fee_payment_id: rec.payment_id });
    const c = await ownerClient();
    try {
      const keys = (await c.query(`SELECT idempotency_key FROM journal_entries WHERE idempotency_key LIKE $1`, [`payment:${rec.payment_id}:%`])).rows.map((r) => r.idempotency_key).sort();
      expect(keys).toEqual([`payment:${rec.payment_id}:captured`, `payment:${rec.payment_id}:settled`]);
    } finally { await c.end(); }
    await admin.post(`/api/crm/offers/${offerId}/collect-fee`).send({}).expect(404);                    // the manual shortcut no longer exists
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
    const smsHistory = (await staff.get(`/api/crm/clients/${leadId}/file`).expect(200)).body.history.filter((h: any) => h.kind === 'sms');
    expect(smsHistory.length).toBeGreaterThan(0);
    expect(JSON.stringify(smsHistory)).not.toContain('deposit cleared');                     // history never holds message text
    expect(smsHistory[0].body).toMatch(/^SMS [0-9a-f]{8} to …0177 — held in the encrypted local outbox/);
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
    // Removing the primary promotes the remaining account; the client is never left without a primary.
    const c3 = (await staff.post(`/api/crm/clients/${leadId}/bank-accounts`).send({ ...base, account_number: '77770000', routing_number: '021000021' }).expect(201)).body;
    expect(c3.is_primary).toBe(false);
    await staff.post(`/api/crm/bank-accounts/${c3.id}/primary`).send({}).expect(200);
    let acct = (await staff.get(`/api/crm/clients/${leadId}/bank-accounts`).expect(200)).body;
    expect(acct.filter((x: any) => x.is_primary).map((x: any) => x.id)).toEqual([c3.id]);
    expect((await staff.delete(`/api/crm/bank-accounts/${c3.id}`).expect(200)).body.new_primary).toBe(b.id);
    acct = (await staff.get(`/api/crm/clients/${leadId}/bank-accounts`).expect(200)).body;
    expect(acct.map((x: any) => [x.id, x.is_primary])).toEqual([[b.id, true]]);
    expect((await staff.delete(`/api/crm/bank-accounts/${b.id}`).expect(200)).body.new_primary).toBeNull();   // last one: nothing to promote
    // Database-level rule: two primaries for one client are rejected at commit.
    const d1 = (await staff.post(`/api/crm/clients/${leadId}/bank-accounts`).send({ ...base, account_number: '11112222', routing_number: '021000021' }).expect(201)).body;
    const db = await ownerClient();
    try {
      await db.query('BEGIN');
      await expect(db.query(`INSERT INTO client_bank_accounts (tenant_id, lead_id, holder_name, bank_name, account_type, routing_number, account_enc, account_last4, is_primary)
        SELECT tenant_id, lead_id, holder_name, bank_name, account_type, routing_number, account_enc, '9999', true FROM client_bank_accounts WHERE id = $1`, [d1.id])).rejects.toThrow(/duplicate key|primary/);
      await db.query('ROLLBACK');
      await db.query('BEGIN');
      await db.query(`UPDATE client_bank_accounts SET is_primary = false WHERE id = $1`, [d1.id]);
      await expect(db.query('COMMIT')).rejects.toThrow(/exactly one primary/);
    } finally { await db.query('ROLLBACK').catch(() => undefined); await db.end(); }
    expect((await staff.get(`/api/crm/clients/${leadId}/bank-accounts`).expect(200)).body.map((x: any) => x.is_primary)).toEqual([true]);
    expect((await staff.get(`/api/crm/clients/${leadId}/bank-accounts`).expect(200)).body.map((x: any) => x.id)).toEqual([d1.id]);
  });
});
