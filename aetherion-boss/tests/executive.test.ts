/** Executive command dashboard API: real numbers only, tenant-isolated, transparent security posture. */
import { describe, it, expect, beforeAll } from 'vitest';
import { getCtx, makeUser, loginAs, OWNER } from './helpers.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
let holdings: Awaited<ReturnType<typeof makeUser>>['agent']; let demo: Awaited<ReturnType<typeof makeUser>>['agent'];
beforeAll(async () => {
  ctx = await getCtx();
  holdings = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  demo = (await makeUser(ctx.demoId, 'tenant_admin')).agent;
  for (const n of ['Exec One', 'Exec Two', 'Exec Three']) await holdings.post('/api/crm/leads').send({ first_name: n, email: `${n.replace(' ', '.').toLowerCase()}@exec.test` }).expect(201);
  await demo.post('/api/crm/leads').send({ first_name: 'Demo Only', email: 'demo.only@exec.test' }).expect(201);
});

describe('Executive dashboard (/api/mission/executive)', () => {
  it('returns 30 zero-filled daily points per series, ending today', async () => {
    const r = await holdings.get('/api/mission/executive').expect(200);
    expect(r.body.revenue).toHaveLength(30); expect(r.body.leadsDaily).toHaveLength(30);
    const todayInZone = new Intl.DateTimeFormat('en-CA', { timeZone: r.body.timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    expect(r.body.timezone).toBe('America/Los_Angeles');
    expect(r.body.leadsDaily.at(-1).day).toBe(todayInZone);                       // "today" is the business day in the reporting zone, not UTC
    expect(r.body.pipeline.map((p: any) => p.status)).toEqual(['new', 'contacted', 'qualified', 'converted', 'lost']);
  });

  it('counts match the tenant’s actual records and never include another tenant', async () => {
    const h = (await holdings.get('/api/mission/executive').expect(200)).body;
    const d = (await demo.get('/api/mission/executive').expect(200)).body;
    const hLeads = (await holdings.get('/api/crm/leads?limit=500').expect(200)).body.length;
    const dLeads = (await demo.get('/api/crm/leads?limit=500').expect(200)).body.length;
    const sum = (x: any) => x.pipeline.reduce((a: number, p: any) => a + p.n, 0);
    expect(sum(h)).toBe(hLeads); expect(sum(d)).toBe(dLeads);
    expect(h.leadsDaily.at(-1).created).toBeGreaterThanOrEqual(3);
    expect(d.portfolio.every((b: any) => b.tenant_name === 'Demo External Tenant')).toBe(true);
    expect(JSON.stringify(d)).not.toContain('Exec One');
    expect(h.scope).toBe('tenant');
  });

  it('platform scope aggregates all tenants', async () => {
    const owner = await loginAs(OWNER.email, OWNER.password);
    const p = (await owner.get('/api/mission/executive').expect(200)).body;
    const h = (await holdings.get('/api/mission/executive').expect(200)).body; const d = (await demo.get('/api/mission/executive').expect(200)).body;
    const sum = (x: any) => x.pipeline.reduce((a: number, q: any) => a + q.n, 0);
    expect(p.scope).toBe('platform'); expect(sum(p)).toBeGreaterThanOrEqual(sum(h) + sum(d));
  });

  it('security posture is a transparent checklist of real controls', async () => {
    const owner = await loginAs(OWNER.email, OWNER.password);
    const p = (await owner.get('/api/mission/executive').expect(200)).body.posture;
    expect(p.controls.map((c: any) => c.key)).toEqual(['tenant_isolation', 'audit_chain', 'backups', 'mfa', 'threats', 'encryption']);
    expect(p.controls.find((c: any) => c.key === 'tenant_isolation').ok).toBe(true);
    expect(p.score).toBe(Math.round((p.passed / p.total) * 100));
    const t = (await holdings.get('/api/mission/executive').expect(200)).body.posture;
    expect(t.controls.find((c: any) => c.key === 'audit_chain').ok).toBeNull();     // tenant users cannot verify the cross-tenant chain
    expect(t.total).toBe(5);
  });

  it('date range filter: 7 / 30 / 90 days; anything else is rejected (no SQL injection surface)', async () => {
    expect((await holdings.get('/api/mission/executive?days=7').expect(200)).body.leadsDaily).toHaveLength(7);
    expect((await holdings.get('/api/mission/executive?days=90').expect(200)).body.revenue).toHaveLength(90);
    await holdings.get('/api/mission/executive?days=1;DROP TABLE leads').expect(400);
    await holdings.get('/api/mission/executive?days=365').expect(400);
  });

  it('requires authentication', async () => {
    const { default: request } = await import('supertest');
    await request(ctx.app).get('/api/mission/executive').expect(401);
  });
});
