/**
 * PocketBase → Aetherion migration, end to end against REAL PostgreSQL.
 * The fixture is a SQLite file shaped like PocketBase's pb_data/data.db (same collection tables/columns as the
 * Student-Loans-Solutions pb_migrations) plus a pb_data/storage tree, so the importer runs exactly as it would
 * against a production export.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import pg from 'pg';
import { getCtx, makeUser, ownerClient } from './helpers.js';
import { config } from '../server/src/config.js';
import { importPocketBase, verifyImport } from '../legacy-migration/pocketbase/importer.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pb-fixture-'));
const dbPath = path.join(dir, 'data.db'); const storage = path.join(dir, 'storage');
const LEGACY_PW = 'Legacy-Borrower-Pass-2026';
const PDF = Buffer.from('%PDF-1.7\n% legacy signed agreement fixture\n%%EOF\n');

function buildFixture() {
  const s = new DatabaseSync(dbPath);
  s.exec(`CREATE TABLE _collections (id TEXT PRIMARY KEY, name TEXT);
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT, password TEXT, tokenKey TEXT, name TEXT, role TEXT, phone TEXT, phone_verified INTEGER, verified INTEGER, created TEXT, updated TEXT);
    CREATE TABLE leads (id TEXT PRIMARY KEY, name TEXT, email TEXT, phone TEXT, loan_type TEXT, balance TEXT, employment TEXT, message TEXT, consent INTEGER, status TEXT, notes TEXT, follow_up TEXT, created TEXT, updated TEXT);
    CREATE TABLE agreements (id TEXT PRIMARY KEY, title TEXT, body TEXT, lead TEXT, status TEXT, token TEXT, created_by TEXT, sent_at TEXT, viewed_at TEXT, signed_at TEXT, signer_name TEXT, signer_consent INTEGER, signer_ip TEXT, signer_user_agent TEXT, created TEXT, updated TEXT);
    CREATE TABLE agreement_packets (id TEXT PRIMARY KEY, title TEXT, agreement_type TEXT, lead TEXT, case_id TEXT, template_version TEXT, draft_pdf TEXT, signed_pdf TEXT, field_values TEXT, signature_fields TEXT, status TEXT, signer_email TEXT, signer_name TEXT, signer_token_hash TEXT, expires_at TEXT, signed_at TEXT, signatures TEXT, created TEXT, updated TEXT);
    CREATE TABLE agreement_audit_events (id TEXT PRIMARY KEY, agreement TEXT, lead TEXT, event_type TEXT, actor_type TEXT, actor_id TEXT, occurred_at TEXT, event_data TEXT, previous_hash TEXT, event_hash TEXT, created TEXT);
    CREATE TABLE user_mfa (id TEXT PRIMARY KEY, user TEXT, totp_secret_ciphertext TEXT, totp_enabled INTEGER);
    CREATE TABLE app_sessions (id TEXT PRIMARY KEY, session_hash TEXT, user TEXT, expires_at TEXT);
    INSERT INTO _collections VALUES ('pbc_packets_01', 'agreement_packets');`);
  const ins = (t: string, r: Record<string, unknown>) => s.prepare(`INSERT INTO ${t} (${Object.keys(r).join(',')}) VALUES (${Object.keys(r).map(() => '?').join(',')})`).run(...(Object.values(r) as any[]));
  const hash = bcrypt.hashSync(LEGACY_PW, 10).replace(/^\$2b\$/, '$2a$');   // PocketBase (Go) writes $2a$ hashes (same algorithm for ASCII input)
  ins('users', { id: 'u_admin00000001', email: 'pb.admin@example.test', password: hash, tokenKey: 'tk', name: 'PB Admin', role: 'admin', phone: '+15550100', created: '2026-11-20 10:00:00.000Z' });
  ins('users', { id: 'u_member0000002', email: 'pb.member@example.test', password: hash, tokenKey: 'tk', name: 'PB Member', role: 'member', created: '2026-11-21 10:00:00.000Z' });
  ins('users', { id: 'u_nohash0000003', email: 'pb.nohash@example.test', password: '', tokenKey: 'tk', name: 'No Hash', role: 'member' });
  ins('users', { id: 'u_exists0000004', email: 'phoenix@aetherion.test', password: hash, tokenKey: 'tk', name: 'Clash', role: 'admin' });
  ins('user_mfa', { id: 'mfa1', user: 'u_admin00000001', totp_secret_ciphertext: 'xx', totp_enabled: 1 });
  ins('app_sessions', { id: 's1', session_hash: 'h', user: 'u_admin00000001', expires_at: '2026-12-31 00:00:00.000Z' });
  ins('leads', { id: 'l_borrower00001', name: 'Maria Elena Lopez', email: 'Maria.Lopez@Example.test', phone: '555-0101', loan_type: 'Federal', balance: '$25,000–$50,000', employment: 'Education', message: 'PSLF question', consent: 1, status: 'In review', notes: 'Called twice; wants PSLF review.', follow_up: '2027-01-05 17:00:00.000Z', created: '2026-11-25 09:30:00.000Z', updated: '2026-11-26 09:30:00.000Z' });
  ins('leads', { id: 'l_borrower00002', name: 'Sam', email: 'sam@example.test', status: 'Closed', consent: 0, created: '2026-11-26 09:30:00.000Z' });
  ins('agreements', { id: 'a_legacy0000001', title: 'Service Agreement', body: 'ORIGINAL LEGAL TEXT — must be preserved verbatim.', lead: 'l_borrower00001', status: 'signed', token: 'PLAINTEXT-TOKEN-abcdef0123456789', sent_at: '2026-11-25 10:00:00.000Z', signed_at: '2026-11-25 11:00:00.000Z', signer_name: 'Maria Elena Lopez', signer_consent: 1, signer_ip: '203.0.113.9', signer_user_agent: 'UA' });
  ins('agreements', { id: 'a_legacy0000002', title: 'Pending Agreement', body: 'Pending text', lead: 'l_borrower00002', status: 'sent', token: 'PLAINTEXT-TOKEN-ffff' });
  ins('agreement_packets', { id: 'p_packet0000001', title: 'SLS Service Agreement', agreement_type: 'service', lead: 'l_borrower00001', template_version: 'v1', signed_pdf: 'signed_abc.pdf', draft_pdf: 'missing_draft.pdf',
    field_values: JSON.stringify({ client_name: 'Maria Elena Lopez', fee_total: '1,200.00' }), signatures: JSON.stringify([{ point: 'p1', name: 'Maria Elena Lopez' }]), status: 'completed', signer_token_hash: 'deadbeef' });
  ins('agreement_audit_events', { id: 'e2', agreement: 'p_packet0000001', event_type: 'signed', actor_type: 'signer', occurred_at: '2026-11-25 11:00:00.000Z', event_data: '{"points":1}', previous_hash: 'h1', event_hash: 'h2' });
  ins('agreement_audit_events', { id: 'e1', agreement: 'p_packet0000001', event_type: 'sent', actor_type: 'staff', occurred_at: '2026-11-25 10:00:00.000Z', event_data: '{}', previous_hash: '', event_hash: 'h1' });
  s.close();
  fs.mkdirSync(path.join(storage, 'pbc_packets_01', 'p_packet0000001'), { recursive: true });
  fs.writeFileSync(path.join(storage, 'pbc_packets_01', 'p_packet0000001', 'signed_abc.pdf'), PDF);
}

beforeAll(async () => { ctx = await getCtx(); buildFixture(); });
const tryLogin = async (email: string, password: string) => (await request(ctx.app).post('/api/auth/login').send({ email, password })).status;

describe('PocketBase → Aetherion migration (real PostgreSQL)', () => {
  it('dry run reports what would happen and writes nothing', async () => {
    const r = await importPocketBase({ dbPath, storageDir: storage, dryRun: true });
    expect(r.report.users.imported).toBe(3); expect(r.report.leads.imported).toBe(2);
    const c = await ownerClient();
    try { expect((await c.query(`SELECT count(*)::int n FROM users WHERE email LIKE 'pb.%'`)).rows[0].n).toBe(0);
      expect((await c.query(`SELECT count(*)::int n FROM legacy_import_map`)).rows[0].n).toBe(0); } finally { await c.end(); }
  });

  it('imports users, leads, legacy agreements, packets, audit events and files into the tenant', async () => {
    const r = await importPocketBase({ dbPath, storageDir: storage });
    expect(r.report.users).toMatchObject({ source: 4, imported: 3, matched: 1 });
    expect(r.report.leads).toMatchObject({ source: 2, imported: 2 });
    expect(r.report.agreements).toMatchObject({ source: 2, imported: 2 });
    expect(r.report.agreement_packets).toMatchObject({ source: 1, imported: 1 });
    expect(r.report.agreement_audit_events).toMatchObject({ source: 2, imported: 2 });
    expect(r.report.files).toMatchObject({ imported: 1, skipped: 1 });              // the missing draft is reported, not invented
    expect(r.report.app_sessions.skipped).toBe(1);
    const c = await ownerClient();
    try {
      const lead = (await c.query(`SELECT * FROM leads WHERE email = 'maria.lopez@example.test'`)).rows[0];
      expect(lead).toMatchObject({ tenant_id: ctx.holdingsId, first_name: 'Maria', last_name: 'Elena Lopez', status: 'contacted', source: 'pocketbase_import' });
      expect(lead.custom).toMatchObject({ legacy_status: 'In review', loan_type: 'Federal', balance_range: '$25,000–$50,000', contact_consent: true, legacy_pocketbase_id: 'l_borrower00001' });
      expect(new Date(lead.created_at).toISOString()).toBe('2026-11-25T09:30:00.000Z');  // original timestamps preserved
      expect((await c.query(`SELECT body FROM activities WHERE subject_id = $1 AND kind = 'note'`, [lead.id])).rows[0].body).toBe('Called twice; wants PSLF review.');
      expect((await c.query(`SELECT due_at FROM tasks WHERE related_id = $1 AND title LIKE 'Follow up%'`, [lead.id])).rowCount).toBe(1);
      const sam = (await c.query(`SELECT id, status FROM leads WHERE email = 'sam@example.test'`)).rows[0];
      expect(sam.status).toBe('lost');
      expect((await c.query(`SELECT 1 FROM tasks WHERE related_id = $1 AND title LIKE 'Re-send%'`, [sam.id])).rowCount).toBe(1);  // unsigned legacy agreement → re-send task
      const docs = (await c.query(`SELECT category, mime FROM documents WHERE related_id = $1 ORDER BY category`, [lead.id])).rows;
      expect(docs.map((d) => d.category)).toEqual(['agreement_signed_legacy', 'legacy_agreement', 'legacy_agreement']);
      const admin = (await c.query(`SELECT u.*, array_agg(r.key) roles FROM users u JOIN user_roles ur ON ur.user_id = u.id JOIN roles r ON r.id = ur.role_id WHERE email = 'pb.admin@example.test' GROUP BY u.id`)).rows[0];
      expect(admin).toMatchObject({ tenant_id: ctx.holdingsId, mfa_required: true, roles: ['tenant_admin'] });
      expect(admin.password_hash.startsWith('legacy-bcrypt$$2a$')).toBe(true);
      const owner = (await c.query(`SELECT display_name, password_hash FROM users WHERE email = 'phoenix@aetherion.test'`)).rows[0];
      expect(owner.password_hash.startsWith('$argon2id$')).toBe(true);                  // existing account never overwritten
    } finally { await c.end(); }
  });

  it('never stores the plaintext legacy signing tokens; evidence is encrypted at rest; legal text preserved', async () => {
    const c = await ownerClient();
    try {
      const dump = JSON.stringify((await c.query(`SELECT * FROM activities`)).rows) + JSON.stringify((await c.query(`SELECT * FROM leads`)).rows);
      expect(dump.includes('PLAINTEXT-TOKEN')).toBe(false);
      const files = fs.readdirSync(path.join(config.STORAGE_DIR, ctx.holdingsId)).map((f) => fs.readFileSync(path.join(config.STORAGE_DIR, ctx.holdingsId, f)));
      expect(files.some((b) => b.includes('PLAINTEXT-TOKEN') || b.includes('ORIGINAL LEGAL TEXT') || b.includes('203.0.113.9'))).toBe(false);
    } finally { await c.end(); }
    const a = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;   // staff read the evidence through the normal, decrypting document API
    const list = await a.get('/api/documents').expect(200);
    const ev = list.body.find((d: any) => d.name === 'Legacy agreement — Service Agreement.json');
    const body = JSON.parse((await a.get(`/api/documents/${ev.id}/download`).buffer(true).parse((res, cb) => { let d = ''; res.on('data', (x: Buffer) => (d += x)); res.on('end', () => cb(null, d)); }).expect(200)).body);
    expect(body.record.body).toBe('ORIGINAL LEGAL TEXT — must be preserved verbatim.');
    expect(body.record.token).toBeUndefined();
  });

  it('legacy passwords keep working and are upgraded to Argon2id on first login; wrong passwords and missing hashes fail', async () => {
    expect(await tryLogin('pb.member@example.test', 'wrong-password-123')).toBe(401);
    expect(await tryLogin('pb.member@example.test', LEGACY_PW)).toBe(200);
    const c = await ownerClient();
    try {
      expect((await c.query(`SELECT password_hash FROM users WHERE email = 'pb.member@example.test'`)).rows[0].password_hash.startsWith('$argon2id$')).toBe(true);
      expect((await c.query(`SELECT 1 FROM security_events WHERE kind = 'password.upgraded_from_legacy'`)).rowCount).toBeGreaterThan(0);
    } finally { await c.end(); }
    expect(await tryLogin('pb.member@example.test', LEGACY_PW)).toBe(200);       // works again via Argon2id
    expect(await tryLogin('pb.nohash@example.test', 'anything-at-all-1')).toBe(401);
    expect(await tryLogin('pb.admin@example.test', LEGACY_PW)).toBe(200);         // MFA user: password accepted, PIN step still required
  });
  it('a migrated TOTP user must complete Aetherion MFA before reaching business data', async () => {
    const agent = request.agent(ctx.app);
    const r = await agent.post('/api/auth/login').send({ email: 'pb.admin@example.test', password: LEGACY_PW }).expect(200);
    expect(r.body.mfa_required).toBe(true);
    await agent.get('/api/crm/leads').expect(401);
  });

  it('is idempotent: a second run imports nothing new', async () => {
    const r = await importPocketBase({ dbPath, storageDir: storage });
    expect(r.report.users.imported + r.report.leads.imported + r.report.agreements.imported + r.report.agreement_packets.imported).toBe(0);
    const c = await ownerClient();
    try { expect((await c.query(`SELECT count(*)::int n FROM leads WHERE source = 'pocketbase_import'`)).rows[0].n).toBe(2); } finally { await c.end(); }
  });

  it('verification proves every source record is mapped to a live target, and detects changes and losses', async () => {
    expect(await verifyImport(dbPath)).toMatchObject({ ok: true, checked: 9 })  // 4 users + 2 leads + 2 agreements + 1 packet;
    const s = new DatabaseSync(dbPath); s.prepare(`UPDATE leads SET notes = 'edited after import' WHERE id = 'l_borrower00002'`).run(); s.close();
    const v = await verifyImport(dbPath);
    expect(v.ok).toBe(false); expect(v.problems.join()).toContain('leads/l_borrower00002: source changed since import');
  });

  it('import bookkeeping is platform-only (tenant users cannot read it)', async () => {
    const c = new pg.Client({ connectionString: config.DATABASE_APP_URL }); await c.connect();   // the runtime role, as the app uses it
    try {
      await c.query(`SELECT set_config('app.tenant_id', $1, false)`, [ctx.holdingsId]);
      expect((await c.query(`SELECT count(*)::int n FROM legacy_import_map`)).rows[0].n).toBe(0);
      expect((await c.query(`SELECT count(*)::int n FROM legacy_import_runs`)).rows[0].n).toBe(0);
      await expect(c.query(`INSERT INTO legacy_import_runs (source, source_fingerprint, dry_run, tenant_id) VALUES ('pocketbase','x',false,$1)`, [ctx.holdingsId])).rejects.toThrow();
    } finally { await c.end(); }
    const o = await ownerClient();
    try { expect((await o.query(`SELECT count(*)::int n FROM legacy_import_map`)).rows[0].n).toBeGreaterThan(0); } finally { await o.end(); }
  });
});
