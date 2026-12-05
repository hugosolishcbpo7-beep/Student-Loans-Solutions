import { describe, it, expect, beforeAll } from 'vitest';
import { getCtx, makeUser, publishConfig } from './helpers.js';
import { withPlatform } from '../server/src/db/pool.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
let admin: Awaited<ReturnType<typeof makeUser>>['agent'];
beforeAll(async () => { ctx = await getCtx(); admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent; });

describe('CRM & marketing', () => {
  it('creates a lead, persists it, logs activity and audit', async () => {
    const r = await admin.post('/api/crm/leads').send({ first_name: 'Lucia', last_name: 'Mendez', email: 'lucia@x.test', source: 'facebook' });
    expect(r.status).toBe(201);
    const d = await admin.get(`/api/crm/leads/${r.body.lead.id}`);
    expect(d.body.lead.email).toBe('lucia@x.test');
    expect(d.body.activities[0].body).toBe('Lead created');
  });
  it('detects duplicates by email', async () => {
    const r = await admin.post('/api/crm/leads').send({ first_name: 'Dup', email: 'LUCIA@x.test' });
    expect(r.status).toBe(409);
    expect(r.body.error.code).toBe('duplicate_lead');
  });
  it('converts a lead to customer and records the status change', async () => {
    const l = (await admin.post('/api/crm/leads').send({ first_name: 'Conv', email: 'conv@x.test', source: 'referral' })).body.lead;
    const u = await admin.patch(`/api/crm/leads/${l.id}`).send({ status: 'converted', stage: 'customer' });
    expect(u.body.stage).toBe('customer');
    const d = await admin.get(`/api/crm/leads/${l.id}`);
    expect(d.body.activities.some((a: any) => a.kind === 'status_change')).toBe(true);
  });
  it('tracks campaign attribution and conversion from stored data', async () => {
    const c = (await admin.post('/api/marketing/campaigns').send({ name: 'Spring', channel: 'email' })).body;
    await admin.post('/api/crm/leads').send({ first_name: 'Att1', source: 'spring-email', campaign_id: c.id });
    const camps = await admin.get('/api/marketing/campaigns');
    expect(camps.body.find((x: any) => x.id === c.id).leads).toBe(1);
    const att = await admin.get('/api/marketing/attribution');
    expect(att.body.find((x: any) => x.source === 'referral').converted).toBe(1);
  });
  it('exports CSV safely (formula injection neutralised) and imports with dedupe', async () => {
    await admin.post('/api/crm/leads').send({ first_name: '=HYPERLINK("evil")', source: 'test' });
    const csv = await admin.get('/api/crm/leads.csv');
    expect(csv.text).toContain(`"'=HYPERLINK(""evil"")"`);
    const imp = await admin.post('/api/crm/leads/import').send({ leads: [{ first_name: 'Imp1', email: 'imp1@x.test' }, { first_name: 'Dup', email: 'lucia@x.test' }] });
    expect(imp.body).toEqual({ created: 1, skipped_duplicates: ['lucia@x.test'] });
  });
  it('runs lead.created workflows (assignment task) natively', async () => {
    await publishConfig(admin, 'workflow', 'lead_follow_up', { name: 'Lead follow-up', trigger: { event: 'lead.created' }, steps: [{ id: 'fu', type: 'create_task', title: 'Call new lead within 1h', due_in_hours: 1 }] });
    const r = await admin.post('/api/crm/leads').send({ first_name: 'Wf', email: 'wf@x.test' });
    expect(r.body.workflow_runs[0].status).toBe('succeeded');
  });
});

describe('Tasks & documents', () => {
  it('assigns tasks only to users in the same tenant', async () => {
    const other = await makeUser(ctx.demoId, 'staff');
    const me = await other.agent.get('/api/auth/me');
    const r = await admin.post('/api/tasks').send({ title: 'Cross', assignee_user_id: me.body.user.id });
    expect(r.status).toBe(400);
  });
  it('uploads, versions and integrity-checks documents', async () => {
    const b64 = Buffer.from('agreement v1').toString('base64');
    const d1 = await admin.post('/api/documents').send({ name: 'agreement.txt', mime: 'text/plain', content_base64: b64 });
    const d2 = await admin.post('/api/documents').send({ name: 'agreement.txt', mime: 'text/plain', content_base64: Buffer.from('agreement v2').toString('base64') });
    expect(d1.body.version).toBe(1); expect(d2.body.version).toBe(2);
    const dl = await admin.get(`/api/documents/${d2.body.id}/download`);
    expect(dl.text ?? dl.body.toString()).toBe('agreement v2');
  });
});

describe('Report engine (Dashboard & Report designers)', () => {
  it('aggregates real tenant data with whitelisted grouping only', async () => {
    const r = await admin.get('/api/reports/run?source=leads&group_by=status');
    expect(r.status).toBe(200);
    expect(r.body.rows.reduce((s: number, x: any) => s + x.value, 0)).toBeGreaterThan(0);
    expect((await admin.get('/api/reports/run?source=leads&group_by=' + encodeURIComponent('1; DROP TABLE leads'))).status).toBe(400);
    expect((await admin.get('/api/reports/run?source=pg_shadow&group_by=x')).status).toBe(400);
  });
  it('enforces the source permission', async () => {
    const { agent } = await makeUser(ctx.holdingsId, 'staff');
    expect((await agent.get('/api/reports/run?source=payments&group_by=state')).status).toBe(403);
  });
  it('is tenant-scoped', async () => {
    const other = await makeUser(ctx.demoId, 'tenant_admin');
    const r = await other.agent.get('/api/reports/run?source=leads&group_by=status');
    // The report must equal exactly the demo tenant's OWN leads (other suites may add some) and never include Holdings' leads.
    const own = (await other.agent.get('/api/crm/leads?limit=500').expect(200)).body;
    const total = r.body.rows.reduce((a: number, x: any) => a + x.value, 0);
    expect(total).toBe(own.length);
    const holdingsTotal = (await withPlatform(async (db) => (await db.query(`SELECT count(*)::int n FROM leads WHERE tenant_id = $1 AND archived_at IS NULL`, [ctx.holdingsId])).rows[0].n));
    expect(holdingsTotal).toBeGreaterThan(0);
    expect(own.every((l: any) => l.tenant_id === ctx.demoId)).toBe(true);
  });
});
