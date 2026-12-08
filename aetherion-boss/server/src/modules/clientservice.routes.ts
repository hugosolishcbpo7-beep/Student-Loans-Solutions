/**
 * Client file → everything the Student Loans Solutions Service Agreement needs, and acting on it from the CRM:
 *   • service information (loan summary, paperwork information, employer, references, fees and draft schedule)
 *   • payment cards (debit/credit) the client authorizes for the company's fees
 *   • emails to the client through the configured SMTP provider (delivery status from the provider, never simulated)
 *   • the service agreement generated from the CRM, checked for missing information, and sent for e-signature.
 *
 * Sensitive values (SSN, ID number, card number) are encrypted at rest, masked in every API response, revealed only with
 * crm.pii plus a reason (audited), and placed in full only inside the encrypted agreement packet and the signed PDF.
 * The CVV is kept encrypted only until the card's first charge is approved, then erased (PCI DSS: never after authorization).
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import crypto from 'node:crypto';
import { ah, AppError, badRequest, notFound } from '../lib/errors.js';
import { requirePerm, requireTenant } from '../auth/service.js';
import { withTenant, withPlatform, type Db } from '../db/pool.js';
import { audit } from '../sentinel/audit.js';
import { hasPerm } from '../auth/permissions.js';
import { encrypt, decrypt } from '../sentinel/crypto.js';
import { config, publicBaseUrl } from '../config.js';
import { kickDelivery } from '../ops/delivery.js';
import { createPacket, sendPacket, luhn, SLF_TEMPLATE_KEY, loadSlfTemplateAssets } from './agreements/service.js';
import type { TemplateDef } from './agreements/pdf.js';
import { clientNo } from './clientfile.routes.js';
import { validateCustom, getLayout, layoutFields } from './designer/service.js';

export const clientServiceRouter = Router();
clientServiceRouter.use('/crm', requireTenant);
const P = (req: Request) => req.principal!;
const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((v) => !Number.isNaN(Date.parse(v)), 'Invalid date');
const phone = z.string().trim().regex(/^\+?[0-9 ()\-.]{7,20}$/, 'Invalid phone number');
const opt = <T extends z.ZodTypeAny>(s: T) => s.nullable().optional();
const money = (minor: number | string | null | undefined) => (minor === null || minor === undefined ? '' : (Number(minor) / 100).toFixed(2));
const today = () => new Date().toISOString().slice(0, 10);
const iso = (v: string | Date | null) => (v ? (typeof v === 'string' ? v.slice(0, 10) : v.toISOString().slice(0, 10)) : '');

async function activity(db: Db, p: { tenantId: string | null; userId: string }, leadId: string, kind: string, body: string) {
  await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_type, actor_id) VALUES ($1,'lead',$2,$3,$4,'user',$5)`, [p.tenantId, leadId, kind, body.slice(0, 2000), p.userId]);
}
async function leadOr404(db: Db, id: string, lock = false) {
  const l = (await db.query(`SELECT * FROM leads WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0];
  if (!l) throw notFound('Client not found');
  return l;
}

// ═════════ Service information ═════════
export const MARITAL = { single: 'Single', married: 'Married', married_separated: 'Married, separated', divorced: 'Divorced', widowed: 'Widowed' } as const;
export const TAX_FILING = { single: 'Single', married_joint: 'Married filing jointly', married_separate: 'Married filing separately', head_of_household: 'Head of household', qualifying_surviving_spouse: 'Qualifying surviving spouse', not_filed: 'Did not file' } as const;
export const INCOME_DOC = { paystubs: 'Pay stubs (30–31 consecutive days)', tax_return: 'Most recent tax return', no_income: 'No income', other: 'Other' } as const;
const keys = <T extends object>(o: T) => Object.keys(o) as [keyof T & string, ...(keyof T & string)[]];
const text = (max: number) => z.string().trim().max(max);

const serviceIn = z.object({
  alternate_phone: opt(phone),
  new_program: opt(text(120)), estimated_term: opt(text(60)), loan_status: opt(text(60)),
  estimated_new_payment_minor: opt(z.number().int().min(0).max(1e10)), estimated_total_balance_minor: opt(z.number().int().min(0).max(1e12)),
  number_of_loans: opt(z.number().int().min(0).max(200)),
  id_number: opt(z.string().trim().regex(/^[A-Za-z0-9-]{4,25}$/, 'ID number: 4–25 letters, digits or dashes')),
  id_state: opt(z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Two-letter state')),
  fsa_username: opt(text(80)),
  /** Owner decision 2026-12-06 (Limited Power of Attorney): stored encrypted, never returned except through the audited reveal. */
  fsa_password: opt(z.string().min(1).max(200)),
  employer_name: opt(text(120)), employer_address: opt(text(200)), employer_phone: opt(phone),
  family_size: opt(z.number().int().min(1).max(30)),
  marital_status: opt(z.enum(keys(MARITAL))), tax_filing_status: opt(z.enum(keys(TAX_FILING))), income_documentation: opt(z.enum(keys(INCOME_DOC))),
  annual_income_minor: opt(z.number().int().min(0).max(1e12)), pslf_candidate: opt(z.boolean()),
  // Student Loan Calculator: spouse income and federal loan debt (used when married filing jointly), state of residence
  spouse_agi_minor: opt(z.number().int().min(0).max(1e12)), spouse_federal_debt_minor: opt(z.number().int().min(0).max(1e12)),
  residence_state: opt(z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Two-letter state')),
  /** Custom fields an administrator added to Agreement Info (System Designer → Modules & Fields → Agreement Info). */
  custom: z.record(z.string(), z.unknown()).optional(),
  ref1_name: opt(text(120)), ref1_phone: opt(phone), ref1_address: opt(text(200)), ref1_relationship: opt(text(60)),
  ref2_name: opt(text(120)), ref2_phone: opt(phone), ref2_address: opt(text(200)), ref2_relationship: opt(text(60)),
  fee_total_minor: opt(z.number().int().min(0).max(1e10)), monthly_assurance_fee_minor: z.number().int().min(0).max(1e8).optional(),
  draft_schedule: z.array(z.object({ date: isoDate, amount_minor: z.number().int().positive().max(1e10) })).max(24).optional(),
}).strict().superRefine((b, ctx) => {
  if (b.fsa_username && /pass(word)?/i.test(b.fsa_username)) ctx.addIssue({ code: 'custom', path: ['fsa_username'], message: 'Enter only the FSA username here; the password has its own field.' });
  // References must live at different addresses and not be PO boxes (agreement, Section 3).
  for (const k of ['ref1_address', 'ref2_address'] as const) if (b[k] && /\bp\.?\s*o\.?\s*box\b/i.test(b[k]!)) ctx.addIssue({ code: 'custom', path: [k], message: 'PO Boxes are not acceptable for references' });
  if (b.ref1_address && b.ref2_address && b.ref1_address.trim().toLowerCase() === b.ref2_address.trim().toLowerCase()) ctx.addIssue({ code: 'custom', path: ['ref2_address'], message: 'The two references must have different addresses' });
});

