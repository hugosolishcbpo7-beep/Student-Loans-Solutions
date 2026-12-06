/**
 * Invoices, credit notes, receipts and AR/AP per legal entity (blueprint §5.1).
 *
 * - Receivable = customer invoice (series INV, credit notes CN); payable = supplier bill (BILL, vendor credits DN).
 * - Drafts are editable. Issuing assigns a gap-free number per entity and series, locks the document (database
 *   trigger) and posts to the entity's book (accrual):
 *     customer invoice  Dr 1100 AR (total)  / Cr 4000 Revenue (subtotal) + Cr 2200 Sales tax payable (tax)
 *     customer credit   the reverse of the above, limited to what is still un-credited on the original
 *     supplier bill     Dr 5000 Expense (total, tax included in cost) / Cr 2000 AP
 *     vendor credit     Dr 2000 AP / Cr 5000 Expense
 * - Receipts and bill payments are payments linked to the invoice (finance/service.ts): they never recognise revenue or
 *   expense a second time. Voiding an issued document posts a reversal and is refused once payments or credits exist.
 * - Tax is a per-line rate entered by staff (no jurisdiction tax engine); invoice PDFs and emailing are not built.
 * Permissions: finance.read to view; finance.post to draft, issue and record payments; finance.approve to void.
 * Entity-scoped users (entity_access_grants) only see and act in their granted entities' books.
 */
import { Router } from 'express';
import { z } from 'zod';
import { ah, AppError, badRequest, notFound } from '../lib/errors.js';
import { requirePerm, requireTenant } from '../auth/service.js';
import { withTenant, type Db } from '../db/pool.js';
import { audit } from '../sentinel/audit.js';
import { assertCanPost, createPayment, entityScope, invoiceOpenAmount, postEntry, reverseEntry, transitionPayment, INVOICE_PAID_STATES } from './finance/service.js';
import { renderInvoicePdf } from './finance/invoicePdf.js';
import { storeDocument, readDocument } from './documents/store.js';
import { encrypt } from '../sentinel/crypto.js';
import { config } from '../config.js';
import { kickDelivery } from '../ops/delivery.js';

export const invoicesRouter = Router();
invoicesRouter.use('/finance/invoices', requireTenant);
invoicesRouter.use('/finance/aging', requireTenant);

const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const P = (req: any) => req.principal!;
const lineIn = z.object({
  description: z.string().trim().min(1).max(500),
  quantity: z.number().positive().max(1_000_000),
  unit_price_minor: z.number().int().min(0).max(1e12),
  tax_rate_bp: z.number().int().min(0).max(10_000).default(0),
  tax_label: z.string().trim().max(60).nullish(),
}).strict();
const draftIn = z.object({
  direction: z.enum(['receivable', 'payable']),
  legal_entity_id: uuid.nullish(), business_id: uuid.nullish(),
  counterparty_name: z.string().trim().min(1).max(200), counterparty_email: z.string().trim().email().max(254).nullish(),
  lead_id: uuid.nullish(), account_id: uuid.nullish(),
  due_date: isoDate.nullish(), notes: z.string().trim().max(2000).nullish(),
  lines: z.array(lineIn).min(1).max(100),
}).strict();

const calc = (l: z.infer<typeof lineIn>) => { const sub = Math.round(l.quantity * l.unit_price_minor); return { sub, tax: Math.round((sub * l.tax_rate_bp) / 10_000) }; };
const SERIES = { receivable: { invoice: 'INV', credit_note: 'CN' }, payable: { invoice: 'BILL', credit_note: 'DN' } } as const;

/** The book a document belongs to: explicit entity, or the entity operating the brand. Both given → must agree. */
async function resolveEntity(db: Db, entityId?: string | null, businessId?: string | null) {
  let id = entityId ?? null;
  if (businessId) {
    const biz = (await db.query(`SELECT legal_entity_id FROM businesses WHERE id = $1`, [businessId])).rows[0];
    if (!biz) throw badRequest('Business not found in this tenant');
    if (id && biz.legal_entity_id && biz.legal_entity_id !== id) throw new AppError(409, 'entity_mismatch', 'This business is operated by a different legal entity than the one selected');
    id = id ?? biz.legal_entity_id ?? null;
  }
  if (!id) throw badRequest('Choose the legal entity (or a brand operated by one) whose books this document belongs to');
  const e = (await db.query(`SELECT id, status, trim(functional_currency) currency FROM legal_entities WHERE id = $1`, [id])).rows[0];
  if (!e) throw badRequest('Legal entity not found in this tenant');
  if (e.status !== 'active') throw new AppError(409, 'entity_inactive', 'This legal entity is inactive');
  return e as { id: string; currency: string };
}

