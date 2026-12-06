/**
 * Student Loans Solutions e-signature workflow, end to end — real PostgreSQL, real PDF stamping, real encryption,
 * real HTTP, and a real SMTP conversation; no mocks of application code.
 *
 * Website inquiry (public intake API) → client record → Service Agreement bound to that record → signing email
 * delivered over SMTP → public signing link (no login) → electronic signature → company countersignature → signed PDF
 * preserved → CRM status → administrator retrieval and verification. Plus: mismatch refusal, cross-client and invalid
 * links, expiry, decline, a mail server that refuses the recipient, and the audit trail.
 *
 * The SMTP server below is a real TCP SMTP endpoint run by the test (CI has no access to a real mailbox). Delivery to
 * an actual provider mailbox is verified separately with `npm run mail:test` and a live run (see the compliance matrix).
 * All people and addresses here are clearly marked test data (*.example.test).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import request from 'supertest';
import net from 'node:net';
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { getCtx, makeUser, ownerClient } from './helpers.js';
import { config } from '../server/src/config.js';
import { withTenant } from '../server/src/db/pool.js';
import { deliverQueued, setMailTransportForTests } from '../server/src/ops/delivery.js';
import { expireStalePackets, verifyEvents } from '../server/src/modules/agreements/service.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
type Mail = { from: string; to: string[]; data: string };

/** Minimal real SMTP server (RFC 5321 command/response over TCP). Recipients containing "reject" get 550. */
class TestSmtp {
  mails: Mail[] = []; private server!: net.Server; port = 0; private n = 0;
  start() {
    return new Promise<void>((resolve) => {
      this.server = net.createServer((s) => {
        let buf = ''; let inData = false; let cur: Mail = { from: '', to: [], data: '' };
        const say = (l: string) => s.write(`${l}\r\n`);
        say('220 test-smtp.example.test ESMTP ready');
        s.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          for (;;) {
            if (inData) {
              const end = buf.indexOf('\r\n.\r\n'); if (end < 0) return;
              cur.data = buf.slice(0, end); buf = buf.slice(end + 5); inData = false;
              this.mails.push(cur); this.n++; say(`250 2.0.0 OK queued as TEST${this.n}`); cur = { from: '', to: [], data: '' };
              continue;
            }
            const i = buf.indexOf('\r\n'); if (i < 0) return;
            const line = buf.slice(0, i); buf = buf.slice(i + 2); const cmd = line.slice(0, 4).toUpperCase();
            if (cmd === 'EHLO' || cmd === 'HELO') { s.write('250-test-smtp.example.test\r\n250 8BITMIME\r\n'); }
            else if (cmd === 'MAIL') { cur.from = line; say('250 2.1.0 OK'); }
            else if (cmd === 'RCPT') { const addr = (line.match(/<([^>]+)>/) ?? [])[1] ?? ''; if (/reject/i.test(addr)) say('550 5.1.1 Mailbox unavailable'); else { cur.to.push(addr.toLowerCase()); say('250 2.1.5 OK'); } }
            else if (cmd === 'DATA') { if (!cur.to.length) { say('554 5.5.1 No valid recipients'); } else { inData = true; say('354 End data with <CR><LF>.<CR><LF>'); } }
            else if (cmd === 'RSET') { cur = { from: '', to: [], data: '' }; say('250 OK'); }
            else if (cmd === 'QUIT') { say('221 Bye'); s.end(); return; }
            else say('250 OK');
          }
        });
        s.on('error', () => {});
      }).listen(0, '127.0.0.1', () => { this.port = (this.server.address() as net.AddressInfo).port; resolve(); });
    });
  }
  stop() { return new Promise<void>((r) => this.server.close(() => r())); }
  to(addr: string) { return this.mails.filter((m) => m.to.includes(addr.toLowerCase())); }
}

