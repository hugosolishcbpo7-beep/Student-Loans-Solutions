/** Hardening: encryption-key guard, single-currency books, public link base. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { decideKeyring, keyringFingerprint } from '../server/src/sentinel/keyguard.js';
import { publicBaseUrl } from '../server/src/config.js';
import { getCtx, makeUser } from './helpers.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aeth-keys-'));
const writeKeys = (dir: string) => { for (const p of ['data', 'pin', 'file', 'backup']) fs.writeFileSync(path.join(dir, `${p}-v1.key`), crypto.randomBytes(32).toString('base64')); };
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('Encryption-key guard', () => {
  it('fingerprints the v1 key ring and ignores later rotations', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'a-'));
    expect(keyringFingerprint(dir)).toBeNull();
    writeKeys(dir);
    const fp = keyringFingerprint(dir)!;
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
    fs.writeFileSync(path.join(dir, 'data-v2.key'), crypto.randomBytes(32).toString('base64'));
    expect(keyringFingerprint(dir)).toBe(fp);
  });

  it('refuses to start when keys are missing, replaced, or absent while encrypted data exists; records on first run', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'b-'));
    expect(() => decideKeyring('abc', null, true, dir)).toThrow(/missing.*will not generate new keys/s);
    writeKeys(dir); const fp = keyringFingerprint(dir)!;
    expect(() => decideKeyring('0'.repeat(64), fp, true, dir)).toThrow(/not the keys this database was encrypted with/);
    expect(() => decideKeyring(null, null, true, dir)).toThrow(/already contains encrypted data/);
    expect(decideKeyring(fp, fp, true, dir)).toBe('ok');
    expect(decideKeyring(null, fp, true, dir)).toBe('record');     // existing install upgrading: keys present → record them
    expect(decideKeyring(null, null, false, dir)).toBe('record');  // brand-new install
  });
});

describe('Single-currency books', () => {
  let admin: Awaited<ReturnType<typeof makeUser>>['agent'];
  beforeAll(async () => { const ctx = await getCtx(); admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent; });
  it('refuses a payment in a currency the ledger does not keep, and records nothing', async () => {
    const r = await admin.post('/api/finance/payments').send({ reference: 'MX-1', direction: 'inbound', amount_minor: 50000, currency: 'MXN', counterparty: 'Cliente', idempotency_key: 'hardening-mxn-1' }).expect(422);
    expect(r.body.error.code).toBe('currency_not_supported');
    expect(r.body.error.message).toContain('USD');
    expect((await admin.get('/api/finance/payments').expect(200)).body.some((p: any) => p.reference === 'MX-1')).toBe(false);
    await admin.post('/api/finance/payments').send({ reference: 'US-1', direction: 'inbound', amount_minor: 50000, currency: 'usd', counterparty: 'Client', idempotency_key: 'hardening-usd-1' }).expect(201);
  });
});

describe('Public link base', () => {
  it('falls back to the request origin only when PUBLIC_BASE_URL is not configured (development)', () => {
    expect(publicBaseUrl({ protocol: 'http', get: () => '127.0.0.1:4100' })).toBe('http://127.0.0.1:4100');
  });
});
