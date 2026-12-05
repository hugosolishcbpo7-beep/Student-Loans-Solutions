/** Client File: identity protection, debts, budget, enrollment, settlements, consumer portal — real PostgreSQL. */
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { getCtx, makeUser, ownerClient, lastOutboxBody } from './helpers.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let admin: Agent, manager: Agent, staff: Agent, other: Agent, customer: Agent;
let leadId: string;

const newLead = async (agent: Agent, first: string, email?: string) =>
  (await agent.post('/api/crm/leads').send({ first_name: first, last_name: 'Client', ...(email ? { email } : {}) }).expect(201)).body.lead;
const file = async (agent: Agent, id = leadId) => (await agent.get(`/api/crm/clients/${id}/file`).expect(200)).body;
const AUTH = { authorization_method: 'recorded_call', authorization_reference: 'Call 2027-03-01 rec #8812' };

beforeAll(async () => {
  ctx = await getCtx();
  admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  manager = (await makeUser(ctx.holdingsId, 'manager')).agent;
  staff = (await makeUser(ctx.holdingsId, 'staff')).agent;
  other = (await makeUser(ctx.demoId, 'tenant_admin')).agent;
  leadId = (await newLead(staff, 'Maria', 'maria.file@clients.test')).id;
});

describe('Client File — identity', () => {
  it('assigns sequential per-tenant client numbers (CL-0001 style)', async () => {
    const a = await file(staff);
    expect(a.client.client_no).toMatch(/^CL-\d{4,}$/);
    const b = await newLead(staff, 'Next');
    expect((await file(staff, b.id)).client.client_seq).toBe(a.client.client_seq + 1);
  });

  it('stores the SSN encrypted, shows only the last 4, and audits every full reveal', async () => {
    await staff.patch(`/api/crm/clients/${leadId}/profile`).send({ ssn: '123-45-6789', dob: '1990-04-12', file_type: 'debt_settlement', city: 'San Diego', state: 'ca', postal_code: '92101' }).expect(200);
    const f = await file(staff);
    expect(f.client.ssn_masked).toBe('***-**-6789');
    expect(f.client).not.toHaveProperty('ssn_enc');
    expect(JSON.stringify(f)).not.toContain('123456789');
    expect(f.client.state).toBe('CA');
    const c = await ownerClient();
    try {
      const raw = (await c.query(`SELECT ssn_enc FROM leads WHERE id = $1`, [leadId])).rows[0].ssn_enc;
      expect(raw).not.toContain('6789'); expect(raw.length).toBeGreaterThan(20);
    } finally { await c.end(); }
    await staff.post(`/api/crm/clients/${leadId}/ssn/reveal`).send({ reason: 'verify identity' }).expect(403);   // staff lacks crm.pii
    await manager.post(`/api/crm/clients/${leadId}/ssn/reveal`).send({}).expect(400);                          // a reason is required
    const r = await manager.post(`/api/crm/clients/${leadId}/ssn/reveal`).send({ reason: 'Servicer identity verification call' }).expect(200);
    expect(r.body.ssn).toBe('123-45-6789');
    expect(r.headers['cache-control']).toBe('no-store');
    const c2 = await ownerClient();
    try {
      expect((await c2.query(`SELECT count(*)::int n FROM audit_log WHERE action = 'crm.pii.ssn_revealed' AND target_id = $1`, [leadId])).rows[0].n).toBe(1);
    } finally { await c2.end(); }
    await staff.patch(`/api/crm/clients/${leadId}/profile`).send({ ssn: '12345' }).expect(400);
  });

  it('secondary assignment accepts only active users of the same tenant; unknown profile fields are rejected', async () => {
    const otherUser = (await other.get('/api/auth/me').expect(200)).body.user.id;
    await staff.patch(`/api/crm/clients/${leadId}/profile`).send({ secondary_owner_user_id: otherUser }).expect(400);
    const mgrId = (await manager.get('/api/auth/me').expect(200)).body.user.id;
    await staff.patch(`/api/crm/clients/${leadId}/profile`).send({ secondary_owner_user_id: mgrId }).expect(200);
    expect((await file(staff)).client.secondary_owner_user_id).toBe(mgrId);
    await staff.patch(`/api/crm/clients/${leadId}/profile`).send({ tenant_id: ctx.demoId }).expect(400);
  });

  it('another tenant cannot see or change the client file (RLS)', async () => {
    await other.get(`/api/crm/clients/${leadId}/file`).expect(404);
    await other.patch(`/api/crm/clients/${leadId}/profile`).send({ city: 'X' }).expect(404);
  });
});

