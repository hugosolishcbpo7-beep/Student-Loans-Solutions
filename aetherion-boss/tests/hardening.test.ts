/** Hardening: encryption-key guard, single-currency books, public link base. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { decideKeyring, keyringFingerprint, keyDirStatus, encryptedDataInventory } from '../server/src/sentinel/keyguard.js';
import { withPlatform } from '../server/src/db/pool.js';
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

  it('refuses to start when keys are missing, replaced, incomplete, or absent while encrypted data exists; records on first run', () => {
    const dir = fs.mkdtempSync(path.join(tmp, 'b-'));
    const data = [{ source: 'client_bank_accounts.account_enc', purpose: 'data' as const }];
    expect(() => decideKeyring('abc', keyDirStatus(dir), data, dir)).toThrow(/missing.*will not generate new keys.*client_bank_accounts/s);
    expect(() => decideKeyring(null, keyDirStatus(dir), data, dir)).toThrow(/missing data-v1\.key, but the database already contains data encrypted with it/);
    writeKeys(dir); const full = keyDirStatus(dir);
    expect(full.missing).toEqual([]);
    expect(() => decideKeyring('0'.repeat(64), full, data, dir)).toThrow(/not the keys this database was encrypted with/);
    expect(decideKeyring(full.fingerprint, full, data, dir)).toBe('ok');
    expect(decideKeyring(null, full, data, dir)).toBe('record');                    // existing install upgrading: keys present → record them
    expect(decideKeyring(null, keyDirStatus(fs.mkdtempSync(path.join(tmp, 'n-'))), [], dir)).toBe('record');   // brand-new install
    // Incomplete key directory: one key file lost.
    fs.rmSync(path.join(dir, 'data-v1.key'));
    const partial = keyDirStatus(dir);
    expect(partial.missing).toEqual(['data-v1.key']);
    expect(() => decideKeyring(null, partial, data, dir)).toThrow(/missing data-v1\.key, but the database already contains data encrypted with it/);
    expect(() => decideKeyring(full.fingerprint, partial, data, dir)).toThrow(/missing: data-v1\.key/);
    expect(decideKeyring(null, partial, [], dir)).toBe('record');                   // nothing encrypted yet: safe to complete the ring
  });

  it('keys are created lazily: a missing key nothing depends on is fine; a missing key that data needs is not', () => {
    // Fresh install where the seed stored only documents: only file-v1.key exists (this is what CI looks like).
    const dir = fs.mkdtempSync(path.join(tmp, 'c-'));
    fs.writeFileSync(path.join(dir, 'file-v1.key'), crypto.randomBytes(32).toString('base64'));
    const docs = [{ source: 'documents (encrypted files)', purpose: 'file' as const }];
    expect(decideKeyring(null, keyDirStatus(dir), docs, dir)).toBe('record');
    // …but if the file key were the one missing, the documents could not be read: refuse.
    const dir2 = fs.mkdtempSync(path.join(tmp, 'd-'));
    fs.writeFileSync(path.join(dir2, 'data-v1.key'), crypto.randomBytes(32).toString('base64'));
    expect(() => decideKeyring(null, keyDirStatus(dir2), docs, dir2)).toThrow(/missing file-v1\.key.*documents \(encrypted files\) \[file\]/s);
  });

  it('inventories every column and store that depends on the keys, including bank accounts', async () => {
    const ctx = await getCtx(); const a = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
    const l = (await a.post('/api/crm/leads').send({ first_name: 'Key', last_name: 'Inventory', phone: '6195550100' }).expect(201)).body.lead.id;
    await a.post(`/api/crm/clients/${l}/bank-accounts`).send({ holder_name: 'Key Inventory', bank_name: 'Chase', account_type: 'checking', routing_number: '021000021', account_number: '123456789' }).expect(201);
    await a.patch(`/api/crm/clients/${l}/profile`).send({ ssn: '111-22-3333' }).expect(200);
    await a.post(`/api/crm/clients/${l}/sms`).send({ body: 'hello' }).expect(201);
    const found = await withPlatform((db) => encryptedDataInventory(db));
    expect(found).toEqual(expect.arrayContaining([
      { source: 'client_bank_accounts.account_enc', purpose: 'data' }, { source: 'leads.ssn_enc', purpose: 'data' }, { source: 'outbox_messages.body_enc', purpose: 'data' }]));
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