function serviceOut(r: any) {
  if (!r) return null;
  const { id_number_enc: _omit, fsa_password_enc: _pw, tenant_id: _t, ...rest } = r;
  return { ...rest, id_number_masked: r.id_last4 ? `••••${r.id_last4}` : null, fsa_password_set: !!_pw };
}

clientServiceRouter.get('/crm/clients/:id/service-info', requirePerm('crm.read'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id);
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    await leadOr404(db, id);
    return serviceOut((await db.query(`SELECT * FROM client_service_info WHERE lead_id = $1`, [id])).rows[0]) ?? { lead_id: id, monthly_assurance_fee_minor: 3000, draft_schedule: [] };
  }));
}));

clientServiceRouter.put('/crm/clients/:id/service-info', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id);
  const b = serviceIn.parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    await leadOr404(db, id, true);
    await db.query(`INSERT INTO client_service_info (lead_id, tenant_id, updated_by) VALUES ($1,$2,$3) ON CONFLICT (lead_id) DO NOTHING`, [id, p.tenantId, p.userId]);
    const sets: [string, unknown][] = [];
    for (const [k, v] of Object.entries(b)) {
      if (v === undefined) continue;
      if (k === 'custom') {
        const prev = (await db.query(`SELECT custom FROM client_service_info WHERE lead_id = $1`, [id])).rows[0]?.custom ?? {};
        sets.push(['custom', JSON.stringify(await validateCustom(db, p.tenantId!, 'service_info', v as Record<string, unknown>, prev))]); continue;
      }
      if (k === 'id_number') { sets.push(['id_number_enc', v === null ? null : encrypt(String(v).toUpperCase(), `idnum:${id}`)], ['id_last4', v === null ? null : String(v).slice(-4).toUpperCase()]); continue; }
      if (k === 'draft_schedule') { sets.push([k, JSON.stringify(v)]); continue; }
      if (k === 'fsa_password') { sets.push(['fsa_password_enc', v === null ? null : encrypt(String(v), `fsapw:${id}`)]); continue; }
      sets.push([k, v === '' ? null : v]);
    }
    if (sets.length) await db.query(`UPDATE client_service_info SET ${sets.map(([k], i) => `${k} = $${i + 2}`).join(', ')}, updated_by = $${sets.length + 2}, updated_at = now() WHERE lead_id = $1`,
      [id, ...sets.map(([, v]) => v), p.userId]);
    const changed = Object.keys(b).filter((k) => (b as any)[k] !== undefined);
    if (changed.length) {
      await activity(db, p, id, 'profile', `Service agreement information updated: ${changed.map((k) => k.replace(/_minor$/, '').replace(/_/g, ' ')).join(', ')}`);
      await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.service_info.updated', targetType: 'lead', targetId: id, detail: { fields: changed } });
    }
    return serviceOut((await db.query(`SELECT * FROM client_service_info WHERE lead_id = $1`, [id])).rows[0]);
  }));
}));

clientServiceRouter.post('/crm/clients/:id/service-info/reveal-id', requirePerm('crm.pii'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id); const b = z.object({ reason: z.string().trim().min(5).max(300) }).strict().parse(req.body);
  res.set('Cache-Control', 'no-store');
  res.json(await withTenant(p.tenantId!, async (db) => {
    const r = (await db.query(`SELECT id_number_enc FROM client_service_info WHERE lead_id = $1`, [id])).rows[0];
    if (!r?.id_number_enc) throw notFound('No ID number on file');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.id_number.revealed', targetType: 'lead', targetId: id, detail: { reason: b.reason } });
    return { id_number: decrypt(r.id_number_enc, `idnum:${id}`) };
  }));
}));

clientServiceRouter.post('/crm/clients/:id/service-info/reveal-fsa', requirePerm('crm.pii'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id); const b = z.object({ reason: z.string().trim().min(5).max(300) }).strict().parse(req.body);
  res.set('Cache-Control', 'no-store');
  res.json(await withTenant(p.tenantId!, async (db) => {
    const r = (await db.query(`SELECT fsa_password_enc FROM client_service_info WHERE lead_id = $1`, [id])).rows[0];
    if (!r?.fsa_password_enc) throw notFound('No FSA password on file');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.fsa_password.revealed', targetType: 'lead', targetId: id, detail: { reason: b.reason } });
    return { fsa_password: decrypt(r.fsa_password_enc, `fsapw:${id}`) };
  }));
}));

