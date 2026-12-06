/** Invoice PDFs and emailing — real PostgreSQL, real PDF, real encryption, real SMTP conversation; no mocks of app code. */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import net from 'node:net';
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { PDFDocument } from 'pdf-lib';
import { getCtx, makeUser, ownerClient } from './helpers.js';
import { config } from '../server/src/config.js';
import { deliverQueued, setMailTransportForTests } from '../server/src/ops/delivery.js';

type Agent = Awaited<ReturnType<typeof makeUser>>['agent'];
type Mail = { to: string[]; data: string };

/** Minimal real SMTP server (RFC 5321 over TCP). */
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
/** Extract the decoded bytes of the application/pdf part of a MIME message. */
function pdfAttachment(mime: string): { filename: string; bytes: Buffer } | null {
  const idx = mime.search(/Content-Type: application\/pdf/i); if (idx < 0) return null;
  const part = mime.slice(idx); const headEnd = part.indexOf('\r\n\r\n');
  const headers = part.slice(0, headEnd); const rest = part.slice(headEnd + 4);
  const body = rest.slice(0, rest.search(/\r\n--/));
  const filename = ((headers.replace(/\r\n\s+/g, ' ').match(/filename="?([^";\r\n]+)"?/i) ?? [])[1]) ?? '';
  return { filename, bytes: Buffer.from(body.replace(/\s+/g, ''), 'base64') };
}

let ctx: Awaited<ReturnType<typeof getCtx>>; let admin: Agent; let entityId: string;
const smtp = new TestSmtp();
const saved = { ext: config.EXTERNAL_DELIVERY_ENABLED, from: config.MAIL_FROM };
const tag = () => crypto.randomUUID().slice(0, 6);
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex');
const db = async <T>(sql: string, params: unknown[] = []) => { const c = await ownerClient(); try { await c.query(`SET app.platform = 'on'`); return (await c.query(sql, params)).rows as T[]; } finally { await c.end(); } };
const bin = (r: any, cb: any) => { const c: Buffer[] = []; r.on('data', (d: Buffer) => c.push(d)); r.on('end', () => cb(null, Buffer.concat(c))); };
const newInvoice = async (over: Record<string, unknown> = {}) => (await admin.post('/api/finance/invoices').send({ direction: 'receivable', legal_entity_id: entityId,
  counterparty_name: 'Pdf Customer (TEST)', counterparty_email: `pdf.${tag()}@example.test`, due_date: '2026-12-31',
  lines: [{ description: 'Document preparation (TEST)', quantity: 1, unit_price_minor: 49_900, tax_rate_bp: 725 }], ...over }).expect(201)).body;
const pdfOf = async (id: string) => (await admin.get(`/api/finance/invoices/${id}/pdf`).buffer(true).parse(bin).expect(200)).body as Buffer;

beforeAll(async () => {
  ctx = await getCtx(); admin = (await makeUser(ctx.holdingsId, 'tenant_admin')).agent;
  entityId = (await admin.post('/api/portfolio/entities').send({ legal_name: `Pdf Entity ${tag()} LLC`, legal_form: 'llc', jurisdiction_country: 'US', jurisdiction_region: 'CA', functional_currency: 'USD' }).expect(201)).body.id;
  await smtp.start();
  setMailTransportForTests(nodemailer.createTransport({ host: '127.0.0.1', port: smtp.port, secure: false, ignoreTLS: true }));
  Object.assign(config, { EXTERNAL_DELIVERY_ENABLED: true, MAIL_FROM: 'Student Loans Solutions <billing@example.test>' });
});
afterAll(async () => { Object.assign(config, { EXTERNAL_DELIVERY_ENABLED: saved.ext, MAIL_FROM: saved.from }); setMailTransportForTests(null); await smtp.stop(); });

describe('Invoice PDF', () => {
  it('is generated and stored at issue; downloads return exactly the stored, hash-verified file; drafts only preview', async () => {
    const inv = await newInvoice();
    const preview = await PDFDocument.load(await pdfOf(inv.id));
    expect(preview.getTitle()).toBe('Invoice DRAFT');
    expect((await db<any>(`SELECT document_id FROM invoices WHERE id = $1`, [inv.id]))[0].document_id).toBeNull();   // previews are not stored
    const issued = (await admin.post(`/api/finance/invoices/${inv.id}/issue`).send({}).expect(200)).body;
    const row = (await db<any>(`SELECT document_id, document_sha256 FROM invoices WHERE id = $1`, [inv.id]))[0];
    expect(row.document_id).toBeTruthy();
    const file = await pdfOf(inv.id);
    expect(sha(file)).toBe(row.document_sha256);
    expect(sha(await pdfOf(inv.id))).toBe(row.document_sha256);                     // stable: the same file every time
    const doc = await PDFDocument.load(file);
    expect(doc.getTitle()).toBe(`Invoice ${issued.number}`);
    expect(doc.getPageCount()).toBe(1);
    expect((await db<any>(`SELECT category, related_type, related_id FROM documents WHERE id = $1`, [row.document_id]))[0]).toEqual({ category: 'invoice', related_type: 'invoice', related_id: inv.id });
    const other = (await db<any>(`SELECT id FROM documents WHERE id <> $1 LIMIT 1`, [row.document_id]))[0];
    await expect(db(`UPDATE invoices SET document_id = $2 WHERE id = $1`, [inv.id, other.id])).rejects.toThrow(/PDF of an issued invoice is locked/);
    expect((await db<any>(`SELECT count(*)::int n FROM audit_log WHERE action = 'finance.invoice.pdf_downloaded' AND target_id = $1`, [inv.id]))[0].n).toBe(2);
  });
});

describe('Emailing invoices', () => {
  it('sends the stored PDF as an attachment, byte for byte, and records delivery evidence', async () => {
    const inv = await newInvoice();
    await admin.post(`/api/finance/invoices/${inv.id}/issue`).send({}).expect(200);
    const r = (await admin.post(`/api/finance/invoices/${inv.id}/send`).send({ message: 'Thank you for your business (TEST).' }).expect(202)).body;
    expect(r).toMatchObject({ delivery: 'queued_external', recipient: inv.counterparty_email });
    await deliverQueued();
    const mail = smtp.mails.find((m) => m.to.includes(inv.counterparty_email));
    expect(mail).toBeTruthy();
    const att = pdfAttachment(mail!.data)!;
    expect(att.filename).toMatch(/^INV-\d{6}\.pdf$/);
    expect(sha(att.bytes)).toBe(r.document_sha256);                                   // the attachment is the stored document
    expect(mail!.data).toContain('Thank you for your business (TEST).');
    const d = (await admin.get(`/api/finance/invoices/${inv.id}`).expect(200)).body;
    expect(d.deliveries[0]).toMatchObject({ recipient: inv.counterparty_email, delivery_status: 'delivered' });
    const actions = (await db<any>(`SELECT action FROM audit_log WHERE target_id = $1 ORDER BY seq`, [inv.id])).map((x) => x.action);
    expect(actions).toEqual(expect.arrayContaining(['finance.invoice.sent', 'finance.invoice.email_delivered']));
  });

  it('refuses bills, drafts, voids, missing addresses and users without posting rights; delivery off is never "sent"', async () => {
    const bill = (await admin.post('/api/finance/invoices').send({ direction: 'payable', legal_entity_id: entityId, counterparty_name: 'Vendor (TEST)', counterparty_email: 'v@example.test', lines: [{ description: 'x', quantity: 1, unit_price_minor: 100 }] }).expect(201)).body;
    await admin.post(`/api/finance/invoices/${bill.id}/issue`).send({}).expect(200);
    expect((await admin.post(`/api/finance/invoices/${bill.id}/send`).send({}).expect(409)).body.error.code).toBe('not_sendable');
    const draft = await newInvoice();
    expect((await admin.post(`/api/finance/invoices/${draft.id}/send`).send({}).expect(409)).body.error.code).toBe('not_sendable');
    const noMail = await newInvoice({ counterparty_email: null });
    await admin.post(`/api/finance/invoices/${noMail.id}/issue`).send({}).expect(200);
    await admin.post(`/api/finance/invoices/${noMail.id}/send`).send({}).expect(400);
    const staff = (await makeUser(ctx.holdingsId, 'staff')).agent;
    await staff.post(`/api/finance/invoices/${noMail.id}/send`).send({ to: 'x@example.test' }).expect(403);
    Object.assign(config, { EXTERNAL_DELIVERY_ENABLED: false });
    try {
      const r = (await admin.post(`/api/finance/invoices/${noMail.id}/send`).send({ to: `held.${tag()}@example.test` }).expect(202)).body;
      expect(r.delivery).toBe('held_local');
      await deliverQueued();
      expect((await db<any>(`SELECT delivery_status, delivered_at FROM outbox_messages WHERE id = $1`, [r.outbox_id]))[0]).toEqual({ delivery_status: 'held_local', delivered_at: null });
    } finally { Object.assign(config, { EXTERNAL_DELIVERY_ENABLED: true }); }
    await admin.post(`/api/finance/invoices/${noMail.id}/void`).send({ reason: 'test void' }).expect(200);
    await admin.post(`/api/finance/invoices/${noMail.id}/send`).send({ to: 'x@example.test' }).expect(409);
  });
});
