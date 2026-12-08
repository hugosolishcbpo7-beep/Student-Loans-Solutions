/**
 * Agreement Center — native e-signature.
 * Template (approved, versioned, source PDF hash) → Packet (frozen snapshot hash, encrypted values)
 * → one-time signing link (token hash, expiry, revocation) → view / consent / per-point signatures
 * → signed PDF + Certificate of Completion (SHA-256) → per-packet append-only hash-chained events.
 * Delivery: the signing email goes through the encrypted outbox. With EXTERNAL_DELIVERY_ENABLED and SMTP configured,
 * ops/delivery.ts sends it and records the provider's answer; only an accepted message counts as "sent". Without it,
 * the message stays held locally and the status remains "pending signature" (never reported as sent).
 * CRM: every transition updates the linked client record's agreement status (syncLeadAgreement).
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { Db } from '../../db/pool.js';
import { withPlatform, withTenant } from '../../db/pool.js';
import { AppError, badRequest, forbidden, notFound } from '../../lib/errors.js';
import { audit } from '../../sentinel/audit.js';
import { bus } from '../../events/bus.js';
import { encrypt, decrypt, randomToken, sha256 } from '../../sentinel/crypto.js';
import { config, ROOT } from '../../config.js';
import { storeDocument, readDocument, removeDocumentIfUnused } from '../documents/store.js';
import { stampAgreement, maskValue, type TemplateDef, type StampSig } from './pdf.js';
import { signingRequestEmail, signedCopyEmail, COMPANY } from './emails.js';
import type { Principal } from '../../auth/service.js';

export const LINK_TTL_DAYS = 7;
export const COPY_TTL_DAYS = 30;
const timeOf = (d: Date | string) => new Intl.DateTimeFormat('en-US', { timeZone: config.REPORTING_TIMEZONE, hour: 'numeric', minute: '2-digit', timeZoneName: 'short' }).format(new Date(d));
/** Dates on agreements are the business's calendar day (REPORTING_TIMEZONE, Pacific by default), US format. */
export const signingDate = (d: Date | string = new Date()) => new Intl.DateTimeFormat('en-US', { timeZone: config.REPORTING_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(d));
/** Fields that carry the agreement's date: filled with the day the client signs. */
const DATE_KEYS = ['agreement_date', 'transaction_date'];
export const ESIGN_CONSENT = 'I agree to use electronic records and signatures for this agreement. I understand my electronic signature has the same effect as a handwritten signature, that I may request a paper copy, and that I may withdraw consent to electronic records by contacting Student Loans Solutions before signing.';

const canon = (v: unknown): string => JSON.stringify(v, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

// ───────────── hash-chained events (per packet) ─────────────
export async function appendEvent(db: Db, tenantId: string, packetId: string, e: { type: string; actor: string; signerId?: string | null; detail?: Record<string, unknown>; documentSha256: string }) {
  await db.query(`SELECT 1 FROM agreement_packets WHERE id = $1 FOR UPDATE`, [packetId]);   // serialize appends per packet
  const last = (await db.query(`SELECT hash FROM agreement_events WHERE packet_id = $1 ORDER BY seq DESC LIMIT 1`, [packetId])).rows[0];
  const prev = last?.hash ?? `GENESIS:${packetId}`;
  const at = new Date().toISOString();
  const detail = e.detail ?? {};
  const hash = sha256([prev, e.type, e.actor, e.signerId ?? '-', canon(detail), e.documentSha256, at].join('|'));
  await db.query(`INSERT INTO agreement_events (tenant_id, packet_id, signer_id, event_type, actor, detail, document_sha256, created_at, prev_hash, hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [tenantId, packetId, e.signerId ?? null, e.type, e.actor, JSON.stringify(detail), e.documentSha256, at, prev, hash]);
  bus.publish({ tenantId, type: `agreement.${e.type}`, payload: { packet_id: packetId } });
  return hash;
}
export async function verifyEvents(db: Db, packetId: string) {
  const rows = (await db.query(`SELECT * FROM agreement_events WHERE packet_id = $1 ORDER BY seq`, [packetId])).rows;
  let prev = `GENESIS:${packetId}`;
  for (const r of rows) {
    const h = sha256([prev, r.event_type, r.actor, r.signer_id ?? '-', canon(r.detail), r.document_sha256, new Date(r.created_at).toISOString()].join('|'));
    if (r.prev_hash !== prev || r.hash !== h) return { ok: false, checked: rows.length, first_broken: Number(r.seq) };
    prev = r.hash;
  }
  return { ok: true, checked: rows.length, head: prev };
}

// ───────────── templates ─────────────
export async function importTemplate(db: Db, tenantId: string, input: { key: string; name: string; business_id?: string | null; pdf: Buffer; definition: TemplateDef; disclosures: string[]; userId?: string | null; approve?: boolean }) {
  const doc = await storeDocument(db, tenantId, { name: `${input.key}.pdf`, mime: 'application/pdf', buf: input.pdf, category: 'agreement_template', uploaded_by: input.userId ?? null });
  const v = (await db.query(`SELECT coalesce(max(version),0)+1 n FROM agreement_templates WHERE key = $1`, [input.key])).rows[0].n;
  const t = (await db.query(
    `INSERT INTO agreement_templates (tenant_id, business_id, key, version, name, status, source_document_id, source_sha256, definition, disclosures, created_by, approved_by, approved_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, CASE WHEN $6 = 'approved' THEN now() END) RETURNING *`,
    [tenantId, input.business_id ?? null, input.key, v, input.name, input.approve ? 'approved' : 'draft', doc.id, doc.sha256, JSON.stringify(input.definition), JSON.stringify(input.disclosures), input.userId ?? null, input.approve ? input.userId ?? null : null])).rows[0];
  await audit(db, { tenantId, actorType: input.userId ? 'user' : 'system', actorId: input.userId ?? 'seed', action: 'agreements.template.imported', targetType: 'agreement_template', targetId: t.id, detail: { key: input.key, version: v, sha256: doc.sha256 } });
  return t;
}

/** The owner-supplied Student Loans Solutions Service Agreement (25 pages), mapped to signature points and merge fields.
 *  v3 (2026-12-06, the owner's updated agreement) replaces v2: same 25 pages, wording and spelling updates, the text moved
 *  up on most pages, so every field and signature position was re-measured from its printed label (and the designated
 *  representative is now printed on page 2). */
export const SLF_TEMPLATE_KEY = 'slf_service_agreement';
export const SLF_TEMPLATE_NAME = 'Student Loans Solutions — Service Agreement Packet';
export function loadSlfTemplateAssets() {
  const dir = path.join(ROOT, 'server/assets/templates');
  return {
    pdf: fs.readFileSync(path.join(dir, 'student-loans-solutions-service-agreement-v3.pdf')),
    definition: JSON.parse(fs.readFileSync(path.join(dir, 'student-loans-solutions-service-agreement-v3.json'), 'utf8')) as TemplateDef,
    disclosures: [
      'Student Loans Solutions is a private company. It is not affiliated with the U.S. Department of Education or any government agency, and it is not a lender, loan servicer, debt consolidation company or law firm.',
      'You may apply for federal student loan programs yourself, free of charge, at StudentAid.gov. Official eligibility and account decisions are made only by the Department of Education and its servicers.',
      'No forgiveness, approval, payment amount or outcome is promised or guaranteed except as stated in Section 5 (Limited Money Back Guarantee).',
      'Notice of Cancellation: you may cancel without penalty within 3 business days of the transaction date (5 days for Alaska residents). Keep the Notice of Cancellation page for this purpose.',
      'This agreement contains a mandatory arbitration clause, a class action waiver and a limitation of liability (Sections 8 and 10).',
      'Your FSA username and password, Social Security number and payment card are kept encrypted. The FSA login is used only under the Limited Power of Attorney to check your loan status and follow up on your enrollment. Your card security code (CVV) is kept encrypted only until your first payment is approved, then erased; it never appears on this agreement.',
    ],
  };
}

/** Installs the current Student Loans Solutions agreement (PDF + field map + disclosures) as the newest approved version, so
 *  only one agreement can be used for new packets, and removes the older versions (owner instruction: "take the old one
 *  out delete it to avoid any confusion"):
 *   - a version no agreement was ever created from is removed, with its stored PDF;
 *   - a version an agreement was created from is retired and hidden (it cannot be removed: that agreement — signed or
 *     sent — must stay verifiable against the exact document it was created from).
 *  A version built by the owner in the Agreement Center (origin 'builder') is never replaced by the file. Idempotent.
 *  Returns the encrypted files to remove once the transaction has committed. */
export async function installSlfTemplate(db: Db, tenantId: string, businessId: string | null, userId: string | null, opts: { replaceBuilder?: boolean } = {}) {
  const a = loadSlfTemplateAssets();
  const newest = (await db.query(`SELECT * FROM agreement_templates WHERE tenant_id = $1 AND key = $2 AND status = 'approved' ORDER BY version DESC LIMIT 1`, [tenantId, SLF_TEMPLATE_KEY])).rows[0];
  // `replaceBuilder`: the owner supplied a new agreement file to replace even a version built in the Agreement Center
  if (newest?.origin === 'builder' && !opts.replaceBuilder) return { template: newest, installed: false, retired_versions: [] as number[], deleted_versions: [] as number[], removed_files: [] as string[] };
  const want = sha256(a.pdf);
  let cur = (await db.query(`SELECT * FROM agreement_templates WHERE tenant_id = $3 AND key = $1 AND source_sha256 = $2 AND definition = $4::jsonb AND disclosures = $5::jsonb AND status = 'approved' ORDER BY version DESC LIMIT 1`,
    [SLF_TEMPLATE_KEY, want, tenantId, JSON.stringify(a.definition), JSON.stringify(a.disclosures)])).rows[0];
  const installed = !cur;
  if (!cur) cur = await importTemplate(db, tenantId, { key: SLF_TEMPLATE_KEY, name: SLF_TEMPLATE_NAME, business_id: businessId, pdf: a.pdf, definition: a.definition, disclosures: a.disclosures, userId, approve: true });
  await db.query(`UPDATE agreement_templates SET status = 'retired' WHERE tenant_id = $3 AND key = $1 AND id <> $2 AND status <> 'retired'`, [SLF_TEMPLATE_KEY, cur.id, tenantId]);
  const old = (await db.query(`SELECT t.id, t.version, t.source_document_id, EXISTS (SELECT 1 FROM agreement_packets p WHERE p.template_id = t.id) used
                                 FROM agreement_templates t WHERE t.tenant_id = $1 AND t.key = $2 AND t.id <> $3 ORDER BY t.version`, [tenantId, SLF_TEMPLATE_KEY, cur.id])).rows;
  const deleted: number[] = []; const removed: string[] = [];
  for (const o of old.filter((x) => !x.used)) {
    await db.query(`DELETE FROM agreement_templates WHERE id = $1`, [o.id]);
    const f = await removeDocumentIfUnused(db, o.source_document_id); if (f) removed.push(f);
    deleted.push(o.version);
  }
  const retired = old.filter((x) => x.used).map((x) => x.version as number);
  if (old.length) await audit(db, { tenantId, actorType: userId ? 'user' : 'system', actorId: userId ?? 'install', action: 'agreements.template.replaced', targetType: 'agreement_template', targetId: cur.id,
    detail: { key: SLF_TEMPLATE_KEY, replaced_by: cur.version, deleted_versions: deleted, retired_versions_kept_for_sent_agreements: retired } });
  return { template: cur, installed, retired_versions: retired, deleted_versions: deleted, removed_files: removed };
}

/** MCA Financing — Elite Minds Capital Business Funding Application (owner's 2-page fillable PDF, 2026-12-07). Its 63
 *  boxes were read from the PDF's own form fields (exact positions); the stored copy has the boxes flattened into the page
 *  so filled values print inside them. Used by client files of file type MCA Financing and the Elite Minds Capital
 *  campaign; fields are collected on Agreement Info (MCA sections) and the client profile (owner 1). */
export const MCA_APP_KEY = 'emc_business_funding_application';
export const MCA_APP_NAME = 'Elite Minds Capital — Business Funding Application';
export function loadMcaApplicationAssets() {
  const dir = path.join(ROOT, 'server/assets/templates');
  return { pdf: fs.readFileSync(path.join(dir, 'elite-minds-capital-funding-application.pdf')),
    definition: JSON.parse(fs.readFileSync(path.join(dir, 'elite-minds-capital-funding-application.json'), 'utf8')) as TemplateDef };
}
export async function installMcaApplication(db: Db, tenantId: string, businessId: string, userId: string | null) {
  const a = loadMcaApplicationAssets();
  const campaigns = (await db.query(`SELECT id FROM campaigns WHERE tenant_id = $1 AND name = 'Elite Minds Capital'`, [tenantId])).rows.map((r) => r.id as string);
  let cur = (await db.query(`SELECT * FROM agreement_templates WHERE tenant_id = $1 AND key = $2 AND source_sha256 = $3 AND definition = $4::jsonb AND status = 'approved' ORDER BY version DESC LIMIT 1`,
    [tenantId, MCA_APP_KEY, sha256(a.pdf), JSON.stringify(a.definition)])).rows[0];
  const installed = !cur;
  if (!cur) cur = await importTemplate(db, tenantId, { key: MCA_APP_KEY, name: MCA_APP_NAME, business_id: businessId, pdf: a.pdf, definition: a.definition, disclosures: [], userId, approve: true });
  // which client files use it: file type MCA Financing and the Elite Minds Capital campaign (the owner can change both)
  if (installed) await db.query(`UPDATE agreement_templates SET file_types = ARRAY['mca_financing'], campaign_ids = $2::uuid[] WHERE id = $1`, [cur.id, campaigns]);
  await db.query(`UPDATE agreement_templates SET status = 'retired' WHERE tenant_id = $3 AND key = $1 AND id <> $2 AND status <> 'retired'`, [MCA_APP_KEY, cur.id, tenantId]);
  return { template: cur, installed };
}

// ───────────── packets ─────────────
export const packetInput = z.object({
  template_id: z.string().uuid(),
  lead_id: z.string().uuid().optional(),
  title: z.string().min(1).max(200).optional(),
  values: z.record(z.string(), z.string().max(300)),
  draft_schedule: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), amount: z.string().regex(/^\d+(\.\d{1,2})?$/) })).max(24).default([]),
  client: z.object({ name: z.string().min(2).max(120), email: z.string().email().optional(), phone: z.string().max(30).optional() }),
  company_signer_user_id: z.string().uuid().optional(),
});

/** Card-number checksum (Luhn), 13–19 digits. */
export const luhn = (n: string) => /^\d{13,19}$/.test(n) && [...n].reverse().reduce((sum, ch, i) => { let d = Number(ch); if (i % 2) { d *= 2; if (d > 9) d -= 9; } return sum + d; }, 0) % 10 === 0;

function validateValues(def: TemplateDef, values: Record<string, string>) {
  const errors: Record<string, string> = {};
  const known = new Map(def.merge_fields.map((f) => [f.key, f]));
  for (const k of Object.keys(values)) if (!known.has(k)) errors[k] = 'not a field of this template (excluded or unknown)';
  for (const f of def.merge_fields) {
    const v = (values[f.key] ?? '').trim();
    if (!v) { if (f.required) errors[f.key] = 'required'; continue; }
    if (f.type === 'ssn' && !/^\d{3}-?\d{2}-?\d{4}$/.test(v)) errors[f.key] = 'format 123-45-6789';
    if (f.type === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) errors[f.key] = 'invalid email';
    if (f.type === 'date' && !/^\d{4}-\d{2}-\d{2}$/.test(v)) errors[f.key] = 'format YYYY-MM-DD';
    if (f.type === 'currency' && !/^\d+(\.\d{1,2})?$/.test(v.replace(/,/g, ''))) errors[f.key] = 'amount like 1250.00';
    if (f.type === 'number' && !/^\d+$/.test(v)) errors[f.key] = 'whole number';
    if (f.type === 'yesno' && !/^(yes|no)$/i.test(v)) errors[f.key] = 'Yes or No';
    if (f.type === 'phone' && !/^\+?[0-9 ()\-.]{7,20}$/.test(v)) errors[f.key] = 'invalid phone';
    if (f.type === 'card' && !luhn(v.replace(/[\s-]/g, ''))) errors[f.key] = 'not a valid card number';
  }
  if (Object.keys(errors).length) throw new AppError(400, 'validation_failed', 'Agreement fields are incomplete or invalid', errors);
}

export async function createPacket(db: Db, p: Principal, input: z.infer<typeof packetInput>) {
  const t = (await db.query(`SELECT * FROM agreement_templates WHERE id = $1`, [input.template_id])).rows[0];
  if (!t) throw notFound('Template not found');
  if (t.status !== 'approved') throw new AppError(409, 'template_not_approved', 'Only approved templates can be used');
  const def = t.definition as TemplateDef;
  const values = Object.fromEntries(Object.entries(input.values).map(([k, v]) => [k, v.trim()]).filter(([, v]) => v !== ''));
  // Bind to the client record: name and email come from the lead (server-side), and anything supplied must match it,
  // so an agreement can never carry another client's identity.
  if (input.lead_id) {
    const lead = (await db.query(`SELECT first_name, last_name, email, phone FROM leads WHERE id = $1`, [input.lead_id])).rows[0];
    if (!lead) throw badRequest('Lead not found in this tenant');
    const leadName = `${lead.first_name ?? ''} ${lead.last_name ?? ''}`.trim().replace(/\s+/g, ' ');
    const norm = (s?: string | null) => (s ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    const mismatch: Record<string, string> = {};
    if (norm(input.client.name) !== norm(leadName)) mismatch['client.name'] = `must be the client record's name: ${leadName}`;
    if (lead.email && input.client.email && norm(input.client.email) !== norm(lead.email)) mismatch['client.email'] = `must be the client record's email: ${lead.email}`;
    if (values.client_full_name && norm(values.client_full_name) !== norm(leadName)) mismatch.client_full_name = `must be the client record's name: ${leadName}`;
    if (lead.email && values.client_email && norm(values.client_email) !== norm(lead.email)) mismatch.client_email = `must be the client record's email: ${lead.email}`;
    if (Object.keys(mismatch).length) throw new AppError(409, 'client_mismatch', 'The agreement does not match the selected client record', mismatch);
    input = { ...input, client: { name: leadName, email: lead.email ?? input.client.email, phone: input.client.phone ?? lead.phone ?? undefined } };
    if (def.merge_fields.some((f) => f.key === 'client_full_name')) values.client_full_name = leadName;
    if (lead.email && def.merge_fields.some((f) => f.key === 'client_email')) values.client_email = lead.email;
    if (!values.primary_phone && lead.phone && def.merge_fields.some((f) => f.key === 'primary_phone')) values.primary_phone = lead.phone;
  }
  validateValues(def, values);
  // The company signature (e.g. page 25 "Signature (Agent) – On behalf of Student Loans Solutions") is signed by the user
  // who sends the agreement, with their adopted signature (owner decision 2026-12-06: every user can set up their
  // signature and send; an agreement never waits on another account). Sending re-binds it to the sender (sendPacket).
  const companySigner = input.company_signer_user_id || p.userId;
  // The acting user (including the platform owner working inside a tenant) may always be the company signer.
  const cu = companySigner === p.userId ? { id: p.userId, display_name: p.displayName } : (await db.query(`SELECT id, display_name FROM users WHERE id = $1`, [companySigner])).rows[0];
  if (!cu && def.signature_points.some((s) => s.role === 'company')) throw badRequest('Company signer must be a user of this tenant');
  const masked = Object.fromEntries(Object.entries(values).map(([k, v]) => { const f = def.merge_fields.find((x) => x.key === k)!; return [k, f.sensitive ? maskValue(f.type, String(v)) : v]; }));
  const payload = { values, draft_schedule: input.draft_schedule };
  const snapshot = sha256(canon({ template: { id: t.id, version: t.version, source_sha256: t.source_sha256, definition: def }, ...payload }));
  const pk = (await db.query(
    `INSERT INTO agreement_packets (tenant_id, business_id, template_id, lead_id, title, values_enc, values_masked, snapshot_sha256, created_by)
     VALUES ($1,$2,$3,$4,$5,'pending',$6,$7,$8) RETURNING *`,
    [p.tenantId, t.business_id, t.id, input.lead_id ?? null, input.title ?? `${t.name} — ${input.client.name}`, JSON.stringify({ ...masked, draft_rows: input.draft_schedule.length }), snapshot, p.userId])).rows[0];
  // values are bound to their packet id via AES-GCM associated data
  await db.query(`UPDATE agreement_packets SET values_enc = $2 WHERE id = $1`, [pk.id, encrypt(JSON.stringify(payload), `agreement:${pk.id}`)]);
  await db.query(`INSERT INTO agreement_signers (tenant_id, packet_id, role, name, email, phone) VALUES ($1,$2,'client',$3,$4,$5)`, [p.tenantId, pk.id, input.client.name, input.client.email ?? null, input.client.phone ?? null]);
  if (cu) await db.query(`INSERT INTO agreement_signers (tenant_id, packet_id, role, name, user_id) VALUES ($1,$2,'company',$3,$4)`, [p.tenantId, pk.id, cu.display_name, cu.id]);
  await appendEvent(db, p.tenantId!, pk.id, { type: 'packet.created', actor: `user:${p.userId}`, detail: { template: `${t.key}@v${t.version}`, snapshot_sha256: snapshot }, documentSha256: t.source_sha256 });
  await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'agreements.packet.created', targetType: 'agreement_packet', targetId: pk.id });
  await syncLeadAgreement(db, pk.id);
  return { ...pk, snapshot_sha256: snapshot };
}

