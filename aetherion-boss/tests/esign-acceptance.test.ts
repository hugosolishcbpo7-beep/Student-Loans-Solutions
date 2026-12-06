/**
 * E-signature acceptance — real PostgreSQL, real PDF stamping, real encryption; no mocks.
 * Complements tests/agreements.test.ts (consent, wrong client name, missing/foreign points, link reuse, unassigned
 * countersigner, chain tampering, void/expiry link refusal, template tenant isolation).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import { getCtx, makeUser, ownerClient, lastOutboxBody } from './helpers.js';
import { buildApp } from '../server/src/app.js';
import { withTenant } from '../server/src/db/pool.js';
import { verifyEvents } from '../server/src/modules/agreements/service.js';
import { config } from '../server/src/config.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let ctx: Awaited<ReturnType<typeof getCtx>>; let admin: Agent; let adminName: string; let adminEmail: string; let tplId: string; let def: any;
const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const values = (name: string, email: string) => ({ client_id: `ACC-${crypto.randomUUID().slice(0, 6)}`, client_full_name: name, agreement_date: '2026-12-05', street_address: '1 Test St, San Diego, CA 92101',
  primary_phone: '(619) 555-0100', client_email: email, new_program: 'IDR', estimated_total_balance: '10000.00', estimated_new_payment: '0.00', number_of_loans: '1',
  client_ssn: '987-65-4321', client_dob: '1990-01-01', pslf_candidate: 'No', fee_total: '499.00', monthly_assurance_fee: '25.00', employer_name: 'Test Employer Inc (TEST)', employer_address: '1 Test Way, San Diego CA 92101', employer_phone: '(619) 555-0100', employer_for_income: 'Test Employer Inc (TEST)' });
const clientPoints = () => def.signature_points.filter((p: any) => p.role === 'client' && p.required).map((p: any) => p.id);
const companyPoints = () => def.signature_points.filter((p: any) => p.role === 'company').map((p: any) => p.id);
const bin = (r: any, cb: any) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); };

/** Prepare + send a packet; returns its id and the client signing token. */
async function issue(name = 'Test Client', email = `client.${crypto.randomUUID().slice(0, 8)}@example.test`, lead_id?: string) {
  const pk = (await admin.post('/api/agreements/packets').send({ template_id: tplId, values: values(name, email), draft_schedule: [{ date: '2027-01-05', amount: '50.00' }], client: { name, email }, ...(lead_id ? { lead_id } : {}) }).expect(201)).body;
  const token = (await admin.post(`/api/agreements/packets/${pk.id}/send`).send({}).expect(200)).body.signing_link.split('/sign/')[1];
  return { id: pk.id as string, token: token as string, name };
}
const consent = (token: string) => request(ctx.app).post(`/api/sign/${token}/consent`).send({ agree_electronic_records: true, acknowledge_disclosures: true });
const sign = (token: string, name: string, extra: Record<string, unknown> = {}) => request(ctx.app).post(`/api/sign/${token}/sign`).send({ intent: true, signature_name: name, points: clientPoints(), ...extra });
const countersign = (agent: Agent, id: string, name = adminName) => agent.post(`/api/agreements/packets/${id}/countersign`).send({ intent: true, signature_name: name, points: companyPoints() });
const packetStatus = async (id: string) => { const c = await ownerClient(); try { return (await c.query(`SELECT status FROM agreement_packets WHERE id = $1`, [id])).rows[0].status as string; } finally { await c.end(); } };

beforeAll(async () => {
  ctx = await getCtx();
  const a = await makeUser(ctx.holdingsId, 'tenant_admin'); admin = a.agent; adminEmail = a.email;
  adminName = (await admin.get('/api/auth/me')).body.user.display_name;
  tplId = (await admin.get('/api/agreements/templates')).body.find((t: any) => t.key === 'slf_service_agreement').id;
  def = await withTenant(ctx.holdingsId, async (db) => (await db.query(`SELECT definition FROM agreement_templates WHERE id = $1`, [tplId])).rows[0].definition);
});

describe('Signing order and company signer identity', () => {
  it('the company cannot countersign before the client, and must type its own account name', async () => {
    const p = await issue();
    expect((await countersign(admin, p.id).expect(409)).body.error.code).toBe('client_signature_required');
    await consent(p.token).expect(200); await sign(p.token, p.name).expect(200);
    expect((await countersign(admin, p.id, 'Somebody Else').expect(400)).body.error.code).toBe('name_mismatch');
    const other = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
    await countersign(other, p.id, (await other.get('/api/auth/me')).body.user.display_name).expect(403);      // not the assigned signer
    expect((await countersign(admin, p.id).expect(200)).body.status).toBe('completed');
  });
});