// ═════════ Payment cards (debit / credit) ═════════
const brandOf = (n: string) => (/^4/.test(n) ? 'visa' : /^(5[1-5]|2(2[2-9][1-9]|2[3-9]\d|[3-6]\d\d|7[01]\d|720))/.test(n) ? 'mastercard' : /^3[47]/.test(n) ? 'amex' : /^(6011|65|64[4-9]|622)/.test(n) ? 'discover' : 'other');
export const BRAND_LABEL: Record<string, string> = { visa: 'Visa', mastercard: 'Mastercard', amex: 'American Express', discover: 'Discover', other: 'Card' };
const CARD_COLS = 'id, funding, brand, issuer, name_on_card, last4, exp_month, exp_year, billing_line1, billing_line2, billing_city, billing_state, billing_postal_code, processor, is_primary, created_at, (cvv_enc IS NOT NULL) cvv_on_file, cvv_erased_at, first_charge_approved_at';

const cardIn = z.object({
  funding: z.enum(['debit', 'credit']),
  issuer: opt(text(80)),
  name_on_card: z.string().trim().min(2).max(120),
  card_number: z.string().transform((v) => v.replace(/[\s-]/g, '')).refine((v) => luhn(v), 'Not a valid card number (check the digits)'),
  exp_month: z.number().int().min(1).max(12), exp_year: z.number().int().min(2000).max(2100),
  billing_line1: z.string().trim().min(2).max(120), billing_line2: opt(text(120)),
  billing_city: z.string().trim().min(2).max(80), billing_state: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Two-letter state'),
  billing_postal_code: z.string().trim().regex(/^\d{5}(-\d{4})?$/, 'ZIP code like 92101'),
  is_primary: z.boolean().default(false),
  /** Card security code: 3 digits (4 for American Express). Encrypted; erased once the first charge is approved. */
  cvv: z.string().trim().regex(/^\d{3,4}$/, 'CVV is 3 digits (4 on American Express)').optional(),
}).strict().superRefine((b, ctx) => {
  if (b.cvv && (/^3[47]/.test(b.card_number) ? b.cvv.length !== 4 : b.cvv.length !== 3)) ctx.addIssue({ code: 'custom', path: ['cvv'], message: /^3[47]/.test(b.card_number) ? 'American Express CVV is 4 digits' : 'CVV is 3 digits' });
});

clientServiceRouter.get('/crm/clients/:id/payment-cards', requirePerm('crm.read'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id);
  res.json(await withTenant(P(req).tenantId!, async (db) => (await db.query(`SELECT ${CARD_COLS} FROM client_payment_cards WHERE lead_id = $1 AND removed_at IS NULL ORDER BY is_primary DESC, created_at`, [id])).rows));
}));

clientServiceRouter.post('/crm/clients/:id/payment-cards', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id);
  const b = cardIn.parse(req.body);
  const now = new Date();
  if (b.exp_year < now.getUTCFullYear() || (b.exp_year === now.getUTCFullYear() && b.exp_month < now.getUTCMonth() + 1)) throw badRequest('This card has expired');
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    await leadOr404(db, id, true);
    const first = !(await db.query(`SELECT 1 FROM client_payment_cards WHERE lead_id = $1 AND removed_at IS NULL`, [id])).rowCount;
    const primary = b.is_primary || first;
    if (primary) await db.query(`UPDATE client_payment_cards SET is_primary = false WHERE lead_id = $1 AND is_primary`, [id]);
    const cid = crypto.randomUUID(); const brand = brandOf(b.card_number);
    const c = (await db.query(`INSERT INTO client_payment_cards (id, tenant_id, lead_id, funding, brand, issuer, name_on_card, pan_enc, last4, exp_month, exp_year,
        billing_line1, billing_line2, billing_city, billing_state, billing_postal_code, is_primary, created_by, cvv_enc)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19) RETURNING ${CARD_COLS}`,
      [cid, p.tenantId, id, b.funding, brand, b.issuer || null, b.name_on_card, encrypt(b.card_number, `card:${cid}`), b.card_number.slice(-4), b.exp_month, b.exp_year,
        b.billing_line1, b.billing_line2 || null, b.billing_city, b.billing_state, b.billing_postal_code, primary, p.userId, b.cvv ? encrypt(b.cvv, `cvv:${cid}`) : null])).rows[0];
    await activity(db, p, id, 'profile', `Payment card added: ${BRAND_LABEL[brand]} ${b.funding} …${c.last4}${primary ? ' (primary)' : ''}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.payment_card.added', targetType: 'client_payment_card', targetId: cid, detail: { brand, funding: b.funding, last4: c.last4 } });
    return c;
  }));
}));

/** Edit a saved card: name, expiration, billing address, debit/credit, issuer — and optionally a new card number (then the
 *  old number and CVV are replaced; the CVV must be entered again for the new card). */
const cardEdit = z.object({
  funding: z.enum(['debit', 'credit']).optional(), issuer: opt(text(80)), name_on_card: z.string().trim().min(2).max(120).optional(),
  card_number: z.string().transform((v) => v.replace(/[\s-]/g, '')).refine((v) => luhn(v), 'Not a valid card number (check the digits)').optional(),
  exp_month: z.number().int().min(1).max(12).optional(), exp_year: z.number().int().min(2000).max(2100).optional(),
  billing_line1: z.string().trim().min(2).max(120).optional(), billing_line2: opt(text(120)), billing_city: z.string().trim().min(2).max(80).optional(),
  billing_state: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'Two-letter state').optional(), billing_postal_code: z.string().trim().regex(/^\d{5}(-\d{4})?$/, 'ZIP code like 92101').optional(),
  cvv: z.string().trim().regex(/^\d{3,4}$/, 'CVV is 3 digits (4 on American Express)').optional(),
}).strict();
clientServiceRouter.put('/crm/payment-cards/:cid', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const cid = uuid.parse(req.params.cid); const b = cardEdit.parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const c = (await db.query(`SELECT * FROM client_payment_cards WHERE id = $1 AND removed_at IS NULL FOR UPDATE`, [cid])).rows[0];
    if (!c) throw notFound('Card not found');
    const month = b.exp_month ?? c.exp_month; const year = b.exp_year ?? c.exp_year; const now = new Date();
    if (year < now.getUTCFullYear() || (year === now.getUTCFullYear() && month < now.getUTCMonth() + 1)) throw badRequest('This card has expired');
    const brand = b.card_number ? brandOf(b.card_number) : c.brand;
    if (b.cvv && (brand === 'amex' ? b.cvv.length !== 4 : b.cvv.length !== 3)) throw new AppError(400, 'validation_failed', 'Invalid CVV', { cvv: brand === 'amex' ? 'American Express CVV is 4 digits' : 'CVV is 3 digits' });
    const sets: [string, unknown][] = [];
    for (const k of ['funding', 'name_on_card', 'exp_month', 'exp_year', 'billing_line1', 'billing_city', 'billing_state', 'billing_postal_code'] as const) if (b[k] !== undefined) sets.push([k, b[k]]);
    if (b.issuer !== undefined) sets.push(['issuer', b.issuer || null]);
    if (b.billing_line2 !== undefined) sets.push(['billing_line2', b.billing_line2 || null]);
    if (b.card_number) { sets.push(['pan_enc', encrypt(b.card_number, `card:${cid}`)], ['last4', b.card_number.slice(-4)], ['brand', brand]); if (!b.cvv) sets.push(['cvv_enc', null]); }
    if (b.cvv) sets.push(['cvv_enc', encrypt(b.cvv, `cvv:${cid}`)], ['cvv_erased_at', null]);
    if (!sets.length) throw badRequest('Nothing to change');
    const out = (await db.query(`UPDATE client_payment_cards SET ${sets.map(([k], i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1 RETURNING ${CARD_COLS}`, [cid, ...sets.map(([, v]) => v)])).rows[0];
    await activity(db, p, c.lead_id, 'profile', `Payment card updated: ${BRAND_LABEL[out.brand]} …${out.last4}${b.card_number ? ' (new card number)' : ''}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.payment_card.updated', targetType: 'client_payment_card', targetId: cid, detail: { fields: sets.map(([k]) => k).filter((k) => !/_enc$/.test(k)) } });
    return out;
  }));
}));

