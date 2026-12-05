/** Applications & Case Management, CRM accounts and lead archiving — real PostgreSQL. */
import { describe, it, expect, beforeAll } from 'vitest';
import { getCtx, makeUser, ownerClient } from './helpers.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let admin: Agent, manager: Agent, staff: Agent, staff2: Agent, auditor: Agent, other: Agent;
let staffId: string; let slaType: any; let leadId: string;
const PDF = Buffer.from('%PDF-1.7\n%case doc\n%%EOF').toString('base64');
const full = { servicer: 'Example Servicing', federal_balance: 48250.5, loan_types: 'Direct', employer_type: 'Nonprofit 501(c)(3)', household_size: 3, annual_agi: 52000 };

beforeAll(async () => {
  ctx = await getCtx();
  admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  manager = (await makeUser(ctx.holdingsId, 'manager')).agent;
  const s = await makeUser(ctx.holdingsId, 'staff'); staff = s.agent;
  staff2 = (await makeUser(ctx.holdingsId, 'staff')).agent;
  auditor = (await makeUser(ctx.holdingsId, 'auditor')).agent;
  other = (await makeUser(ctx.demoId, 'tenant_admin')).agent;
  staffId = (await staff.get('/api/auth/me').expect(200)).body.user.id;
  slaType = (await staff.get('/api/cases/types').expect(200)).body.find((t: any) => t.key === 'student_loan_application');
  leadId = (await staff.post('/api/crm/leads').send({ first_name: 'Case', last_name: 'Applicant', email: 'case.applicant@cases.test' }).expect(201)).body.lead.id;
});

