/** Invoices, credit notes, receipts and AR/AP per legal entity — real PostgreSQL (triggers, RLS, ledger); no mocks. */
import { describe, it, expect, beforeAll } from 'vitest';
import crypto from 'node:crypto';
import { getCtx, makeUser, ownerClient } from './helpers.js';
import { withPlatform } from '../server/src/db/pool.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let ctx: Awaited<ReturnType<typeof getCtx>>; let admin: Agent;
const tag = () => crypto.randomUUID().slice(0, 6);
const db = async <T>(sql: string, params: unknown[] = []) => { const c = await ownerClient(); try { await c.query(`SET app.platform = 'on'`); return (await c.query(sql, params)).rows as T[]; } finally { await c.end(); } };
const entity = async (over: Record<string, unknown> = {}) => (await admin.post('/api/portfolio/entities').send({ legal_name: `Inv Entity ${tag()} LLC`, legal_form: 'llc', jurisdiction_country: 'US', functional_currency: 'USD', ...over }).expect(201)).body;
const line = (description: string, quantity: number, unit_price_minor: number, tax_rate_bp = 0) => ({ description, quantity, unit_price_minor, tax_rate_bp, ...(tax_rate_bp ? { tax_label: 'Sales tax' } : {}) });
const draft = (b: Record<string, unknown>) => admin.post('/api/finance/invoices').send({ direction: 'receivable', counterparty_name: 'Test Customer (TEST)', ...b });
const issue = (id: string, body: Record<string, unknown> = {}) => admin.post(`/api/finance/invoices/${id}/issue`).send(body);
const receive = (id: string, amount_minor: number) => admin.post(`/api/finance/invoices/${id}/payments`).send({ amount_minor, reference: `RCPT-${tag()}`, idempotency_key: `rcpt-${tag()}-${tag()}` });
const book = async (entityId: string) => Object.fromEntries((await admin.get(`/api/finance/accounts?entity=${entityId}`).expect(200)).body.map((a: any) => [a.code, a.balance_minor]));

beforeAll(async () => { ctx = await getCtx(); admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent; });