clientServiceRouter.post('/crm/payment-cards/:cid/reveal', requirePerm('crm.pii'), ah(async (req, res) => {
  const p = P(req); const cid = uuid.parse(req.params.cid); const b = z.object({ reason: z.string().trim().min(5).max(300) }).strict().parse(req.body);
  res.set('Cache-Control', 'no-store');
  res.json(await withTenant(p.tenantId!, async (db) => {
    const c = (await db.query(`SELECT pan_enc, lead_id FROM client_payment_cards WHERE id = $1 AND removed_at IS NULL`, [cid])).rows[0];
    if (!c) throw notFound('Card not found');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.payment_card.revealed', targetType: 'client_payment_card', targetId: cid, detail: { reason: b.reason } });
    await activity(db, p, c.lead_id, 'profile', 'Full card number revealed (reason recorded in the audit log)');
    return { card_number: decrypt(c.pan_enc, `card:${cid}`) };
  }));
}));

/** CVV: view (crm.pii + reason, audited), enter or correct it before the first charge, and erase it once the first
 *  charge is approved (recurring charges run on the card on file without it). */
clientServiceRouter.post('/crm/payment-cards/:cid/reveal-cvv', requirePerm('crm.pii'), ah(async (req, res) => {
  const p = P(req); const cid = uuid.parse(req.params.cid); const b = z.object({ reason: z.string().trim().min(5).max(300) }).strict().parse(req.body);
  res.set('Cache-Control', 'no-store');
  res.json(await withTenant(p.tenantId!, async (db) => {
    const c = (await db.query(`SELECT cvv_enc, lead_id FROM client_payment_cards WHERE id = $1 AND removed_at IS NULL`, [cid])).rows[0];
    if (!c) throw notFound('Card not found');
    if (!c.cvv_enc) throw notFound('No CVV on file (it is erased once the first charge is approved)');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.payment_card.cvv_revealed', targetType: 'client_payment_card', targetId: cid, detail: { reason: b.reason } });
    await activity(db, p, c.lead_id, 'profile', 'Card CVV viewed (reason recorded in the audit log)');
    return { cvv: decrypt(c.cvv_enc, `cvv:${cid}`) };
  }));
}));
clientServiceRouter.put('/crm/payment-cards/:cid/cvv', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const cid = uuid.parse(req.params.cid); const b = z.object({ cvv: z.string().trim().regex(/^\d{3,4}$/, 'CVV is 3 digits (4 on American Express)') }).strict().parse(req.body);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const c = (await db.query(`SELECT lead_id, brand, last4, first_charge_approved_at FROM client_payment_cards WHERE id = $1 AND removed_at IS NULL FOR UPDATE`, [cid])).rows[0];
    if (!c) throw notFound('Card not found');
    await leadOr404(db, c.lead_id, true);
    if (c.first_charge_approved_at) throw new AppError(409, 'cvv_not_needed', 'The first charge on this card is already approved; recurring charges run without the CVV, so it is not kept');
    if ((c.brand === 'amex') !== (b.cvv.length === 4)) throw new AppError(400, 'validation_failed', 'Invalid CVV', { cvv: c.brand === 'amex' ? 'American Express CVV is 4 digits' : 'CVV is 3 digits' });
    const r = (await db.query(`UPDATE client_payment_cards SET cvv_enc = $2, cvv_erased_at = NULL WHERE id = $1 RETURNING ${CARD_COLS}`, [cid, encrypt(b.cvv, `cvv:${cid}`)])).rows[0];
    await activity(db, p, c.lead_id, 'profile', `Card CVV entered for …${c.last4}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.payment_card.cvv_set', targetType: 'client_payment_card', targetId: cid });
    return r;
  }));
}));
clientServiceRouter.post('/crm/payment-cards/:cid/first-charge-approved', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const cid = uuid.parse(req.params.cid);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const c = (await db.query(`SELECT lead_id, last4 FROM client_payment_cards WHERE id = $1 AND removed_at IS NULL FOR UPDATE`, [cid])).rows[0];
    if (!c) throw notFound('Card not found');
    await leadOr404(db, c.lead_id, true);
    const r = (await db.query(`UPDATE client_payment_cards SET first_charge_approved_at = coalesce(first_charge_approved_at, now()), first_charge_approved_by = coalesce(first_charge_approved_by, $2),
        cvv_erased_at = CASE WHEN cvv_enc IS NOT NULL THEN now() ELSE cvv_erased_at END, cvv_enc = NULL WHERE id = $1 RETURNING ${CARD_COLS}`, [cid, p.userId])).rows[0];
    await activity(db, p, c.lead_id, 'profile', `First charge approved on card …${c.last4}; the CVV was erased (recurring charges run on the card on file)`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.payment_card.first_charge_approved', targetType: 'client_payment_card', targetId: cid });
    return r;
  }));
}));

clientServiceRouter.post('/crm/payment-cards/:cid/primary', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const cid = uuid.parse(req.params.cid);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const c = (await db.query(`SELECT lead_id FROM client_payment_cards WHERE id = $1 AND removed_at IS NULL`, [cid])).rows[0];
    if (!c) throw notFound('Card not found');
    await leadOr404(db, c.lead_id, true);
    await db.query(`UPDATE client_payment_cards SET is_primary = false WHERE lead_id = $1 AND is_primary`, [c.lead_id]);
    const r = (await db.query(`UPDATE client_payment_cards SET is_primary = true WHERE id = $1 RETURNING ${CARD_COLS}`, [cid])).rows[0];
    await activity(db, p, c.lead_id, 'profile', `Primary payment card: …${r.last4}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.payment_card.primary', targetType: 'client_payment_card', targetId: cid });
    return r;
  }));
}));

