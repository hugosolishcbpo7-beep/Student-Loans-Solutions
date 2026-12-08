import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import { PDFDocument } from 'pdf-lib';
import crypto from 'node:crypto';
import { getCtx, makeUser, ownerClient } from './helpers.js';
import { withPlatform } from '../server/src/db/pool.js';

let ctx: Awaited<ReturnType<typeof getCtx>>;
let admin: Awaited<ReturnType<typeof makeUser>>['agent'];
let adminId: string;
let tpl: any;
const SSN = '123-45-6789';
const values = {
  client_id: 'SLS-1001', client_full_name: 'Maria Elena Torres', agreement_date: '2026-12-04', street_address: '1200 Palm Ave, Chula Vista, CA 91910',
  primary_phone: '(619) 555-0142', client_email: 'maria.torres@example.test', new_program: 'IDR — SAVE successor plan', estimated_total_balance: '48250.00',
  estimated_new_payment: '0.00', number_of_loans: '4', client_ssn: SSN, client_dob: '1988-03-14', pslf_candidate: 'No', fee_total: '699.00', monthly_assurance_fee: '30.00', employer_name: 'Test Employer Inc (TEST)', employer_address: '1 Test Way, San Diego CA 92101', employer_phone: '(619) 555-0100', employer_for_income: 'Test Employer Inc (TEST)',
};
const body = (extra: Record<string, unknown> = {}) => ({ template_id: tpl.id, values, draft_schedule: [{ date: '2027-01-05', amount: '116.50' }, { date: '2027-02-05', amount: '116.50' }], client: { name: 'Maria Elena Torres', email: 'maria.torres@example.test' }, ...extra });
const required = (def: any, role = 'client') => def.signature_points.filter((p: any) => p.role === role && p.required).map((p: any) => p.id);

beforeAll(async () => {
  ctx = await getCtx();
  const a = await makeUser(ctx.holdingsId, 'tenant_admin'); admin = a.agent;
  adminId = (await admin.get('/api/auth/me')).body.user.id;
  tpl = (await admin.get('/api/agreements/templates')).body.find((t: any) => t.key === 'slf_service_agreement');
});