describe('Customer invoices', () => {
  it('compute lines and tax on the server, number gap-free per entity, post accrual entries, and lock once issued', async () => {
    const e = await entity();
    const d = (await draft({ legal_entity_id: e.id, lines: [line('Document preparation', 1, 49_900, 725), line('Monthly assurance', 3, 3_000)] }).expect(201)).body;
    expect(d).toMatchObject({ status: 'draft', number: null, currency: 'USD', subtotal_minor: 58_900, tax_minor: 3_618, total_minor: 62_518 });   // 49 900 × 7.25 % = 3 617.75 → 3 618
    const i1 = (await issue(d.id, { issue_date: '2026-11-01', due_date: '2026-11-15' }).expect(200)).body;
    expect(i1).toMatchObject({ status: 'issued', number: 'INV-000001', open_minor: 62_518 });
    const d2 = (await draft({ legal_entity_id: e.id, lines: [line('Second', 1, 10_000)] }).expect(201)).body;
    expect((await issue(d2.id).expect(200)).body.number).toBe('INV-000002');
    const other = await entity();                                                    // numbering is per entity
    const d3 = (await draft({ legal_entity_id: other.id, lines: [line('Other', 1, 500)] }).expect(201)).body;
    expect((await issue(d3.id).expect(200)).body.number).toBe('INV-000001');
    const b = await book(e.id);
    expect(b['1100']).toBe(62_518 + 10_000); expect(b['4000']).toBe(58_900 + 10_000); expect(b['2200']).toBe(3_618);

    // Locked: the API refuses edits, and so does the database.
    await admin.put(`/api/finance/invoices/${d.id}`).send({ counterparty_name: 'Changed', lines: [line('x', 1, 1)] }).expect(409);
    await admin.delete(`/api/finance/invoices/${d.id}`).expect(409);
    await expect(db(`UPDATE invoices SET total_minor = 1, subtotal_minor = 1, tax_minor = 0 WHERE id = $1`, [d.id])).rejects.toThrow(/locked/);
    await expect(db(`UPDATE invoice_lines SET unit_price_minor = 1 WHERE invoice_id = $1`, [d.id])).rejects.toThrow(/locked/);
    await expect(db(`DELETE FROM invoices WHERE id = $1`, [d.id])).rejects.toThrow(/cannot be deleted/);
    await issue(d.id).expect(409);
  });

  it('receipts reduce the open balance without recognising revenue twice; overpayment and refunds are refused', async () => {
    const e = await entity();
    const inv = (await issue((await draft({ legal_entity_id: e.id, lines: [line('Fee', 1, 50_000)] }).expect(201)).body.id).expect(200)).body;
    const r1 = (await receive(inv.id, 20_000).expect(201)).body;
    expect(r1.payment).toMatchObject({ state: 'captured', invoice_id: inv.id, legal_entity_id: e.id, direction: 'inbound' });
    expect(r1.open_minor).toBe(30_000);
    expect((await receive(inv.id, 30_001).expect(422)).body.error.code).toBe('exceeds_balance');
    await receive(inv.id, 30_000).expect(201);
    expect((await admin.get(`/api/finance/invoices/${inv.id}`).expect(200)).body).toMatchObject({ paid_minor: 50_000, open_minor: 0 });
    expect((await book(e.id))['4000']).toBe(50_000);                                 // revenue once, at issue
    await admin.post(`/api/finance/payments/${r1.payment.id}/transition`).send({ to: 'settled' }).expect(200);
    let b = await book(e.id); expect(b['1000']).toBe(20_000); expect(b['1100']).toBe(30_000);
    expect((await admin.post(`/api/finance/payments/${r1.payment.id}/transition`).send({ to: 'refunded' }).expect(409)).body.error.code).toBe('use_credit_note');
    await admin.post(`/api/finance/payments/${r1.payment.id}/transition`).send({ to: 'disputed' }).expect(200);
    await admin.post(`/api/finance/payments/${r1.payment.id}/transition`).send({ to: 'chargeback' }).expect(200);
    b = await book(e.id); expect(b['1000']).toBe(0); expect(b['1100']).toBe(50_000);      // settled cash reversed back to AR
    expect((await admin.get(`/api/finance/invoices/${inv.id}`).expect(200)).body.open_minor).toBe(20_000);   // amount re-opened
    await receive(inv.id, 1).expect(201);                                              // and can be collected again
    const rec = (await admin.get('/api/finance/reconciliation').expect(200)).body;
    expect(rec.missing_postings).toEqual([]); expect(rec.trial_balance_balanced).toBe(true);
  });

  it('credit notes reverse revenue and tax, cannot exceed the original, and voids are refused once money or credits exist', async () => {
    const e = await entity();
    const inv = (await issue((await draft({ legal_entity_id: e.id, lines: [line('Service', 1, 10_000, 1_000)] }).expect(201)).body.id).expect(200)).body;   // 10 000 + 1 000 tax
    const cn = (await admin.post(`/api/finance/invoices/${inv.id}/credit-note`).send({ lines: [line('Partial credit', 1, 4_000, 1_000)] }).expect(201)).body;
    expect(cn).toMatchObject({ kind: 'credit_note', original_invoice_id: inv.id, status: 'draft', total_minor: 4_400 });
    expect((await issue(cn.id).expect(200)).body.number).toBe('CN-000001');
    expect((await admin.get(`/api/finance/invoices/${inv.id}`).expect(200)).body).toMatchObject({ credited_minor: 4_400, open_minor: 6_600 });
    const b = await book(e.id); expect(b['4000']).toBe(6_000); expect(b['2200']).toBe(600); expect(b['1100']).toBe(6_600);
    const tooMuch = (await admin.post(`/api/finance/invoices/${inv.id}/credit-note`).send({ lines: [line('Too much', 1, 7_000)] }).expect(201)).body;
    expect((await issue(tooMuch.id).expect(422)).body.error.code).toBe('exceeds_original');
    expect((await admin.post(`/api/finance/invoices/${inv.id}/void`).send({ reason: 'test void' }).expect(409)).body.error.code).toBe('has_credit_notes');

    const plain = (await issue((await draft({ legal_entity_id: e.id, lines: [line('To void', 1, 2_000)] }).expect(201)).body.id).expect(200)).body;
    const staff = (await makeUser(ctx.holdingsId, 'staff')).agent;
    await staff.post(`/api/finance/invoices/${plain.id}/void`).send({ reason: 'no rights' }).expect(403);
    await admin.post(`/api/finance/invoices/${plain.id}/void`).send({ reason: 'Issued in error (TEST)' }).expect(200);
    expect((await admin.get(`/api/finance/invoices/${plain.id}`).expect(200)).body.status).toBe('void');
    expect((await book(e.id))['4000']).toBe(6_000);                                  // reversal posted; nothing deleted
    expect((await db<any>(`SELECT count(*)::int n FROM journal_entries WHERE reversal_of = (SELECT id FROM journal_entries WHERE idempotency_key = $1)`, [`invoice:${plain.id}:issued`]))[0].n).toBe(1);
    const paid = (await issue((await draft({ legal_entity_id: e.id, lines: [line('Paid', 1, 1_000)] }).expect(201)).body.id).expect(200)).body;
    await receive(paid.id, 500).expect(201);
    expect((await admin.post(`/api/finance/invoices/${paid.id}/void`).send({ reason: 'test' }).expect(409)).body.error.code).toBe('has_payments');
  });
});