describe('State, revocation and replay', () => {
  it('a voided packet cannot be signed, even with a link opened before the void', async () => {
    const p = await issue();
    await request(ctx.app).get(`/api/sign/${p.token}`).expect(200); await consent(p.token).expect(200);
    await admin.post(`/api/agreements/packets/${p.id}/void`).send({ reason: 'Client asked to stop' }).expect(200);
    expect([401, 409, 410]).toContain((await sign(p.token, p.name)).status);
    expect(await packetStatus(p.id)).toBe('voided');
  });

  it('an expired or revoked link cannot sign', async () => {
    const p = await issue(); await consent(p.token).expect(200);
    const c = await ownerClient();
    try { await c.query(`UPDATE agreement_signers SET token_expires_at = now() - interval '1 minute' WHERE packet_id = $1 AND role = 'client'`, [p.id]); } finally { await c.end(); }
    expect([401, 410]).toContain((await sign(p.token, p.name)).status);
    const q = await issue(); await consent(q.token).expect(200);
    const c2 = await ownerClient();
    try { await c2.query(`UPDATE agreement_signers SET token_revoked_at = now() WHERE packet_id = $1 AND role = 'client'`, [q.id]); } finally { await c2.end(); }
    expect([401, 410]).toContain((await sign(q.token, q.name)).status);
  });

  it('simultaneous signing requests produce exactly one signature', async () => {
    const p = await issue(); await consent(p.token).expect(200);
    const rs = await Promise.all([sign(p.token, p.name), sign(p.token, p.name), sign(p.token, p.name)]);
    expect(rs.filter((r) => r.status === 200)).toHaveLength(1);
    const c = await ownerClient();
    try {
      const n = (await c.query(`SELECT count(*)::int n FROM agreement_signature_marks m JOIN agreement_signers s ON s.id = m.signer_id WHERE m.packet_id = $1 AND s.role = 'client'`, [p.id])).rows[0].n;
      expect(n).toBe(clientPoints().length);
    } finally { await c.end(); }
  });

  it('simultaneous void and sign never leave a signature recorded after the void', async () => {
    for (let i = 0; i < 3; i++) {
      const p = await issue(); await consent(p.token).expect(200);
      await Promise.all([sign(p.token, p.name), admin.post(`/api/agreements/packets/${p.id}/void`).send({ reason: 'race' })]);
      const c = await ownerClient();
      try {
        const ev = (await c.query(`SELECT event_type FROM agreement_events WHERE packet_id = $1 ORDER BY seq`, [p.id])).rows.map((r) => r.event_type);
        const v = ev.indexOf('packet.voided');
        if (v >= 0) expect(ev.slice(v + 1)).not.toContain('signature.applied');
      } finally { await c.end(); }
    }
  });
});

describe('Signature input validation', () => {
  it('rejects non-PNG and oversized signature images and missing points; accepts a real PNG', async () => {
    const p = await issue(); await consent(p.token).expect(200);
    await sign(p.token, p.name, { signature_image: `data:image/png;base64,${Buffer.from('<svg onload=alert(1)>').toString('base64')}` }).expect(400);
    await sign(p.token, p.name, { signature_image: `data:image/png;base64,${Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(210_000)]).toString('base64')}` }).expect(400);
    await sign(p.token, p.name, { points: clientPoints().slice(1) }).expect(400);
    await sign(p.token, p.name, { signature_image: PNG_1PX }).expect(200);
  });
});