async function checkLinks(db: Db, b: { lead_id?: string | null; account_id?: string | null }) {
  if (b.lead_id && !(await db.query(`SELECT 1 FROM leads WHERE id = $1`, [b.lead_id])).rowCount) throw badRequest('Client record not found in this tenant');
  if (b.account_id && !(await db.query(`SELECT 1 FROM accounts WHERE id = $1`, [b.account_id])).rowCount) throw badRequest('Account not found in this tenant');
}

async function writeLines(db: Db, tenantId: string, invoiceId: string, lines: z.infer<typeof lineIn>[]) {
  await db.query(`DELETE FROM invoice_lines WHERE invoice_id = $1`, [invoiceId]);
  let subtotal = 0; let tax = 0;
  for (const [i, l] of lines.entries()) {
    const c = calc(l); subtotal += c.sub; tax += c.tax;
    await db.query(`INSERT INTO invoice_lines (tenant_id, invoice_id, position, description, quantity, unit_price_minor, tax_label, tax_rate_bp, line_subtotal_minor, line_tax_minor)
                    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [tenantId, invoiceId, i + 1, l.description, l.quantity, l.unit_price_minor, l.tax_label ?? null, l.tax_rate_bp, c.sub, c.tax]);
  }
  await db.query(`UPDATE invoices SET subtotal_minor = $2, tax_minor = $3, total_minor = $4 WHERE id = $1`, [invoiceId, subtotal, tax, subtotal + tax]);
}

const TITLES = { receivable: { invoice: 'Invoice', credit_note: 'Credit note' }, payable: { invoice: 'Supplier bill', credit_note: 'Vendor credit' } } as const;
const isoDay = async (db: Db, d: unknown) => (d ? (await db.query(`SELECT $1::date::text d`, [d])).rows[0].d as string : null);

/** Render the document's PDF from the stored invoice (numbers/dates may be supplied for the issue in progress). */
async function renderPdf(db: Db, inv: any, over: { number?: string | null; issueDate?: string | null; dueDate?: string | null } = {}, draft = false) {
  const e = (await db.query(`SELECT legal_name, jurisdiction_country, jurisdiction_region FROM legal_entities WHERE id = $1`, [inv.legal_entity_id])).rows[0];
  const brand = inv.business_id ? (await db.query(`SELECT name FROM businesses WHERE id = $1`, [inv.business_id])).rows[0]?.name ?? null : null;
  const orig = inv.original_invoice_id ? (await db.query(`SELECT number FROM invoices WHERE id = $1`, [inv.original_invoice_id])).rows[0]?.number ?? null : null;
  const lines = (await db.query(`SELECT * FROM invoice_lines WHERE invoice_id = $1 ORDER BY position`, [inv.id])).rows;
  return renderInvoicePdf({
    title: TITLES[inv.direction as 'receivable' | 'payable'][inv.kind as 'invoice' | 'credit_note'],
    number: over.number !== undefined ? over.number : inv.number,
    issue_date: over.issueDate !== undefined ? over.issueDate : await isoDay(db, inv.issue_date),
    due_date: over.dueDate !== undefined ? over.dueDate : await isoDay(db, inv.due_date),
    currency: inv.currency.trim(), entity: { legal_name: e.legal_name, jurisdiction: [e.jurisdiction_region, e.jurisdiction_country].filter(Boolean).join(', ') },
    brand, counterparty: { name: inv.counterparty_name, email: inv.counterparty_email }, counterpartyLabel: inv.direction === 'receivable' ? 'Bill to' : 'Supplier',
    original_number: orig, notes: inv.notes,
    lines: lines.map((l) => ({ description: l.description, quantity: Number(l.quantity), unit_price_minor: Number(l.unit_price_minor), tax_rate_bp: l.tax_rate_bp, line_subtotal_minor: Number(l.line_subtotal_minor), line_tax_minor: Number(l.line_tax_minor) })),
    subtotal_minor: Number(inv.subtotal_minor), tax_minor: Number(inv.tax_minor), total_minor: Number(inv.total_minor), draft,
  });
}
async function storePdf(db: Db, tenantId: string, inv: any, over: { number: string; issueDate: string; dueDate: string | null }) {
  const buf = await renderPdf(db, inv, over);
  return storeDocument(db, tenantId, { name: `${over.number}.pdf`, mime: 'application/pdf', buf, category: 'invoice', related_type: 'invoice', related_id: inv.id });
}
/** Issued documents from before PDFs existed get theirs once (the reference is then locked). */
async function ensurePdf(db: Db, tenantId: string, inv: any) {
  if (inv.document_id) return { id: inv.document_id as string, sha256: inv.document_sha256 as string };
  const doc = await storePdf(db, tenantId, inv, { number: inv.number, issueDate: (await isoDay(db, inv.issue_date))!, dueDate: await isoDay(db, inv.due_date) });
  await db.query(`UPDATE invoices SET document_id = $2, document_sha256 = $3 WHERE id = $1 AND document_id IS NULL`, [inv.id, doc.id, doc.sha256]);
  return doc;
}

async function invoiceOr404(db: Db, id: string, lock = false) {
  const i = (await db.query(`SELECT * FROM invoices WHERE id = $1 ${lock ? 'FOR UPDATE' : ''}`, [id])).rows[0];
  if (!i) throw notFound('Invoice not found');
  return i;
}
async function assertCanRead(db: Db, userId: string, entityId: string) {
  const s = await entityScope(db, userId);
  if (s && !s.read.has(entityId)) throw notFound('Invoice not found');   // invisible outside the user's books
}

const LIST_SQL = `
  SELECT i.*, e.legal_name entity_name, b.name business_name,
         coalesce((SELECT sum(c.total_minor) FROM invoices c WHERE c.original_invoice_id = i.id AND c.status = 'issued'), 0)::bigint credited_minor,
         coalesce((SELECT sum(p.amount_minor) FROM payments p WHERE p.invoice_id = i.id AND p.state = ANY($1::text[])), 0)::bigint paid_minor
    FROM invoices i JOIN legal_entities e ON e.id = i.legal_entity_id LEFT JOIN businesses b ON b.id = i.business_id`;
const withBalance = (r: any) => ({ ...r, currency: r.currency.trim(),
  open_minor: r.status === 'issued' && r.kind === 'invoice' ? Number(r.total_minor) - Number(r.credited_minor) - Number(r.paid_minor) : 0 });

// ───────────── list / detail ─────────────
invoicesRouter.get('/finance/invoices', requirePerm('finance.read'), ah(async (req, res) => {
  const q = z.object({ direction: z.enum(['receivable', 'payable']).optional(), status: z.enum(['draft', 'issued', 'void']).optional(), entity: uuid.optional(), lead_id: uuid.optional() }).parse(req.query);
  const p = P(req);
  res.json(await withTenant(p.tenantId, async (db) => {
    const s = await entityScope(db, p.userId);
    const rows = (await db.query(`${LIST_SQL}
      WHERE ($2::text IS NULL OR i.direction = $2) AND ($3::text IS NULL OR i.status = $3) AND ($4::uuid IS NULL OR i.legal_entity_id = $4)
        AND ($5::uuid IS NULL OR i.lead_id = $5) AND ($6::uuid[] IS NULL OR i.legal_entity_id = ANY($6::uuid[]))
      ORDER BY i.created_at DESC LIMIT 500`, [INVOICE_PAID_STATES, q.direction ?? null, q.status ?? null, q.entity ?? null, q.lead_id ?? null, s ? [...s.read] : null])).rows;
    return rows.map(withBalance);
  }));
}));

invoicesRouter.get('/finance/invoices/:id', requirePerm('finance.read'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id); const p = P(req);
  res.json(await withTenant(p.tenantId, async (db) => {
    const inv = (await db.query(`${LIST_SQL} WHERE i.id = $2`, [INVOICE_PAID_STATES, id])).rows[0];
    if (!inv) throw notFound('Invoice not found');
    await assertCanRead(db, p.userId, inv.legal_entity_id);
    const lines = (await db.query(`SELECT * FROM invoice_lines WHERE invoice_id = $1 ORDER BY position`, [id])).rows;
    const payments = (await db.query(`SELECT id, reference, direction, amount_minor, currency, state, created_at FROM payments WHERE invoice_id = $1 ORDER BY created_at`, [id])).rows;
    const credits = (await db.query(`SELECT id, number, status, total_minor, issue_date FROM invoices WHERE original_invoice_id = $1 ORDER BY created_at`, [id])).rows;
    const entries = (await db.query(`SELECT id, memo, idempotency_key, posted_at FROM journal_entries WHERE idempotency_key IN ($1, $2)`, [`invoice:${id}:issued`, `invoice:${id}:void`])).rows;
    const deliveries = (await db.query(`SELECT id, recipient, delivery_status, attempts, last_error, provider_message_id, delivered_at, created_at FROM outbox_messages WHERE invoice_id = $1 ORDER BY created_at DESC`, [id])).rows;
    return { ...withBalance(inv), lines, payments, credit_notes: credits, journal_entries: entries, deliveries };
  }));
}));

// ───────────── drafts ─────────────
invoicesRouter.post('/finance/invoices', requirePerm('finance.post'), ah(async (req, res) => {
  const b = draftIn.parse(req.body); const p = P(req);
  res.status(201).json(await withTenant(p.tenantId, async (db) => {
    const e = await resolveEntity(db, b.legal_entity_id, b.business_id);
    await assertCanPost(db, p.userId, e.id);
    await checkLinks(db, b);
    const inv = (await db.query(
      `INSERT INTO invoices (tenant_id, legal_entity_id, business_id, direction, counterparty_name, counterparty_email, lead_id, account_id, currency, due_date, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [p.tenantId, e.id, b.business_id ?? null, b.direction, b.counterparty_name, b.counterparty_email ?? null, b.lead_id ?? null, b.account_id ?? null, e.currency, b.due_date ?? null, b.notes ?? null, p.userId])).rows[0];
    await writeLines(db, p.tenantId, inv.id, b.lines);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'finance.invoice.drafted', targetType: 'invoice', targetId: inv.id, detail: { direction: b.direction } });
    return withBalance((await db.query(`${LIST_SQL} WHERE i.id = $2`, [INVOICE_PAID_STATES, inv.id])).rows[0]);
  }));
}));

