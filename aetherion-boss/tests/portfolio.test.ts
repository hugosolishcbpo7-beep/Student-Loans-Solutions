/** Legal Entity and Portfolio Architecture — real PostgreSQL (RLS, triggers, encryption, ledger); no mocks. */
import { describe, it, expect, beforeAll } from 'vitest';
import crypto from 'node:crypto';
import { getCtx, makeUser, ownerClient } from './helpers.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let ctx: Awaited<ReturnType<typeof getCtx>>; let admin: Agent; let staff: Agent; let otherTenant: Agent;
const tag = () => crypto.randomUUID().slice(0, 6);
const db = async <T>(sql: string, params: unknown[] = []) => { const c = await ownerClient(); try { return (await c.query(sql, params)).rows as T[]; } finally { await c.end(); } };
const entity = async (over: Record<string, unknown> = {}) => (await admin.post('/api/portfolio/entities').send({
  legal_name: `Test Entity ${tag()} LLC`, legal_form: 'llc', jurisdiction_country: 'US', jurisdiction_region: 'CA', functional_currency: 'USD', ...over }).expect(201)).body;
const pay = (body: Record<string, unknown>) => admin.post('/api/finance/payments').send({ direction: 'inbound', amount_minor: 12_500, currency: 'USD', counterparty: 'Test Customer', idempotency_key: `pf-${tag()}-${tag()}`, reference: `PF-${tag()}`, ...body });
const capture = async (id: string) => {   // the payment state machine: initiated → authorized → captured
  await admin.post(`/api/finance/payments/${id}/transition`).send({ to: 'authorized' }).expect(200);
  await admin.post(`/api/finance/payments/${id}/transition`).send({ to: 'captured' }).expect(200);
};
const book = async (entityId: string) => (await admin.get(`/api/portfolio/entities/${entityId}/books`).expect(200)).body;

beforeAll(async () => {
  ctx = await getCtx();
  admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  staff = (await makeUser(ctx.holdingsId, 'staff')).agent;
  otherTenant = (await makeUser(ctx.demoId, 'tenant_admin')).agent;
});

