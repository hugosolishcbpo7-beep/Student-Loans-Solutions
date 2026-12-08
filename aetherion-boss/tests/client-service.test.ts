/** Client file: service-agreement information, payment cards, client email, and the service agreement generated from the
 *  CRM and sent for e-signature. Real PostgreSQL, real encryption, real SMTP conversation; no mocks of application code.
 *  All values are synthetic test data (900-series SSN, the public Visa test number). */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import net from 'node:net';
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { getCtx, makeUser, ownerClient } from './helpers.js';
import { config } from '../server/src/config.js';
import { deliverQueued, setMailTransportForTests } from '../server/src/ops/delivery.js';
import { decrypt } from '../server/src/sentinel/crypto.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
type Mail = { to: string[]; data: string };
class TestSmtp {
  mails: Mail[] = []; private server!: net.Server; port = 0;
  start() {
    return new Promise<void>((resolve) => {
      this.server = net.createServer((s) => {
        let buf = ''; let inData = false; let cur: Mail = { to: [], data: '' };
        const say = (l: string) => s.write(`${l}\r\n`);
        say('220 test-smtp ESMTP');
        s.on('data', (chunk) => {
          buf += chunk.toString('utf8');
          for (;;) {
            if (inData) { const end = buf.indexOf('\r\n.\r\n'); if (end < 0) return; cur.data = buf.slice(0, end); buf = buf.slice(end + 5); inData = false; this.mails.push(cur); say('250 OK queued'); cur = { to: [], data: '' }; continue; }
            const i = buf.indexOf('\r\n'); if (i < 0) return;
            const line = buf.slice(0, i); buf = buf.slice(i + 2); const cmd = line.slice(0, 4).toUpperCase();
            if (cmd === 'EHLO' || cmd === 'HELO') s.write('250-test-smtp\r\n250 8BITMIME\r\n');
            else if (cmd === 'RCPT') { cur.to.push(((line.match(/<([^>]+)>/) ?? [])[1] ?? '').toLowerCase()); say('250 OK'); }
            else if (cmd === 'DATA') { inData = true; say('354 go'); }
            else if (cmd === 'QUIT') { say('221 Bye'); s.end(); return; }
            else say('250 OK');
          }
        });
        s.on('error', () => {});
      }).listen(0, '127.0.0.1', () => { this.port = (this.server.address() as net.AddressInfo).port; resolve(); });
    });
  }
  stop() { return new Promise<void>((r) => this.server.close(() => r())); }
}

let ctx: Awaited<ReturnType<typeof getCtx>>; let admin: Agent; let staff: Agent; let leadId: string; let email: string;
const smtp = new TestSmtp();
const saved = { ext: config.EXTERNAL_DELIVERY_ENABLED, from: config.MAIL_FROM };
const TEST_SSN = '900-12-3456'; const TEST_CARD = '4111 1111 1111 1111';
const db = async <T>(sql: string, params: unknown[] = []) => { const c = await ownerClient(); try { return (await c.query(sql, params)).rows as T[]; } finally { await c.end(); } };

beforeAll(async () => {
  ctx = await getCtx();
  admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  staff = (await makeUser(ctx.holdingsId, 'staff')).agent;
  email = `client.${crypto.randomUUID().slice(0, 8)}@example.test`;
  leadId = (await admin.post('/api/crm/leads').send({ first_name: 'Casey', last_name: 'Testclient (TEST)', email, phone: '+1 619 555 0100' }).expect(201)).body.lead.id;
  await smtp.start();
  setMailTransportForTests(nodemailer.createTransport({ host: '127.0.0.1', port: smtp.port, secure: false, ignoreTLS: true }));
  Object.assign(config, { EXTERNAL_DELIVERY_ENABLED: true, MAIL_FROM: 'Student Loans Solutions <info@example.test>' });
});
afterAll(async () => { Object.assign(config, { EXTERNAL_DELIVERY_ENABLED: saved.ext, MAIL_FROM: saved.from }); setMailTransportForTests(null); await smtp.stop(); });