invoicesRouter.put('/finance/invoices/:id', requirePerm('finance.post'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id); const b = draftIn.omit({ direction: true }).parse(req.body); const p = P(req);
  res.json(await withTenant(p.tenantId, async (db) => {
    const inv = await invoiceOr404(db, id, true);
    await assertCanRead(db, p.userId, inv.legal_entity_id);
    if (inv.status !== 'draft') throw new AppError(409, 'invoice_locked', 'An issued invoice is locked; issue a credit note or void it instead');
    await assertCanPost(db, p.userId, inv.legal_entity_id);
    const e = inv.kind === 'credit_note' ? { id: inv.legal_entity_id, currency: inv.currency.trim() } : await resolveEntity(db, b.legal_entity_id ?? inv.legal_entity_id, b.business_id);
    await assertCanPost(db, p.userId, e.id);
    await checkLinks(db, b);
    await db.query(`UPDATE invoices SET legal_entity_id = $2, business_id = $3, counterparty_name = $4, counterparty_email = $5, lead_id = $6, account_id = $7, currency = $8, due_date = $9, notes = $10 WHERE id = $1`,
      [id, e.id, b.business_id ?? (inv.kind === 'credit_note' ? inv.business_id : null), b.counterparty_name, b.counterparty_email ?? null, b.lead_id ?? null, b.account_id ?? null, e.currency, b.due_date ?? null, b.notes ?? null]);
    await writeLines(db, p.tenantId, id, b.lines);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'finance.invoice.draft_updated', targetType: 'invoice', targetId: id });
    return withBalance((await db.query(`${LIST_SQL} WHERE i.id = $2`, [INVOICE_PAID_STATES, id])).rows[0]);
  }));
}));

