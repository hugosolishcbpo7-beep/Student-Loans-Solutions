import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import pg from 'pg';
import { getCtx, makeUser, loginAs, OWNER } from './helpers.js';
import { createBackup, verifyBackup, restoreToNewDatabase } from '../server/src/ops/backup.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
let dir: string;
beforeAll(async () => {
  ctx = await getCtx();
  const a = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  await a.post('/api/crm/leads').send({ first_name: 'Backup', last_name: 'Subject', email: 'backup.subject@example.test' });
  await a.post('/api/documents').send({ name: 'backup-doc.txt', mime: 'text/plain', content_base64: Buffer.from('sensitive backup document').toString('base64') });
});

describe('Encrypted backups & verified restore', () => {
  it('creates an encrypted backup: dump is not readable, manifest is signed, keys are not included', async () => {
    const b = await createBackup('test');
    dir = b.dir;
    const dump = fs.readFileSync(path.join(dir, 'db.dump.enc'));
    expect(dump.subarray(0, 5).toString()).not.toBe('PGDMP');                 // custom-format dumps start with PGDMP when plaintext
    expect(dump.includes(Buffer.from('backup.subject@example.test'))).toBe(false);
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    expect(m.db.cipher).toBe('AES-256-GCM'); expect(m.pg_tools.tool_major).toBe(m.pg_tools.server_major);   // dump tools match the server major (newer pg_dump output breaks restore) expect(m.table_counts.leads).toBeGreaterThan(0); expect(m.storage.length).toBeGreaterThan(0);
    const all = fs.readdirSync(dir, { recursive: true }).map(String);
    expect(all.some((f) => f.endsWith('.key'))).toBe(false);
    for (const f of m.storage) expect(fs.readFileSync(path.join(dir, 'storage', f.path), 'utf8')).not.toContain('sensitive backup document');
  });
  it('restores into a scratch database and verifies row counts, migrations, audit chain and document hashes', async () => {
    const v = await verifyBackup(dir);
    expect(v.ok).toBe(true);
    expect(v.mismatched).toEqual([]); expect(v.audit_chain_matches_source).toBe(true); expect(v.audit_head_matches).toBe(true); expect(v.migrations_match).toBe(true); expect(v.storage_hash_failures).toBe(0);
    const c = new pg.Client({ connectionString: process.env.TEST_DATABASE_OWNER_URL }); await c.connect();
    const left = (await c.query(`SELECT count(*)::int n FROM pg_database WHERE datname LIKE 'aetherion_verify_%'`)).rows[0].n; await c.end();
    expect(left).toBe(0);                                                       // scratch database dropped
  });
  it('detects a tampered manifest', async () => {
    const t = `${dir}-tampered`; fs.cpSync(dir, t, { recursive: true });
    const mf = path.join(t, 'manifest.json'); const m = JSON.parse(fs.readFileSync(mf, 'utf8')); m.table_counts.leads += 1; fs.writeFileSync(mf, JSON.stringify(m, null, 2));
    const v = await verifyBackup(t);
    expect(v.ok).toBe(false); expect(String(v.error)).toMatch(/signature invalid/);
    fs.rmSync(t, { recursive: true, force: true });
  });
  it('detects a corrupted encrypted dump', async () => {
    const t = `${dir}-corrupt`; fs.cpSync(dir, t, { recursive: true });
    const f = path.join(t, 'db.dump.enc'); const buf = fs.readFileSync(f); buf[100] ^= 0xff; fs.writeFileSync(f, buf);
    const v = await verifyBackup(t);
    expect(v.ok).toBe(false); expect(String(v.error)).toMatch(/hash mismatch/);
    fs.rmSync(t, { recursive: true, force: true });
  });
  it('recovery restores into a NEW database and refuses to overwrite the running one', async () => {
    await expect(restoreToNewDatabase(dir, 'aetherion_test')).rejects.toThrow(/Refusing/);
    const name = `aetherion_recovered_${Date.now().toString(36)}`;
    const r = await restoreToNewDatabase(dir, name);
    const u = new URL(process.env.TEST_DATABASE_OWNER_URL!); u.pathname = `/${name}`;
    const c = new pg.Client({ connectionString: u.toString() }); await c.connect();
    await c.query(`SET app.platform = 'on'`);
    expect((await c.query(`SELECT count(*)::int n FROM leads WHERE email = 'backup.subject@example.test'`)).rows[0].n).toBe(1);
    await c.end();
    const admin = new pg.Client({ connectionString: process.env.TEST_DATABASE_OWNER_URL }); await admin.connect();
    await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`); await admin.end();
    fs.rmSync(r.storage_dir, { recursive: true, force: true });
  });
  it('API: only the platform owner can run and verify backups', async () => {
    const a = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
    expect((await a.get('/api/ops/backups')).status).toBe(403);
    const o = await loginAs(OWNER.email, OWNER.password);
    const list = await o.get('/api/ops/backups');
    expect(list.status).toBe(200);
    expect(list.body.backups.find((b: any) => b.location === dir).verify_status).toBe('passed');
  });
});