describe('Applications & cases', () => {
  let caseId: string;
  it('seeds validated application forms per business (Student Loan, MCA Financing)', async () => {
    const types = (await staff.get('/api/cases/types').expect(200)).body;
    expect(types.map((t: any) => t.key)).toEqual(expect.arrayContaining(['mca_financing_application', 'student_loan_application']));
    expect(slaType.business_name).toBe('Student Loans Solutions');
    expect(types.find((t: any) => t.key === 'mca_financing_application').business_name).toBe('MCA Financing');
  });

  it('administrators define new application forms; inactive forms cannot start new applications', async () => {
    await staff.post('/api/cases/types').send({ key: 'x_form', name: 'X', prefix: 'XX', fields: [{ key: 'a', label: 'A', type: 'text' }] }).expect(403);
    await admin.post('/api/cases/types').send({ key: 'bad', name: 'Bad', prefix: 'BD', fields: [{ key: 'c', label: 'C', type: 'select' }] }).expect(400);   // select needs options
    const t = (await admin.post('/api/cases/types').send({ key: 'auto_refinance', name: 'Auto Refinance Application', prefix: 'ARF',
      fields: [{ key: 'vehicle_year', label: 'Vehicle year', type: 'number', required: true }, { key: 'lender', label: 'Current lender', type: 'text' }] }).expect(201)).body;
    const c = (await staff.post('/api/cases').send({ case_type_id: t.id, data: { vehicle_year: 2021 } }).expect(201)).body;
    expect(c.case_number).toMatch(/^ARF-/);
    await admin.patch(`/api/cases/types/${t.id}`).send({ active: false }).expect(200);
    await staff.post('/api/cases').send({ case_type_id: t.id }).expect(400);
    await staff.get(`/api/cases/${c.id}`).expect(200);                                                  // existing applications unaffected
  });

  it('creates a draft with a case number, validates field types, rejects unknown fields', async () => {
    await staff.post('/api/cases').send({ case_type_id: slaType.id, lead_id: leadId, data: { federal_balance: 'lots' } }).expect(422);
    await staff.post('/api/cases').send({ case_type_id: slaType.id, lead_id: leadId, data: { ssn: '123-45-6789' } }).expect(422);
    await staff.post('/api/cases').send({ case_type_id: slaType.id, lead_id: leadId, data: { federal_balance: 10.555 } }).expect(422);   // more than 2 decimals
    await staff.post('/api/cases').send({ case_type_id: slaType.id, lead_id: leadId, data: { loan_types: 'Imaginary' } }).expect(422);
    const r = await staff.post('/api/cases').send({ case_type_id: slaType.id, lead_id: leadId, data: { servicer: 'Example Servicing' } }).expect(201);
    caseId = r.body.id;
    expect(r.body.case_number).toMatch(/^SLA-\d{4}-\d{6}$/); expect(r.body.status).toBe('draft'); expect(r.body.assignee_user_id).toBe(staffId);
  });

  it('cannot submit until every required field is valid; then saves and survives a re-read', async () => {
    const e = await staff.post(`/api/cases/${caseId}/status`).send({ to: 'submitted' }).expect(422);
    expect(Object.keys(e.body.error.details.fields)).toEqual(expect.arrayContaining(['federal_balance', 'loan_types', 'employer_type', 'household_size', 'annual_agi']));
    await staff.patch(`/api/cases/${caseId}`).send({ data: full }).expect(200);
    await staff.post(`/api/cases/${caseId}/status`).send({ to: 'submitted' }).expect(200);
    const d = (await staff.get(`/api/cases/${caseId}`).expect(200)).body;
    expect(d.case.data).toMatchObject(full); expect(d.case.status).toBe('submitted');
    await staff.patch(`/api/cases/${caseId}`).send({ data: { household_size: null } }).expect(422);   // required fields stay required after submission
  });

  it('enforces the state machine; approve/decline are never direct transitions', async () => {
    await staff.post(`/api/cases/${caseId}/status`).send({ to: 'approved' }).expect(409);
    await staff.post(`/api/cases/${caseId}/status`).send({ to: 'closed' }).expect(409);
    await staff.post(`/api/cases/${caseId}/decision-request`).send({ decision: 'approved', reason: 'not yet in review' }).expect(409);
    await staff.post(`/api/cases/${caseId}/status`).send({ to: 'in_review' }).expect(200);
    await staff.post(`/api/cases/${caseId}/status`).send({ to: 'pending_documents', note: 'Need tax return' }).expect(200);
    await staff.post(`/api/cases/${caseId}/status`).send({ to: 'in_review' }).expect(200);
  });

  it('documents: content-verified, encrypted, listed on the case and in its history', async () => {
    await staff.post(`/api/cases/${caseId}/documents`).send({ name: 'fake.pdf', mime: 'application/pdf', content_base64: Buffer.from('MZ not a pdf').toString('base64') }).expect(415);
    const d = await staff.post(`/api/cases/${caseId}/documents`).send({ name: 'tax-return.pdf', mime: 'application/pdf', content_base64: PDF }).expect(201);
    const c = (await staff.get(`/api/cases/${caseId}`).expect(200)).body;
    expect(c.documents.map((x: any) => x.id)).toContain(d.body.id);
    expect(c.events.some((e: any) => e.kind === 'document' && e.body === 'tax-return.pdf')).toBe(true);
  });

  it('assignment only to active users of this tenant who can work cases', async () => {
    const otherUser = (await other.get('/api/auth/me').expect(200)).body.user.id;
    await manager.post(`/api/cases/${caseId}/assign`).send({ user_id: otherUser }).expect(400);
    const audId = (await auditor.get('/api/auth/me').expect(200)).body.user.id;
    await manager.post(`/api/cases/${caseId}/assign`).send({ user_id: audId }).expect(400);            // read-only role
    await manager.post(`/api/cases/${caseId}/assign`).send({ user_id: staffId }).expect(200);
  });

  it('four-eyes decision: staff requests, requester cannot approve, staff cannot decide, manager approves', async () => {
    const r = await staff.post(`/api/cases/${caseId}/decision-request`).send({ decision: 'approved', reason: 'Eligible; documents complete' }).expect(201);
    await staff.post(`/api/cases/${caseId}/decision-request`).send({ decision: 'approved', reason: 'again' }).expect(409);   // one pending at a time
    await staff2.post(`/api/approvals/${r.body.approval_id}/decide`).send({ decision: 'approved' }).expect(403);           // lacks cases.decide
    const ids = async (agent: typeof staff) => (await agent.get('/api/approvals').expect(200)).body.map((a: any) => a.id);
    expect(await ids(staff)).toContain(r.body.approval_id);       // requester sees their own request
    expect(await ids(staff2)).not.toContain(r.body.approval_id);  // staff without approval authority cannot browse others' requests
    expect(await ids(manager)).toContain(r.body.approval_id);     // deciders see the queue
    await manager.post(`/api/approvals/${r.body.approval_id}/decide`).send({ decision: 'approved' }).expect(200);
    const c = (await staff.get(`/api/cases/${caseId}`).expect(200)).body;
    expect(c.case).toMatchObject({ status: 'approved', decision: 'approved', decision_reason: 'Eligible; documents complete' });
    expect(c.events.map((e: any) => e.kind)).toEqual(expect.arrayContaining(['created', 'fields_updated', 'status_change', 'document', 'assigned', 'decision_requested', 'decision']));
    await staff.patch(`/api/cases/${caseId}`).send({ data: { notes: 'late edit' } }).expect(409);      // decided cases are frozen
    const lead = (await staff.get(`/api/crm/leads/${leadId}`).expect(200)).body;
    expect(JSON.stringify(lead)).toContain('approved');
  });

  it('a manager who requested a decision cannot approve it themselves', async () => {
    const c = (await manager.post('/api/cases').send({ case_type_id: slaType.id, data: full }).expect(201)).body;
    await manager.post(`/api/cases/${c.id}/status`).send({ to: 'submitted' }).expect(200);
    await manager.post(`/api/cases/${c.id}/status`).send({ to: 'in_review' }).expect(200);
    const r = await manager.post(`/api/cases/${c.id}/decision-request`).send({ decision: 'declined', reason: 'Income above threshold' }).expect(201);
    await manager.post(`/api/approvals/${r.body.approval_id}/decide`).send({ decision: 'approved' }).expect(403);
    await admin.post(`/api/approvals/${r.body.approval_id}/decide`).send({ decision: 'rejected', reason: 'Recheck income' }).expect(200);
    const d = (await manager.get(`/api/cases/${c.id}`).expect(200)).body;
    expect(d.case.status).toBe('in_review');                                                            // rejected request leaves the case open
    expect(d.events.at(-1).body).toContain('Recheck income');
  });

  it('case history is append-only in the database', async () => {
    const o = await ownerClient();
    try { await expect(o.query(`UPDATE case_events SET body = 'tampered' WHERE case_id = $1`, [caseId])).rejects.toThrow(/append-only/); } finally { await o.end(); }
  });

  it('permissions and tenant isolation', async () => {
    await auditor.get(`/api/cases/${caseId}`).expect(200);
    await auditor.post('/api/cases').send({ case_type_id: slaType.id }).expect(403);
    await other.get(`/api/cases/${caseId}`).expect(404);
    expect((await other.get('/api/cases').expect(200)).body).toHaveLength(0);
    await other.post('/api/cases').send({ case_type_id: slaType.id }).expect(400);                     // another tenant's case type is invisible
    await staff.post('/api/cases').send({ case_type_id: slaType.id, lead_id: (await other.post('/api/crm/leads').send({ first_name: 'Foreign' }).expect(201)).body.lead.id }).expect(400);
  });

  it('list filters: status, assignee=me, search', async () => {
    const mine = (await staff.get('/api/cases?assignee=me').expect(200)).body;
    expect(mine.every((c: any) => c.assignee_user_id === staffId)).toBe(true);
    expect((await staff.get('/api/cases?status=approved').expect(200)).body.every((c: any) => c.status === 'approved')).toBe(true);
    expect((await staff.get('/api/cases?q=Applicant').expect(200)).body.some((c: any) => c.id === caseId)).toBe(true);
  });
});