// ───────────── CRM agreement status on the client record ─────────────
export const AGREEMENT_STATUS_LABEL: Record<string, string> = {
  draft: 'Draft', pending_signature: 'Pending Signature', sent: 'Sent', signed: 'Signed', declined: 'Declined', expired: 'Expired', voided: 'Voided',
};
/** Derive the CRM status from the packet, the client signer and the latest delivery result, and record any change
 *  on the lead (status, timestamp, packet, timeline entry). Draft → Pending Signature (link issued, not yet accepted by
 *  the mail server) → Sent (mail server accepted it) → Signed; or Declined / Expired / Voided. */
export async function syncLeadAgreement(db: Db, packetId: string) {
  const pk = (await db.query(`SELECT id, tenant_id, lead_id, title, status FROM agreement_packets WHERE id = $1`, [packetId])).rows[0];
  if (!pk?.lead_id) return null;
  const client = (await db.query(`SELECT signed_at FROM agreement_signers WHERE packet_id = $1 AND role = 'client'`, [packetId])).rows[0];
  const lastMail = (await db.query(`SELECT delivery_status FROM outbox_messages WHERE packet_id = $1 ORDER BY created_at DESC LIMIT 1`, [packetId])).rows[0];
  const s = ['draft', 'voided', 'expired', 'declined'].includes(pk.status) ? pk.status
    : pk.status === 'completed' || client?.signed_at ? 'signed'
    : lastMail?.delivery_status === 'delivered' ? 'sent' : 'pending_signature';
  const prev = (await db.query(`SELECT agreement_status, agreement_packet_id FROM leads WHERE id = $1`, [pk.lead_id])).rows[0];
  if (prev?.agreement_status === s && prev?.agreement_packet_id === pk.id) return s;
  await db.query(`UPDATE leads SET agreement_status = $2, agreement_status_at = now(), agreement_packet_id = $3 WHERE id = $1`, [pk.lead_id, s, pk.id]);
  await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_type) VALUES ($1,'lead',$2,'system',$3,'system')`,
    [pk.tenant_id, pk.lead_id, `Agreement status: ${AGREEMENT_STATUS_LABEL[s]} — ${pk.title}`]);
  bus.publish({ tenantId: pk.tenant_id, type: 'lead.agreement_status', payload: { status: s } });
  return s;
}

/** Called by the delivery worker once the mail server has accepted (or finally refused) the signing email. */
export async function recordAgreementDelivery(db: Db, packetId: string, outboxId: string, r: { delivered: true; messageId: string } | { delivered: false; error: string }) {
  const { pk, t } = await packetContext(db, packetId, true);
  await appendEvent(db, pk.tenant_id, packetId, {
    type: r.delivered ? 'email.delivered' : 'email.failed', actor: 'system:mail',
    detail: r.delivered ? { outbox_id: outboxId, provider_message_id: r.messageId } : { outbox_id: outboxId, error: r.error.slice(0, 300) }, documentSha256: t.source_sha256,
  });
  await syncLeadAgreement(db, packetId);
}

/** Load a packet and everything needed to act on it. `lock` takes the packet row lock first, so signing, countersigning,
 * voiding and completion on one packet are serialized: a void and a signature can never interleave. */
async function packetContext(db: Db, packetId: string, lock = false) {
  const pk = (await db.query(`SELECT * FROM agreement_packets WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [packetId])).rows[0];
  if (!pk) throw notFound('Agreement packet not found');
  const t = (await db.query(`SELECT * FROM agreement_templates WHERE id = $1`, [pk.template_id])).rows[0];
  const payload = JSON.parse(decrypt(pk.values_enc, `agreement:${pk.id}`)) as { values: Record<string, string>; draft_schedule: { date: string; amount: string }[] };
  const signers = (await db.query(`SELECT * FROM agreement_signers WHERE packet_id = $1 ORDER BY role`, [packetId])).rows;
  const marks = (await db.query(`SELECT * FROM agreement_signature_marks WHERE packet_id = $1`, [packetId])).rows;
  return { pk, t, def: t.definition as TemplateDef, payload, signers, marks };
}

