import { describe, it, expect, beforeAll } from 'vitest';
import { getCtx, makeUser, loginAs, OWNER, ownerClient } from './helpers.js';
import { withTenant, appPool } from '../server/src/db/pool.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
let A: Awaited<ReturnType<typeof makeUser>>; let B: Awaited<ReturnType<typeof makeUser>>;
let leadA: string; let docA: string;

beforeAll(async () => {
  ctx = await getCtx();
  A = await makeUser(ctx.holdingsId, 'tenant_admin');
  B = await makeUser(ctx.demoId, 'tenant_admin');
  leadA = (await A.agent.post('/api/crm/leads').send({ first_name: 'Isolated', last_name: 'Lead', email: 'iso@a.test', source: 'test' })).body.lead.id;
  docA = (await A.agent.post('/api/documents').send({ name: 'a.txt', mime: 'text/plain', content_base64: Buffer.from('tenant A secret').toString('base64') })).body.id;
});

describe('Tenant isolation', () => {
  it('API: tenant B cannot list tenant A records', async () => {
    const r = await B.agent.get('/api/crm/leads');
    expect(r.status).toBe(200);
    expect(r.body.find((l: any) => l.id === leadA)).toBeUndefined();
  });
  it('API: tenant B cannot fetch tenant A record by id', async () => {
    expect((await B.agent.get(`/api/crm/leads/${leadA}`)).status).toBe(404);
    expect((await B.agent.patch(`/api/crm/leads/${leadA}`).send({ status: 'lost' })).status).toBe(404);
  });
  it('API: tenant B cannot download tenant A documents', async () => {
    expect((await B.agent.get(`/api/documents/${docA}/download`)).status).toBe(404);
    const ok = await A.agent.get(`/api/documents/${docA}/download`);
    expect(ok.status).toBe(200);
    expect(ok.text ?? ok.body.toString()).toContain('tenant A secret');
  });
  it('API: tenant users cannot switch tenant via header', async () => {
    const r = await B.agent.get('/api/crm/leads').set('X-Aetherion-Tenant', ctx.holdingsId);
    expect(r.status).toBe(403);
  });
  it('API: platform owner can act inside a selected tenant', async () => {
    const o = await loginAs(OWNER.email, OWNER.password);
    const r = await o.get('/api/crm/leads').set('X-Aetherion-Tenant', ctx.holdingsId);
    expect(r.body.some((l: any) => l.id === leadA)).toBe(true);
  });
  it('DATABASE: row-level security hides other tenants even for raw SQL', async () => {
    const seen = await withTenant(ctx.demoId, async (db) => (await db.query(`SELECT id FROM leads`)).rows.map((r) => r.id));
    expect(seen).not.toContain(leadA);
  });
  it('DATABASE: inserting into another tenant is rejected by RLS', async () => {
    await expect(withTenant(ctx.demoId, (db) => db.query(`INSERT INTO leads (tenant_id, first_name) VALUES ($1,'x')`, [ctx.holdingsId]))).rejects.toThrow(/row-level security/);
  });
  it('DATABASE: a connection with no tenant context sees nothing', async () => {
    const r = await appPool.query(`SELECT count(*)::int n FROM leads`);
    expect(r.rows[0].n).toBe(0);
  });
  it('DATABASE: the runtime role cannot bypass RLS or alter schema', async () => {
    await expect(appPool.query(`ALTER TABLE leads DISABLE ROW LEVEL SECURITY`)).rejects.toThrow();
    await expect(appPool.query(`SET row_security = off; SELECT * FROM leads`)).rejects.toThrow();
  });
  it('Background jobs (workflows): runs are scoped to their own tenant', async () => {
    const runsB = await B.agent.get('/api/workflows/runs');
    expect(runsB.body.every((r: any) => r.tenant_id === ctx.demoId)).toBe(true);
  });
  it('Storage: document is encrypted on disk (plaintext not present)', async () => {
    const c = await ownerClient();
    const ref = (await c.query(`SELECT storage_ref FROM documents WHERE id = $1`, [docA])).rows[0].storage_ref;
    await c.end();
    const fs = await import('node:fs'); const path = await import('node:path');
    const raw = fs.readFileSync(path.join(process.cwd(), 'var/test-storage', ref), 'utf8');
    expect(raw).not.toContain('tenant A secret');
    expect(raw.startsWith('v1.')).toBe(true);
  });
  it('Audit: tenant B sees only its own audit entries', async () => {
    const { agent } = await makeUser(ctx.demoId, 'auditor');
    const r = await agent.get('/api/sentinel/audit');
    expect(r.body.every((e: any) => e.tenant_id === ctx.demoId)).toBe(true);
  });
});