describe('Customer portal access to applications', () => {
  it('a customer sees and uploads to their OWN applications only', async () => {
    const inv = (await manager.post('/api/portal/invites').send({ lead_id: leadId }).expect(201)).body;
    const token = inv.activation_link.split('/portal/activate/')[1];
    const { default: request } = await import('supertest');
    await request(ctx.app).post(`/api/portal-activate/${token}`).send({ password: 'Customer-Case-Pass-1' }).expect(200);
    const cust = request.agent(ctx.app); await cust.post('/api/auth/login').send({ email: 'case.applicant@cases.test', password: 'Customer-Case-Pass-1' }).expect(200);
    const mine = (await cust.get('/api/portal/customer/cases').expect(200)).body;
    expect(mine).toHaveLength(1); expect(mine[0].status).toBe('approved');
    expect(JSON.stringify(mine)).not.toContain('Eligible; documents complete');                         // staff reasoning is not exposed
    const otherLead = (await staff.post('/api/crm/leads').send({ first_name: 'Neighbour', email: 'neighbour@cases.test' }).expect(201)).body.lead.id;
    const theirs = (await staff.post('/api/cases').send({ case_type_id: slaType.id, lead_id: otherLead }).expect(201)).body.id;
    await cust.post(`/api/portal/customer/cases/${theirs}/documents`).send({ name: 'x.pdf', mime: 'application/pdf', content_base64: PDF }).expect(404);
    await cust.get(`/api/cases/${theirs}`).expect(403);
    await cust.patch('/api/portal/customer/profile').send({ phone: '+1 555 010 2020' }).expect(200);
    expect((await staff.get(`/api/crm/leads/${leadId}`).expect(200)).body.lead?.phone ?? (await staff.get(`/api/crm/leads/${leadId}`)).body.phone).toBe('+1 555 010 2020');
  });
});