let ctx: Awaited<ReturnType<typeof getCtx>>; let admin: Agent; let adminName: string; let tplId: string; let def: any; let intakeKey: string;
const smtp = new TestSmtp();
const saved = { ext: config.EXTERNAL_DELIVERY_ENABLED, from: config.MAIL_FROM };
const tag = () => crypto.randomUUID().slice(0, 8);
const db = async <T>(sql: string, params: unknown[] = []) => { const c = await ownerClient(); try { return (await c.query(sql, params)).rows as T[]; } finally { await c.end(); } };
const leadStatus = async (leadId: string) => (await db<any>(`SELECT agreement_status FROM leads WHERE id = $1`, [leadId]))[0].agreement_status as string | null;
const clientPoints = () => def.signature_points.filter((p: any) => p.role === 'client' && p.required).map((p: any) => p.id);
const companyPoints = () => def.signature_points.filter((p: any) => p.role === 'company').map((p: any) => p.id);
/** Fields staff complete in the Agreement Center (not collected by the website, which never asks for SSN). */
const staffFields = () => ({ client_id: `ACC-${tag()}`, agreement_date: '2026-12-05', street_address: '1 Test St, San Diego, CA 92101', new_program: 'IDR',
  estimated_total_balance: '10000.00', estimated_new_payment: '0.00', number_of_loans: '1', client_ssn: '987-65-4321', client_dob: '1990-01-01',
  pslf_candidate: 'No', fee_total: '499.00', monthly_assurance_fee: '25.00', employer_name: 'Test Employer Inc (TEST)', employer_address: '1 Test Way, San Diego CA 92101', employer_phone: '(619) 555-0100', employer_for_income: 'Test Employer Inc (TEST)' });
const bin = (r: any, cb: any) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); };

/** A test applicant submits the public website form; returns the client record created from it. */
async function websiteInquiry(first: string, last: string) {
  const email = `${first}.${last}.${tag()}@example.test`.toLowerCase();
  await request(ctx.app).post('/api/public/intake/inquiries').set('Authorization', `Bearer ${intakeKey}`)
    .send({ name: `${first} ${last}`, email, phone: '619-555-0123', loan_type: 'Federal', consent: true, source_page: '/' }).expect(201);
  const lead = (await admin.get(`/api/crm/leads?q=${encodeURIComponent(email)}`).expect(200)).body[0];
  expect(lead).toMatchObject({ first_name: first, last_name: last, email });
  return lead as { id: string; first_name: string; last_name: string; email: string };
}
async function prepare(lead: { id: string; first_name: string; last_name: string; email: string }) {
  const name = `${lead.first_name} ${lead.last_name}`;
  // Website applications arrive unassigned; staff assign the client to the agent who closes the deal, and that agent
  // signs the agreement on behalf of Student Loans Solutions.
  const me = (await admin.get('/api/auth/me').expect(200)).body.user.id;
  await admin.patch(`/api/crm/leads/${lead.id}`).send({ owner_user_id: me }).expect(200);
  return (await admin.post('/api/agreements/packets').send({ template_id: tplId, lead_id: lead.id, values: staffFields(), draft_schedule: [{ date: '2027-01-05', amount: '50.00' }], client: { name, email: lead.email } }).expect(201)).body;
}
/** Decode a header as a mail program would: unfold lines, then RFC 2047 encoded words (=?UTF-8?Q?…?= / =?UTF-8?B?…?=). */
const header = (mail: Mail, name: string) => {
  const head = mail.data.split('\r\n\r\n')[0].replace(/\r\n[ \t]+/g, ' ');
  const raw = (head.match(new RegExp(`^${name}: (.*)$`, 'im')) ?? [])[1] ?? '';
  return raw.replace(/\?=\s+=\?/g, '?==?').replace(/=\?utf-8\?([QB])\?([^?]*)\?=/gi, (_m, enc: string, txt: string) => enc.toUpperCase() === 'B'
    ? Buffer.from(txt, 'base64').toString('utf8')
    : Buffer.from(txt.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, (_x, h: string) => String.fromCharCode(parseInt(h, 16))), 'latin1').toString('utf8'));
};
const tokenFrom = (mail: Mail) => { const m = mail.data.replace(/=\r\n/g, '').match(/\/sign\/([A-Za-z0-9_-]{30,})/); if (!m) throw new Error('no signing link in email'); return m[1]; };