describe('Completed document: integrity, retrieval, isolation', () => {
  let done: { id: string; token: string; name: string }; let customer: Agent;
  beforeAll(async () => {
    const leadEmail = `esign.${crypto.randomUUID().slice(0, 8)}@example.test`;
    const lead = (await admin.post('/api/crm/leads').send({ first_name: 'Esign', last_name: 'Customer', email: leadEmail }).expect(201)).body.lead;
    const inv = (await admin.post('/api/portal/invites').send({ lead_id: lead.id }).expect(201)).body;
    expect(await lastOutboxBody(leadEmail)).toContain('/portal/activate/');
    await request(ctx.app).post(`/api/portal-activate/${inv.activation_link.split('/portal/activate/')[1]}`).send({ password: 'Esign-Portal-Password-2027' }).expect(200);
    customer = request.agent(ctx.app) as unknown as Agent;
    await customer.post('/api/auth/login').send({ email: leadEmail, password: 'Esign-Portal-Password-2027' }).expect(200);
    done = await issue('Esign Customer', leadEmail, lead.id);
    await consent(done.token).expect(200); await sign(done.token, done.name, { signature_image: PNG_1PX }).expect(200);
    await countersign(admin, done.id).expect(200);
  });

  it('the signed PDF hash matches the packet record and the completion event; the event chain verifies', async () => {
    const pdf = await admin.get(`/api/agreements/packets/${done.id}/signed.pdf`).buffer(true).parse(bin).expect(200);
    const hash = crypto.createHash('sha256').update(pdf.body).digest('hex');
    const c = await ownerClient();
    try {
      expect((await c.query(`SELECT status, signed_sha256 FROM agreement_packets WHERE id = $1`, [done.id])).rows[0]).toMatchObject({ status: 'completed', signed_sha256: hash });
      const ev = (await c.query(`SELECT document_sha256 FROM agreement_events WHERE packet_id = $1 AND event_type = 'packet.completed'`, [done.id])).rows;
      expect(ev).toHaveLength(1); expect(ev[0].document_sha256).toBe(hash);
      const marks = (await c.query(`SELECT point_id FROM agreement_signature_marks WHERE packet_id = $1`, [done.id])).rows.map((r) => r.point_id).sort();
      expect(marks).toEqual([...clientPoints(), ...companyPoints()].sort());
    } finally { await c.end(); }
    expect((await PDFDocument.load(pdf.body)).getPageCount()).toBeGreaterThanOrEqual(25);       // 24 source pages + certificate
    expect((await withTenant(ctx.holdingsId, (db) => verifyEvents(db, done.id))).ok).toBe(true);
  });

  it('the customer retrieves their own signed PDF from the portal; nobody else can', async () => {
    const mine = await customer.get(`/api/portal/customer/agreements/${done.id}/signed.pdf`).buffer(true).parse(bin).expect(200);
    const staff = await admin.get(`/api/agreements/packets/${done.id}/signed.pdf`).buffer(true).parse(bin).expect(200);
    expect(Buffer.compare(mine.body, staff.body)).toBe(0);
    const other = await issue();
    expect([403, 404]).toContain((await customer.get(`/api/portal/customer/agreements/${other.id}/signed.pdf`)).status);
    await request(ctx.app).get(`/api/agreements/packets/${done.id}/signed.pdf`).expect(401);
    expect((await request(ctx.app).get(`/api/sign/${done.token}`).expect(200)).body.signer.signed_at).toBeTruthy();   // read-only: shows it was signed
  });

  it('another tenant cannot read the packet, its PDF or its evidence', async () => {
    const outsider = (await makeUser(ctx.demoId, 'tenant_admin')).agent;
    expect([403, 404]).toContain((await outsider.get(`/api/agreements/packets/${done.id}`)).status);
    expect([403, 404]).toContain((await outsider.get(`/api/agreements/packets/${done.id}/signed.pdf`)).status);
  });

  it('a stored signed PDF that is altered on disk is refused, never served', async () => {
    const c = await ownerClient(); let file = ''; let original: Buffer | null = null;
    try {
      const ref = (await c.query(`SELECT d.storage_ref FROM agreement_packets p JOIN documents d ON d.id = p.signed_document_id WHERE p.id = $1`, [done.id])).rows[0].storage_ref;
      file = path.join(config.STORAGE_DIR, ref); original = fs.readFileSync(file);
      const t = original.toString('utf8'); fs.writeFileSync(file, t.slice(0, -12) + (t.slice(-12, -2) === 'AAAAAAAAAA' ? 'BBBBBBBBBB' : 'AAAAAAAAAA') + t.slice(-2));
      expect((await admin.get(`/api/agreements/packets/${done.id}/signed.pdf`)).status).not.toBe(200);
    } finally { if (original) fs.writeFileSync(file, original); await c.end(); }
    await admin.get(`/api/agreements/packets/${done.id}/signed.pdf`).expect(200);
  });
});

describe('Failure and restart', () => {
  it('if the signed PDF cannot be generated, countersigning rolls back completely', async () => {
    const p = await issue(); await consent(p.token).expect(200); await sign(p.token, p.name).expect(200);
    const c = await ownerClient(); let file = ''; let original: Buffer | null = null;
    try {
      const ref = (await c.query(`SELECT d.storage_ref FROM agreement_templates t JOIN documents d ON d.id = t.source_document_id WHERE t.id = $1`, [tplId])).rows[0].storage_ref;
      file = path.join(config.STORAGE_DIR, ref); original = fs.readFileSync(file);
      fs.writeFileSync(file, 'corrupted');
      expect((await countersign(admin, p.id)).status).toBeGreaterThanOrEqual(500);
      const s = (await c.query(`SELECT p.status, (SELECT signed_at FROM agreement_signers WHERE packet_id = p.id AND role = 'company') company_signed,
        (SELECT count(*)::int FROM agreement_signature_marks m JOIN agreement_signers g ON g.id = m.signer_id WHERE m.packet_id = p.id AND g.role = 'company') company_marks FROM agreement_packets p WHERE p.id = $1`, [p.id])).rows[0];
      expect(s).toMatchObject({ status: 'partially_signed', company_signed: null, company_marks: 0 });
    } finally { if (original) fs.writeFileSync(file, original); await c.end(); }
    expect((await countersign(admin, p.id).expect(200)).body.status).toBe('completed');
  });

  it('an incomplete workflow survives a server restart and completes afterwards', async () => {
    const p = await issue(); await consent(p.token).expect(200); await sign(p.token, p.name).expect(200);
    const a2 = request.agent(buildApp());                                                       // fresh app instance, same database
    await a2.post('/api/auth/login').send({ email: adminEmail, password: 'Tenant-Test-Password-123' }).expect(200);
    expect((await a2.post(`/api/agreements/packets/${p.id}/countersign`).send({ intent: true, signature_name: adminName, points: companyPoints() }).expect(200)).body.status).toBe('completed');
  });
});