clientServiceRouter.delete('/crm/payment-cards/:cid', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const cid = uuid.parse(req.params.cid);
  res.json(await withTenant(p.tenantId!, async (db) => {
    // The encrypted number is erased on removal; the row stays for the audit trail.
    const c = (await db.query(`UPDATE client_payment_cards SET removed_at = now(), removed_by = $2, is_primary = false, pan_enc = 'removed', cvv_enc = NULL, cvv_erased_at = CASE WHEN cvv_enc IS NOT NULL THEN now() ELSE cvv_erased_at END WHERE id = $1 AND removed_at IS NULL RETURNING lead_id, last4`, [cid, p.userId])).rows[0];
    if (!c) throw notFound('Card not found');
    await activity(db, p, c.lead_id, 'profile', `Payment card removed: …${c.last4}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.payment_card.removed', targetType: 'client_payment_card', targetId: cid });
    return { ok: true };
  }));
}));

// ═════════ Email ═════════
clientServiceRouter.get('/crm/clients/:id/emails', requirePerm('crm.read'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id);
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const rows = (await db.query(
      `SELECT o.id, o.recipient, o.subject, o.body_enc, o.delivery_status, o.attempts, o.last_error, o.delivered_at, o.created_at, o.packet_id, o.invoice_id,
              o.attachment_document_id, u.display_name sent_by_name
         FROM outbox_messages o LEFT JOIN users u ON u.id = o.sent_by
        WHERE o.lead_id = $1 AND o.channel = 'email' ORDER BY o.created_at DESC LIMIT 200`, [id])).rows;
    return rows.map(({ body_enc, ...r }) => {
      let body: string | null = null;
      // Signing-link emails are not shown: the link is a one-time credential for the client only.
      if (!r.packet_id) { try { body = decrypt(body_enc, `outbox:${r.recipient}`); } catch { body = null; } }
      return { ...r, body, kind: r.packet_id ? 'agreement' : r.invoice_id ? 'invoice' : 'message' };
    });
  }));
}));

clientServiceRouter.post('/crm/clients/:id/emails', requirePerm('crm.write'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id);
  const b = z.object({ to: z.string().trim().email().max(200).optional(), subject: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(20_000) }).strict().parse(req.body);
  const r = await withTenant(p.tenantId!, async (db) => {
    const l = await leadOr404(db, id);
    const to = (b.to ?? l.email ?? '').toLowerCase();
    if (!to) throw badRequest('This client has no email address. Add one to the client file or enter one to send to.');
    const delivery = config.EXTERNAL_DELIVERY_ENABLED ? 'queued_external' : 'held_local';
    const o = (await db.query(`INSERT INTO outbox_messages (tenant_id, channel, recipient, subject, body_enc, delivery_status, lead_id, sent_by) VALUES ($1,'email',$2,$3,$4,$5,$6,$7) RETURNING id, created_at`,
      [p.tenantId, to, b.subject, encrypt(b.body, `outbox:${to}`), delivery, id, p.userId])).rows[0];
    await activity(db, p, id, 'email', `Email to ${to}: ${b.subject}`);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'crm.email.sent', targetType: 'lead', targetId: id, detail: { outbox_id: o.id, to, delivery } });
    return { outbox_id: o.id as string, recipient: to, delivery };
  });
  kickDelivery();   // committed: attempt delivery now (the worker retries); status becomes 'delivered' only on the provider's acceptance
  res.status(202).json(r);
}));

// ═════════ Service agreement from the CRM ═════════
const fmtSsn = (s: string) => { const d = s.replace(/\D/g, ''); return d.length === 9 ? `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}` : s; };

/** The template to generate: the one staff chose in the Docs tab (any approved template), or by default the current
 *  Student Loans Solutions Service Agreement. */
async function currentTemplate(db: Db, templateId?: string, leadId?: string) {
  if (templateId) {
    const t = (await db.query(`SELECT * FROM agreement_templates WHERE id = $1`, [templateId])).rows[0];
    if (!t) throw notFound('Agreement template not found');
    if (t.status !== 'approved') throw new AppError(409, 'template_not_approved', 'Only approved templates can be used');
    return t;
  }
  // the document of the client's campaign, else of the client's file type (e.g. MCA Financing → the Business Funding
  // Application), else the Service Agreement below
  if (leadId) {
    const l = (await db.query(`SELECT file_type, campaign_id FROM leads WHERE id = $1`, [leadId])).rows[0];
    const t = l && (await db.query(`SELECT * FROM agreement_templates WHERE status = 'approved' AND (($1::uuid IS NOT NULL AND $1::uuid = ANY(campaign_ids)) OR $2 = ANY(file_types))
      ORDER BY ($1::uuid IS NOT NULL AND $1::uuid = ANY(campaign_ids)) DESC, created_at DESC LIMIT 1`, [l.campaign_id, l.file_type])).rows[0];
    if (t) return t;
  }
  const t = (await db.query(`SELECT * FROM agreement_templates WHERE key = $1 AND status = 'approved' ORDER BY version DESC LIMIT 1`, [SLF_TEMPLATE_KEY])).rows[0]
    ?? (await db.query(`SELECT * FROM agreement_templates WHERE status = 'approved' AND doc_type = 'service_agreement' ORDER BY created_at DESC LIMIT 1`)).rows[0];
  if (!t) throw new AppError(409, 'no_template', 'No approved service agreement is installed in this workspace');
  return t;
}

/** Every CRM value that can be placed on an agreement template (template builder palette): the Service Agreement's
 *  fields, the Student Loan Calculator facts, and the custom fields of the client record and Agreement Info. */
export async function agreementFieldCatalog(db: Db, tenantId: string) {
  const GROUP = (k: string) => /^card_/.test(k) ? 'Payment card' : /^reference/.test(k) ? 'References' : /fee|draft/.test(k) ? 'Fees'
    : /^(new_program|estimated_|loan_status|number_of_loans|pslf)/.test(k) ? 'Federal loans' : /^(client_ssn|client_dob|dl_id|fsa|employer|family|marital|tax|income|annual|spouse|residence)/.test(k) ? 'Paperwork & household' : 'Client';
  const base = loadSlfTemplateAssets().definition.merge_fields.map((f) => ({ key: f.key, label: f.label, type: f.type, sensitive: f.sensitive, group: GROUP(f.key) }));
  const extra = [
    { key: 'spouse_agi', label: 'Spouse annual adjusted gross income ($)', type: 'currency', sensitive: false },
    { key: 'spouse_federal_debt', label: 'Spouse federal student loan debt ($)', type: 'currency', sensitive: false },
    { key: 'residence_state', label: 'State of residence', type: 'text', sensitive: false },
  ].map((f) => ({ ...f, group: 'Paperwork & household' }));
  // the client's primary bank account (ACH drafts), so it can be placed on an agreement and authorized with the signature
  const bank = [
    { key: 'bank_name', label: 'Bank name', type: 'text', sensitive: false }, { key: 'bank_account_holder', label: 'Bank account holder', type: 'text', sensitive: false },
    { key: 'bank_account_type', label: 'Bank account type (checking/savings)', type: 'text', sensitive: false }, { key: 'bank_routing_number', label: 'Bank routing number', type: 'text', sensitive: false },
    { key: 'bank_account_number', label: 'Bank account number', type: 'account', sensitive: true },
  ].map((f) => ({ ...f, group: 'Bank account' }));
  // the client's home address in separate boxes (MCA application owner 1), and the entity-type checkboxes ("X")
  const address = [
    { key: 'client_street', label: 'Client street address', type: 'text', sensitive: false }, { key: 'client_city', label: 'Client city', type: 'text', sensitive: false },
    { key: 'client_state', label: 'Client state', type: 'text', sensitive: false }, { key: 'client_zip', label: 'Client ZIP', type: 'text', sensitive: false },
  ].map((f) => ({ ...f, group: 'Client' }));
  const entity = [['llc', 'LLC'], ['corp', 'Corporation'], ['partner', 'Partnership'], ['soleprop', 'Sole proprietor'], ['other', 'Other']]
    .map(([k, n]) => ({ key: `mca_entity_${k}`, label: `Entity type is ${n} (X)`, type: 'text', sensitive: false, group: 'MCA application' }));
  const custom: (typeof base[number] & { custom?: boolean; section?: string })[] = [];
  for (const [mod, title] of [['leads', 'Custom — client'], ['service_info', 'Custom — agreement info']] as const) {
    const lay = await getLayout(db, tenantId, mod);
    for (const s of lay?.sections ?? []) for (const f of s.fields) custom.push({ key: `cf_${mod}_${f.key}`, label: f.label, type: 'text', sensitive: false, group: title, custom: true, section: s.title });
  }
  return [...base, ...extra, ...bank, ...address, ...entity, ...custom];
}

/** Every agreement field the CRM can supply. `full` decrypts SSN, ID number and card number (packet creation only).
 *  `signerName`: the user who sends the agreement signs it for the company, so their name is the representative. */
export async function agreementValues(db: Db, leadId: string, full: boolean, signerName?: string) {
  const l = await leadOr404(db, leadId);
  const si = (await db.query(`SELECT * FROM client_service_info WHERE lead_id = $1`, [leadId])).rows[0] ?? {};
  const card = (await db.query(`SELECT * FROM client_payment_cards WHERE lead_id = $1 AND removed_at IS NULL ORDER BY is_primary DESC, created_at LIMIT 1`, [leadId])).rows[0];
  // the assigned agent may be a platform-level account: read through the narrow lookup (id + name of the active assignee only)
  const owner: string | null = l.owner_user_id ? (await db.query(`SELECT display_name FROM lead_assigned_agent($1)`, [leadId])).rows[0]?.display_name ?? null : null;
  const loans = (await db.query(`SELECT count(*)::int n, coalesce(sum(current_balance_minor),0)::bigint total FROM client_debts WHERE lead_id = $1 AND kind = 'student_loan_federal' AND status NOT IN ('withdrawn','paid_off')`, [leadId])).rows[0];
  const caseNo = (await db.query(`SELECT case_number FROM cases WHERE lead_id = $1 ORDER BY created_at DESC LIMIT 1`, [leadId])).rows[0]?.case_number;
  const name = `${l.first_name ?? ''} ${l.last_name ?? ''}`.trim().replace(/\s+/g, ' ');
  const address = [[l.address_line1, l.address_line2].filter(Boolean).join(', '), [l.city, [l.state, l.postal_code].filter(Boolean).join(' ')].filter(Boolean).join(', ')].filter(Boolean).join(', ');
  const idNumber = si.id_number_enc ? (full ? decrypt(si.id_number_enc, `idnum:${leadId}`) : `••••${si.id_last4}`) : '';
  const ssn = l.ssn_enc ? (full ? fmtSsn(decrypt(l.ssn_enc, `ssn:${leadId}`)) : `***-**-${l.ssn_last4}`) : '';
  const bank = (await db.query(`SELECT * FROM client_bank_accounts WHERE lead_id = $1 AND removed_at IS NULL ORDER BY is_primary DESC, created_at LIMIT 1`, [leadId])).rows[0];
  const pan = card ? (full ? decrypt(card.pan_enc, `card:${card.id}`) : `•••• •••• •••• ${card.last4}`) : '';
  const v: Record<string, string> = {
    client_id: l.client_seq ? clientNo(l.client_seq) : '', client_full_name: name, agreement_date: today(), transaction_date: today(),
    street_address: address, primary_phone: l.phone ?? '', alternate_phone: si.alternate_phone ?? '', client_email: l.email ?? '',
    representative_name: signerName ?? owner ?? '',
    new_program: si.new_program ?? '', estimated_term: si.estimated_term ?? '', estimated_new_payment: money(si.estimated_new_payment_minor),
    estimated_total_balance: si.estimated_total_balance_minor != null ? money(si.estimated_total_balance_minor) : loans.n ? money(loans.total) : '',
    loan_status: si.loan_status ?? '', number_of_loans: si.number_of_loans != null ? String(si.number_of_loans) : loans.n ? String(loans.n) : '',
    client_ssn: ssn, client_dob: iso(l.dob), dl_id_state: idNumber ? [idNumber, si.id_state].filter(Boolean).join(' ') : '',
    fsa_username: si.fsa_username ?? '', fsa_password: si.fsa_password_enc ? (full ? decrypt(si.fsa_password_enc, `fsapw:${leadId}`) : '••••••••') : '', employer_name: si.employer_name ?? '', employer_address: si.employer_address ?? '', employer_phone: si.employer_phone ?? '',
    family_size: si.family_size != null ? String(si.family_size) : '', marital_status: si.marital_status ? MARITAL[si.marital_status as keyof typeof MARITAL] : '',
    tax_filing_status: si.tax_filing_status ? TAX_FILING[si.tax_filing_status as keyof typeof TAX_FILING] : '',
    income_documentation: si.income_documentation ? INCOME_DOC[si.income_documentation as keyof typeof INCOME_DOC] : '',
    annual_income: money(si.annual_income_minor), pslf_candidate: si.pslf_candidate == null ? '' : si.pslf_candidate ? 'Yes' : 'No',
    reference1_name: si.ref1_name ?? '', reference1_phone: si.ref1_phone ?? '', reference1_address: si.ref1_address ?? '', reference1_relationship: si.ref1_relationship ?? '',
    reference2_name: si.ref2_name ?? '', reference2_phone: si.ref2_phone ?? '', reference2_address: si.ref2_address ?? '', reference2_relationship: si.ref2_relationship ?? '',
    employer_for_income: si.employer_name ?? '', fee_total: money(si.fee_total_minor), case_id: caseNo ?? (l.client_seq ? clientNo(l.client_seq) : ''),
    monthly_assurance_fee: money(si.monthly_assurance_fee_minor ?? 3000),
    card_type: card ? `${BRAND_LABEL[card.brand]} ${card.funding === 'debit' ? 'Debit' : 'Credit'}${card.issuer ? ` (${card.issuer})` : ''}` : '',
    cardholder_name: card?.name_on_card ?? '', card_number: pan,
    card_expiration: card ? `${String(card.exp_month).padStart(2, '0')}/${String(card.exp_year).slice(-2)}` : '',
    card_billing_address: card ? [card.billing_line1, card.billing_line2, card.billing_city, `${card.billing_state} ${card.billing_postal_code}`].filter(Boolean).join(', ') : '',
    // "I, ____, authorize to charge my credit card…": the client who signs the authorization (owner decision 2026-12-06)
    card_authorizer_name: name,
    bank_name: bank?.bank_name ?? '', bank_account_holder: bank?.holder_name ?? '', bank_account_type: bank ? (bank.account_type === 'savings' ? 'Savings' : 'Checking') : '',
    bank_routing_number: bank?.routing_number ?? '', bank_account_number: bank ? (full ? decrypt(bank.account_enc, `bank:${bank.id}`) : `••••${bank.account_last4}`) : '',
    spouse_agi: money(si.spouse_agi_minor), spouse_federal_debt: money(si.spouse_federal_debt_minor), residence_state: si.residence_state ?? l.state ?? '',
  };
  // Custom fields (System Designer) can be placed on agreement templates too: cf_leads_<key>, cf_service_info_<key>.
  for (const [mod, data] of [['leads', l.custom], ['service_info', si.custom]] as const) {
    const lay = await getLayout(db, l.tenant_id, mod);
    for (const f of lay ? layoutFields(lay) : []) {
      const x = (data ?? {})[f.key];
      // MCA application fields print money as $25,000.00 and percentages as 51%
      const mca = f.key.startsWith('mca_') && x != null && x !== '' && Number.isFinite(Number(x));
      v[`cf_${mod}_${f.key}`] = x == null || x === '' ? '' : Array.isArray(x) ? x.join(', ') : typeof x === 'boolean' ? (x ? 'Yes' : 'No')
        : mca && f.type === 'currency' ? `$${Number(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
        : mca && f.type === 'percentage' ? `${Number(x)}%` : String(x);
    }
  }
  // MCA Financing application: the client's home address in separate boxes, and an "X" in the entity-type box chosen
  v.client_street = [l.address_line1, l.address_line2].filter(Boolean).join(', ');
  v.client_city = l.city ?? ''; v.client_state = l.state ?? ''; v.client_zip = l.postal_code ?? '';
  const entity = String((si.custom ?? {}).mca_entity_type ?? '');
  for (const [k, name] of [['llc', 'LLC'], ['corp', 'Corporation'], ['partner', 'Partnership'], ['soleprop', 'Sole proprietor'], ['other', 'Other']] as const) v[`mca_entity_${k}`] = entity === name ? 'X' : '';
  // The agreement's draft schedule: the client's enrollment plan payments (Enrollment tab: every date and amount, kept
  // current when they are changed or rescheduled); without a plan, the draft rows entered under Agreement Info.
  const planned = (await db.query(`SELECT to_char(d.due_date, 'YYYY-MM-DD') date, d.amount_minor FROM program_deposits d JOIN program_enrollments e ON e.id = d.enrollment_id
      WHERE e.lead_id = $1 AND e.status IN ('draft','active','paused') AND d.status <> 'cancelled' ORDER BY d.due_date LIMIT 24`, [leadId])).rows as { date: string; amount_minor: string }[];
  const drafts = planned.length ? planned.map((d) => ({ date: d.date, amount: money(Number(d.amount_minor)) }))
    : ((si.draft_schedule ?? []) as { date: string; amount_minor: number }[]).map((d) => ({ date: d.date, amount: money(d.amount_minor) }));
  return { lead: l, name, values: v, drafts, card };
}

/** Which agreement fields are still empty — so staff know exactly what to collect before sending. */
function readiness(def: TemplateDef, values: Record<string, string>, drafts: unknown[]) {
  const missing = def.merge_fields.filter((f) => !(values[f.key] ?? '').trim()).map((f) => ({ key: f.key, label: f.label, required: f.required }));
  return {
    missing_required: missing.filter((m) => m.required), missing_optional: missing.filter((m) => !m.required),
    filled: def.merge_fields.length - missing.length, total: def.merge_fields.length, draft_rows: drafts.length,
  };
}

/** Whether this user has adopted a signature with automatic signing on (user_signatures is readable at platform scope only). */
const myAutoSign = (userId: string) => withPlatform(async (db) => (await db.query(`SELECT auto_sign AND signature_image IS NOT NULL a FROM user_signatures WHERE user_id = $1`, [userId])).rows[0]?.a === true);

clientServiceRouter.get('/crm/clients/:id/agreement-data', requirePerm('crm.read'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id);
  const tid = req.query.template_id ? uuid.parse(req.query.template_id) : undefined;
  res.json(await withTenant(P(req).tenantId!, async (db) => {
    const t = await currentTemplate(db, tid, id); const def = t.definition as TemplateDef;
    // users allowed to see full identifiers (crm.pii) see the values exactly as the agreement prints them (in full)
    const { values, drafts } = await agreementValues(db, id, hasPerm(P(req).permissions, 'crm.pii'), P(req).displayName);
    const vals = Object.fromEntries(Object.entries(values).filter(([k]) => def.merge_fields.some((f) => f.key === k)));
    const ready = readiness(def, vals, drafts);
    // the user who sends the agreement signs it for Student Loans Solutions, with their adopted signature
    const agentSigns = def.signature_points.some((s) => s.role === 'company');
    return { template: { id: t.id, name: t.name, version: t.version, language: t.language },
      fields: def.merge_fields.map((f) => ({ key: f.key, label: f.label, required: f.required, sensitive: f.sensitive, value: vals[f.key] ?? '' })),
      agent: agentSigns ? { name: values.representative_name || null, signs: def.signature_points.filter((s) => s.role === 'company').map((s) => `page ${s.signature_at.page}`),
        auto: await myAutoSign(P(req).userId), you: true } : null,
      draft_schedule: drafts, ...ready };
  }));
}));

/** Generate the service agreement from the CRM and (optionally) email the signing link. All values come from the client
 *  record; nothing typed in the browser can replace them, so the agreement always matches the CRM. */
clientServiceRouter.post('/crm/clients/:id/agreement', requirePerm('agreements.send'), ah(async (req, res) => {
  const p = P(req); const id = uuid.parse(req.params.id);
  const b = z.object({ send: z.boolean().default(true), template_id: uuid.optional() }).strict().parse(req.body ?? {});
  const base = publicBaseUrl(req);
  const r = await withTenant(p.tenantId!, async (db) => {
    const t = await currentTemplate(db, b.template_id, id); const def = t.definition as TemplateDef;
    const { lead, name, values, drafts } = await agreementValues(db, id, true, p.displayName);
    const vals = Object.fromEntries(Object.entries(values).filter(([k, v]) => v && def.merge_fields.some((f) => f.key === k)));
    const ready = readiness(def, vals, drafts);
    if (ready.missing_required.length) throw new AppError(422, 'agreement_incomplete', 'Complete the client record before generating the agreement', { missing: ready.missing_required.map((m) => m.label) });
    if (b.send && !lead.email) throw badRequest('Add the client\'s email address to send the agreement');
    const pk = await createPacket(db, p, { template_id: t.id, lead_id: id, values: vals, draft_schedule: drafts, client: { name, email: lead.email ?? undefined, phone: lead.phone ?? undefined } });
    const sent = b.send ? await sendPacket(db, p, pk.id, base) : null;
    await activity(db, p, id, 'system', `Service agreement generated from the CRM (${ready.filled}/${ready.total} fields)${sent ? ` and sent to ${sent.recipient}` : ''}`);
    return { packet_id: pk.id as string, status: sent ? 'sent' : 'draft', delivery: sent?.delivery ?? null, recipient: sent?.recipient ?? null,
      filled: ready.filled, total: ready.total, missing_optional: ready.missing_optional.map((m) => m.label) };
  });
  if (r.delivery === 'queued_external') kickDelivery();
  res.status(201).json(r);
}));