beforeAll(async () => {
  ctx = await getCtx();
  const a = await makeUser(ctx.holdingsId, 'tenant_admin'); admin = a.agent;
  adminName = (await admin.get('/api/auth/me')).body.user.display_name;
  tplId = (await admin.get('/api/agreements/templates')).body.find((t: any) => t.key === 'slf_service_agreement').id;
  def = await withTenant(ctx.holdingsId, async (d) => (await d.query(`SELECT definition FROM agreement_templates WHERE id = $1`, [tplId])).rows[0].definition);
  const biz = (await admin.get('/api/tenant/structure').expect(200)).body.businesses.find((b: any) => b.name === 'Student Loans Solutions');
  intakeKey = (await admin.post('/api/tenant/intake-keys').send({ business_id: biz.id, label: 'workflow test website', file_type: 'student_loan' }).expect(201)).body.key;
  await smtp.start();
  setMailTransportForTests(nodemailer.createTransport({ host: '127.0.0.1', port: smtp.port, secure: false, ignoreTLS: true }));
  Object.assign(config, { EXTERNAL_DELIVERY_ENABLED: true, MAIL_FROM: 'Student Loans Solutions <agreements@example.test>' });
});
afterAll(async () => {
  Object.assign(config, { EXTERNAL_DELIVERY_ENABLED: saved.ext, MAIL_FROM: saved.from });
  setMailTransportForTests(null);
  await smtp.stop();
});