invoicesRouter.delete('/finance/invoices/:id', requirePerm('finance.post'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id); const p = P(req);
  res.json(await withTenant(p.tenantId, async (db) => {
    const inv = await invoiceOr404(db, id, true);
    await assertCanRead(db, p.userId, inv.legal_entity_id);
    if (inv.status !== 'draft') throw new AppError(409, 'invoice_locked', 'Only drafts can be deleted; void an issued invoice instead');
    await assertCanPost(db, p.userId, inv.legal_entity_id);
    await db.query(`DELETE FROM invoices WHERE id = $1`, [id]);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'finance.invoice.draft_deleted', targetType: 'invoice', targetId: id });
    return { ok: true };
  }));
}));

/** Credit note (customer) or vendor credit (supplier) against an issued invoice — created as a draft to review and issue. */
invoicesRouter.post('/finance/invoices/:id/credit-note', requirePerm('finance.post'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id); const p = P(req);
  const b = z.object({ lines: z.array(lineIn).min(1).max(100), notes: z.string().trim().max(2000).nullish() }).strict().parse(req.body);
  res.status(201).json(await withTenant(p.tenantId, async (db) => {
    const orig = await invoiceOr404(db, id, true);
    await assertCanRead(db, p.userId, orig.legal_entity_id);
    if (orig.status !== 'issued' || orig.kind !== 'invoice') throw new AppError(409, 'invoice_not_open', 'Credit notes can only be raised against an issued invoice');
    await assertCanPost(db, p.userId, orig.legal_entity_id);
    const cn = (await db.query(
      `INSERT INTO invoices (tenant_id, legal_entity_id, business_id, direction, kind, original_invoice_id, counterparty_name, counterparty_email, lead_id, account_id, currency, notes, created_by)
       VALUES ($1,$2,$3,$4,'credit_note',$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
      [p.tenantId, orig.legal_entity_id, orig.business_id, orig.direction, orig.id, orig.counterparty_name, orig.counterparty_email, orig.lead_id, orig.account_id, orig.currency.trim(), b.notes ?? null, p.userId])).rows[0];
    await writeLines(db, p.tenantId, cn.id, b.lines);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'finance.credit_note.drafted', targetType: 'invoice', targetId: cn.id, detail: { original: orig.id } });
    return withBalance((await db.query(`${LIST_SQL} WHERE i.id = $2`, [INVOICE_PAID_STATES, cn.id])).rows[0]);
  }));
}));

// ───────────── issue / void ─────────────
invoicesRouter.post('/finance/invoices/:id/issue', requirePerm('finance.post'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id); const p = P(req);
  const b = z.object({ issue_date: isoDate.optional(), due_date: isoDate.optional() }).strict().parse(req.body ?? {});
  res.json(await withTenant(p.tenantId, async (db) => {
    const inv = await invoiceOr404(db, id, true);
    await assertCanRead(db, p.userId, inv.legal_entity_id);
    if (inv.status !== 'draft') throw new AppError(409, 'invoice_locked', `This document is already ${inv.status}`);
    await assertCanPost(db, p.userId, inv.legal_entity_id);
    const total = Number(inv.total_minor), sub = Number(inv.subtotal_minor), tax = Number(inv.tax_minor);
    if (total <= 0) throw badRequest('A document must have a total greater than zero to be issued');
    if (inv.kind === 'credit_note') {
      const orig = await invoiceOr404(db, inv.original_invoice_id, true);
      if (orig.status !== 'issued') throw new AppError(409, 'invoice_not_open', 'The original invoice is no longer issued');
      const credited = Number((await db.query(`SELECT coalesce(sum(total_minor), 0) s FROM invoices WHERE original_invoice_id = $1 AND status = 'issued'`, [orig.id])).rows[0].s);
      if (credited + total > Number(orig.total_minor)) throw new AppError(422, 'exceeds_original', `Credits would exceed the original invoice total (${((Number(orig.total_minor) - credited) / 100).toFixed(2)} ${orig.currency.trim()} still creditable)`);
    }
    const today = (await db.query(`SELECT current_date::text d`)).rows[0].d as string;
    const issueDate = b.issue_date ?? today;
    const storedDue = inv.due_date ? (await db.query(`SELECT $1::date::text d`, [inv.due_date])).rows[0].d as string : null;
    const dueDate = inv.kind === 'credit_note' ? null : (b.due_date ?? storedDue ?? issueDate);
    if (dueDate && dueDate < issueDate) throw badRequest('The due date cannot be before the issue date');
    const series = SERIES[inv.direction as 'receivable' | 'payable'][inv.kind as 'invoice' | 'credit_note'];
    await db.query(`INSERT INTO invoice_counters (tenant_id, legal_entity_id, series) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [p.tenantId, inv.legal_entity_id, series]);
    const n = Number((await db.query(`SELECT next_number FROM invoice_counters WHERE legal_entity_id = $1 AND series = $2 FOR UPDATE`, [inv.legal_entity_id, series])).rows[0].next_number);
    await db.query(`UPDATE invoice_counters SET next_number = next_number + 1 WHERE legal_entity_id = $1 AND series = $2`, [inv.legal_entity_id, series]);
    const number = `${series}-${String(n).padStart(6, '0')}`;
    // The PDF is produced and stored at issue; its reference is locked with the document (migration 019).
    const doc = await storePdf(db, p.tenantId, inv, { number, issueDate, dueDate });
    await db.query(`UPDATE invoices SET status = 'issued', number = $2, issue_date = $3, due_date = $4, issued_by = $5, issued_at = now(), document_id = $6, document_sha256 = $7 WHERE id = $1`,
      [id, number, issueDate, dueDate, p.userId, doc.id, doc.sha256]);
    const credit = inv.kind === 'credit_note';
    const lines = inv.direction === 'receivable'
      ? (credit ? [{ account_code: '4000', debit_minor: sub }, { account_code: '2200', debit_minor: tax }, { account_code: '1100', credit_minor: total }]
                : [{ account_code: '1100', debit_minor: total }, { account_code: '4000', credit_minor: sub }, { account_code: '2200', credit_minor: tax }])
      : (credit ? [{ account_code: '2000', debit_minor: total }, { account_code: '5000', credit_minor: total }]
                : [{ account_code: '5000', debit_minor: total }, { account_code: '2000', credit_minor: total }]);
    const label = { INV: 'Invoice', CN: 'Credit note', BILL: 'Supplier bill', DN: 'Vendor credit' }[series];
    await postEntry(db, p.tenantId, { type: 'user', id: p.userId, userId: p.userId }, {
      memo: `${label} ${number} — ${inv.counterparty_name}`, period: issueDate.slice(0, 7), idempotency_key: `invoice:${id}:issued`,
      entity_id: inv.legal_entity_id, business_id: inv.business_id, lines: lines.filter((l) => ((l as { debit_minor?: number }).debit_minor ?? (l as { credit_minor?: number }).credit_minor ?? 0) > 0),
    });
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: credit ? 'finance.credit_note.issued' : 'finance.invoice.issued', targetType: 'invoice', targetId: id,
      detail: { number, total_minor: total, currency: inv.currency.trim(), original: inv.original_invoice_id } });
    return withBalance((await db.query(`${LIST_SQL} WHERE i.id = $2`, [INVOICE_PAID_STATES, id])).rows[0]);
  }));
}));