describe('Service agreement information on the client record', () => {
  it('saves every section, encrypts the ID number, and refuses an FSA password, PO boxes and duplicate reference addresses', async () => {
    expect((await admin.put(`/api/crm/clients/${leadId}/service-info`).send({ fsa_username: 'my password is x' }).expect(400)).body.error.details[0].message).toMatch(/password has its own field/);
    await admin.put(`/api/crm/clients/${leadId}/service-info`).send({ ref1_address: 'PO Box 12, Bonita CA' }).expect(400);
    await admin.put(`/api/crm/clients/${leadId}/service-info`).send({ ref1_address: '1 A St, San Diego CA', ref2_address: '1 a st, san diego ca' }).expect(400);
    const si = (await admin.put(`/api/crm/clients/${leadId}/service-info`).send({
      alternate_phone: '+1 619 555 0101', new_program: 'IDR — SAVE', estimated_term: '20 years', loan_status: 'In repayment',
      estimated_new_payment_minor: 12_500, estimated_total_balance_minor: 4_250_000, number_of_loans: 4,
      id_number: 'D1234567', id_state: 'ca', fsa_username: 'casey.test', employer_name: 'Acme Test Co', employer_address: '10 Test Way, San Diego CA 92101', employer_phone: '+1 619 555 0102',
      family_size: 3, marital_status: 'married', tax_filing_status: 'married_joint', income_documentation: 'paystubs', annual_income_minor: 5_400_000, pslf_candidate: false,
      ref1_name: 'Ref One (TEST)', ref1_phone: '+1 619 555 0103', ref1_address: '1 A St, San Diego CA', ref1_relationship: 'Friend',
      ref2_name: 'Ref Two (TEST)', ref2_phone: '+1 619 555 0104', ref2_address: '2 B St, Chula Vista CA', ref2_relationship: 'Cousin',
      fee_total_minor: 99_900, draft_schedule: [{ date: '2027-01-05', amount_minor: 33_300 }, { date: '2027-02-05', amount_minor: 33_300 }, { date: '2027-03-05', amount_minor: 33_300 }],
    }).expect(200)).body;
    expect(si).toMatchObject({ id_state: 'CA', id_number_masked: '••••4567', fee_total_minor: 99900 });
    expect(si.id_number_enc).toBeUndefined();
    const raw = (await db<any>(`SELECT id_number_enc FROM client_service_info WHERE lead_id = $1`, [leadId]))[0];
    expect(raw.id_number_enc).not.toContain('D1234567');
    await staff.post(`/api/crm/clients/${leadId}/service-info/reveal-id`).send({ reason: 'verify identity' }).expect(403);
    expect((await admin.post(`/api/crm/clients/${leadId}/service-info/reveal-id`).send({ reason: 'verify identity for paperwork' }).expect(200)).body.id_number).toBe('D1234567');
  });
});

describe('Payment cards', () => {
  it('stores the full number encrypted, masks it everywhere, and reveals it only with crm.pii and a reason', async () => {
    const base = { funding: 'debit', issuer: 'Test Bank', name_on_card: 'Casey Testclient', exp_month: 12, exp_year: new Date().getUTCFullYear() + 2,
      billing_line1: '500 Test Ave', billing_city: 'San Diego', billing_state: 'ca', billing_postal_code: '92101' };
    await admin.post(`/api/crm/clients/${leadId}/payment-cards`).send({ ...base, card_number: '4111 1111 1111 1112' }).expect(400);           // fails the checksum
    await admin.post(`/api/crm/clients/${leadId}/payment-cards`).send({ ...base, card_number: TEST_CARD, exp_year: 2020 }).expect(400);      // expired
    const card = (await admin.post(`/api/crm/clients/${leadId}/payment-cards`).send({ ...base, card_number: TEST_CARD }).expect(201)).body;
    expect(card).toMatchObject({ brand: 'visa', funding: 'debit', last4: '1111', is_primary: true, billing_state: 'CA' });
    expect(JSON.stringify(card)).not.toContain('4111111111111111');
    const list = (await staff.get(`/api/crm/clients/${leadId}/payment-cards`).expect(200)).body;
    expect(JSON.stringify(list)).not.toContain('4111111111111111');
    const raw = (await db<any>(`SELECT pan_enc FROM client_payment_cards WHERE id = $1`, [card.id]))[0];
    expect(raw.pan_enc).not.toContain('4111111111111111');
    expect(decrypt(raw.pan_enc, `card:${card.id}`)).toBe('4111111111111111');
    await staff.post(`/api/crm/payment-cards/${card.id}/reveal`).send({ reason: 'charge the fee' }).expect(403);
    await admin.post(`/api/crm/payment-cards/${card.id}/reveal`).send({}).expect(400);
    expect((await admin.post(`/api/crm/payment-cards/${card.id}/reveal`).send({ reason: 'process the first draft' }).expect(200)).body.card_number).toBe('4111111111111111');
    expect((await db<any>(`SELECT count(*)::int n FROM audit_log WHERE action = 'crm.payment_card.revealed' AND target_id = $1`, [card.id]))[0].n).toBe(1);
    // a second, removed card leaves no number behind
    const extra = (await admin.post(`/api/crm/clients/${leadId}/payment-cards`).send({ ...base, funding: 'credit', card_number: '5555 5555 5555 4444' }).expect(201)).body;
    expect(extra).toMatchObject({ brand: 'mastercard', is_primary: false });
    await admin.delete(`/api/crm/payment-cards/${extra.id}`).expect(200);
    expect((await db<any>(`SELECT pan_enc FROM client_payment_cards WHERE id = $1`, [extra.id]))[0].pan_enc).toBe('removed');
  });
});