describe('CRM accounts and archiving', () => {
  it('accounts: create, duplicate protection, link contacts, update, archive', async () => {
    const a = (await staff.post('/api/crm/accounts').send({ name: 'Acme Holdings', industry: 'Logistics' }).expect(201)).body;
    await staff.post('/api/crm/accounts').send({ name: 'acme holdings' }).expect(409);
    await staff.patch(`/api/crm/leads/${leadId}`).send({ account_id: a.id }).expect(200);
    const d = (await staff.get(`/api/crm/accounts/${a.id}`).expect(200)).body;
    expect(d.contacts.map((c: any) => c.id)).toContain(leadId);
    await staff.patch(`/api/crm/accounts/${a.id}`).send({ website: 'https://acme.example' }).expect(200);
    await staff.patch(`/api/crm/accounts/${a.id}`).send({ status: 'archived' }).expect(200);
    expect((await staff.get('/api/crm/accounts').expect(200)).body.some((x: any) => x.id === a.id)).toBe(false);
    expect((await staff.get('/api/crm/accounts?status=archived').expect(200)).body.some((x: any) => x.id === a.id)).toBe(true);
  });

  it('forged cross-tenant references are rejected even though foreign keys ignore RLS', async () => {
    const foreignAcct = (await other.post('/api/crm/accounts').send({ name: 'Foreign Co' }).expect(201)).body.id;
    const foreignUser = (await other.get('/api/auth/me').expect(200)).body.user.id;
    await staff.patch(`/api/crm/leads/${leadId}`).send({ account_id: foreignAcct }).expect(400);
    await staff.patch(`/api/crm/leads/${leadId}`).send({ owner_user_id: foreignUser }).expect(400);
    await staff.post('/api/crm/leads').send({ first_name: 'X', account_id: foreignAcct }).expect(400);
    await staff.post('/api/crm/accounts').send({ name: 'Owned Elsewhere', owner_user_id: foreignUser }).expect(400);
  });

  it('archived leads leave the working list, keep history, and can be restored', async () => {
    const l = (await staff.post('/api/crm/leads').send({ first_name: 'Archive', last_name: 'Me' }).expect(201)).body.lead.id;
    await staff.post(`/api/crm/leads/${l}/archive`).send({ archived: true, reason: 'Duplicate inquiry' }).expect(200);
    expect((await staff.get('/api/crm/leads?limit=500').expect(200)).body.some((x: any) => x.id === l)).toBe(false);
    expect((await staff.get('/api/crm/leads?archived=true&limit=500').expect(200)).body.some((x: any) => x.id === l)).toBe(true);
    await staff.post(`/api/crm/leads/${l}/archive`).send({ archived: false }).expect(200);
    expect((await staff.get('/api/crm/leads?limit=500').expect(200)).body.some((x: any) => x.id === l)).toBe(true);
    await auditor.post(`/api/crm/leads/${l}/archive`).send({ archived: true }).expect(403);
  });
});