invoicesRouter.post('/finance/invoices/:id/void', requirePerm('finance.approve'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id); const p = P(req);
  const b = z.object({ reason: z.string().trim().min(3).max(300) }).strict().parse(req.body);
  res.json(await withTenant(p.tenantId, async (db) => {
    const inv = await invoiceOr404(db, id, true);
    await assertCanRead(db, p.userId, inv.legal_entity_id);
    if (inv.status !== 'issued') throw new AppError(409, 'invalid_state', inv.status === 'draft' ? 'Delete a draft instead of voiding it' : 'Already void');
    await assertCanPost(db, p.userId, inv.legal_entity_id);
    if ((await db.query(`SELECT 1 FROM payments WHERE invoice_id = $1 AND state NOT IN ('failed','reversed')`, [id])).rowCount)
      throw new AppError(409, 'has_payments', 'Payments are recorded against this invoice; issue a credit note instead of voiding it');
    if ((await db.query(`SELECT 1 FROM invoices WHERE original_invoice_id = $1 AND status = 'issued'`, [id])).rowCount)
      throw new AppError(409, 'has_credit_notes', 'Credit notes are issued against this invoice; void them first or keep the invoice');
    const entry = (await db.query(`SELECT id FROM journal_entries WHERE idempotency_key = $1`, [`invoice:${id}:issued`])).rows[0];
    if (entry) await reverseEntry(db, p, entry.id);
    await db.query(`UPDATE invoices SET status = 'void', voided_by = $2, voided_at = now(), void_reason = $3 WHERE id = $1`, [id, p.userId, b.reason]);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'finance.invoice.voided', targetType: 'invoice', targetId: id, detail: { number: inv.number, reason: b.reason } });
    return { ok: true, status: 'void' };
  }));
}));