describe('Legal entities', () => {
  it('are configured explicitly; the tax ID is encrypted, masked in every listing, and each reveal is audited', async () => {
    const e = await entity({ tax_id: '12-3456789', registration_number: 'CA-2026-0001', fiscal_year_start_month: 7 });
    expect(e).toMatchObject({ legal_form: 'llc', jurisdiction_country: 'US', jurisdiction_region: 'CA', functional_currency: 'USD', fiscal_year_start_month: 7, tax_id_masked: '•••• 6789', status: 'active' });
    expect(JSON.stringify(e)).not.toContain('3456789');
    const list = (await admin.get('/api/portfolio/entities').expect(200)).body;
    expect(JSON.stringify(list)).not.toContain('3456789');
    const raw = (await db<any>(`SELECT tax_id_enc FROM legal_entities WHERE id = $1`, [e.id]))[0].tax_id_enc;
    expect(raw).toBeTruthy(); expect(raw).not.toContain('3456789');
    expect((await admin.post(`/api/portfolio/entities/${e.id}/reveal-tax-id`).expect(200)).body.tax_id).toBe('12-3456789');
    expect((await db<any>(`SELECT count(*)::int n FROM audit_log WHERE action = 'portfolio.entity.tax_id_revealed' AND target_id = $1`, [e.id]))[0].n).toBe(1);
    // its own book exists, in its functional currency
    expect((await db<any>(`SELECT DISTINCT currency FROM ledger_accounts WHERE legal_entity_id = $1`, [e.id])).map((r) => r.currency.trim())).toEqual(['USD']);
  });

  it('only tenant managers configure entities; other tenants never see them; duplicates and bad input are refused', async () => {
    const e = await entity();
    await staff.get('/api/portfolio/entities').expect(403);
    await staff.post('/api/portfolio/entities').send({ legal_name: 'Nope LLC', legal_form: 'llc', jurisdiction_country: 'US', functional_currency: 'USD' }).expect(403);
    expect((await otherTenant.get('/api/portfolio/entities').expect(200)).body.some((x: any) => x.id === e.id)).toBe(false);
    await otherTenant.patch(`/api/portfolio/entities/${e.id}`).send({ notes: 'x' }).expect(404);
    await otherTenant.get(`/api/portfolio/entities/${e.id}/books`).expect(404);
    await admin.post('/api/portfolio/entities').send({ legal_name: e.legal_name.toUpperCase(), legal_form: 'llc', jurisdiction_country: 'US', functional_currency: 'USD' }).expect(409);
    await admin.post('/api/portfolio/entities').send({ legal_name: 'Bad Co', legal_form: 'empire', jurisdiction_country: 'US', functional_currency: 'USD' }).expect(400);
    await admin.post('/api/portfolio/entities').send({ legal_name: 'Bad Co', legal_form: 'llc', jurisdiction_country: 'USA', functional_currency: 'USD' }).expect(400);
    await admin.post('/api/portfolio/entities').send({ legal_name: 'Bad Co', legal_form: 'llc', jurisdiction_country: 'US', functional_currency: 'DOLLARS' }).expect(400);
  });

  it('finance users can choose a book from a minimal list without tax or registration data', async () => {
    const e = await entity({ tax_id: '98-7654321', registration_number: 'REG-1' });
    await staff.get('/api/portfolio/entity-options').expect(403);                                         // staff: no finance permission
    const auditor = (await makeUser(ctx.holdingsId, 'auditor')).agent;                                     // finance.read only
    const opts = (await auditor.get('/api/portfolio/entity-options').expect(200)).body;
    expect(opts.find((x: any) => x.id === e.id)).toEqual({ id: e.id, legal_name: e.legal_name, functional_currency: 'USD', status: 'active', can_post: false });   // auditor role cannot post
    expect((await admin.get('/api/portfolio/entity-options').expect(200)).body.find((x: any) => x.id === e.id).can_post).toBe(true);
    expect(JSON.stringify(opts)).not.toMatch(/7654321|REG-1|tax/);
    await auditor.get('/api/portfolio/entities').expect(403);                                              // full configuration stays tenant.manage
  });
});

describe('Ownership relationships', () => {
  it('refuse self-links, cycles and more than 100 % ownership; they are ended, never deleted', async () => {
    const parent = await entity(); const parent2 = await entity(); const child = await entity();
    const rel = (b: Record<string, unknown>) => admin.post('/api/portfolio/relationships').send(b);
    await rel({ parent_entity_id: child.id, child_entity_id: child.id, kind: 'owns', ownership_pct: 10 }).expect(400);
    await rel({ parent_entity_id: parent.id, child_entity_id: child.id, kind: 'owns' }).expect(400);                  // owns needs a percentage
    await rel({ parent_entity_id: parent.id, child_entity_id: child.id, kind: 'manages', ownership_pct: 5 }).expect(400);
    const r1 = (await rel({ parent_entity_id: parent.id, child_entity_id: child.id, kind: 'owns', ownership_pct: 60 }).expect(201)).body;
    await rel({ parent_entity_id: parent2.id, child_entity_id: child.id, kind: 'owns', ownership_pct: 40 }).expect(201);
    const over = await rel({ parent_entity_id: (await entity()).id, child_entity_id: child.id, kind: 'owns', ownership_pct: 0.5 }).expect(422);
    expect(over.body.error.message).toMatch(/100%/);
    const cycle = await rel({ parent_entity_id: child.id, child_entity_id: parent.id, kind: 'controls' }).expect(422);
    expect(cycle.body.error.message).toMatch(/cycle/i);
    await rel({ parent_entity_id: child.id, child_entity_id: parent.id, kind: 'manages' }).expect(201);              // management is not ownership/control
    const ended = (await admin.post(`/api/portfolio/relationships/${r1.id}/end`).send({ effective_to: '2099-12-31' }).expect(200)).body;
    expect(ended.effective_to).toBeTruthy();
    await admin.post(`/api/portfolio/relationships/${r1.id}/end`).send({ effective_to: '2099-12-31' }).expect(409);
    expect((await db<any>(`SELECT count(*)::int n FROM entity_relationships WHERE id = $1`, [r1.id]))[0].n).toBe(1);   // kept as history
    const list = (await admin.get('/api/portfolio/relationships').expect(200)).body;
    expect(list.find((x: any) => x.id === r1.id)).toMatchObject({ parent_name: parent.legal_name, child_name: child.legal_name, kind: 'owns' });
  });
});

