/** Entity-scoped finance access and brand/vertical profitability — real PostgreSQL; no mocks. */
import { describe, it, expect, beforeAll } from 'vitest';
import crypto from 'node:crypto';
import { getCtx, makeUser, ownerClient } from './helpers.js';
import { withPlatform } from '../server/src/db/pool.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let ctx: Awaited<ReturnType<typeof getCtx>>; let admin: Agent;
const tag = () => crypto.randomUUID().slice(0, 6);
const db = async <T>(sql: string, params: unknown[] = []) => { const c = await ownerClient(); try { return (await c.query(sql, params)).rows as T[]; } finally { await c.end(); } };
const userId = (email: string) => withPlatform(async (d) => (await d.query(`SELECT id FROM users WHERE email = $1`, [email])).rows[0].id as string);
const entity = async (agent: Agent = admin, over: Record<string, unknown> = {}) => (await agent.post('/api/portfolio/entities').send({
  legal_name: `Scope Entity ${tag()} LLC`, legal_form: 'llc', jurisdiction_country: 'US', functional_currency: 'USD', ...over }).expect(201)).body;
const pay = (agent: Agent, body: Record<string, unknown>) => agent.post('/api/finance/payments').send({ direction: 'inbound', amount_minor: 10_000, currency: 'USD', counterparty: 'Scope Test', idempotency_key: `sc-${tag()}-${tag()}`, reference: `SC-${tag()}`, ...body });
const capture = async (agent: Agent, id: string) => {
  await agent.post(`/api/finance/payments/${id}/transition`).send({ to: 'authorized' }).expect(200);
  await agent.post(`/api/finance/payments/${id}/transition`).send({ to: 'captured' }).expect(200);
};
const grant = (user_id: string, legal_entity_id: string, access: 'read' | 'post') => admin.post('/api/portfolio/access').send({ user_id, legal_entity_id, access, purpose: 'Test: external accountant' });

beforeAll(async () => { ctx = await getCtx(); admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent; });

describe('Entity access grants', () => {
  it('only tenant managers grant; no self-grants, duplicates or other-tenant users; grants are revoked, not deleted, and audited', async () => {
    const e = await entity();
    const staff = await makeUser(ctx.holdingsId, 'staff'); const auditor = await makeUser(ctx.holdingsId, 'auditor'); const other = await makeUser(ctx.demoId, 'staff');
    const audId = await userId(auditor.email);
    await staff.agent.post('/api/portfolio/access').send({ user_id: audId, legal_entity_id: e.id, access: 'read', purpose: 'x x x' }).expect(403);
    const adminMe = (await admin.get('/api/auth/me').expect(200)).body.user.id;
    await grant(adminMe, e.id, 'read').expect(400);
    await grant(await userId(other.email), e.id, 'read').expect(404);
    const g = (await grant(audId, e.id, 'read').expect(201)).body;
    await grant(audId, e.id, 'post').expect(409);
    await admin.post(`/api/portfolio/access/${g.id}/revoke`).send({}).expect(200);
    await admin.post(`/api/portfolio/access/${g.id}/revoke`).send({}).expect(404);
    const row = (await db<any>(`SELECT revoked_at, revoked_by FROM entity_access_grants WHERE id = $1`, [g.id]))[0];
    expect(row.revoked_at).toBeTruthy(); expect(row.revoked_by).toBe(adminMe);
    const actions = (await db<any>(`SELECT action FROM audit_log WHERE target_id = $1 ORDER BY seq`, [g.id])).map((r) => r.action);
    expect(actions).toEqual(['portfolio.access.granted', 'portfolio.access.revoked']);
    expect((await admin.get('/api/portfolio/access').expect(200)).body.find((x: any) => x.id === g.id)).toMatchObject({ entity_name: e.legal_name, access: 'read' });
  });
});

describe('A read-only accountant scoped to one entity', () => {
  it('sees only that entity everywhere, never the general book, and cannot post', async () => {
    const a = await entity(); const b = await entity();
    const pa = (await pay(admin, { legal_entity_id: a.id, reference: 'SCOPE-A' }).expect(201)).body.payment; await capture(admin, pa.id);
    const pb = (await pay(admin, { legal_entity_id: b.id, reference: 'SCOPE-B' }).expect(201)).body.payment; await capture(admin, pb.id);
    const gen = (await pay(admin, { reference: 'SCOPE-GENERAL' }).expect(201)).body.payment;
    const acct = await makeUser(ctx.holdingsId, 'auditor');
    await grant(await userId(acct.email), a.id, 'read').expect(201);
    const ag = acct.agent;

    expect((await ag.get('/api/portfolio/entity-options').expect(200)).body.map((x: any) => x.id)).toEqual([a.id]);
    const payIds = (await ag.get('/api/finance/payments').expect(200)).body.map((x: any) => x.id);
    expect(payIds).toContain(pa.id); expect(payIds).not.toContain(pb.id); expect(payIds).not.toContain(gen.id);
    const entries = (await ag.get('/api/finance/entries').expect(200)).body;
    expect(entries.length).toBeGreaterThan(0);
    expect(entries.every((x: any) => x.legal_entity_id === a.id)).toBe(true);
    await ag.get('/api/finance/accounts').expect(403);                                   // general book
    await ag.get(`/api/finance/accounts?entity=${b.id}`).expect(403);
    await ag.get(`/api/finance/accounts?entity=${a.id}`).expect(200);
    await ag.get(`/api/portfolio/entities/${b.id}/books`).expect(403);
    expect((await ag.get(`/api/portfolio/entities/${a.id}/books`).expect(200)).body.totals.revenue_minor).toBe(10_000);
    const cons = (await ag.get('/api/portfolio/consolidated').expect(200)).body;
    expect(cons.books.map((x: any) => x.legal_entity_id)).toEqual([a.id]);
    await ag.get('/api/finance/reconciliation').expect(403);
    const prof = (await ag.get('/api/portfolio/profitability').expect(200)).body;
    expect(prof.lines.every((l: any) => l.legal_entity_id === a.id)).toBe(true);
    await pay(ag, { legal_entity_id: a.id }).expect(403);                                // auditor role: no finance.post at all
  });
});