// ───────────── PDF and email ─────────────
/** Issued: the stored PDF (exactly what was/will be sent). Draft: a preview marked DRAFT, not stored. */
invoicesRouter.get('/finance/invoices/:id/pdf', requirePerm('finance.read'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id); const p = P(req);
  const out = await withTenant(p.tenantId, async (db) => {
    const inv = await invoiceOr404(db, id);
    await assertCanRead(db, p.userId, inv.legal_entity_id);
    if (inv.status === 'draft') return { buf: await renderPdf(db, inv, {}, true), name: 'draft-preview.pdf' };
    const doc = await ensurePdf(db, p.tenantId, inv);
    const { buf } = await readDocument(db, doc.id);   // verifies the SHA-256 on read
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'finance.invoice.pdf_downloaded', targetType: 'invoice', targetId: id });
    return { buf, name: `${inv.number}.pdf` };
  });
  res.setHeader('Cache-Control', 'no-store');
  res.type('application/pdf').attachment(out.name).send(out.buf);
}));

/** Email a customer invoice or credit note with its stored PDF attached (through the configured mail server). */
invoicesRouter.post('/finance/invoices/:id/send', requirePerm('finance.post'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id); const p = P(req);
  const b = z.object({ to: z.string().trim().email().max(254).optional(), message: z.string().trim().max(1000).optional() }).strict().parse(req.body ?? {});
  const r = await withTenant(p.tenantId, async (db) => {
    const inv = await invoiceOr404(db, id);
    await assertCanRead(db, p.userId, inv.legal_entity_id);
    if (inv.direction !== 'receivable') throw new AppError(409, 'not_sendable', 'Supplier bills are not emailed; only customer invoices and credit notes');
    if (inv.status !== 'issued') throw new AppError(409, 'not_sendable', inv.status === 'draft' ? 'Issue the document before sending it' : 'A void document cannot be sent');
    await assertCanPost(db, p.userId, inv.legal_entity_id);
    const to = (b.to ?? inv.counterparty_email ?? '').toLowerCase();
    if (!to) throw badRequest('Add the customer\'s email address (or enter one to send to)');
    const doc = await ensurePdf(db, p.tenantId, inv);
    const e = (await db.query(`SELECT legal_name FROM legal_entities WHERE id = $1`, [inv.legal_entity_id])).rows[0];
    const brand = inv.business_id ? (await db.query(`SELECT name FROM businesses WHERE id = $1`, [inv.business_id])).rows[0]?.name : null;
    const from = brand ?? e.legal_name;
    const title = TITLES.receivable[inv.kind as 'invoice' | 'credit_note'];
    const amount = `${(Number(inv.total_minor) / 100).toFixed(2)} ${inv.currency.trim()}`;
    const due = await isoDay(db, inv.due_date);
    const body = [
      `Hello ${inv.counterparty_name},`, '',
      inv.kind === 'credit_note' ? `Please find attached credit note ${inv.number} from ${from} for ${amount}.` : `Please find attached invoice ${inv.number} from ${from} for ${amount}${due ? `, due ${due}` : ''}.`,
      ...(b.message ? ['', b.message] : []), '',
      `If you have any questions about this ${title.toLowerCase()}, simply reply to this email.`, '',
      `${from}${brand ? ` (${e.legal_name})` : ''}`,
    ].join('\n');
    const delivery = config.EXTERNAL_DELIVERY_ENABLED ? 'queued_external' : 'held_local';
    const o = (await db.query(
      `INSERT INTO outbox_messages (tenant_id, channel, recipient, subject, body_enc, delivery_status, lead_id, sent_by, invoice_id, attachment_document_id)
       VALUES ($1,'email',$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [p.tenantId, to, `${title} ${inv.number} from ${from}`, encrypt(body, `outbox:${to}`), delivery, inv.lead_id, p.userId, id, doc.id])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'finance.invoice.sent', targetType: 'invoice', targetId: id, detail: { to, outbox_id: o.id, delivery, document_sha256: doc.sha256 } });
    return { outbox_id: o.id as string, delivery, recipient: to, document_sha256: doc.sha256 };
  });
  kickDelivery();   // committed: attempt delivery now (the worker retries)
  res.status(202).json(r);
}));

// ───────────── receipts / bill payments ─────────────
/** Record money received (customer invoice) or paid (supplier bill): creates the linked payment and captures it. */
invoicesRouter.post('/finance/invoices/:id/payments', requirePerm('finance.post'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id); const p = P(req);
  const b = z.object({ amount_minor: z.number().int().positive().max(1e13), reference: z.string().trim().min(1).max(120), idempotency_key: z.string().min(8).max(120) }).strict().parse(req.body);
  res.status(201).json(await withTenant(p.tenantId, async (db) => {
    const inv = await invoiceOr404(db, id);
    await assertCanRead(db, p.userId, inv.legal_entity_id);
    const r = await createPayment(db, p, { reference: b.reference, direction: inv.direction === 'receivable' ? 'inbound' : 'outbound', amount_minor: b.amount_minor,
      currency: inv.currency.trim(), counterparty: inv.counterparty_name, idempotency_key: b.idempotency_key, invoice_id: id });
    if (!r.replayed) {
      const actor = { tenantId: p.tenantId, type: 'user' as const, id: p.userId, perms: p.permissions };
      await transitionPayment(db, actor, r.payment.id, 'authorized', { note: `Recorded against ${inv.number}` });
      await transitionPayment(db, actor, r.payment.id, 'captured', { note: `Recorded against ${inv.number}` });
    }
    const pay = (await db.query(`SELECT * FROM payments WHERE id = $1`, [r.payment.id])).rows[0];
    return { payment: pay, open_minor: await invoiceOpenAmount(db, id), replayed: r.replayed };
  }));
}));

// ───────────── aging ─────────────
/** Outstanding issued invoices by days past due, per legal entity and currency (never converted). */
invoicesRouter.get('/finance/aging', requirePerm('finance.read'), ah(async (req, res) => {
  const q = z.object({ direction: z.enum(['receivable', 'payable']).default('receivable'), as_of: isoDate.optional() }).parse(req.query); const p = P(req);
  res.json(await withTenant(p.tenantId, async (db) => {
    const s = await entityScope(db, p.userId);
    const asOf = q.as_of ?? (await db.query(`SELECT current_date::text d`)).rows[0].d;
    const rows = (await db.query(`${LIST_SQL}
      WHERE i.direction = $2 AND i.status = 'issued' AND i.kind = 'invoice' AND ($3::uuid[] IS NULL OR i.legal_entity_id = ANY($3::uuid[]))`,
      [INVOICE_PAID_STATES, q.direction, s ? [...s.read] : null])).rows.map(withBalance).filter((r) => r.open_minor > 0);
    const BUCKETS = ['current', '1_30', '31_60', '61_90', 'over_90'] as const;
    const days = (r: any) => (r.days_past_due as number);
    const dpd = (await db.query(`SELECT id, ($2::date - due_date) d FROM invoices WHERE id = ANY($1::uuid[])`, [rows.map((r) => r.id), asOf])).rows;
    const byId = new Map(dpd.map((x) => [x.id, x.d === null ? 0 : Number(x.d)]));
    const groups: Record<string, any> = {};
    for (const r of rows) {
      r.days_past_due = byId.get(r.id) ?? 0;
      const d = days(r); const bk = d <= 0 ? 'current' : d <= 30 ? '1_30' : d <= 60 ? '31_60' : d <= 90 ? '61_90' : 'over_90';
      const k = `${r.legal_entity_id}|${r.currency}`;
      const g = (groups[k] ??= { legal_entity_id: r.legal_entity_id, entity_name: r.entity_name, currency: r.currency, total_open_minor: 0, ...Object.fromEntries(BUCKETS.map((x) => [x, 0])), invoices: [] });
      g[bk] += r.open_minor; g.total_open_minor += r.open_minor;
      g.invoices.push({ id: r.id, number: r.number, counterparty_name: r.counterparty_name, due_date: r.due_date, days_past_due: d, open_minor: r.open_minor, bucket: bk });
    }
    return { direction: q.direction, as_of: asOf, buckets: BUCKETS, groups: Object.values(groups) };
  }));
}));