/** Issue the one-time client signing link. External delivery stays disabled unless authorized. */
export async function sendPacket(db: Db, p: Principal, packetId: string, baseUrl: string) {
  const { pk, t, signers } = await packetContext(db, packetId);
  if (!['draft', 'sent', 'viewed'].includes(pk.status)) throw new AppError(409, 'invalid_state', `Packet is ${pk.status}`);
  const client = signers.find((s) => s.role === 'client');
  let companySigner = signers.find((s) => s.role === 'company');
  // the sender signs for the company: before anyone has signed, (re)sending binds the company signature to the sender
  if (companySigner && companySigner.user_id !== p.userId && !companySigner.signed_at && !client?.signed_at) {
    await db.query(`UPDATE agreement_signers SET user_id = $2, name = $3 WHERE id = $1`, [companySigner.id, p.userId, p.displayName]);
    await appendEvent(db, pk.tenant_id, packetId, { type: 'signer.assigned', actor: `user:${p.userId}`, signerId: companySigner.id, detail: { role: 'company', from: companySigner.name, to: p.displayName }, documentSha256: t.source_sha256 });
    companySigner = { ...companySigner, user_id: p.userId, name: p.displayName };
  }
  if (config.AGENT_SIGNATURE_REQUIRED && companySigner) {
    // only the client signs: the agent's adopted signature is already on the agreement the client opens
    const sig = (await db.query(`SELECT user_id, auto_sign FROM packet_agent_signature($1)`, [packetId])).rows[0];
    if (!sig?.auto_sign || sig.user_id !== companySigner.user_id) {
      throw new AppError(409, 'agent_signature_required', `${companySigner.name} signs this agreement for Student Loans Solutions. ${companySigner.user_id === p.userId ? 'Adopt your signature' : `${companySigner.name} must adopt their signature`} (My Account → My signature, with "Apply my signature automatically" on) before it is sent, so the client only has to sign their part.`,
        { agent_user_id: companySigner.user_id, agent_name: companySigner.name, is_me: companySigner.user_id === p.userId });
    }
  }
  const token = randomToken(32);
  await db.query(`UPDATE agreement_signers SET token_hash = $2, token_expires_at = now() + make_interval(days => $3), token_revoked_at = NULL WHERE id = $1`, [client.id, sha256(token), LINK_TTL_DAYS]);
  const link = `${baseUrl.replace(/\/$/, '')}/sign/${token}`;
  const recipient = client.email ?? client.phone ?? 'unknown';
  const delivery = config.EXTERNAL_DELIVERY_ENABLED && client.email ? 'queued_external' : 'held_local';   // email only: no SMS provider
  const expires = signingDate(new Date(Date.now() + LINK_TTL_DAYS * 86_400_000));
  // signed off by the sender (who signs for the company): their email signature from My Account, or their name
  const agent = companySigner;
  const emailSig: string | null | undefined = agent ? (await db.query(`SELECT email_signature FROM packet_agent_signature($1)`, [packetId])).rows[0]?.email_signature : null;
  const closing = closingFor(agent, emailSig);
  const signerCount = signers.filter((s) => s.role !== 'company').length;
  const mail = signingRequestEmail({ clientName: client.name, title: pk.title, link, expires, signerNo: 1, signerCount, closing, agentName: agent?.name ?? COMPANY.name, recipient: client.email ?? recipient });
  await db.query(`INSERT INTO outbox_messages (tenant_id, channel, recipient, subject, body_enc, body_html_enc, delivery_status, packet_id, lead_id, sent_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [pk.tenant_id, client.email ? 'email' : 'sms', recipient, mail.subject, encrypt(mail.text, `outbox:${recipient}`), encrypt(mail.html, `outbox-html:${recipient}`), delivery, packetId, pk.lead_id, p.userId]);
  await db.query(`UPDATE agreement_packets SET status = CASE WHEN status = 'draft' THEN 'sent' ELSE status END, sent_at = coalesce(sent_at, now()) WHERE id = $1`, [packetId]);
  await appendEvent(db, pk.tenant_id, packetId, { type: 'link.issued', actor: `user:${p.userId}`, signerId: client.id, detail: { expires_days: LINK_TTL_DAYS, delivery }, documentSha256: t.source_sha256 });
  await syncLeadAgreement(db, packetId);
  return { signing_link: link, expires_in_days: LINK_TTL_DAYS, delivery, recipient };
}

/** The closing of emails to a client: the assigned agent's email signature (My Account), else their name and the company. */
const closingFor = (agent: { name: string } | undefined, emailSig?: string | null) =>
  emailSig?.trim() ? emailSig.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : agent ? [agent.name, COMPANY.name] : [COMPANY.name];

// ───────────── public signer flow (token only, no session) ─────────────
export async function resolveSignerToken(token: string) {
  return withPlatform(async (db) => {
    const s = (await db.query(`SELECT s.*, p.status packet_status FROM agreement_signers s JOIN agreement_packets p ON p.id = s.packet_id WHERE s.token_hash = $1`, [sha256(token)])).rows[0];
    if (!s || s.token_revoked_at || !s.token_expires_at || new Date(s.token_expires_at) <= new Date()) return null;
    if (['voided', 'expired'].includes(s.packet_status)) return null;
    return { signerId: s.id as string, packetId: s.packet_id as string, tenantId: s.tenant_id as string };
  });
}

export async function signerView(tok: { signerId: string; packetId: string; tenantId: string }, ev: { ip: string; ua: string }) {
  return withTenant(tok.tenantId, async (db) => {
    const { pk, t, def, signers, marks } = await packetContext(db, tok.packetId);
    const me = signers.find((s) => s.id === tok.signerId);
    if (!me.viewed_at && pk.status !== 'completed') {
      await db.query(`UPDATE agreement_signers SET viewed_at = now(), status = CASE WHEN status = 'pending' THEN 'viewed' ELSE status END, evidence = evidence || $2 WHERE id = $1`, [me.id, JSON.stringify({ first_view_ip: ev.ip, first_view_ua: ev.ua.slice(0, 200) })]);
      await db.query(`UPDATE agreement_packets SET status = 'viewed' WHERE id = $1 AND status = 'sent'`, [pk.id]);
      await appendEvent(db, pk.tenant_id, pk.id, { type: 'document.viewed', actor: `signer:${me.id}`, signerId: me.id, detail: { ip: ev.ip }, documentSha256: t.source_sha256 });
    }
    const company = (await db.query(`SELECT name FROM businesses WHERE id = $1`, [pk.business_id])).rows[0];
    const agentSigner = signers.find((s) => s.role === 'company');
    const auto = agentSigner ? (await db.query(`SELECT auto_sign FROM packet_agent_signature($1)`, [pk.id])).rows[0]?.auto_sign === true : false;
    const companyView = agentSigner ? { name: agentSigner.name, signed: !!agentSigner.signed_at, auto, points: def.signature_points.filter((x) => x.role === 'company').map((x) => ({ id: x.id, kind: x.kind ?? 'signature', title: x.title, page: x.signature_at.page, at: x.signature_at, date_at: x.date_at })) } : null;
    return {
      packet: { id: pk.id, title: pk.title, status: pk.status, snapshot_sha256: pk.snapshot_sha256, completed_at: pk.completed_at },
      business: company?.name ?? null,
      template: { name: t.name, version: t.version, source_sha256: t.source_sha256, pages: def.pages },
      signer: { name: me.name, status: me.status, consented: !!me.consented_at, signed_at: me.signed_at, signed_on: me.signed_at ? signingDate(me.signed_at) : null, copy_days: COPY_TTL_DAYS, expires_at: me.token_expires_at ? `${signingDate(me.token_expires_at)} ${timeOf(me.token_expires_at)}` : null },
      sender: { name: agentSigner?.name ?? COMPANY.name, company: company?.name ?? COMPANY.name, contact: `${COMPANY.phone} · ${COMPANY.email}` },
      disclosures: t.disclosures, consent_text: ESIGN_CONSENT,
      points: def.signature_points.filter((x) => x.role === 'client').map((x) => ({ id: x.id, kind: x.kind ?? 'signature', title: x.title, required: x.required, note: x.note, page: x.signature_at.page, at: x.signature_at, date_at: x.date_at, signed: marks.some((m) => m.point_id === x.id) })),
      // the agent's signature: applied automatically when the client signs (adopted signature + standing authorization)
      company: companyView,
      signing_date: signingDate(),
      not_signed: def.not_signed, excluded_fields: def.excluded_fields,
      // the same complete values the document prints (nothing masked: owner decision 2026-12-06)
      values: Object.entries((JSON.parse(decrypt(pk.values_enc, `agreement:${pk.id}`)) as { values: Record<string, string> }).values)
        .filter(([k]) => def.merge_fields.some((f) => f.key === k)).map(([k, v]) => ({ label: def.merge_fields.find((f) => f.key === k)?.label ?? k, value: v })),
    };
  });
}

/** Review copy for the signer: prefilled, sensitive values masked, no signatures. */
export async function signerPreviewPdf(tok: { signerId: string; packetId: string; tenantId: string }, ev?: { ip: string }) {
  return withTenant(tok.tenantId, async (db) => {
    const { pk, t, def, payload, signers } = await packetContext(db, tok.packetId);
    const name = `${pk.title.replace(/[^\w .-]/g, '')}${pk.status === 'completed' ? ' — signed' : ''}.pdf`;
    if (pk.status === 'completed' && pk.signed_document_id) {   // after completion: the client's signed copy (masked)
      const { buf } = await renderSigned(db, tok.packetId, true);
      await appendEvent(db, pk.tenant_id, pk.id, { type: 'copy.viewed', actor: `signer:${tok.signerId}`, signerId: tok.signerId, detail: { ip: ev?.ip ?? null, via: 'signing_link' }, documentSha256: t.source_sha256 });
      return { buf, name };
    }
    const { buf } = await readDocument(db, t.source_document_id);
    // before signing, the agreement shows today's date: it is dated the day the client signs
    const values = { ...payload.values }; for (const k of DATE_KEYS) if (k in values) values[k] = signingDate();
    // the agent's adopted signature is already on it (applied for the record the moment the client signs)
    const sigs: Record<string, { name: string; image: string | null; date: string; initials?: boolean }> = {};
    const agent = signers.find((s) => s.role === 'company');
    const adopted = agent ? (await db.query(`SELECT * FROM packet_agent_signature($1)`, [pk.id])).rows[0] : null;
    if (agent && adopted?.auto_sign && adopted.user_id === agent.user_id) {
      for (const x of def.signature_points.filter((y) => y.role === 'company')) {
        const ini = x.kind === 'initials';
        sigs[x.id] = { name: adopted.signature_name, image: ini ? (adopted.initials_image ?? adopted.signature_image) : adopted.signature_image, date: signingDate(), initials: ini };
      }
    }
    return { buf: await stampAgreement(buf, def, values, { maskSensitive: true, draft: payload.draft_schedule, signatures: sigs }), name };
  });
}

export async function signerConsent(tok: { signerId: string; packetId: string; tenantId: string }, ev: { ip: string; ua: string }) {
  return withTenant(tok.tenantId, async (db) => {
    const { t, signers } = await packetContext(db, tok.packetId);
    const me = signers.find((s) => s.id === tok.signerId);
    if (me.consented_at) return { ok: true };
    await db.query(`UPDATE agreement_signers SET consented_at = now(), status = 'consented', evidence = evidence || $2 WHERE id = $1`, [me.id, JSON.stringify({ consent_ip: ev.ip, consent_ua: ev.ua.slice(0, 200) })]);
    await appendEvent(db, tok.tenantId, tok.packetId, { type: 'consent.given', actor: `signer:${me.id}`, signerId: me.id, detail: { consent_sha256: sha256(ESIGN_CONSENT), disclosures_sha256: sha256(canon(t.disclosures)), ip: ev.ip }, documentSha256: t.source_sha256 });
    return { ok: true };
  });
}

const pngImage = (what: string) => z.string().regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/).max(300_000)
  .refine((v) => { const b = Buffer.from(v.slice(v.indexOf(',') + 1), 'base64'); return b.length >= 67 && b.length <= 200_000 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])); },
    `The ${what} image must be a PNG of at most 200 KB`);
const signIn = z.object({
  intent: z.literal(true),
  signature_name: z.string().min(2).max(120),
  signature_image: pngImage('signature').optional(),
  /** Adopted initials, for "Initial Here" fields (required when one of the signed points is an initials field). */
  initials_image: pngImage('initials').optional(),
  points: z.array(z.string()).min(1),
});

async function applyMarks(db: Db, tenantId: string, packetId: string, signer: any, points: string[], actor: string, ev: Record<string, unknown>) {
  const { t, def, marks } = await packetContext(db, packetId);
  const mine = def.signature_points.filter((x) => x.role === signer.role);
  const unknown = points.filter((id) => !mine.some((x) => x.id === id));
  if (unknown.length) throw new AppError(400, 'invalid_points', 'Signature points not assigned to this signer', unknown);
  const missing = mine.filter((x) => x.required && !points.includes(x.id) && !marks.some((m) => m.point_id === x.id)).map((x) => x.id);
  if (missing.length) throw new AppError(400, 'missing_required_signatures', 'All required signature points must be signed', missing);
  for (const id of points) {
    if (marks.some((m) => m.point_id === id)) continue;
    await db.query(`INSERT INTO agreement_signature_marks (tenant_id, packet_id, signer_id, point_id) VALUES ($1,$2,$3,$4)`, [tenantId, packetId, signer.id, id]);
    await appendEvent(db, tenantId, packetId, { type: 'signature.applied', actor, signerId: signer.id, detail: { point: id, ...ev }, documentSha256: t.source_sha256 });
  }
}

export async function signerSign(tok: { signerId: string; packetId: string; tenantId: string }, body: unknown, ev: { ip: string; ua: string }) {
  const b = signIn.parse(body);
  return withTenant(tok.tenantId, async (db) => {
    const { pk, signers } = await packetContext(db, tok.packetId, true);   // lock: serialized with void / countersign
    const me = signers.find((s) => s.id === tok.signerId);
    if (!me) throw new AppError(404, 'not_found', 'Signer not found');
    // Re-check under the lock: the packet may have been voided/expired, or the link revoked, after the link was opened.
    if (['voided', 'expired'].includes(pk.status)) throw new AppError(409, 'invalid_state', `This agreement has been ${pk.status} and can no longer be signed`);
    if (pk.status === 'completed') throw new AppError(409, 'completed', 'Agreement already completed');
    if (pk.status === 'draft') throw new AppError(409, 'invalid_state', 'This agreement has not been issued for signature');
    if (me.token_revoked_at || !me.token_expires_at || new Date(me.token_expires_at) <= new Date()) throw new AppError(410, 'link_inactive', 'This signing link is no longer active');
    if (!me.consented_at) throw new AppError(409, 'consent_required', 'Electronic records consent is required before signing');
    if (me.signed_at) throw new AppError(409, 'already_signed', 'Already signed');
    const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
    if (norm(b.signature_name) !== norm(me.name)) throw new AppError(400, 'name_mismatch', `Type your full name exactly as shown: ${me.name}`);
    const { def } = await packetContext(db, tok.packetId);
    if (!b.initials_image && def.signature_points.some((x) => b.points.includes(x.id) && x.kind === 'initials')) throw new AppError(400, 'initials_required', 'Adopt your initials to complete the "Initial Here" fields');
    await applyMarks(db, tok.tenantId, tok.packetId, me, b.points, `signer:${me.id}`, { ip: ev.ip });
    // The link can no longer sign (signed_at is set), but stays open read-only for COPY_TTL_DAYS: the client can come back
    // to it, see that they signed and download their (masked) copy.
    await db.query(`UPDATE agreement_signers SET status = 'signed', signed_at = now(), signature_name = $2, signature_image = $3, initials_image = $5,
        token_expires_at = now() + make_interval(days => $6), evidence = evidence || $4 WHERE id = $1`,
      [me.id, b.signature_name.trim(), b.signature_image ?? null, JSON.stringify({ sign_ip: ev.ip, sign_ua: ev.ua.slice(0, 200), intent: 'I intend to sign' }), b.initials_image ?? null, COPY_TTL_DAYS]);
    await db.query(`UPDATE agreement_packets SET status = 'partially_signed' WHERE id = $1 AND status IN ('sent','viewed')`, [pk.id]);
    await autoApplyAgentSignature(db, tok.tenantId, tok.packetId);
    const { copyToken, ...r } = await finalizeIfComplete(db, tok.packetId) as Record<string, unknown> & { copyToken?: string };
    await syncLeadAgreement(db, tok.packetId);
    // the signer (and only the signer) gets their private copy link right away, to download it on the completed page
    return { ...r, ...(copyToken ? { copy_path: `/sign/copy/${copyToken}` } : {}) };
  });
}

const progressIn = z.object({ adopted: z.boolean(), placed: z.array(z.string().max(80)).max(200) }).strict();
/** Live progress from the signing page (signature adopted, fields placed), so staff can guide the client to finish.
 *  Guidance only — not evidence and not a signature: nothing is signed until Finish Document. */
export async function signerProgress(tok: { signerId: string; packetId: string; tenantId: string }, body: unknown) {
  const b = progressIn.parse(body);
  return withTenant(tok.tenantId, async (db) => {
    const { pk, def, signers } = await packetContext(db, tok.packetId);
    const me = signers.find((s) => s.id === tok.signerId);
    if (!me || me.signed_at || !['sent', 'viewed', 'partially_signed'].includes(pk.status)) return { ok: false };
    const mine = new Set(def.signature_points.filter((x) => x.role === me.role).map((x) => x.id));
    const placed = [...new Set(b.placed)].filter((id) => mine.has(id));
    const prev = me.progress ?? {};
    const progress = { adopted: b.adopted, adopted_at: b.adopted ? (prev.adopted_at ?? new Date().toISOString()) : null, placed };
    await db.query(`UPDATE agreement_signers SET progress = $2, progress_at = now() WHERE id = $1`, [me.id, JSON.stringify(progress)]);
    return { ok: true };
  });
}

const declineIn = z.object({ reason: z.string().trim().max(1000).optional() }).strict();
/** The client declines to sign. Under the packet lock: refused once signed, completed, voided or expired. */
export async function signerDecline(tok: { signerId: string; packetId: string; tenantId: string }, body: unknown, ev: { ip: string; ua: string }) {
  const b = declineIn.parse(body ?? {});
  return withTenant(tok.tenantId, async (db) => {
    const { pk, t, signers } = await packetContext(db, tok.packetId, true);
    const me = signers.find((s) => s.id === tok.signerId);
    if (!me) throw new AppError(404, 'not_found', 'Signer not found');
    if (['voided', 'expired', 'declined', 'completed', 'draft'].includes(pk.status)) throw new AppError(409, 'invalid_state', `This agreement is ${pk.status} and can no longer be declined`);
    if (me.token_revoked_at || !me.token_expires_at || new Date(me.token_expires_at) <= new Date()) throw new AppError(410, 'link_inactive', 'This signing link is no longer active');
    if (me.signed_at) throw new AppError(409, 'already_signed', 'You have already signed this agreement');
    await db.query(`UPDATE agreement_signers SET status = 'declined', token_revoked_at = now(), evidence = evidence || $2 WHERE id = $1`, [me.id, JSON.stringify({ decline_ip: ev.ip, decline_ua: ev.ua.slice(0, 200) })]);
    await db.query(`UPDATE agreement_signers SET token_revoked_at = coalesce(token_revoked_at, now()) WHERE packet_id = $1`, [pk.id]);
    await db.query(`UPDATE agreement_packets SET status = 'declined', declined_at = now(), decline_reason = $2 WHERE id = $1`, [pk.id, b.reason || null]);
    await appendEvent(db, pk.tenant_id, pk.id, { type: 'packet.declined', actor: `signer:${me.id}`, signerId: me.id, detail: { ip: ev.ip, reason_given: !!b.reason }, documentSha256: t.source_sha256 });
    await audit(db, { tenantId: pk.tenant_id, actorType: 'system', actorId: 'agreement-center', action: 'agreements.packet.declined', targetType: 'agreement_packet', targetId: pk.id });
    await syncLeadAgreement(db, pk.id);
    return { status: 'declined' };
  });
}

/** Expire agreements whose client signing window has passed without a client signature (run by the delivery worker). */
export async function expireStalePackets() {
  const due = await withPlatform(async (db) => (await db.query(
    `SELECT p.id, p.tenant_id FROM agreement_packets p JOIN agreement_signers s ON s.packet_id = p.id AND s.role = 'client'
      WHERE p.status IN ('sent','viewed') AND s.signed_at IS NULL AND s.token_expires_at IS NOT NULL AND s.token_expires_at <= now()`)).rows);
  for (const d of due) {
    await withTenant(d.tenant_id, async (db) => {
      const { pk, t, signers } = await packetContext(db, d.id, true);
      const client = signers.find((s) => s.role === 'client');
      if (!['sent', 'viewed'].includes(pk.status) || client?.signed_at || !client?.token_expires_at || new Date(client.token_expires_at) > new Date()) return;  // re-checked under the lock
      await db.query(`UPDATE agreement_packets SET status = 'expired' WHERE id = $1`, [pk.id]);
      await db.query(`UPDATE agreement_signers SET token_revoked_at = coalesce(token_revoked_at, now()) WHERE packet_id = $1`, [pk.id]);
      await appendEvent(db, pk.tenant_id, pk.id, { type: 'packet.expired', actor: 'system', detail: { link_expired_at: client.token_expires_at }, documentSha256: t.source_sha256 });
      await audit(db, { tenantId: pk.tenant_id, actorType: 'system', actorId: 'agreement-center', action: 'agreements.packet.expired', targetType: 'agreement_packet', targetId: pk.id });
      await syncLeadAgreement(db, pk.id);
    });
  }
  return due.length;
}

/** The agent the client is assigned to signs for the company. When that agent has adopted a signature and authorized it
 *  to be applied automatically (My Account), it is applied the moment the client finishes signing, dated the same day,
 *  and the agreement completes at once. Otherwise the agent countersigns in the Agreement Center. */
async function autoApplyAgentSignature(db: Db, tenantId: string, packetId: string) {
  const { t, def, signers } = await packetContext(db, packetId);
  const agent = signers.find((s) => s.role === 'company');
  if (!agent || agent.signed_at || signers.some((s) => s.role !== 'company' && !s.signed_at)) return false;
  const sig = (await db.query(`SELECT * FROM packet_agent_signature($1)`, [packetId])).rows[0];
  if (!sig?.auto_sign || sig.user_id !== agent.user_id) return false;
  const points = def.signature_points.filter((x) => x.role === 'company').map((x) => x.id);
  if (!points.length) return false;
  await applyMarks(db, tenantId, packetId, agent, points, `user:${agent.user_id}`, { auto_applied: true, authorized_at: sig.auto_sign_authorized_at });
  await db.query(`UPDATE agreement_signers SET status = 'signed', signed_at = now(), consented_at = coalesce(consented_at, now()), signature_name = $2, signature_image = $3, initials_image = $5,
      evidence = evidence || $4 WHERE id = $1`, [agent.id, sig.signature_name, sig.signature_image, JSON.stringify({ auto_applied: true, adopted_at: sig.adopted_at, auto_sign_authorized_at: sig.auto_sign_authorized_at }), sig.initials_image ?? null]);
  await appendEvent(db, tenantId, packetId, { type: 'signature.auto_applied', actor: `user:${agent.user_id}`, signerId: agent.id, detail: { points, authorized_at: sig.auto_sign_authorized_at }, documentSha256: t.source_sha256 });
  return true;
}

/** When an agent adopts their signature with automatic signing on, agreements the client already finished but that were
 *  waiting for this agent's signature are completed right away (signed copy emailed to the client). Each agreement in its
 *  own tenant transaction, under the packet lock. Returns the ids completed. */
export async function applyAdoptedSignatureToWaiting(userId: string) {
  const waiting = await withPlatform(async (db) => (await db.query(
    `SELECT p.id, p.tenant_id FROM agreement_packets p
       JOIN agreement_signers a ON a.packet_id = p.id AND a.role = 'company' AND a.user_id = $1 AND a.signed_at IS NULL
      WHERE p.status = 'partially_signed'
        AND NOT EXISTS (SELECT 1 FROM agreement_signers c WHERE c.packet_id = p.id AND c.role <> 'company' AND c.signed_at IS NULL)`, [userId])).rows);
  const done: { id: string; tenantId: string }[] = [];
  for (const w of waiting) {
    await withTenant(w.tenant_id, async (db) => {
      const { pk } = await packetContext(db, w.id, true);
      if (pk.status !== 'partially_signed') return;   // re-checked under the lock
      if (!(await autoApplyAgentSignature(db, w.tenant_id, w.id))) return;
      const r = await finalizeIfComplete(db, w.id);
      await syncLeadAgreement(db, w.id);
      if (r.status === 'completed') done.push({ id: w.id, tenantId: w.tenant_id });
    });
  }
  return done;
}

export async function countersign(db: Db, p: Principal, packetId: string, body: unknown) {
  const b = signIn.parse(body);
  const { pk, signers } = await packetContext(db, packetId, true);   // lock: serialized with client signing / void
  const me = signers.find((s) => s.role === 'company');
  if (!me || me.user_id !== p.userId) throw forbidden('Only the assigned company signer can countersign');
  if (me.signed_at) throw new AppError(409, 'already_signed', 'Already signed');
  if (['voided', 'expired', 'completed', 'draft'].includes(pk.status)) throw new AppError(409, 'invalid_state', `Packet is ${pk.status}`);
  // Signing order: every client-side signer signs first; the company countersigns last.
  const waiting = signers.filter((s) => s.role !== 'company' && !s.signed_at);
  if (waiting.length) throw new AppError(409, 'client_signature_required', 'The client must sign before the company countersigns');
  // The typed name must be the countersigner's own current account name (not merely the name stored on the packet).
  const account = (await db.query(`SELECT display_name FROM users WHERE id = $1 AND status = 'active'`, [p.userId])).rows[0];
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  if (!account || norm(b.signature_name) !== norm(account.display_name)) throw new AppError(400, 'name_mismatch', `Type your full name exactly as it appears on your account: ${account?.display_name ?? ''}`);
  await applyMarks(db, pk.tenant_id, packetId, me, b.points, `user:${p.userId}`, {});
  await db.query(`UPDATE agreement_signers SET status = 'signed', signed_at = now(), consented_at = coalesce(consented_at, now()), signature_name = $2, signature_image = $3, initials_image = $4 WHERE id = $1`, [me.id, b.signature_name.trim(), b.signature_image ?? null, b.initials_image ?? null]);
  const { copyToken: _clientOnly, ...r } = await finalizeIfComplete(db, packetId) as Record<string, unknown> & { copyToken?: string };
  await syncLeadAgreement(db, packetId);
  return r;   // the client's copy link goes to the client by email, never to the agent
}

/** The signed agreement: values (dated the day the client signed), every signature / initials with its date, and the
 *  Certificate of Completion. `maskSensitive` gives the client's emailed copy (SSN, card, ID and FSA password masked);
 *  the legal copy kept on the client's file is unmasked. */
async function renderSigned(db: Db, packetId: string, maskSensitive: boolean) {
  const { pk, t, def, payload, signers, marks } = await packetContext(db, packetId);
  const sigs: Record<string, StampSig> = {};
  for (const m of marks) {
    const s = signers.find((x) => x.id === m.signer_id)!; const pt = def.signature_points.find((x) => x.id === m.point_id);
    const initials = pt?.kind === 'initials';
    sigs[m.point_id] = { name: s.signature_name, image: initials ? (s.initials_image ?? s.signature_image) : s.signature_image, date: signingDate(m.signed_at), initials };
  }
  // the agreement is dated the day the client signed
  const clientSigned = signers.find((s) => s.role === 'client')?.signed_at;
  const dated = clientSigned ? signingDate(clientSigned) : signingDate();
  const values = { ...payload.values }; for (const k of DATE_KEYS) if (k in values) values[k] = dated;
  const events = (await db.query(`SELECT event_type, created_at, hash FROM agreement_events WHERE packet_id = $1 ORDER BY seq`, [packetId])).rows;
  const cert = [
    `Agreement: ${pk.title}`, `Packet ID: ${pk.id}`, `Template: ${t.name} (${t.key} v${t.version})`,
    `Source document SHA-256: ${t.source_sha256}`, `Frozen packet snapshot SHA-256: ${pk.snapshot_sha256}`, '',
    `Agreement date: ${dated} (the day the client signed; ${config.REPORTING_TIMEZONE})`, '',
    'Signers:', ...signers.map((s) => `${s.role.toUpperCase()} — ${s.name}${s.evidence?.auto_applied ? ' (adopted signature applied automatically under the agent\'s authorization of ' + new Date(s.evidence.auto_sign_authorized_at).toISOString() + ')' : ''}${s.email ? ` <${s.email}>` : ''} · consented ${s.consented_at ? new Date(s.consented_at).toISOString() : '—'} · signed ${new Date(s.signed_at).toISOString()} · IP ${s.evidence?.sign_ip ?? 'internal user session'}`),
    '', 'Signature points:', ...def.signature_points.map((x) => { const m = marks.find((y) => y.point_id === x.id); return `${x.title} (page ${x.signature_at.page}): ${m ? `signed ${new Date(m.signed_at).toISOString()}` : x.required ? 'MISSING' : 'not applicable (optional, not signed)'}`; }),
    '', 'Not signed at execution:', ...def.not_signed.map((n) => `${n.title} (page ${n.page}) — ${n.reason}`),
    '', 'Fields intentionally not collected:', ...def.excluded_fields.map((e) => `${e.label} (page ${e.page}) — ${e.reason}`),
    '', `Electronic records consent text SHA-256: ${sha256(ESIGN_CONSENT)}`,
    '', 'Event chain:', ...events.map((e) => `${new Date(e.created_at).toISOString()} ${e.event_type} ${e.hash.slice(0, 24)}…`),
    '', 'This certificate was generated by the Aetherion BOSS Agreement Center. The signed PDF SHA-256 is recorded in the packet.completed event.',
  ];
  const { buf } = await readDocument(db, t.source_document_id);
  return { buf: await stampAgreement(buf, def, values, { maskSensitive, draft: payload.draft_schedule, signatures: sigs, certificate: cert }), dated };
}

async function finalizeIfComplete(db: Db, packetId: string) {
  const { pk, signers } = await packetContext(db, packetId);
  if (!signers.every((s) => s.signed_at)) return { status: 'awaiting_signatures', pending: signers.filter((s) => !s.signed_at).map((s) => s.role) };
  const { buf: signed, dated } = await renderSigned(db, packetId, false);
  const doc = await storeDocument(db, pk.tenant_id, { name: `${pk.title.replace(/[^\w .-]/g, '')} — signed.pdf`, mime: 'application/pdf', buf: signed, category: 'signed_agreement', related_type: 'agreement_packet', related_id: pk.id });
  await db.query(`UPDATE agreement_packets SET status = 'completed', completed_at = now(), signed_document_id = $2, signed_sha256 = $3 WHERE id = $1`, [pk.id, doc.id, doc.sha256]);
  await appendEvent(db, pk.tenant_id, pk.id, { type: 'packet.completed', actor: 'system', detail: { signed_document_id: doc.id }, documentSha256: doc.sha256 });
  if (pk.lead_id) await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_type) VALUES ($1,'lead',$2,'system',$3,'system')`, [pk.tenant_id, pk.lead_id, `Agreement signed: ${pk.title}`]);
  await audit(db, { tenantId: pk.tenant_id, actorType: 'system', actorId: 'agreement-center', action: 'agreements.packet.completed', targetType: 'agreement_packet', targetId: pk.id, detail: { signed_sha256: doc.sha256 } });
  const copyToken = await sendSignedCopy(db, packetId, dated);
  return { status: 'completed', signed_sha256: doc.sha256, copyToken };
}

