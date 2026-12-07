/** Signing like ClixSign with the closer's adopted signature: the agent adopts a signature and authorizes automatic signing;
 *  the client signs (all highlighted fields) and the agent's signature is applied in the same moment, dated the same day;
 *  the agreement and every signature date carry the day the client signed; the signing email closes with the agent.
 *  Real PostgreSQL, real PDF stamping and encryption; synthetic TEST data only. */
import { describe, it, expect, beforeAll } from 'vitest';
import request from 'supertest';
import crypto from 'node:crypto';
import { getCtx, makeUser, ownerClient } from './helpers.js';
import { decrypt } from '../server/src/sentinel/crypto.js';
import { signingDate } from '../server/src/modules/agreements/service.js';
import { config } from '../server/src/config.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
let ctx: Awaited<ReturnType<typeof getCtx>>; let admin: Agent;
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
beforeAll(async () => { ctx = await getCtx(); admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent; if (!config.PUBLIC_BASE_URL) Object.assign(config, { PUBLIC_BASE_URL: 'http://127.0.0.1:4100' });
  Object.assign(config, { AGENT_SIGNATURE_REQUIRED: true });   // production default: only the client signs
});

describe('Automatic agent signature and signing dates', () => {
  it('applies the assigned agent’s adopted signature when the client signs, dates everything that day, and signs the email with the agent', async () => {
    const closer = await makeUser(ctx.holdingsId, 'manager');
    const me = (await closer.agent.get('/api/auth/me').expect(200)).body.user;
    // the agent adopts a signature (name must match the account) and authorizes automatic signing
    expect((await closer.agent.put('/api/auth/signature').send({ signature_name: 'Someone Else', signature_image: PNG, style: 'drawn', auto_sign: true }).expect(400)).body.error.code).toBe('name_mismatch');
    await closer.agent.put('/api/auth/signature').send({ signature_name: 'x', signature_image: 'data:image/png;base64,AAAA', style: 'drawn', auto_sign: true }).expect(400);
    const adopted = (await closer.agent.put('/api/auth/signature').send({ signature_name: me.display_name, signature_image: PNG, style: 'typed', auto_sign: true }).expect(200)).body;
    expect(adopted).toMatchObject({ auto_sign: true, style: 'typed' });
    await closer.agent.put('/api/auth/email-signature').send({ email_signature: `${me.display_name}\nSenior Consultant (TEST)\n(619) 555-0199` }).expect(200);

    const email = `autosign.${crypto.randomUUID().slice(0, 8)}@example.test`;
    const lead = (await admin.post('/api/crm/leads').send({ first_name: 'Auto', last_name: `Sign ${crypto.randomUUID().slice(0, 6)} (TEST)`, email }).expect(201)).body.lead;
    await admin.patch(`/api/crm/leads/${lead.id}`).send({ owner_user_id: me.id }).expect(200);
    expect((await closer.agent.get(`/api/crm/clients/${lead.id}/agreement-data`).expect(200)).body.agent).toMatchObject({ name: me.display_name, auto: true, you: true });

    const tpl = (await admin.get('/api/agreements/templates').expect(200)).body.find((t: any) => t.key === 'slf_service_agreement' && t.status === 'approved');
    const name = `${lead.first_name} ${lead.last_name}`;
    const vals = { client_id: 'SLS-AUTO1', client_full_name: name, agreement_date: '2020-01-01', street_address: '1 Test St, San Diego CA', primary_phone: '6195550100', client_email: email,
      client_ssn: '900-00-0003', client_dob: '1990-04-05', employer_name: 'Test Employer (TEST)', employer_address: '1 Test Way, San Diego CA', employer_phone: '6195550101', employer_for_income: 'Test Employer (TEST)',
      fee_total: '499.00', monthly_assurance_fee: '30.00', card_number: '4111111111111111', card_expiration: '12/29' };
    // someone else prepares it; the closer sends it, so the closer signs for the company (the sender signs)
    const pk = (await admin.post('/api/agreements/packets').send({ template_id: tpl.id, lead_id: lead.id, values: vals, client: { name, email } }).expect(201)).body;
    const sent = (await closer.agent.post(`/api/agreements/packets/${pk.id}/send`).send({}).expect(200)).body;
    const token = new URL(sent.signing_link).pathname.split('/').pop()!;

    // the signing email closes with the agent's email signature; the old two closing lines are gone
    const db = await ownerClient();
    try {
      const o = (await db.query(`SELECT recipient, body_enc FROM outbox_messages WHERE packet_id = $1 ORDER BY created_at DESC LIMIT 1`, [pk.id])).rows[0];
      const body = decrypt(o.body_enc, `outbox:${o.recipient}`);
      expect(body).toMatch(new RegExp(`Sincerely,\\n${me.display_name}\\nSenior Consultant \\(TEST\\)`));
      expect(body).not.toMatch(/will never ask|did not expect this message/);
      const html = decrypt((await db.query(`SELECT body_html_enc FROM outbox_messages WHERE packet_id = $1 ORDER BY created_at DESC LIMIT 1`, [pk.id])).rows[0].body_html_enc, `outbox-html:${o.recipient}`);
      expect(html).toContain('cid:sls-logo'); expect(html).toContain('REVIEW &amp; SIGN NOW'); expect(html).toContain(sent.signing_link);

      // the client sees where to sign (positions) and that the agent signs automatically; dates are today's
      const view = (await request(ctx.app).get(`/api/sign/${token}`).expect(200)).body;
      expect(view.points.length).toBeGreaterThan(0);
      expect(view.points[0].at).toMatchObject({ page: expect.any(Number), x: expect.any(Number), y: expect.any(Number) });
      expect(view.company).toMatchObject({ name: me.display_name, auto: true });
      expect(view.signing_date).toBe(signingDate());
      await request(ctx.app).post(`/api/sign/${token}/consent`).send({ agree_electronic_records: true, acknowledge_disclosures: true }).expect(200);
      // live progress for the agent: signature adopted, two fields placed (an unknown id is ignored); nothing is signed by it
      await request(ctx.app).post(`/api/sign/${token}/progress`).send({ adopted: true, placed: [view.points[0].id, view.points[1].id, 'not-a-field'] }).expect(200);
      const mid = (await admin.get(`/api/agreements/packets/${pk.id}`).expect(200)).body;
      const cs = mid.signers.find((x: any) => x.role === 'client');
      expect(cs.progress).toMatchObject({ adopted: true, placed: [view.points[0].id, view.points[1].id] }); expect(cs.progress.adopted_at).toBeTruthy();
      expect(mid.marks).toHaveLength(0);
      expect((await admin.get('/api/agreements/notifications').expect(200)).body.find((n: any) => n.id === pk.id)).toMatchObject({ kind: 'opened', lead_id: lead.id });
      const done = (await request(ctx.app).post(`/api/sign/${token}/sign`).send({ intent: true, signature_name: name, signature_image: PNG, points: view.points.map((p: any) => p.id) }).expect(200)).body;
      expect(done.status).toBe('completed');   // no countersign step: the agent's signature was applied with the client's
      expect(done.copyToken).toBeUndefined();
      expect((await admin.get('/api/agreements/notifications').expect(200)).body.find((n: any) => n.id === pk.id)).toMatchObject({ kind: 'completed', status: 'completed' });
      expect((await request(ctx.app).post(`/api/sign/${token}/progress`).send({ adopted: true, placed: [] }).expect(200)).body).toEqual({ ok: false });   // signed: no more progress
      expect(done.copy_path).toMatch(/^\/sign\/copy\/[A-Za-z0-9_-]{30,}$/);   // download right away on the completed page
      const now = await request(ctx.app).get(`/api${done.copy_path}/document.pdf`).buffer(true).parse((r, cb) => { const b: Buffer[] = []; r.on('data', (c: Buffer) => b.push(c)); r.on('end', () => cb(null, Buffer.concat(b))); }).expect(200);
      expect((now.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');

      const d = (await admin.get(`/api/agreements/packets/${pk.id}`).expect(200)).body;
      const company = d.signers.find((x: any) => x.role === 'company');
      expect(company).toMatchObject({ user_id: me.id }); expect(company.signed_at).toBeTruthy();
      const ev = (await db.query(`SELECT event_type FROM agreement_events WHERE packet_id = $1 ORDER BY seq`, [pk.id])).rows.map((r) => r.event_type);
      expect(ev).toContain('signature.auto_applied');
      expect(ev.indexOf('signature.auto_applied')).toBeLessThan(ev.indexOf('packet.completed'));
      const marks = (await db.query(`SELECT s.role, m.signed_at FROM agreement_signature_marks m JOIN agreement_signers s ON s.id = m.signer_id WHERE m.packet_id = $1`, [pk.id])).rows;
      expect(new Set(marks.map((m) => signingDate(m.signed_at)))).toEqual(new Set([signingDate()]));   // client and agent dated the same day
      expect(marks.some((m) => m.role === 'company')).toBe(true);
      // "Document Successfully Signed": a designed email with a link to the client's own (masked) copy
      const copyMail = (await db.query(`SELECT recipient, subject, body_enc, body_html_enc FROM outbox_messages WHERE packet_id = $1 AND subject LIKE 'Document successfully signed%'`, [pk.id])).rows[0];
      expect(copyMail).toBeTruthy();
      const copyText = decrypt(copyMail.body_enc, `outbox:${copyMail.recipient}`);
      const copyToken = /\/sign\/copy\/([A-Za-z0-9_-]{30,})/.exec(copyText)![1];
      expect(`/sign/copy/${copyToken}`).toBe(done.copy_path);
      expect(decrypt(copyMail.body_html_enc, `outbox-html:${copyMail.recipient}`)).toContain('VIEW DOCUMENT');
      const pdf = await request(ctx.app).get(`/api/sign/copy/${copyToken}/document.pdf`).buffer(true).parse((r, cb) => { const b: Buffer[] = []; r.on('data', (c: Buffer) => b.push(c)); r.on('end', () => cb(null, Buffer.concat(b))); }).expect(200);
      expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
      // the client's copy carries the full SSN and the full date of birth (MM/DD/YYYY) — needed for the DOE applications
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const doc = await pdfjs.getDocument({ data: new Uint8Array(pdf.body as Buffer), isEvalSupported: false }).promise;
      let text = ''; for (let i = 1; i <= doc.numPages; i++) text += ((await (await doc.getPage(i)).getTextContent()).items as any[]).map((x) => x.str).join(' ') + ' ';
      expect(text).toContain('900-00-0003'); expect(text).toContain('04/05/1990'); expect(text).not.toContain('***-**-0003');
      // the Credit Card Authorization carries the complete card number on every copy (owner decision 2026-12-06)
      expect(text.replace(/\s/g, '')).toContain('4111111111111111'); expect(text).toContain('12/29');
      await request(ctx.app).get(`/api/sign/copy/not-a-real-token-000000000000000000/document.pdf`).expect(401);
      // the same signing link now shows that it was signed, with the copy to download — and can never sign again
      const again = (await request(ctx.app).get(`/api/sign/${token}`).expect(200)).body;
      expect(again.signer.signed_at).toBeTruthy(); expect(again.signer.signed_on).toBe(signingDate()); expect(again.packet.status).toBe('completed');
      const dl = await request(ctx.app).get(`/api/sign/${token}/document.pdf?download=1`).buffer(true).parse((r, cb) => { const b: Buffer[] = []; r.on('data', (c: Buffer) => b.push(c)); r.on('end', () => cb(null, Buffer.concat(b))); }).expect(200);
      expect(dl.headers['content-disposition']).toMatch(/^attachment; filename=".+signed\.pdf"$/);
      expect((dl.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
      expect((await request(ctx.app).post(`/api/sign/${token}/sign`).send({ intent: true, signature_name: name, signature_image: PNG, points: view.points.map((p: any) => p.id) }).expect(409)).body.error.code).toBe('completed');
      await request(ctx.app).post(`/api/sign/${token}/decline`).send({}).expect(409);
      // staff: review in the browser (inline) or download (attachment)
      expect((await admin.get(`/api/agreements/packets/${pk.id}/signed.pdf?inline=1`).expect(200)).headers['content-disposition']).toMatch(/^inline;/);
      expect((await admin.get(`/api/agreements/packets/${pk.id}/signed.pdf`).expect(200)).headers['content-disposition']).toMatch(/^attachment;/);
    } finally { await db.end(); }
  });

  it('will not send until the signing agent has adopted a signature (nothing is ever signed for them)', async () => {
    const closer = await makeUser(ctx.holdingsId, 'manager');
    const me = (await closer.agent.get('/api/auth/me').expect(200)).body.user;
    const email = `manual.${crypto.randomUUID().slice(0, 8)}@example.test`;
    const lead = (await admin.post('/api/crm/leads').send({ first_name: 'Manual', last_name: `Sign ${crypto.randomUUID().slice(0, 6)} (TEST)`, email }).expect(201)).body.lead;
    await admin.patch(`/api/crm/leads/${lead.id}`).send({ owner_user_id: me.id }).expect(200);
    expect((await admin.get(`/api/crm/clients/${lead.id}/agreement-data`).expect(200)).body.agent).toMatchObject({ auto: false });
    expect((await closer.agent.get('/api/auth/signature').expect(200)).body).toBeNull();
    const tpl = (await admin.get('/api/agreements/templates').expect(200)).body.find((t: any) => t.key === 'slf_service_agreement' && t.status === 'approved');
    const name = `${lead.first_name} ${lead.last_name}`;
    const vals = { client_id: 'SLS-MAN01', client_full_name: name, agreement_date: '2020-01-01', street_address: '1 Test St, San Diego CA', primary_phone: '6195550100', client_email: email,
      client_ssn: '900-00-0004', client_dob: '1988-06-07', employer_name: 'Test Employer (TEST)', employer_address: '1 Test Way, San Diego CA', employer_phone: '6195550101', employer_for_income: 'Test Employer (TEST)', fee_total: '499.00', monthly_assurance_fee: '30.00' };
    const pk = (await admin.post('/api/agreements/packets').send({ template_id: tpl.id, lead_id: lead.id, values: vals, client: { name, email } }).expect(201)).body;
    // the closer sends it without an adopted signature: refused, and told to adopt their own (it opens right there)
    const refused = (await closer.agent.post(`/api/agreements/packets/${pk.id}/send`).send({}).expect(409)).body.error;
    expect(refused.code).toBe('agent_signature_required');
    expect(refused.details).toMatchObject({ agent_user_id: me.id, is_me: true });
    // once adopted (with automatic signing), it goes out
    await closer.agent.put('/api/auth/signature').send({ signature_name: me.display_name, signature_image: PNG, style: 'typed', auto_sign: true }).expect(200);
    const sent = (await closer.agent.post(`/api/agreements/packets/${pk.id}/send`).send({}).expect(200)).body;
    // the agreement the client opens already carries the agent's signature
    const tok = new URL(sent.signing_link).pathname.split('/').pop()!;
    const pdf = await request(ctx.app).get(`/api/sign/${tok}/document.pdf`).buffer(true).parse((r, cb) => { const b: Buffer[] = []; r.on('data', (c: Buffer) => b.push(c)); r.on('end', () => cb(null, Buffer.concat(b))); }).expect(200);
    expect((pdf.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await request(ctx.app).get(`/api/sign/${tok}`).expect(200)).body.company).toMatchObject({ name: me.display_name, auto: true });
    // prepared by the admin, sent by the closer: the closer signs for the company
    expect((await admin.get(`/api/agreements/packets/${pk.id}`).expect(200)).body.signers.find((x: any) => x.role === 'company')).toMatchObject({ user_id: me.id, name: me.display_name });
  });

  it('adopting a signature places it on agreements the client already finished, and they complete at once', async () => {
    // an agreement sent before the agent had a signature (the old rule): the client signs, it waits for the agent
    Object.assign(config, { AGENT_SIGNATURE_REQUIRED: false });
    const agentU = await makeUser(ctx.holdingsId, 'manager');
    const me = (await agentU.agent.get('/api/auth/me').expect(200)).body.user;
    const email = `waiting.${crypto.randomUUID().slice(0, 8)}@example.test`;
    const lead = (await admin.post('/api/crm/leads').send({ first_name: 'Waiting', last_name: `Agent ${crypto.randomUUID().slice(0, 6)} (TEST)`, email }).expect(201)).body.lead;
    const tpl = (await admin.get('/api/agreements/templates').expect(200)).body.find((t: any) => t.key === 'slf_service_agreement' && t.status === 'approved');
    const name = `${lead.first_name} ${lead.last_name}`;
    const vals = { client_id: 'SLS-WAIT1', client_full_name: name, agreement_date: '2020-01-01', street_address: '1 Test St, San Diego CA', primary_phone: '6195550100', client_email: email,
      client_ssn: '900-00-0005', client_dob: '1979-08-09', employer_name: 'Test Employer (TEST)', employer_address: '1 Test Way, San Diego CA', employer_phone: '6195550101', employer_for_income: 'Test Employer (TEST)', fee_total: '499.00', monthly_assurance_fee: '30.00' };
    let pkId = '';
    try {
      const pk = (await agentU.agent.post('/api/agreements/packets').send({ template_id: tpl.id, lead_id: lead.id, values: vals, client: { name, email } }).expect(201)).body; pkId = pk.id;
      const tok = new URL((await agentU.agent.post(`/api/agreements/packets/${pk.id}/send`).send({}).expect(200)).body.signing_link).pathname.split('/').pop()!;
      const view = (await request(ctx.app).get(`/api/sign/${tok}`).expect(200)).body;
      await request(ctx.app).post(`/api/sign/${tok}/consent`).send({ agree_electronic_records: true, acknowledge_disclosures: true }).expect(200);
      expect((await request(ctx.app).post(`/api/sign/${tok}/sign`).send({ intent: true, signature_name: name, signature_image: PNG, initials_image: PNG, points: view.points.filter((p: any) => p.required).map((p: any) => p.id) }).expect(200)).body.status).toBe('awaiting_signatures');
    } finally { Object.assign(config, { AGENT_SIGNATURE_REQUIRED: true }); }
    // the agent adopts with automatic signing on: their signature is placed and the agreement completes right away
    const adopted = (await agentU.agent.put('/api/auth/signature').send({ signature_name: me.display_name, signature_image: PNG, style: 'typed', auto_sign: true }).expect(200)).body;
    expect(adopted.completed_waiting).toBe(1);
    const d = (await admin.get(`/api/agreements/packets/${pkId}`).expect(200)).body;
    expect(d.packet.status).toBe('completed');
    expect(d.signers.find((x: any) => x.role === 'company').signed_at).toBeTruthy();
    expect(d.marks.some((m: any) => d.signers.find((x: any) => x.id === m.signer_id)?.role === 'company')).toBe(true);
    expect(d.events.map((e: any) => e.event_type)).toEqual(expect.arrayContaining(['signature.auto_applied', 'packet.completed']));
  });

  it('lets a user set the name shown everywhere; the adopted signature must then be adopted again', async () => {
    const u = await makeUser(ctx.holdingsId, 'manager');
    const me = (await u.agent.get('/api/auth/me').expect(200)).body.user;
    await u.agent.put('/api/auth/signature').send({ signature_name: me.display_name, signature_image: PNG, style: 'typed', auto_sign: true }).expect(200);
    const newName = `Renamed Agent ${crypto.randomUUID().slice(0, 4)} (TEST)`;
    expect((await u.agent.put('/api/auth/profile').send({ display_name: newName }).expect(200)).body).toMatchObject({ display_name: newName, signature_reset: true });
    expect((await u.agent.get('/api/auth/me').expect(200)).body.user.display_name).toBe(newName);
    expect((await u.agent.get('/api/auth/signature').expect(200)).body).toMatchObject({ signature_image: null, auto_sign: false });
    // My Account: the edited name is saved first, then the signature is adopted under it in the same session
    expect((await u.agent.put('/api/auth/signature').send({ signature_name: newName, signature_image: PNG, style: 'typed', auto_sign: true }).expect(200)).body).toMatchObject({ signature_name: newName, auto_sign: true, completed_waiting: 0 });
  });
});