describe('Client File — debts, budget, enrollment, settlements', () => {
  let card: any, medical: any, federal: any, enrollmentId: string;

  it('never accepts full account numbers; records student-loan detail', async () => {
    await staff.post(`/api/crm/clients/${leadId}/debts`).send({ kind: 'credit_card', creditor_name: 'Example Bank', account_last4: '4111111111111111', current_balance_minor: 100000 }).expect(400);
    card = (await staff.post(`/api/crm/clients/${leadId}/debts`).send({ kind: 'credit_card', creditor_name: 'Example Bank', account_last4: '1111', current_balance_minor: 1_000_000, apr_bp: 2499 }).expect(201)).body;
    medical = (await staff.post(`/api/crm/clients/${leadId}/debts`).send({ kind: 'medical', creditor_name: 'Mercy Clinic', current_balance_minor: 400_000 }).expect(201)).body;
    federal = (await staff.post(`/api/crm/clients/${leadId}/debts`).send({ kind: 'student_loan_federal', creditor_name: 'US Dept of Education', servicer: 'Example Servicing',
      loan_program: 'direct_unsubsidized', repayment_plan: 'income_driven', loan_status: 'forbearance', current_balance_minor: 3_200_000 }).expect(201)).body;
    const f = await file(staff);
    expect(f.totals).toMatchObject({ debts: 3, total_balance_minor: 4_600_000, student_loans: 1 });
    expect(f.history.some((h: any) => h.kind === 'debt' && h.body.includes('Example Bank (…1111)'))).toBe(true);
  });

  it('enrollment requires a budget that can afford the deposit, and builds a month-end-safe deposit schedule', async () => {
    const plan = { program: 'debt_settlement', term_months: 24, first_deposit_date: '2027-01-31', monthly_deposit_minor: 50_000, fee_bp: 2500, debt_ids: [card.id, medical.id] };
    expect((await staff.post(`/api/crm/clients/${leadId}/enrollment`).send(plan).expect(422)).body.error.code).toBe('not_affordable');   // no budget yet
    await staff.post(`/api/crm/clients/${leadId}/budget`).send({ direction: 'income', category: 'wages', label: 'Salary', amount_minor: 400_000 }).expect(201);
    await staff.post(`/api/crm/clients/${leadId}/budget`).send({ direction: 'income', category: 'housing', label: 'Wrong', amount_minor: 1 }).expect(400);
    const b = (await staff.post(`/api/crm/clients/${leadId}/budget`).send({ direction: 'expense', category: 'housing', label: 'Rent', amount_minor: 380_000 }).expect(201)).body;
    expect(b.net_minor).toBe(20_000);
    expect((await staff.post(`/api/crm/clients/${leadId}/enrollment`).send(plan).expect(422)).body.error.message).toContain('exceeds');
    await staff.delete(`/api/crm/budget/${b.items.find((i: any) => i.label === 'Rent').id}`).expect(200);
    await staff.post(`/api/crm/clients/${leadId}/budget`).send({ direction: 'expense', category: 'housing', label: 'Rent', amount_minor: 250_000 }).expect(201);
    await staff.post(`/api/crm/clients/${leadId}/enrollment`).send({ ...plan, debt_ids: [card.id, '00000000-0000-4000-8000-000000000000'] }).expect(400);
    const e = (await staff.post(`/api/crm/clients/${leadId}/enrollment`).send(plan).expect(201)).body;
    enrollmentId = e.id;
    expect(e).toMatchObject({ status: 'draft', enrolled_debt_minor: 1_400_000 });
    await staff.post(`/api/crm/clients/${leadId}/enrollment`).send(plan).expect(409);   // one open enrollment per client
    const f = await file(staff);
    expect(f.deposits).toHaveLength(24);
    const due = (d: any) => String(d.due_date).slice(0, 10);
    expect(f.deposits.slice(0, 3).map(due)).toEqual(['2027-01-31', '2027-02-28', '2027-03-31']);   // month-end clamping, no drift
    expect(f.debts.find((d: any) => d.id === card.id)).toMatchObject({ status: 'enrolled', enrolled_balance_minor: 1_000_000 });
    expect(f.debts.find((d: any) => d.id === federal.id).status).toBe('pending_review');
  });

  it('settlement acceptance needs an active program, enough projected savings, and recorded client authorization; the fee is earned only then', async () => {
    // Fee = 25% of the $10,000 enrolled balance = $2,500. First payment $4,500/3 = $1,500 → $4,000 must be saved by the first payment date.
    const early = (await staff.post(`/api/crm/debts/${card.id}/offers`).send({ amount_minor: 450_000, installments: 3, first_payment_date: '2027-03-15' }).expect(201)).body;
    await staff.post(`/api/crm/debts/${federal.id}/offers`).send({ amount_minor: 100, first_payment_date: '2027-03-15' }).expect(409);     // not enrolled
    await staff.post(`/api/crm/debts/${card.id}/offers`).send({ amount_minor: 2_000_000, first_payment_date: '2027-03-15' }).expect(400);  // above balance
    expect((await file(staff)).debts.find((d: any) => d.id === card.id).status).toBe('in_negotiation');

    expect((await staff.post(`/api/crm/offers/${early.id}/accept`).send(AUTH).expect(409)).body.error.code).toBe('enrollment_not_active');
    await staff.post(`/api/crm/offers/${early.id}/accept`).send({ authorization_method: 'portal', authorization_reference: 'xyz' }).expect(400);   // staff cannot claim portal consent
    await staff.post(`/api/crm/enrollments/${enrollmentId}/activate`).send({}).expect(200);

    const f1 = await file(staff);
    expect(f1.offers.find((o: any) => o.id === early.id).funding).toMatchObject({ fee_minor: 250_000, required_minor: 400_000, projected_minor: 100_000, covered: false, savings_pct_of_balance: 55 });
    expect((await staff.post(`/api/crm/offers/${early.id}/accept`).send(AUTH).expect(409)).body.error.code).toBe('insufficient_savings');

    await staff.post(`/api/crm/deposits/${f1.deposits[0].id}/status`).send({ status: 'cleared' }).expect(403);   // money movement needs finance.post
    await admin.post(`/api/crm/deposits/${f1.deposits[0].id}/status`).send({ status: 'cleared' }).expect(200);
    await admin.post(`/api/crm/deposits/${f1.deposits[0].id}/status`).send({ status: 'returned' }).expect(409);

    // Same terms, first payment in December: Jan–Nov deposits ($5,500) cover the $4,000 requirement.
    const late = (await staff.post(`/api/crm/debts/${card.id}/offers`).send({ amount_minor: 450_000, installments: 3, first_payment_date: '2027-12-15' }).expect(201)).body;
    const ok = (await staff.post(`/api/crm/offers/${late.id}/accept`).send(AUTH).expect(200)).body;
    expect(ok).toMatchObject({ status: 'accepted', fee_minor: 250_000, client_authorization_method: 'recorded_call' });
    expect(ok.client_authorized_by).toContain('rec #8812');
    const f2 = await file(staff);
    expect(f2.offers.find((o: any) => o.id === early.id).status).toBe('withdrawn');   // competing offers close automatically
    expect(f2.debts.find((d: any) => d.id === card.id).status).toBe('settled');
    expect(f2.savings).toMatchObject({ cleared_minor: 50_000, fees_earned_minor: 250_000, committed_minor: 700_000 });
    await staff.patch(`/api/crm/debts/${card.id}`).send({ current_balance_minor: 1 }).expect(409);   // settled debts are frozen
    await staff.post(`/api/crm/offers/${late.id}/accept`).send(AUTH).expect(409);
    expect(f2.history.some((h: any) => h.kind === 'settlement' && h.body.includes('fee $2,500.00'))).toBe(true);
  });

  it('alerts and per-user favourites', async () => {
    const a = (await staff.post(`/api/crm/clients/${leadId}/alerts`).send({ body: 'Client prefers calls after 5pm', severity: 'warning' }).expect(201)).body;
    expect((await file(staff)).alerts.map((x: any) => x.id)).toContain(a.id);
    await staff.post(`/api/crm/alerts/${a.id}/dismiss`).send({}).expect(200);
    await staff.post(`/api/crm/alerts/${a.id}/dismiss`).send({}).expect(404);
    await staff.put(`/api/crm/clients/${leadId}/favorite`).send({ favorite: true }).expect(200);
    expect((await staff.get('/api/crm/favorites').expect(200)).body.map((x: any) => x.id)).toContain(leadId);
    expect((await file(staff)).favorite).toBe(true);
    expect((await file(manager)).favorite).toBe(false);
  });
});

