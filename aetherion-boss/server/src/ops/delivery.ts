/**
 * Outgoing email delivery through the configured SMTP server (e.g. the business's own mail host).
 *
 * Messages are written to the encrypted outbox by the application. When EXTERNAL_DELIVERY_ENABLED=true, this worker
 * sends queued email rows over SMTP (TLS required) and records the provider's answer. A row becomes 'delivered' only
 * when the SMTP server accepted the recipient; otherwise the provider's error is recorded and retried with backoff
 * (5 attempts), then marked 'failed'. Nothing is ever marked delivered without a provider response.
 * SMS has no configured provider: SMS rows are never sent and never reported as delivered.
 */
import nodemailer, { type Transporter } from 'nodemailer';
import { config, ROOT } from '../config.js';
import { withPlatform, withTenant } from '../db/pool.js';
import { decrypt } from '../sentinel/crypto.js';
import { logger } from '../lib/logger.js';
import { recordAgreementDelivery, expireStalePackets } from '../modules/agreements/service.js';
import { readDocument } from '../modules/documents/store.js';
import { audit } from '../sentinel/audit.js';
import fs from 'node:fs';
import path from 'node:path';
import { LOGO_CID } from '../modules/agreements/emails.js';
import { bus } from '../events/bus.js';

/** Company logo (with name and slogan), attached inline to designed emails that reference cid:sls-logo. */
let logo: Buffer | null | undefined;
const logoBuf = () => { if (logo === undefined) { try { logo = fs.readFileSync(path.join(ROOT, 'server/assets/brand/sls-logo.png')); } catch { logo = null; } } return logo; };

export const MAX_ATTEMPTS = 5;
let transport: Transporter | null = null;

export function mailTransport(): Transporter | null {
  if (transport) return transport;
  if (!config.SMTP_HOST) return null;
  transport = nodemailer.createTransport({
    host: config.SMTP_HOST, port: config.SMTP_PORT, secure: config.SMTP_SECURE, requireTLS: !config.SMTP_SECURE,
    auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASSWORD ?? '' } : undefined,
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
    tls: { minVersion: 'TLSv1.2' },
  });
  return transport;
}

/** Replace the transport (tests point it at a real local SMTP server; nothing in the application calls this). */
export function setMailTransportForTests(t: Transporter | null) { transport = t; }

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]!));
/** Plain-text body → simple HTML (links clickable). The text part is always sent too. */
const toHtml = (text: string) => `<div style="font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1b2434">${
  escapeHtml(text).replace(/(https?:\/\/[^\s<]+)/g, '<a href="$1">$1</a>').replace(/\n/g, '<br>')}</div>`;

type RunResult = { delivered: number; failed: number; retrying: number };
let chain: Promise<unknown> = Promise.resolve();
/** Send due queued email rows. Runs in one process are serialized (a call made while another run is in progress waits
 *  for it, then runs), so a caller that awaits this always gets a completed delivery pass. */
export function deliverQueued(limit = 20, onlyId?: string): Promise<RunResult> {
  const run = chain.then(() => deliverOnce(limit, onlyId));
  chain = run.catch(() => undefined);
  return run;
}

