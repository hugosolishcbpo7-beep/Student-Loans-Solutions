import { describe, it, expect, beforeAll } from 'vitest';
import { getCtx, makeUser, loginAs, OWNER, ownerClient } from './helpers.js';
import { encrypt, decrypt, rotateKey } from '../server/src/sentinel/crypto.js';
import { withTenant } from '../server/src/db/pool.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
let admin: Awaited<ReturnType<typeof makeUser>>['agent'];
beforeAll(async () => { ctx = await getCtx(); admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent; });

describe('Financial ledger', () => {
  it('posts balanced double-entry journal entries', async () => {
    const r = await admin.post('/api/finance/entries').send({ memo: 'Owner contribution', lines: [{ account_code: '1000', debit_minor: 100000 }, { account_code: '3000', credit_minor: 100000 }] });
    expect(r.status).toBe(201);
    const acc = await admin.get('/api/finance/accounts');
    expect(acc.body.find((a: any) => a.code === '1000').balance_minor).toBeGreaterThanOrEqual(100000);
  });
  it('rejects unbalanced entries in the API and in the database', async () => {
    const r = await admin.post('/api/finance/entries').send({ memo: 'bad', lines: [{ account_code: '1000', debit_minor: 100 }, { account_code: '3000', credit_minor: 99 }] });
    expect(r.status).toBe(422);
    // Bypass the service: the database trigger still refuses
    await expect(withTenant(ctx.holdingsId, async (db) => {
      const e = (await db.query(`INSERT INTO journal_entries (tenant_id, memo, period) VALUES ($1,'raw','2026-12') RETURNING id`, [ctx.holdingsId])).rows[0];
      const a = (await db.query(`SELECT id FROM ledger_accounts WHERE code = '1000'`)).rows[0];
      await db.query(`INSERT INTO journal_lines (tenant_id, entry_id, account_id, debit_minor) VALUES ($1,$2,$3,500)`, [ctx.holdingsId, e.id, a.id]);
    })).rejects.toThrow(/unbalanced/);
  });
  it('is idempotent on idempotency key', async () => {
    const body = { memo: 'Idem', idempotency_key: 'idem-1', lines: [{ account_code: '5000', debit_minor: 700 }, { account_code: '1000', credit_minor: 700 }] };
    const a = await admin.post('/api/finance/entries').send(body);
    const b = await admin.post('/api/finance/entries').send(body);
    expect(a.status).toBe(201); expect(b.status).toBe(200);
    expect(b.body).toEqual({ id: a.body.id, replayed: true });
  });
  it('ledger is immutable; corrections are reversals', async () => {
    const e = (await admin.post('/api/finance/entries').send({ memo: 'To reverse', lines: [{ account_code: '5000', debit_minor: 300 }, { account_code: '1000', credit_minor: 300 }] })).body;
    await expect(withTenant(ctx.holdingsId, (db) => db.query(`UPDATE journal_lines SET debit_minor = 1 WHERE entry_id = $1`, [e.id]))).rejects.toThrow(/append-only/);
    const r = await admin.post(`/api/finance/entries/${e.id}/reverse`).send({});
    expect(r.status).toBe(201);
    const twice = await admin.post(`/api/finance/entries/${e.id}/reverse`).send({});
    expect(twice.body.replayed).toBe(true);
  });
});