describe('Debt validation files', () => {
  const daysAgo = (n: number) => new Date(Date.now() - n * 864e5).toISOString().slice(0, 10);
  it('tracks the request, the derived 30-day window, the response, and lapses only after the window closes', async () => {
    const l = await newLead(staff, 'Validation');
    await staff.patch(`/api/crm/clients/${l.id}/profile`).send({ file_type: 'debt_validation' }).expect(200);
    const old = (await staff.post(`/api/crm/clients/${l.id}/debts`).send({ kind: 'collection', creditor_name: 'Original Card Co', collector_name: 'ABC Recovery', current_balance_minor: 250_000 }).expect(201)).body;
    const fresh = (await staff.post(`/api/crm/clients/${l.id}/debts`).send({ kind: 'medical', creditor_name: 'City Hospital', current_balance_minor: 90_000 }).expect(201)).body;
    const tomorrow = new Date(Date.now() + 864e5).toISOString().slice(0, 10);

    await staff.post(`/api/crm/debts/${old.id}/validation`).send({ action: 'response', result: 'validated' }).expect(409);   // nothing requested yet
    await staff.post(`/api/crm/debts/${old.id}/validation`).send({ action: 'request', date: tomorrow }).expect(400);
    const r = (await staff.post(`/api/crm/debts/${old.id}/validation`).send({ action: 'request', date: daysAgo(40), notes: 'Certified mail 9407' }).expect(200)).body;
    expect(r.validation_status).toBe('requested');
    expect(String(r.validation_due_on).slice(0, 10)).toBe(daysAgo(10));                                              // requested + 30 days
    await staff.post(`/api/crm/debts/${old.id}/validation`).send({ action: 'request' }).expect(409);                   // already open
    await staff.post(`/api/crm/debts/${old.id}/validation`).send({ action: 'response', result: 'validated', date: daysAgo(41) }).expect(400);   // before request

    await staff.post(`/api/crm/debts/${fresh.id}/validation`).send({ action: 'request' }).expect(200);
    expect((await staff.post(`/api/crm/debts/${fresh.id}/validation`).send({ action: 'no_response' }).expect(409)).body.error.message).toContain('open until');

    const f1 = await file(staff, l.id);
    expect(f1.validation).toMatchObject({ requested: 2, overdue: 1 });
    expect(f1.client.file_type).toBe('debt_validation');

    await staff.post(`/api/crm/debts/${old.id}/validation`).send({ action: 'no_response' }).expect(200);             // window closed 10 days ago
    await staff.post(`/api/crm/debts/${fresh.id}/validation`).send({ action: 'response', result: 'not_validated', notes: 'Collector could not produce the contract' }).expect(200);
    const f2 = await file(staff, l.id);
    expect(f2.validation).toMatchObject({ requested: 0, overdue: 0, not_validated: 2 });
    expect(f2.debts.find((d: any) => d.id === fresh.id).validation_notes).toContain('could not produce');
    expect(f2.history.filter((h: any) => h.body.startsWith('Validation requested') || h.body.startsWith('No validation response') || h.body.startsWith('Validation response')).length).toBe(4);
    await staff.post(`/api/crm/debts/${old.id}/validation`).send({ action: 'request' }).expect(200);                    // can re-request after a lapse
    await other.post(`/api/crm/debts/${old.id}/validation`).send({ action: 'no_response' }).expect(404);              // other tenant
  });

  it('portfolio views roll up creditors, enrollments and settlements across clients (tenant-scoped)', async () => {
    const cred = (await staff.get('/api/crm/portfolio/creditors').expect(200)).body;
    const bank = cred.find((c: any) => c.creditor_name === 'Example Bank');
    expect(bank).toMatchObject({ settled: 1, avg_reduction_pct: 55 });
    const enr = (await staff.get('/api/crm/portfolio/enrollments?status=active').expect(200)).body;
    expect(enr.some((e: any) => e.lead_id === leadId && e.cleared === 1 && e.client_no.startsWith('CL-'))).toBe(true);
    expect((await staff.get('/api/crm/portfolio/settlements?status=accepted').expect(200)).body.some((o: any) => o.creditor_name === 'Example Bank')).toBe(true);
    await staff.get('/api/crm/portfolio/settlements?status=bogus').expect(400);
    expect((await other.get('/api/crm/portfolio/creditors').expect(200)).body.some((c: any) => c.creditor_name === 'Example Bank')).toBe(false);
  });

  it('company assignment accepts only businesses of this tenant', async () => {
    const otherBiz = (await other.get('/api/tenant/structure').expect(200)).body.businesses[0];
    if (otherBiz) await staff.patch(`/api/crm/clients/${leadId}/profile`).send({ business_id: otherBiz.id }).expect(400);
    const mine = (await staff.get('/api/tenant/structure').expect(200)).body.businesses[0];
    await staff.patch(`/api/crm/clients/${leadId}/profile`).send({ business_id: mine.id }).expect(200);
    expect((await file(staff)).client.business_id).toBe(mine.id);
  });

  it('the client file returns linked documents, agreements, campaign and portal status', async () => {
    const f = await file(staff);
    expect(f).toHaveProperty('documents'); expect(f).toHaveProperty('agreements');
    expect(f.client).toHaveProperty('campaign_name'); expect(typeof f.client.has_portal).toBe('boolean');
  });
});