describe('A staff member with posting rights scoped to one entity', () => {
  it('posts only into the granted book, through every path; revoking restores role access', async () => {
    const a = await entity(); const b = await entity();
    const scoped = await makeUser(ctx.holdingsId, 'tenant_admin');                    // has finance.post by role
    const sid = await userId(scoped.email);
    const g = (await grant(sid, a.id, 'post').expect(201)).body;
    await grant(sid, b.id, 'read').expect(201);
    const s = scoped.agent;
    const ok = (await pay(s, { legal_entity_id: a.id }).expect(201)).body.payment; await capture(s, ok.id);
    expect((await pay(s, { legal_entity_id: b.id }).expect(403)).body.error.code).toBe('entity_scope');   // read-only there
    expect((await pay(s, {}).expect(403)).body.error.code).toBe('entity_scope');                           // general book
    const inB = (await pay(admin, { legal_entity_id: b.id }).expect(201)).body.payment;
    expect((await s.post(`/api/finance/payments/${inB.id}/transition`).send({ to: 'authorized' }).expect(403)).body.error.code).toBe('entity_scope');
    const lines = [{ account_code: '5000', debit_minor: 500 }, { account_code: '1000', credit_minor: 500 }];
    await s.post('/api/finance/entries').send({ memo: 'scoped manual', legal_entity_id: a.id, lines }).expect(201);
    await s.post('/api/finance/entries').send({ memo: 'scoped manual', legal_entity_id: b.id, lines }).expect(403);
    await s.post('/api/finance/entries').send({ memo: 'scoped manual', lines }).expect(403);
    await admin.post(`/api/portfolio/access/${g.id}/revoke`).send({}).expect(200);
    await pay(s, { legal_entity_id: a.id }).expect(403);                                // now read-only on B only → no posting in A either
    const all = (await admin.get('/api/portfolio/access').expect(200)).body.filter((x: any) => x.user_id === sid && !x.revoked_at);
    for (const x of all) await admin.post(`/api/portfolio/access/${x.id}/revoke`).send({}).expect(200);
    await pay(s, {}).expect(201);                                                       // no grants left → role access again
  });
});

describe('Profitability by entity, brand and vertical', () => {
  it('attributes ledger revenue and expenses to the brand, computes margin, separates currencies and honours the period', async () => {
    const e = await entity(); const eu = await entity(admin, { functional_currency: 'EUR', jurisdiction_country: 'DE' });
    const bizList = (await admin.get('/api/portfolio/businesses').expect(200)).body;
    const biz = bizList.find((b: any) => b.name === 'Student Loans Solutions'); const prev = biz.legal_entity_id;
    await admin.put(`/api/portfolio/businesses/${biz.id}/entity`).send({ legal_entity_id: e.id }).expect(200);
    const rev = (await pay(admin, { business_id: biz.id, amount_minor: 50_000 }).expect(201)).body.payment; await capture(admin, rev.id);
    const exp = (await pay(admin, { business_id: biz.id, direction: 'outbound', amount_minor: 20_000 }).expect(201)).body.payment; await capture(admin, exp.id);
    const unattributed = (await pay(admin, { legal_entity_id: e.id, amount_minor: 5_000 }).expect(201)).body.payment; await capture(admin, unattributed.id);
    const euro = (await pay(admin, { legal_entity_id: eu.id, currency: 'EUR', amount_minor: 7_000 }).expect(201)).body.payment; await capture(admin, euro.id);
    await admin.put(`/api/portfolio/businesses/${biz.id}/entity`).send({ legal_entity_id: prev }).expect(200);

    const r = (await admin.get('/api/portfolio/profitability').expect(200)).body;
    const line = r.lines.find((l: any) => l.legal_entity_id === e.id && l.business_id === biz.id);
    expect(line).toMatchObject({ business_name: 'Student Loans Solutions', currency: 'USD', revenue_minor: 50_000, expenses_minor: 20_000, net_minor: 30_000, margin_pct: 60 });
    expect(line.vertical).toBe(biz.vertical);
    expect(r.lines.find((l: any) => l.legal_entity_id === e.id && l.business_id === null)).toMatchObject({ business_name: 'Not attributed to a brand', revenue_minor: 5_000 });
    expect(r.lines.find((l: any) => l.legal_entity_id === eu.id)).toMatchObject({ currency: 'EUR', revenue_minor: 7_000 });
    expect(r.by_vertical.every((v: any) => ['USD', 'EUR'].includes(v.currency))).toBe(true);
    expect(r.basis).toMatch(/never converted/);
    const entryBiz = (await db<any>(`SELECT business_id FROM journal_entries WHERE idempotency_key = $1`, [`payment:${rev.id}:captured`]))[0].business_id;
    expect(entryBiz).toBe(biz.id);                                                      // recorded on the entry itself
    const future = (await admin.get('/api/portfolio/profitability?from=2999-01-01').expect(200)).body;
    expect(future.lines).toHaveLength(0);
    await admin.get('/api/portfolio/profitability?from=2026-12-31&to=2026-01-01').expect(400);
  });
});