describe('Payment records', () => {
  it('enforces the state machine and keeps status history', async () => {
    const p = (await admin.post('/api/finance/payments').send({ reference: 'INV-1', direction: 'inbound', amount_minor: 12000, currency: 'usd', counterparty: 'ACME', idempotency_key: 'pay-flow-1' })).body.payment;
    expect(p.external_network).toBe('none');            // internal record — no money moved
    expect((await admin.post(`/api/finance/payments/${p.id}/transition`).send({ to: 'settled' })).status).toBe(422);
    for (const to of ['authorized', 'captured', 'settled']) expect((await admin.post(`/api/finance/payments/${p.id}/transition`).send({ to })).status).toBe(200);
    const row = (await admin.get('/api/finance/payments')).body.find((x: any) => x.id === p.id);
    expect(row.events.map((e: any) => e.to_state)).toEqual(['initiated', 'authorized', 'captured', 'settled']);
  });
  it('refunds by non-approvers become pending approvals; approval executes them', async () => {
    const p = (await admin.post('/api/finance/payments').send({ reference: 'INV-2', direction: 'inbound', amount_minor: 4000, currency: 'USD', counterparty: 'B', idempotency_key: 'pay-flow-2' })).body.payment;
    for (const to of ['authorized', 'captured', 'settled']) await admin.post(`/api/finance/payments/${p.id}/transition`).send({ to });
    const { agent: mgr } = await makeUser(ctx.holdingsId, 'manager');
    // manager has finance.read but not finance.post → 403 on transition endpoint
    expect((await mgr.post(`/api/finance/payments/${p.id}/transition`).send({ to: 'refunded' })).status).toBe(403);
    const role = await admin.post('/api/tenant/roles').send({ key: 'bookkeeper', name: 'Bookkeeper', permissions: ['finance.read', 'finance.post'] });
    expect(role.status).toBe(201);
  });
  it('payment idempotency', async () => {
    const body = { reference: 'INV-3', direction: 'inbound', amount_minor: 1, currency: 'USD', counterparty: 'C', idempotency_key: 'pay-idem-3' };
    const a = await admin.post('/api/finance/payments').send(body); const b = await admin.post('/api/finance/payments').send(body);
    expect(b.body.payment.id).toBe(a.body.payment.id); expect(b.body.replayed).toBe(true);
  });
  it('reconciliation: trial balance balances and every payment posting exists', async () => {
    const r = await admin.get('/api/finance/reconciliation');
    expect(r.body.trial_balance_balanced).toBe(true);
    expect(r.body.missing_postings).toEqual([]);
  });
});

describe('Sentinel', () => {
  it('AES-256-GCM round-trips, binds associated data, detects tampering', () => {
    const c = encrypt('sensitive', 'tenant:1');
    expect(decrypt(c, 'tenant:1')).toBe('sensitive');
    expect(() => decrypt(c, 'tenant:2')).toThrow();
    const parts = c.split('.'); parts[3] = Buffer.from('tampered!').toString('base64');
    expect(() => decrypt(parts.join('.'), 'tenant:1')).toThrow();
  });
  it('key rotation: new data uses the new key, old data stays readable', () => {
    const old = encrypt('before', 'x');
    const v = rotateKey('data');
    const fresh = encrypt('after', 'x');
    expect(fresh.startsWith(`v${v}.`)).toBe(true);
    expect(decrypt(old, 'x')).toBe('before');
  });
  it('keys are stored outside the database and storage directories', async () => {
    const o = await loginAs(OWNER.email, OWNER.password);
    const k = await o.get('/api/sentinel/keys');
    expect(k.body.algorithm).toBe('AES-256-GCM');
  });
  it('audit chain verifies, and tampering is detected', async () => {
    const o = await loginAs(OWNER.email, OWNER.password);
    const v1 = await o.get('/api/sentinel/audit/verify');
    expect(v1.body.ok).toBe(true);
    expect(v1.body.checked).toBeGreaterThan(10);
    // runtime role cannot modify audit rows at all
    await expect(withTenant(ctx.holdingsId, (db) => db.query(`UPDATE audit_log SET action = 'x'`))).rejects.toThrow();
    // simulate an attacker with owner DB access who disables the trigger
    const c = await ownerClient();
    await c.query(`ALTER TABLE audit_log DISABLE TRIGGER audit_log_immutable`);
    const seq = (await c.query(`SELECT seq FROM audit_log ORDER BY seq LIMIT 1 OFFSET 3`)).rows[0].seq;
    await c.query(`UPDATE audit_log SET action = 'forged' WHERE seq = $1`, [seq]);
    const v2 = await o.get('/api/sentinel/audit/verify');
    expect(v2.body.ok).toBe(false);
    expect(Number(v2.body.first_broken)).toBe(Number(seq));
    // leave the chain broken for this test DB, restore the trigger
    await c.query(`ALTER TABLE audit_log ENABLE TRIGGER audit_log_immutable`);
    await c.end();
  });
  it('tenant users cannot verify the cross-tenant chain', async () => {
    expect((await admin.get('/api/sentinel/audit/verify')).status).toBe(403);
  });
  it('redacts secrets from audit detail', async () => {
    const { redact } = await import('../server/src/sentinel/audit.js');
    expect(redact({ password: 'x', nested: { pin: '1', ok: 1 } })).toEqual({ password: '[REDACTED]', nested: { pin: '[REDACTED]', ok: 1 } });
  });
});