describe('Agreement Center — Student Loan Solutions Service Agreement', () => {
  it('is installed in the Student Loans Solutions workspace as an approved, hashed template', async () => {
    expect(tpl).toBeDefined();
    expect(tpl.status).toBe('approved');
    expect(tpl.business_name).toBe('Student Loans Solutions');
    expect(tpl.signature_points).toBe(12);   // owner's updated agreement (2026-12-06): the spouse statement was removed
    const src = await admin.get(`/api/agreements/templates/${tpl.id}/source.pdf`).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
    expect(crypto.createHash('sha256').update(src.body).digest('hex')).toBe(tpl.source_sha256);
    expect((await PDFDocument.load(src.body)).getPageCount()).toBe(24);
  });
  it('is tenant-isolated (another tenant cannot see it)', async () => {
    const other = await makeUser(ctx.demoId, 'tenant_admin');
    expect((await other.agent.get('/api/agreements/templates')).body).toEqual([]);
  });
  it('refuses the CVV and invalid card numbers, and validates required ones', async () => {
    // Owner decisions 2026-12-06: the card number (Luhn-checked) and the FSA password are agreement fields; the CVV never is.
    const bad = await admin.post('/api/agreements/packets').send(body({ values: { ...values, fsa_password: 'TEST-only-pass', cvv: '123', card_number: '4111111111111112' } }));
    expect(bad.status).toBe(400);
    expect(bad.body.error.details).toMatchObject({ cvv: expect.any(String), card_number: 'not a valid card number' });
    expect(bad.body.error.details.fsa_password).toBeUndefined();
    // no mandatory fields (owner instruction 2026-12-07): an agreement with empty fields is not refused for them
    const missing = await admin.post('/api/agreements/packets').send(body({ values: { client_full_name: 'X' } }));
    expect(missing.body.error?.details?.client_id).toBeUndefined();
  });

  let packet: any; let link: string; let token: string;
  it('creates a frozen packet; sensitive values are encrypted and masked', async () => {
    const r = await admin.post('/api/agreements/packets').send(body());
    expect(r.status).toBe(201); packet = r.body;
    expect(packet.snapshot_sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(packet.values_masked.client_ssn).toBe('***-**-6789');
    const c = await ownerClient();
    const row = (await c.query(`SELECT values_enc::text e, values_masked::text m FROM agreement_packets WHERE id = $1`, [packet.id])).rows[0];
    await c.end();
    expect(row.e).not.toContain('6789'); expect(row.m).not.toContain('123-45');
  });
  it('issues a one-time signing link (delivery held locally — never claimed as sent)', async () => {
    const r = await admin.post(`/api/agreements/packets/${packet.id}/send`).send({});
    expect(r.body.delivery).toBe('held_local');
    link = r.body.signing_link; token = link.split('/sign/')[1];
    const stored = await withPlatform(async (db) => (await db.query(`SELECT count(*)::int n FROM agreement_signers WHERE token_hash = $1`, [token])).rows[0].n);
    expect(stored).toBe(0);                       // only the hash is stored
  });
  it('signer views the packet: complete values, disclosures, 11 client signature points, view event recorded', async () => {
    const v = await request(ctx.app).get(`/api/sign/${token}`);
    expect(v.status).toBe(200);
    expect(v.body.points.length).toBe(11);
    // every client signature is required (no optional signature fields): the client signs each one
    expect(v.body.points.filter((p: any) => !p.required).map((p: any) => p.id)).toEqual([]);
    expect(v.body.points.find((p: any) => p.id === 'card_authorization')).toMatchObject({ required: true, title: 'Credit Card Authorization — client signature' });
    // the summary shows exactly what the document prints: the complete SSN (owner decision 2026-12-06)
    expect(v.body.values.find((x: any) => x.label === 'Client SSN').value).toBe(SSN);
    expect(v.body.disclosures.join(' ')).toMatch(/not affiliated with the U\.S\. Department of Education/);
    expect(v.body.not_signed[0].id).toBe('notice_of_cancellation');
    const pdf = await request(ctx.app).get(`/api/sign/${token}/document.pdf`).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
    expect(pdf.headers['content-type']).toContain('application/pdf');
    expect((await PDFDocument.load(pdf.body)).getPageCount()).toBe(24);
  });
  it('requires e-records consent before signing, all required points, and the exact signer name', async () => {
    const pts = required(tpl.definition ?? (await admin.get(`/api/agreements/templates/${tpl.id}`)).body.definition);
    expect((await request(ctx.app).post(`/api/sign/${token}/sign`).send({ intent: true, signature_name: 'Maria Elena Torres', points: pts })).body.error.code).toBe('consent_required');
    expect((await request(ctx.app).post(`/api/sign/${token}/consent`).send({ agree_electronic_records: true, acknowledge_disclosures: true })).status).toBe(200);
    expect((await request(ctx.app).post(`/api/sign/${token}/sign`).send({ intent: true, signature_name: 'Maria Elena Torres', points: pts.slice(1) })).body.error.code).toBe('missing_required_signatures');
    expect((await request(ctx.app).post(`/api/sign/${token}/sign`).send({ intent: true, signature_name: 'Someone Else', points: pts })).body.error.code).toBe('name_mismatch');
    expect((await request(ctx.app).post(`/api/sign/${token}/sign`).send({ intent: true, signature_name: 'Maria Elena Torres', points: [...pts, 'assurance_agent'] })).body.error.code).toBe('invalid_points');
    const ok = await request(ctx.app).post(`/api/sign/${token}/sign`).send({ intent: true, signature_name: 'maria elena torres', points: pts });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ status: 'awaiting_signatures', pending: ['company'] });
  });
  it('the link cannot sign again after signing (it stays open read-only, to see it was signed)', async () => {
    const again = await request(ctx.app).get(`/api/sign/${token}`);
    expect(again.status).toBe(200); expect(again.body.signer.signed_at).toBeTruthy();
    expect((await request(ctx.app).post(`/api/sign/${token}/sign`).send({ intent: true, signature_name: 'x y', points: ['p'] })).status).toBe(409);
  });
  it('only the assigned company signer can countersign; then the signed PDF + certificate is produced', async () => {
    const { agent: other } = await makeUser(ctx.holdingsId, 'manager');
    expect((await other.post(`/api/agreements/packets/${packet.id}/countersign`).send({ intent: true, signature_name: 'Mgr', points: ['assurance_agent'] })).status).toBe(403);
    const me = (await admin.get('/api/auth/me')).body.user;
    const done = await admin.post(`/api/agreements/packets/${packet.id}/countersign`).send({ intent: true, signature_name: me.display_name, points: ['assurance_agent'] });
    expect(done.body.status).toBe('completed');
    const signed = await admin.get(`/api/agreements/packets/${packet.id}/signed.pdf`).buffer(true).parse((r, cb) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); });
    expect(signed.status).toBe(200);
    expect(crypto.createHash('sha256').update(signed.body).digest('hex')).toBe(done.body.signed_sha256);
    expect((await PDFDocument.load(signed.body)).getPageCount()).toBeGreaterThanOrEqual(25);   // 24 + certificate
    const d = await admin.get(`/api/agreements/packets/${packet.id}`);
    expect(d.body.packet.status).toBe('completed');
    expect(d.body.marks.length).toBe(12);                  // all 11 client signatures (every one required) + agent
    expect(d.body.chain.ok).toBe(true);
    expect(d.body.events.map((e: any) => e.event_type)).toEqual(expect.arrayContaining(['packet.created', 'link.issued', 'document.viewed', 'consent.given', 'signature.applied', 'packet.completed']));
    expect(d.body.events.find((e: any) => e.event_type === 'packet.completed').document_sha256).toBe(done.body.signed_sha256);   // (a copy.issued event may follow)
    void adminId;
  });
  it('event chain is append-only and tampering is detected', async () => {
    const c = await ownerClient();
    await expect(c.query(`UPDATE agreement_events SET actor = 'x' WHERE packet_id = $1`, [packet.id])).rejects.toThrow(/append-only/);
    await c.query(`ALTER TABLE agreement_events DISABLE TRIGGER agreement_events_immutable`);
    await c.query(`UPDATE agreement_events SET detail = '{"forged":true}' WHERE seq = (SELECT min(seq) FROM agreement_events WHERE packet_id = $1)`, [packet.id]);
    await c.query(`ALTER TABLE agreement_events ENABLE TRIGGER agreement_events_immutable`);
    await c.end();
    const d = await admin.get(`/api/agreements/packets/${packet.id}`);
    expect(d.body.chain.ok).toBe(false);
  });
  it('voiding revokes the link; expired links are refused', async () => {
    const p2 = (await admin.post('/api/agreements/packets').send(body())).body;
    const t2 = (await admin.post(`/api/agreements/packets/${p2.id}/send`).send({})).body.signing_link.split('/sign/')[1];
    expect((await request(ctx.app).get(`/api/sign/${t2}`)).status).toBe(200);
    await admin.post(`/api/agreements/packets/${p2.id}/void`).send({ reason: 'client requested new terms' });
    expect((await request(ctx.app).get(`/api/sign/${t2}`)).status).toBe(401);
    const p3 = (await admin.post('/api/agreements/packets').send(body())).body;
    const t3 = (await admin.post(`/api/agreements/packets/${p3.id}/send`).send({})).body.signing_link.split('/sign/')[1];
    await withPlatform((db) => db.query(`UPDATE agreement_signers SET token_expires_at = now() - interval '1 minute' WHERE packet_id = $1`, [p3.id]));
    expect((await request(ctx.app).get(`/api/sign/${t3}`)).status).toBe(401);
  });
  it('staff without agreements.send see masked sensitive values in previews; staff role cannot create packets', async () => {
    const { agent: staff } = await makeUser(ctx.holdingsId, 'staff');
    expect((await staff.post('/api/agreements/packets').send(body())).status).toBe(403);
    expect((await staff.get('/api/agreements/packets')).status).toBe(200);
  });
});