/** onlyId: attempt just that outbox row (the mail:test command), so older failing rows are not retried as a side effect. */
async function deliverOnce(limit: number, onlyId?: string): Promise<RunResult> {
  const out = { delivered: 0, failed: 0, retrying: 0 };
  if (!config.EXTERNAL_DELIVERY_ENABLED) return out;
  const t = mailTransport();
  if (!t) return out;
  {
    for (let i = 0; i < limit; i++) {
      // Claim one due row (backoff: 1, 2, 4, 8 minutes) and count the attempt before talking to the provider.
      const row = await withPlatform(async (db) => (await db.query(
        `UPDATE outbox_messages SET attempts = attempts + 1, last_attempt_at = now()
          WHERE id = (SELECT id FROM outbox_messages
                       WHERE delivery_status = 'queued_external' AND channel = 'email' AND attempts < $1
                         AND (last_attempt_at IS NULL OR last_attempt_at < now() - make_interval(mins => power(2, attempts - 1)::int))
                         AND ($2::uuid IS NULL OR id = $2::uuid)
                       ORDER BY created_at LIMIT 1 FOR UPDATE SKIP LOCKED)
          RETURNING id, tenant_id, recipient, subject, body_enc, body_html_enc, attempts, packet_id, invoice_id, attachment_document_id`, [MAX_ATTEMPTS, onlyId ?? null])).rows[0]);
      if (!row) break;
      let outcome: { ok: true; messageId: string; response: string } | { ok: false; error: string };
      try {
        const text = decrypt(row.body_enc, `outbox:${row.recipient}`);
        // Attachment: the stored, hash-verified document (readDocument refuses a file whose SHA-256 no longer matches).
        const attachments = row.attachment_document_id ? await withTenant(row.tenant_id, async (db) => {
          const { row: d, buf } = await readDocument(db, row.attachment_document_id);
          return [{ filename: d.name, content: buf, contentType: d.mime }];
        }) : undefined;
        // designed email (signing request / signed copy) when there is one; otherwise the text as simple HTML
        const html = row.body_html_enc ? decrypt(row.body_html_enc, `outbox-html:${row.recipient}`) : toHtml(text);
        const inline = html.includes(`cid:${LOGO_CID}`) && logoBuf() ? [{ filename: 'student-loans-solutions.png', content: logoBuf()!, contentType: 'image/png', cid: LOGO_CID }] : [];
        const all = [...(attachments ?? []), ...inline];
        const info = await t.sendMail({ from: config.MAIL_FROM, to: row.recipient, subject: row.subject ?? 'Message', text, html, attachments: all.length ? all : undefined });
        const accepted = ((info.accepted ?? []) as unknown[]).map((a) => String(typeof a === 'string' ? a : (a as { address?: string })?.address ?? '').toLowerCase());
        outcome = accepted.includes(String(row.recipient).toLowerCase())
          ? { ok: true, messageId: String(info.messageId ?? ''), response: String(info.response ?? '').slice(0, 500) }
          : { ok: false, error: `recipient not accepted by the mail server: ${String(info.response ?? '').slice(0, 300)}` };
      } catch (e) {
        outcome = { ok: false, error: String((e as Error).message ?? e).slice(0, 500) };
      }
      const final = outcome.ok || row.attempts >= MAX_ATTEMPTS;
      await withPlatform((db) => db.query(
        `UPDATE outbox_messages SET delivery_status = $2, delivered_at = CASE WHEN $3 THEN now() END,
                provider_message_id = $4, provider_response = $5, last_error = $6 WHERE id = $1`,
        [row.id, outcome.ok ? 'delivered' : final ? 'failed' : 'queued_external', outcome.ok,
          outcome.ok ? outcome.messageId : null, outcome.ok ? outcome.response : null, outcome.ok ? null : outcome.error]));
      if (outcome.ok) out.delivered++; else if (final) out.failed++; else out.retrying++;
      if (row.packet_id && (outcome.ok || final)) {
        await withTenant(row.tenant_id, (db) => recordAgreementDelivery(db, row.packet_id, row.id, outcome.ok ? { delivered: true, messageId: (outcome as { messageId: string }).messageId } : { delivered: false, error: (outcome as { error: string }).error }));
        // committed: open screens (Docs tab, Agreement Center) re-read and show "Sent" / the failure
        bus.publish({ tenantId: row.tenant_id, type: 'data.changed', payload: { area: 'agreements', lead_id: null, route: 'mail delivery', by: 'system' } });
      }
      if (row.invoice_id && (outcome.ok || final)) {
        await withTenant(row.tenant_id, (db) => audit(db, { tenantId: row.tenant_id, actorType: 'system', actorId: 'mail-delivery', action: outcome.ok ? 'finance.invoice.email_delivered' : 'finance.invoice.email_failed',
          targetType: 'invoice', targetId: row.invoice_id, detail: outcome.ok ? { outbox_id: row.id, provider_message_id: (outcome as { messageId: string }).messageId } : { outbox_id: row.id, error: (outcome as { error: string }).error.slice(0, 300) } }));
      }
      logger.info({ outbox_id: row.id, attempt: row.attempts, delivered: outcome.ok }, outcome.ok ? 'email delivered to mail server' : 'email delivery attempt failed');
    }
  }
  return out;
}

/** Fire-and-forget delivery attempt right after a message is queued (the caller's transaction has committed). */
export function kickDelivery() {
  if (!config.EXTERNAL_DELIVERY_ENABLED) return;
  setImmediate(() => { deliverQueued().catch((e) => logger.error({ err: (e as Error).message }, 'delivery run failed')); });
}

/** Background loop: deliver queued email and expire agreements whose signing window has passed. */
export function startDeliveryWorker() {
  if (config.DELIVERY_INTERVAL_SECONDS <= 0) return () => {};
  const tick = async () => {
    try { await expireStalePackets(); } catch (e) { logger.error({ err: (e as Error).message }, 'agreement expiry run failed'); }
    try { await deliverQueued(); } catch (e) { logger.error({ err: (e as Error).message }, 'delivery run failed'); }
  };
  const h = setInterval(tick, config.DELIVERY_INTERVAL_SECONDS * 1000);
  h.unref();
  void tick();
  return () => clearInterval(h);
}
