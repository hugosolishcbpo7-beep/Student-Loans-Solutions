/** Public intake (replaces the website's PocketBase lead collection) — real PostgreSQL. */
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { getCtx, makeUser, ownerClient } from './helpers.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let ctx: Awaited<ReturnType<typeof getCtx>>; let admin: Agent, staff: Agent, other: Agent; let key: string; let keyId: string;
const good = { name: 'Rosa Maria Diaz', email: 'Rosa.Intake@example.test', phone: '619-555-0150', loan_type: 'Federal', balance: '$25,000–$50,000', employment: 'Education', message: 'Teacher, 8 years of payments.', consent: true };

beforeAll(async () => {
  ctx = await getCtx();
  admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  staff = (await makeUser(ctx.holdingsId, 'staff')).agent;
  other = (await makeUser(ctx.demoId, 'tenant_admin')).agent;
});

describe('Intake keys', () => {
  it('only tenant managers create keys; the plaintext is returned once and stored only as a hash', async () => {
    const all = (await admin.get('/api/tenant/structure').expect(200)).body.businesses;
    const biz = all.find((b: any) => b.name === 'Student Loans Solutions') ?? all[0];
    await staff.post('/api/tenant/intake-keys').send({ business_id: biz.id, label: 'Website' }).expect(403);
    const k = (await admin.post('/api/tenant/intake-keys').send({ business_id: biz.id, label: 'studentloanssolutions.com', file_type: 'student_loan' }).expect(201)).body;
    expect(k.key).toMatch(/^aik_/); key = k.key; keyId = k.id;
    const list = (await admin.get('/api/tenant/intake-keys').expect(200)).body;
    expect(JSON.stringify(list)).not.toContain(key);
    expect(list.find((x: any) => x.id === keyId)).toMatchObject({ key_prefix: key.slice(0, 10), business_name: biz.name });
    const c = await ownerClient();
    try { expect(JSON.stringify((await c.query(`SELECT * FROM intake_keys WHERE id = $1`, [keyId])).rows[0])).not.toContain(key); } finally { await c.end(); }
    expect((await other.get('/api/tenant/intake-keys').expect(200)).body.some((x: any) => x.id === keyId)).toBe(false);
  });
});

describe('Public inquiries', () => {
  const post = (body: unknown, auth?: string) => { const r = request(ctx.app).post('/api/public/intake/inquiries'); return (auth ? r.set('Authorization', auth) : r).send(body as object); };
  it('rejects missing or invalid keys and invalid payloads without creating anything', async () => {
    await post(good).expect(401);
    await post(good, 'Bearer aik_not-a-real-key-000000000000000').expect(401);
    await post({ ...good, consent: false }, `Bearer ${key}`).expect(400);
    await post({ ...good, email: 'nope' }, `Bearer ${key}`).expect(400);
    await post({ ...good, tenant_id: ctx.demoId }, `Bearer ${key}`).expect(400);   // unknown fields refused
  });

  it("creates a CRM lead in the key's business, then attaches a repeat inquiry to the same client", async () => {
    const r = await post(good, `Bearer ${key}`).expect(201);
    expect(r.body).toEqual({ ok: true, received: true });                          // no internal identifiers
    const leads = (await staff.get('/api/crm/leads?q=rosa.intake').expect(200)).body;
    expect(leads).toHaveLength(1);
    expect(leads[0]).toMatchObject({ first_name: 'Rosa', last_name: 'Maria Diaz', email: 'rosa.intake@example.test', source: 'website' });
    const file = (await staff.get(`/api/crm/clients/${leads[0].id}/file`).expect(200)).body;
    expect(file.client.file_type).toBe('student_loan');
    expect(file.client.custom.intake).toMatchObject({ loan_type: 'Federal', contact_consent: true });
    expect(file.history.some((h: any) => h.body.startsWith('Website inquiry — loan type: Federal'))).toBe(true);
    await post({ ...good, message: 'Following up.' }, `Bearer ${key}`).expect(200);
    expect((await staff.get('/api/crm/leads?q=rosa.intake').expect(200)).body).toHaveLength(1);
    const f2 = (await staff.get(`/api/crm/clients/${leads[0].id}/file`).expect(200)).body;
    expect(f2.history.some((h: any) => h.body.startsWith('Website inquiry (returning contact)'))).toBe(true);
    expect((await other.get('/api/crm/leads?q=rosa.intake').expect(200)).body).toHaveLength(0);   // other tenant sees nothing
  });

  it('a revoked key stops working immediately', async () => {
    await staff.post(`/api/tenant/intake-keys/${keyId}/revoke`).send({}).expect(403);
    await admin.post(`/api/tenant/intake-keys/${keyId}/revoke`).send({}).expect(200);
    await post({ ...good, email: 'after.revoke@example.test' }, `Bearer ${key}`).expect(401);
  });
});