/** "Document Successfully Signed": the client gets an email (company logo, View Document button) with a read-only link
 *  to their copy, valid COPY_TTL_DAYS days. The link is a separate token (hash stored), never the signing link. */
async function sendSignedCopy(db: Db, packetId: string, dated: string): Promise<string | undefined> {
  const { pk, t, signers } = await packetContext(db, packetId);
  const client = signers.find((s) => s.role === 'client');
  if (!client) return undefined;
  const agent = signers.find((s) => s.role === 'company');
  const token = randomToken(32);
  await db.query(`UPDATE agreement_signers SET copy_token_hash = $2, copy_token_expires_at = now() + make_interval(days => $3) WHERE id = $1`, [client.id, sha256(token), COPY_TTL_DAYS]);
  if (!client.email) { await appendEvent(db, pk.tenant_id, packetId, { type: 'copy.issued', actor: 'system', signerId: client.id, detail: { expires_days: COPY_TTL_DAYS, delivery: 'none', link: false }, documentSha256: t.source_sha256 }); return token; }
  const base = config.PUBLIC_BASE_URL?.replace(/\/$/, '');
  const link = base ? `${base}/sign/copy/${token}` : null;
  const emailSig = agent ? (await db.query(`SELECT email_signature FROM packet_agent_signature($1)`, [packetId])).rows[0]?.email_signature : null;
  const mail = signedCopyEmail({ clientName: client.name, title: pk.title, link, signedOn: dated, closing: closingFor(agent, emailSig), agentName: agent?.name ?? COMPANY.name,
    recipient: client.email, expires: signingDate(new Date(Date.now() + COPY_TTL_DAYS * 86_400_000)) });
  const delivery = config.EXTERNAL_DELIVERY_ENABLED ? 'queued_external' : 'held_local';
  await db.query(`INSERT INTO outbox_messages (tenant_id, channel, recipient, subject, body_enc, body_html_enc, delivery_status, packet_id, lead_id) VALUES ($1,'email',$2,$3,$4,$5,$6,$7,$8)`,
    [pk.tenant_id, client.email, mail.subject, encrypt(mail.text, `outbox:${client.email}`), encrypt(mail.html, `outbox-html:${client.email}`), delivery, packetId, pk.lead_id]);
  await appendEvent(db, pk.tenant_id, packetId, { type: 'copy.issued', actor: 'system', signerId: client.id, detail: { expires_days: COPY_TTL_DAYS, delivery, link: !!link }, documentSha256: t.source_sha256 });
  return token;
}