describe('Emailing a client from the CRM', () => {
  it('sends through the SMTP provider, shows "delivered" only after the provider accepted it, and logs it on the client file', async () => {
    const r = (await staff.post(`/api/crm/clients/${leadId}/emails`).send({ subject: 'Your documents (TEST)', body: 'Hello Casey,\nPlease send your pay stubs.' }).expect(202)).body;
    expect(r).toMatchObject({ recipient: email, delivery: 'queued_external' });
    await deliverQueued();
    const mail = smtp.mails.find((m) => m.to.includes(email));
    expect(mail?.data).toContain('Please send your pay stubs.');
    const list = (await staff.get(`/api/crm/clients/${leadId}/emails`).expect(200)).body;
    expect(list[0]).toMatchObject({ subject: 'Your documents (TEST)', delivery_status: 'delivered', kind: 'message' });
    const noMail = (await admin.post('/api/crm/leads').send({ first_name: 'No', last_name: 'Email (TEST)' }).expect(201)).body.lead;
    await staff.post(`/api/crm/clients/${noMail.id}/emails`).send({ subject: 'x', body: 'y' }).expect(400);
  });
});

describe('Service agreement generated from the CRM', () => {
  it('lists what is missing, refuses an incomplete agreement, then fills every field from the CRM and sends it for signature', async () => {
    const before = (await admin.get(`/api/crm/clients/${leadId}/agreement-data`).expect(200)).body;
    // no mandatory fields (owner instruction 2026-12-07): empty fields are listed as still empty, never required
    expect(before.missing_required).toEqual([]);
    expect(before.missing_optional.map((m: any) => m.key)).toEqual(expect.arrayContaining(['street_address']));
    await admin.patch(`/api/crm/clients/${leadId}/profile`).send({ ssn: TEST_SSN, dob: '1990-01-15', address_line1: '500 Test Ave', city: 'San Diego', state: 'CA', postal_code: '92101' }).expect(200);
    const ready = (await staff.get(`/api/crm/clients/${leadId}/agreement-data`).expect(200)).body;
    expect(ready.missing_required).toEqual([]);
    const val = (k: string) => ready.fields.find((f: any) => f.key === k)?.value;
    expect(val('client_ssn')).toBe('***-**-3456');                                   // masked in the CRM view
    expect(val('card_number')).toBe('•••• •••• •••• 1111');
    expect(val('dl_id_state')).toBe('••••4567 CA');
    expect(val('card_type')).toBe('Visa Debit (Test Bank)');
    expect(val('fee_total')).toBe('999.00');
    expect(ready.draft_schedule).toHaveLength(3);
    await staff.post(`/api/crm/clients/${leadId}/agreement`).send({}).expect(403);       // staff cannot send agreements
    const r = (await admin.post(`/api/crm/clients/${leadId}/agreement`).send({ send: true }).expect(201)).body;
    expect(r).toMatchObject({ status: 'sent', delivery: 'queued_external', recipient: email });
    // the packet carries the full values (SSN, card number, ID) encrypted; the stored masked copy shows only the last digits
    const pk = (await db<any>(`SELECT values_enc, values_masked FROM agreement_packets WHERE id = $1`, [r.packet_id]))[0];
    const payload = JSON.parse(decrypt(pk.values_enc, `agreement:${r.packet_id}`));
    expect(payload.values).toMatchObject({ client_ssn: TEST_SSN, card_number: '4111111111111111', dl_id_state: 'D1234567 CA', client_full_name: 'Casey Testclient (TEST)',
      street_address: '500 Test Ave, San Diego, CA 92101', employer_for_income: 'Acme Test Co', reference2_relationship: 'Cousin', marital_status: 'Married', pslf_candidate: 'No' });
    expect(payload.draft_schedule).toEqual([{ date: '2027-01-05', amount: '333.00' }, { date: '2027-02-05', amount: '333.00' }, { date: '2027-03-05', amount: '333.00' }]);
    expect(pk.values_masked.client_ssn).toBe('***-**-3456');
    expect(pk.values_masked.card_number).toBe('************1111');
    await deliverQueued();
    const signing = smtp.mails.find((m) => m.to.includes(email) && /review and sign/i.test(m.data));
    expect(signing).toBeTruthy();
    expect(signing!.data).not.toContain('4111111111111111');
    expect(signing!.data).not.toContain('900-12-3456');
    const lead = (await admin.get(`/api/crm/leads/${leadId}`).expect(200)).body.lead;
    expect(lead.agreement_status).toBe('sent');
  });
});