describe('Student Loans Solutions e-signature workflow', () => {
  it('application → client record → agreement → email → signing link → signature → preserved PDF → CRM status → admin retrieval', async () => {
    // 1–2. Application submission creates the client record.
    const lead = await websiteInquiry('Testclient', 'Workflow');
    expect(await leadStatus(lead.id)).toBeNull();

    // 3. The agreement is populated from that client record and bound to it.
    const pk = await prepare(lead);
    expect(pk.lead_id).toBe(lead.id);
    const signerRow = (await db<any>(`SELECT name, email FROM agreement_signers WHERE packet_id = $1 AND role = 'client'`, [pk.id]))[0];
    expect(signerRow).toEqual({ name: 'Testclient Workflow', email: lead.email });
    const masked = (await admin.get(`/api/agreements/packets/${pk.id}`).expect(200)).body.packet.values_masked;
    expect(masked.client_full_name).toBe('Testclient Workflow');
    expect(masked.client_email).toBe(lead.email);
    expect(await leadStatus(lead.id)).toBe('draft');

    // 4. Send: the link is queued for email. Until the mail server accepts it the CRM says Pending Signature; the send
    //    route also starts an immediate delivery attempt, so by now it may already be Sent (order is checked below).
    const sent = (await admin.post(`/api/agreements/packets/${pk.id}/send`).send({}).expect(200)).body;
    expect(sent).toMatchObject({ delivery: 'queued_external', recipient: lead.email });
    expect(['pending_signature', 'sent']).toContain(await leadStatus(lead.id));

    // 5. Email delivery over SMTP to the client's own address, with the signing link.
    await deliverQueued();
    const mails = smtp.to(lead.email);
    expect(mails).toHaveLength(1);
    expect(mails[0].data).toContain('Testclient Workflow');
    expect(header(mails[0], 'Subject')).toBe(`Signature requested: ${pk.title}`);
    expect(header(mails[0], 'To')).toContain(lead.email);
    expect(header(mails[0], 'From')).toContain('Student Loans Solutions');
    const out = (await db<any>(`SELECT delivery_status, provider_message_id, provider_response, delivered_at FROM outbox_messages WHERE packet_id = $1`, [pk.id]))[0];
    expect(out.delivery_status).toBe('delivered');
    expect(out.provider_response).toMatch(/^250 /);
    expect(out.delivered_at).toBeTruthy();
    expect(await leadStatus(lead.id)).toBe('sent');

    // 6–7. The emailed link works with no login: review, consent, sign.
    const token = tokenFrom(mails[0]);
    const view = (await request(ctx.app).get(`/api/sign/${token}`).expect(200)).body;
    expect(view.signer.name).toBe('Testclient Workflow');
    expect(view.packet.id).toBe(pk.id);
    await request(ctx.app).get(`/api/sign/${token}/document.pdf`).buffer(true).parse(bin).expect(200);
    await request(ctx.app).post(`/api/sign/${token}/consent`).send({ agree_electronic_records: true, acknowledge_disclosures: true }).expect(200);
    await request(ctx.app).post(`/api/sign/${token}/sign`).send({ intent: true, signature_name: 'Testclient Workflow', points: clientPoints() }).expect(200);
    expect(await leadStatus(lead.id)).toBe('signed');
    expect((await request(ctx.app).get(`/api/sign/${token}`).expect(200)).body.signer.signed_at).toBeTruthy();   // the link signs once, then shows it was signed
    await request(ctx.app).post(`/api/sign/${token}/sign`).send({ intent: true, signature_name: 'Testclient Workflow', points: clientPoints() }).expect(409);

    // 8. Company countersigns; the signed PDF is generated and preserved in the client's record.
    expect((await admin.post(`/api/agreements/packets/${pk.id}/countersign`).send({ intent: true, signature_name: adminName, points: companyPoints() }).expect(200)).body.status).toBe('completed');
    const detail = (await admin.get(`/api/agreements/packets/${pk.id}`).expect(200)).body;
    expect(detail.packet.status).toBe('completed');
    expect(detail.client_record).toMatchObject({ id: lead.id, agreement_status: 'signed', agreement_status_label: 'Signed' });
    expect(detail.chain.ok).toBe(true);
    const file = (await admin.get(`/api/crm/clients/${lead.id}/file`).expect(200)).body;
    expect(file.agreements.some((a: any) => a.id === pk.id && a.status === 'completed')).toBe(true);

    // 10. Administrator retrieval and verification: the stored PDF matches the recorded hash and the event chain.
    const pdf = (await admin.get(`/api/agreements/packets/${pk.id}/signed.pdf`).buffer(true).parse(bin).expect(200)).body as Buffer;
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(crypto.createHash('sha256').update(pdf).digest('hex')).toBe(detail.packet.signed_sha256);
    const types = detail.events.map((e: any) => e.event_type);
    for (const t of ['packet.created', 'link.issued', 'email.delivered', 'document.viewed', 'consent.given', 'signature.applied', 'packet.completed']) expect(types).toContain(t);
    expect((await withTenant(ctx.holdingsId, (d) => verifyEvents(d, pk.id))).ok).toBe(true);

    // Audit trail and CRM timeline.
    const audits = (await db<any>(`SELECT action FROM audit_log WHERE target_id = $1`, [pk.id])).map((r) => r.action);
    expect(audits).toEqual(expect.arrayContaining(['agreements.packet.created', 'agreements.packet.completed', 'agreements.signed.downloaded']));
    const timeline = (await db<any>(`SELECT body FROM activities WHERE subject_id = $1 ORDER BY created_at`, [lead.id])).map((r) => r.body).join('\n');
    const at = (s: string) => timeline.indexOf(`Agreement status: ${s} —`);
    for (const s of ['Draft', 'Pending Signature', 'Sent', 'Signed']) expect(at(s)).toBeGreaterThanOrEqual(0);
    expect(at('Draft')).toBeLessThan(at('Pending Signature'));
    expect(at('Pending Signature')).toBeLessThan(at('Sent'));
    expect(at('Sent')).toBeLessThan(at('Signed'));
  });

  it('an agreement cannot carry another client’s name or email', async () => {
    const a = await websiteInquiry('Alpha', 'Client'); const b = await websiteInquiry('Bravo', 'Client');
    const send = (client: { name: string; email: string }, values: Record<string, string> = {}) =>
      admin.post('/api/agreements/packets').send({ template_id: tplId, lead_id: a.id, values: { ...staffFields(), ...values }, client });
    expect((await send({ name: 'Bravo Client', email: a.email }).expect(409)).body.error.code).toBe('client_mismatch');
    expect((await send({ name: 'Alpha Client', email: b.email }).expect(409)).body.error.code).toBe('client_mismatch');
    expect((await send({ name: 'Alpha Client', email: a.email }, { client_full_name: 'Bravo Client' }).expect(409)).body.error.code).toBe('client_mismatch');
    expect((await send({ name: 'Alpha Client', email: a.email }, { client_email: b.email }).expect(409)).body.error.code).toBe('client_mismatch');
    await admin.patch(`/api/crm/leads/${a.id}`).send({ owner_user_id: (await admin.get('/api/auth/me').expect(200)).body.user.id }).expect(200);   // assigned agent signs
    const ok = (await send({ name: 'alpha  client', email: a.email.toUpperCase() }).expect(201)).body;     // same person, different spacing/case
    const signer = (await db<any>(`SELECT name, email FROM agreement_signers WHERE packet_id = $1 AND role = 'client'`, [ok.id]))[0];
    expect(signer).toEqual({ name: 'Alpha Client', email: a.email });
  });

  it('one client’s link never opens another client’s agreement; invalid links are rejected', async () => {
    const a = await websiteInquiry('Charlie', 'Separate'); const b = await websiteInquiry('Delta', 'Separate');
    const pa = await prepare(a); const pb = await prepare(b);
    await admin.post(`/api/agreements/packets/${pa.id}/send`).send({}).expect(200); await admin.post(`/api/agreements/packets/${pb.id}/send`).send({}).expect(200);
    await deliverQueued();
    const ta = tokenFrom(smtp.to(a.email)[0]); const tb = tokenFrom(smtp.to(b.email)[0]);
    const va = (await request(ctx.app).get(`/api/sign/${ta}`).expect(200)).body; const vb = (await request(ctx.app).get(`/api/sign/${tb}`).expect(200)).body;
    expect(va.packet.id).toBe(pa.id); expect(va.signer.name).toBe('Charlie Separate');
    expect(vb.packet.id).toBe(pb.id); expect(vb.signer.name).toBe('Delta Separate');
    expect(smtp.to(a.email).every((m) => !m.data.includes(tb))).toBe(true);           // each email carries only its own link
    for (const bad of ['not-a-token', crypto.randomBytes(32).toString('base64url'), `${ta.slice(0, -2)}xx`]) await request(ctx.app).get(`/api/sign/${bad}`).expect(401);
    await request(ctx.app).get(`/api/agreements/packets/${pa.id}`).expect(401);         // no session, no staff access
  });

  it('expired links are rejected and the agreement and CRM status move to Expired', async () => {
    const lead = await websiteInquiry('Echo', 'Expired'); const pk = await prepare(lead);
    await admin.post(`/api/agreements/packets/${pk.id}/send`).send({}).expect(200); await deliverQueued();
    const token = tokenFrom(smtp.to(lead.email)[0]);
    await db(`UPDATE agreement_signers SET token_expires_at = now() - interval '1 minute' WHERE packet_id = $1 AND role = 'client'`, [pk.id]);
    await request(ctx.app).get(`/api/sign/${token}`).expect(401);
    expect(await expireStalePackets()).toBeGreaterThanOrEqual(1);
    const d = (await admin.get(`/api/agreements/packets/${pk.id}`).expect(200)).body;
    expect(d.packet.status).toBe('expired');
    expect(d.events.map((e: any) => e.event_type)).toContain('packet.expired');
    expect(await leadStatus(lead.id)).toBe('expired');
  });

  it('a client can decline; the link stops working and the CRM shows Declined', async () => {
    const lead = await websiteInquiry('Foxtrot', 'Declines'); const pk = await prepare(lead);
    await admin.post(`/api/agreements/packets/${pk.id}/send`).send({}).expect(200); await deliverQueued();
    const token = tokenFrom(smtp.to(lead.email)[0]);
    await request(ctx.app).post(`/api/sign/${token}/decline`).send({ reason: 'Test: not ready' }).expect(200);
    await request(ctx.app).get(`/api/sign/${token}`).expect(401);
    const d = (await admin.get(`/api/agreements/packets/${pk.id}`).expect(200)).body;
    expect(d.packet).toMatchObject({ status: 'declined', decline_reason: 'Test: not ready' });
    expect(d.events.map((e: any) => e.event_type)).toContain('packet.declined');
    expect(await leadStatus(lead.id)).toBe('declined');
    await admin.post(`/api/agreements/packets/${pk.id}/countersign`).send({ intent: true, signature_name: adminName, points: companyPoints() }).expect(409);
  });

  it('a mail server that refuses the recipient is never reported as sent', async () => {
    const lead = await websiteInquiry('Golf', 'Reject'); // address contains "reject": the test SMTP server answers 550
    const pk = await prepare(lead);
    await admin.post(`/api/agreements/packets/${pk.id}/send`).send({}).expect(200);
    await deliverQueued();
    expect(smtp.to(lead.email)).toHaveLength(0);
    const out = (await db<any>(`SELECT delivery_status, attempts, last_error, delivered_at FROM outbox_messages WHERE packet_id = $1`, [pk.id]))[0];
    expect(out.delivery_status).toBe('queued_external');      // will be retried with backoff, then marked failed
    expect(out.attempts).toBe(1);
    expect(out.last_error).toMatch(/550|recipient/i);
    expect(out.delivered_at).toBeNull();
    expect(await leadStatus(lead.id)).toBe('pending_signature');
    const d = (await admin.get(`/api/agreements/packets/${pk.id}`).expect(200)).body;
    expect(d.deliveries[0]).toMatchObject({ delivery_status: 'queued_external', attempts: 1 });
  });
});