/** The client's copy (from the "Document Successfully Signed" email): read-only, masked sensitive values. */
export async function resolveCopyToken(token: string) {
  return withPlatform(async (db) => {
    const s = (await db.query(`SELECT s.id, s.packet_id, s.tenant_id, s.copy_token_expires_at, p.status FROM agreement_signers s JOIN agreement_packets p ON p.id = s.packet_id WHERE s.copy_token_hash = $1`, [sha256(token)])).rows[0];
    if (!s || !s.copy_token_expires_at || new Date(s.copy_token_expires_at) <= new Date() || s.status !== 'completed') return null;
    return { signerId: s.id as string, packetId: s.packet_id as string, tenantId: s.tenant_id as string };
  });
}
export async function clientCopy(tok: { signerId: string; packetId: string; tenantId: string }, ev: { ip: string }) {
  return withTenant(tok.tenantId, async (db) => {
    const { pk, t } = await packetContext(db, tok.packetId);
    const { buf } = await renderSigned(db, tok.packetId, true);
    await appendEvent(db, pk.tenant_id, pk.id, { type: 'copy.viewed', actor: `signer:${tok.signerId}`, signerId: tok.signerId, detail: { ip: ev.ip }, documentSha256: t.source_sha256 });
    return { buf, name: `${pk.title.replace(/[^\w .-]/g, '')} — signed.pdf` };
  });
}

export async function voidPacket(db: Db, p: Principal, packetId: string, reason: string) {
  const { pk, t } = await packetContext(db, packetId, true);   // lock: a void waits for an in-flight signature, then re-checks
  if (['completed', 'voided'].includes(pk.status)) throw new AppError(409, 'invalid_state', `Packet is ${pk.status}`);
  await db.query(`UPDATE agreement_packets SET status = 'voided', voided_at = now(), void_reason = $2 WHERE id = $1`, [packetId, reason]);
  await db.query(`UPDATE agreement_signers SET token_revoked_at = now() WHERE packet_id = $1`, [packetId]);
  await appendEvent(db, pk.tenant_id, packetId, { type: 'packet.voided', actor: `user:${p.userId}`, detail: { reason }, documentSha256: t.source_sha256 });
  await syncLeadAgreement(db, packetId);
}

export { packetContext };