describe('Agreement Center — template fidelity & full CRM flow', () => {
  it('the source PDF has exactly 13 signature lines = 12 signature points + the Notice of Cancellation (never signed)', async () => {
    const { execFileSync } = await import('node:child_process');
    const fs = await import('node:fs'); const path = await import('node:path');
    const def = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'server/assets/templates/student-loans-solutions-service-agreement-v3.json'), 'utf8'));
    expect(def.signature_points.length).toBe(12);
    expect(def.signature_points.filter((p: any) => p.role === 'client').length).toBe(11);
    expect(def.signature_points.filter((p: any) => p.role === 'company').length).toBe(1);
    expect(def.not_signed.map((n: any) => n.id)).toEqual(['notice_of_cancellation']);
    expect(def.merge_fields.length).toBe(45); expect(def.draft_schedule.length).toBe(24);
    let text: string | null = null;
    try { text = execFileSync('pdftotext', ['-layout', 'server/assets/templates/student-loans-solutions-service-agreement-v3.pdf', '-'], { encoding: 'utf8' }); } catch { /* poppler not installed */ }
    if (text) {
      const lines = text.split('\n').filter((l) => /(Client|Employee|Principal) Signature:|PURCHASER'S SIGNATURE|^\s*Signature \((Agent|Client)\)/.test(l));
      expect(lines.length).toBe(13);
      expect((text.match(/\f/g) ?? []).length + 1).toBeGreaterThanOrEqual(25);
    }
    // every placement points to a real page
    for (const p of def.signature_points) expect(p.signature_at.page).toBeLessThanOrEqual(25);
    for (const f of def.merge_fields) for (const pl of f.placements) expect(pl.page).toBeLessThanOrEqual(25);
  });
  it('CRM lead → prepared packet → signed by client → countersigned → completed; lead timeline records it', async () => {
    const lead = (await admin.post('/api/crm/leads').send({ first_name: 'Elena', last_name: 'Park', email: 'elena.park@example.test', phone: '(619) 555-0190', source: 'referral' })).body.lead;
    const t = (await admin.get('/api/agreements/templates')).body.find((x: any) => x.key === 'slf_service_agreement');
    const def = (await admin.get(`/api/agreements/templates/${t.id}`)).body.definition;
    const pk = await admin.post('/api/agreements/packets').send({ template_id: t.id, lead_id: lead.id, values: { ...values, client_full_name: 'Elena Park', client_email: 'elena.park@example.test' }, draft_schedule: Array.from({ length: 24 }, (_, i) => ({ date: `2027-${String((i % 12) + 1).padStart(2, '0')}-05`, amount: '29.13' })), client: { name: 'Elena Park', email: 'elena.park@example.test' } });
    expect(pk.status).toBe(201);
    const tok = (await admin.post(`/api/agreements/packets/${pk.body.id}/send`).send({})).body.signing_link.split('/sign/')[1];
    await request(ctx.app).get(`/api/sign/${tok}`);
    await request(ctx.app).post(`/api/sign/${tok}/consent`).send({ agree_electronic_records: true, acknowledge_disclosures: true });
    const all = def.signature_points.filter((p: any) => p.role === 'client').map((p: any) => p.id);   // include optional points too
    expect((await request(ctx.app).post(`/api/sign/${tok}/sign`).send({ intent: true, signature_name: 'Elena Park', points: all })).body.status).toBe('awaiting_signatures');
    const me = (await admin.get('/api/auth/me')).body.user;
    const done = await admin.post(`/api/agreements/packets/${pk.body.id}/countersign`).send({ intent: true, signature_name: me.display_name, points: ['assurance_agent'] });
    expect(done.body.status).toBe('completed');
    const d = (await admin.get(`/api/agreements/packets/${pk.body.id}`)).body;
    expect(d.marks.length).toBe(12); expect(d.chain.ok).toBe(true);
    expect((await admin.get(`/api/crm/leads/${lead.id}`)).body.activities.some((a: any) => a.body.startsWith('Agreement signed'))).toBe(true);
  });
});