describe('Separate books per legal entity', () => {
  it('a payment for a brand posts only into the book of the entity that operates that brand', async () => {
    const e = await entity();
    const biz = (await admin.get('/api/portfolio/businesses').expect(200)).body.find((b: any) => b.name === 'Student Loans Solutions');
    const prev = biz.legal_entity_id;
    await admin.put(`/api/portfolio/businesses/${biz.id}/entity`).send({ legal_entity_id: e.id }).expect(200);
    const generalBefore = (await admin.get('/api/finance/accounts').expect(200)).body.find((a: any) => a.code === '4000');
    const p = (await pay({ business_id: biz.id }).expect(201)).body.payment;
    expect(p.legal_entity_id).toBe(e.id);
    await capture(p.id);
    const b = await book(e.id);
    expect(b.totals.revenue_minor).toBe(12_500);
    expect(b.trial_balance.balanced).toBe(true);
    const generalAfter = (await admin.get('/api/finance/accounts').expect(200)).body.find((a: any) => a.code === '4000');
    expect(generalAfter?.credit_minor).toBe(generalBefore?.credit_minor);                                            // general book untouched
    const entry = (await db<any>(`SELECT legal_entity_id FROM journal_entries WHERE idempotency_key = $1`, [`payment:${p.id}:captured`]))[0];
    expect(entry.legal_entity_id).toBe(e.id);

    // Re-assigning the brand never moves past records.
    const e2 = await entity();
    await admin.put(`/api/portfolio/businesses/${biz.id}/entity`).send({ legal_entity_id: e2.id }).expect(200);
    expect((await db<any>(`SELECT legal_entity_id FROM payments WHERE id = $1`, [p.id]))[0].legal_entity_id).toBe(e.id);
    expect((await book(e.id)).totals.revenue_minor).toBe(12_500);
    expect((await book(e2.id)).totals.revenue_minor).toBe(0);
    expect((await db<any>(`SELECT count(*)::int n FROM audit_log WHERE action = 'portfolio.business.entity_assigned' AND target_id = $1`, [biz.id]))[0].n).toBeGreaterThanOrEqual(2);
    await admin.put(`/api/portfolio/businesses/${biz.id}/entity`).send({ legal_entity_id: prev }).expect(200);      // restore for other tests
  });

  it('the database refuses a journal line in another entity’s book', async () => {
    const a = await entity(); const b = await entity();
    const p = (await pay({ legal_entity_id: a.id }).expect(201)).body.payment; await capture(p.id);
    const c = await ownerClient();
    try {
      await c.query(`SET app.platform = 'on'`);
      const entry = (await c.query(`SELECT id, tenant_id FROM journal_entries WHERE idempotency_key = $1`, [`payment:${p.id}:captured`])).rows[0];
      const foreign = (await c.query(`SELECT id FROM ledger_accounts WHERE legal_entity_id = $1 AND code = '1000'`, [b.id])).rows[0];
      await expect(c.query(`INSERT INTO journal_lines (tenant_id, entry_id, account_id, debit_minor) VALUES ($1,$2,$3,1)`, [entry.tenant_id, entry.id, foreign.id])).rejects.toThrow(/own book/);
    } finally { await c.end(); }
  });

  it('currency, brand/entity mismatch, inactive entities and locked currency are enforced', async () => {
    const usd = await entity(); const eur = await entity({ functional_currency: 'EUR', jurisdiction_country: 'ES', jurisdiction_region: null });
    expect((await pay({ legal_entity_id: eur.id }).expect(422)).body.error.code).toBe('currency_not_supported');   // USD payment into EUR books
    const ok = (await pay({ legal_entity_id: eur.id, currency: 'EUR' }).expect(201)).body.payment; await capture(ok.id);
    expect((await book(eur.id)).currency).toBe('EUR');
    const biz = (await admin.get('/api/portfolio/businesses').expect(200)).body.find((b: any) => b.name === 'Student Loans Solutions');
    const prev = biz.legal_entity_id;
    await admin.put(`/api/portfolio/businesses/${biz.id}/entity`).send({ legal_entity_id: usd.id }).expect(200);
    expect((await pay({ business_id: biz.id, legal_entity_id: eur.id }).expect(409)).body.error.code).toBe('entity_mismatch');
    await admin.put(`/api/portfolio/businesses/${biz.id}/entity`).send({ legal_entity_id: prev }).expect(200);
    expect((await admin.patch(`/api/portfolio/entities/${eur.id}`).send({ functional_currency: 'USD' }).expect(409)).body.error.code).toBe('currency_locked');
    await admin.patch(`/api/portfolio/entities/${usd.id}`).send({ status: 'inactive' }).expect(200);
    expect((await pay({ legal_entity_id: usd.id }).expect(409)).body.error.code).toBe('entity_inactive');
    const rec = (await admin.get('/api/finance/reconciliation').expect(200)).body;
    expect(rec.trial_balance_balanced).toBe(true);
    expect(rec.books.every((x: any) => x.balanced)).toBe(true);
  });
});