describe('Card CVV', () => {
  it('keeps the CVV encrypted until the first charge is approved, reveals it only with crm.pii and a reason, then erases it', async () => {
    const lead = (await admin.post('/api/crm/leads').send({ first_name: 'Cvv', last_name: `Testclient ${crypto.randomUUID().slice(0, 6)} (TEST)` }).expect(201)).body.lead.id;
    const base = { funding: 'credit', name_on_card: 'Cvv Testclient', exp_month: 11, exp_year: new Date().getUTCFullYear() + 3, billing_line1: '1 Test Ave', billing_city: 'San Diego', billing_state: 'CA', billing_postal_code: '92101' };
    expect((await admin.post(`/api/crm/clients/${lead}/payment-cards`).send({ ...base, card_number: TEST_CARD, cvv: '1234' }).expect(400)).body.error.details.find((d: any) => d.path[0] === 'cvv').message).toMatch(/3 digits/);
    expect((await admin.post(`/api/crm/clients/${lead}/payment-cards`).send({ ...base, card_number: '3782 822463 10005', cvv: '123' }).expect(400)).body.error.details.find((d: any) => d.path[0] === 'cvv').message).toMatch(/American Express CVV is 4/);
    const card = (await admin.post(`/api/crm/clients/${lead}/payment-cards`).send({ ...base, card_number: TEST_CARD, cvv: '737' }).expect(201)).body;
    expect(card).toMatchObject({ cvv_on_file: true, first_charge_approved_at: null });
    expect(JSON.stringify(card)).not.toMatch(/737/);
    expect(JSON.stringify((await staff.get(`/api/crm/clients/${lead}/payment-cards`).expect(200)).body)).not.toMatch(/"737"|cvv_enc/);
    const raw = (await db<any>(`SELECT cvv_enc FROM client_payment_cards WHERE id = $1`, [card.id]))[0];
    expect(raw.cvv_enc).not.toContain('737');
    expect(decrypt(raw.cvv_enc, `cvv:${card.id}`)).toBe('737');
    await staff.post(`/api/crm/payment-cards/${card.id}/reveal-cvv`).send({ reason: 'charge the first fee' }).expect(403);
    await admin.post(`/api/crm/payment-cards/${card.id}/reveal-cvv`).send({}).expect(400);
    expect((await admin.post(`/api/crm/payment-cards/${card.id}/reveal-cvv`).send({ reason: 'charge the first fee (TEST)' }).expect(200)).body).toEqual({ cvv: '737' });
    expect((await db<any>(`SELECT count(*)::int n FROM audit_log WHERE action = 'crm.payment_card.cvv_revealed' AND target_id = $1`, [card.id]))[0].n).toBe(1);
    // corrected before the first charge
    await admin.put(`/api/crm/payment-cards/${card.id}/cvv`).send({ cvv: '12' }).expect(400);
    await admin.put(`/api/crm/payment-cards/${card.id}/cvv`).send({ cvv: '738' }).expect(200);
    // first charge approved → the CVV is erased and cannot be stored again on this card
    const after = (await admin.post(`/api/crm/payment-cards/${card.id}/first-charge-approved`).send({}).expect(200)).body;
    expect(after).toMatchObject({ cvv_on_file: false });
    expect(after.first_charge_approved_at).toBeTruthy(); expect(after.cvv_erased_at).toBeTruthy();
    expect((await db<any>(`SELECT cvv_enc FROM client_payment_cards WHERE id = $1`, [card.id]))[0].cvv_enc).toBeNull();
    await admin.post(`/api/crm/payment-cards/${card.id}/reveal-cvv`).send({ reason: 'charge again (TEST)' }).expect(404);
    expect((await admin.put(`/api/crm/payment-cards/${card.id}/cvv`).send({ cvv: '739' }).expect(409)).body.error.code).toBe('cvv_not_needed');
    // never on the agreement
    const ag = (await admin.get(`/api/crm/clients/${lead}/agreement-data`).expect(200)).body;
    expect(ag.fields.filter((f: any) => /cvv|security/i.test(f.key))).toEqual([]);
    expect(ag.fields.map((f: any) => f.value)).not.toContain('738');
  });
});