describe('Consumer portal — own program, approve own settlement', () => {
  let medicalOffer: any; let strangerOffer: any;
  beforeAll(async () => {
    const inv = (await admin.post('/api/portal/invites').send({ lead_id: leadId }).expect(201)).body;
    const token = inv.activation_link.split('/portal/activate/')[1];
    expect(await lastOutboxBody('maria.file@clients.test')).toContain('/portal/activate/');
    await request(ctx.app).post(`/api/portal-activate/${token}`).send({ password: 'Maria-Portal-Password-2027' }).expect(200);
    customer = request.agent(ctx.app);
    await customer.post('/api/auth/login').send({ email: 'maria.file@clients.test', password: 'Maria-Portal-Password-2027' }).expect(200);
    const medical = (await file(staff)).debts.find((d: any) => d.kind === 'medical');
    // Needs $1,200 + $1,000 fee on top of the $7,000 already committed → 19 deposits ($9,500), i.e. through 2028-07-31.
    medicalOffer = (await staff.post(`/api/crm/debts/${medical.id}/offers`).send({ amount_minor: 120_000, first_payment_date: '2028-08-15', notes: 'INTERNAL: creditor rep would go to 25%' }).expect(201)).body;
    const s = await newLead(staff, 'Stranger');
    await staff.post(`/api/crm/clients/${s.id}/budget`).send({ direction: 'income', category: 'wages', label: 'Pay', amount_minor: 900_000 }).expect(201);
    const sd = (await staff.post(`/api/crm/clients/${s.id}/debts`).send({ kind: 'credit_card', creditor_name: 'Other Bank', current_balance_minor: 300_000 }).expect(201)).body;
    await staff.post(`/api/crm/clients/${s.id}/enrollment`).send({ program: 'debt_settlement', term_months: 12, first_deposit_date: '2027-01-15', monthly_deposit_minor: 30_000, fee_bp: 2000, debt_ids: [sd.id] }).expect(201);
    strangerOffer = (await staff.post(`/api/crm/debts/${sd.id}/offers`).send({ amount_minor: 100_000, first_payment_date: '2027-06-15' }).expect(201)).body;
  });

  it('customer sees their program without internal notes or SSN, and cannot reach staff client-file APIs', async () => {
    const p = (await customer.get('/api/portal/customer/program').expect(200)).body;
    expect(p.client_no).toMatch(/^CL-/);
    expect(p.enrollment).toMatchObject({ status: 'active', term_months: 24 });
    expect(p.deposits).toHaveLength(24);
    expect(p.saved_minor).toBe(50_000);
    expect(p.offers.map((o: any) => o.id)).toContain(medicalOffer.id);
    const s = JSON.stringify(p);
    expect(s).not.toContain('INTERNAL'); expect(s).not.toContain('6789'); expect(s).not.toContain('Other Bank');
    for (const path of [`/api/crm/clients/${leadId}/file`, '/api/crm/favorites']) expect((await customer.get(path)).status).toBe(403);
  });

  it("customer approves their own offer (recorded as portal authorization) but never someone else's", async () => {
    await customer.post(`/api/portal/customer/offers/${strangerOffer.id}/approve`).send({ confirm: true }).expect(404);
    await customer.post(`/api/portal/customer/offers/${medicalOffer.id}/approve`).send({}).expect(400);   // explicit confirmation required
    const r = (await customer.post(`/api/portal/customer/offers/${medicalOffer.id}/approve`).send({ confirm: true }).expect(200)).body;
    expect(r).toMatchObject({ status: 'accepted', fee_minor: 100_000 });   // 25% of the $4,000 enrolled medical balance
    const f = await file(staff);
    expect(f.offers.find((x: any) => x.id === medicalOffer.id)).toMatchObject({ client_authorization_method: 'portal' });
    expect(f.history.some((h: any) => h.kind === 'settlement' && h.actor_type === 'customer')).toBe(true);
  });
});