describe('Consolidated portfolio view', () => {
  it('is derived and read-only: grouped by currency, never converted; intercompany shown and not eliminated', async () => {
    const a = await entity(); const b = await entity(); const eu = await entity({ functional_currency: 'EUR', jurisdiction_country: 'DE', jurisdiction_region: null });
    const ic = (await pay({ legal_entity_id: a.id, counterparty_entity_id: b.id, amount_minor: 7_000, reference: 'IC-TEST' }).expect(201)).body.payment; await capture(ic.id);
    const x = (await pay({ legal_entity_id: eu.id, currency: 'EUR', amount_minor: 3_000 }).expect(201)).body.payment; await capture(x.id);
    await pay({ legal_entity_id: a.id, counterparty_entity_id: a.id }).expect(400);
    const before = (await db<any>(`SELECT count(*)::int n FROM journal_entries`))[0].n;
    const r = (await admin.get('/api/portfolio/consolidated').expect(200)).body;
    expect((await db<any>(`SELECT count(*)::int n FROM journal_entries`))[0].n).toBe(before);                       // nothing written
    expect(r.basis).toMatch(/never converted/);
    expect(r.books.find((k: any) => k.legal_entity_id === a.id)).toMatchObject({ currency: 'USD' });
    expect(r.books.find((k: any) => k.legal_entity_id === eu.id)).toMatchObject({ currency: 'EUR' });
    expect(r.by_currency.EUR.revenue_minor).toBeGreaterThanOrEqual(3_000);
    expect(r.by_currency.USD.revenue_minor).toBeGreaterThanOrEqual(7_000);
    expect(r.intercompany.eliminated).toBe(false);
    expect(r.intercompany.payments.find((p: any) => p.id === ic.id)).toMatchObject({ entity_name: a.legal_name, counterparty_entity_name: b.legal_name, currency: 'USD' });
    await staff.get('/api/portfolio/consolidated').expect(403);
    const other = (await otherTenant.get('/api/portfolio/consolidated').expect(200)).body;
    expect(other.books.some((k: any) => k.legal_entity_id === a.id)).toBe(false);
  });
});