describe('Supplier bills (accounts payable)', () => {
  it('post expense and payables; paying moves AP to payouts; vendor credits reduce AP', async () => {
    const e = await entity();
    const bill = (await issue((await draft({ direction: 'payable', legal_entity_id: e.id, counterparty_name: 'Test Vendor (TEST)', lines: [line('Software licence', 1, 30_000)] }).expect(201)).body.id).expect(200)).body;
    expect(bill.number).toBe('BILL-000001');
    let b = await book(e.id); expect(b['5000']).toBe(30_000); expect(b['2000']).toBe(30_000);
    const pay = (await receive(bill.id, 10_000).expect(201)).body;
    expect(pay.payment.direction).toBe('outbound');
    b = await book(e.id); expect(b['2000']).toBe(20_000); expect(b['2100']).toBe(10_000); expect(b['5000']).toBe(30_000);   // no second expense
    const vc = (await admin.post(`/api/finance/invoices/${bill.id}/credit-note`).send({ lines: [line('Vendor discount', 1, 5_000)] }).expect(201)).body;
    expect((await issue(vc.id).expect(200)).body.number).toBe('DN-000001');
    b = await book(e.id); expect(b['2000']).toBe(15_000); expect(b['5000']).toBe(25_000);
    expect((await admin.get(`/api/finance/invoices/${bill.id}`).expect(200)).body.open_minor).toBe(15_000);
  });
});

describe('Aging, books and access', () => {
  it('ages open invoices by days past due, per entity and currency; documents follow the brand and the entity scope', async () => {
    const e = await entity(); const eu = await entity({ functional_currency: 'EUR', jurisdiction_country: 'DE' });
    const mk = async (entityId: string, amount: number, issue_date: string, due_date: string) =>
      (await issue((await draft({ legal_entity_id: entityId, lines: [line('Aging', 1, amount)] }).expect(201)).body.id, { issue_date, due_date }).expect(200)).body;
    await mk(e.id, 1_000, '2026-11-20', '2026-12-31'); await mk(e.id, 2_000, '2026-10-01', '2026-11-20'); await mk(e.id, 3_000, '2026-06-01', '2026-07-01');
    const eur = await mk(eu.id, 4_000, '2026-11-01', '2026-11-15');
    expect(eur.currency).toBe('EUR');
    const ag = (await admin.get('/api/finance/aging?direction=receivable&as_of=2026-12-05').expect(200)).body;
    expect(ag.groups.find((g: any) => g.legal_entity_id === e.id)).toMatchObject({ currency: 'USD', current: 1_000, '1_30': 2_000, over_90: 3_000, total_open_minor: 6_000 });
    expect(ag.groups.find((g: any) => g.legal_entity_id === eu.id)).toMatchObject({ currency: 'EUR', '1_30': 4_000 });

    // The brand decides the book; an explicit entity that disagrees is refused.
    const biz = (await admin.get('/api/portfolio/businesses').expect(200)).body.find((x: any) => x.name === 'Student Loans Solutions'); const prev = biz.legal_entity_id;
    await admin.put(`/api/portfolio/businesses/${biz.id}/entity`).send({ legal_entity_id: e.id }).expect(200);
    const viaBrand = (await draft({ business_id: biz.id, lines: [line('Brand', 1, 100)] }).expect(201)).body;
    expect(viaBrand.legal_entity_id).toBe(e.id);
    expect((await draft({ business_id: biz.id, legal_entity_id: eu.id, lines: [line('x', 1, 1)] }).expect(409)).body.error.code).toBe('entity_mismatch');
    await admin.put(`/api/portfolio/businesses/${biz.id}/entity`).send({ legal_entity_id: prev }).expect(200);
    await draft({ lines: [line('No book', 1, 1)] }).expect(400);                        // an invoice must belong to an entity's book

    // Entity-scoped accountant: sees only the granted entity's invoices; cannot act elsewhere.
    const acct = await makeUser(ctx.holdingsId, 'tenant_admin');
    const uid = await withPlatform(async (d) => (await d.query(`SELECT id FROM users WHERE email = $1`, [acct.email])).rows[0].id);
    await admin.post('/api/portfolio/access').send({ user_id: uid, legal_entity_id: eu.id, access: 'read', purpose: 'Test: EU accountant' }).expect(201);
    const seen = (await acct.agent.get('/api/finance/invoices').expect(200)).body;
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((x: any) => x.legal_entity_id === eu.id)).toBe(true);
    await acct.agent.get(`/api/finance/invoices/${viaBrand.id}`).expect(404);
    expect((await acct.agent.post(`/api/finance/invoices/${eur.id}/payments`).send({ amount_minor: 100, reference: 'X', idempotency_key: `scope-${tag()}-x` }).expect(403)).body.error.code).toBe('entity_scope');
    expect((await acct.agent.get('/api/finance/aging').expect(200)).body.groups.every((g: any) => g.legal_entity_id === eu.id)).toBe(true);

    // Other tenants never see these invoices.
    const other = (await makeUser(ctx.demoId, 'tenant_admin')).agent;
    expect((await other.get('/api/finance/invoices').expect(200)).body.some((x: any) => x.id === eur.id)).toBe(false);
    await other.get(`/api/finance/invoices/${eur.id}`).expect(404);
  });
});
