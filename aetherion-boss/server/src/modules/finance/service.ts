/**
 * Native financial operations. These are INTERNAL records: no money moves through any bank or card
 * network. payments.external_network = 'none' marks that explicitly; the UI shows it.
 */
import type { Db } from '../../db/pool.js';
import { AppError, badRequest, notFound } from '../../lib/errors.js';
import { audit } from '../../sentinel/audit.js';
import { bus } from '../../events/bus.js';
import { hasPerm } from '../../auth/permissions.js';
import type { Principal } from '../../auth/service.js';

export const DEFAULT_CHART = [
  ['1000', 'Cash (internal record)', 'asset'], ['1100', 'Accounts Receivable', 'asset'],
  ['2000', 'Accounts Payable', 'liability'], ['2100', 'Payouts Payable', 'liability'], ['2200', 'Sales Tax Payable', 'liability'],
  ['3000', "Owner's Equity", 'equity'], ['4000', 'Revenue', 'revenue'],
  ['5000', 'Operating Expenses', 'expense'], ['5100', 'Commissions Expense', 'expense'], ['5200', 'Refunds & Chargebacks', 'expense'],
] as const;

/** Books: each legal entity has its own chart of accounts in its functional currency; entityId null = the tenant's
 *  general book (records not yet attributed to an entity). The database refuses a journal line in another book. */
export async function ensureChart(db: Db, tenantId: string, entityId: string | null = null) {
  const currency = entityId
    ? (await db.query(`SELECT functional_currency FROM legal_entities WHERE id = $1`, [entityId])).rows[0]?.functional_currency
    : 'USD';
  if (!currency) throw notFound('Legal entity not found');
  for (const [code, name, type] of DEFAULT_CHART) {
    await db.query(
      `INSERT INTO ledger_accounts (tenant_id, legal_entity_id, code, name, type, currency)
       SELECT $1, $2, $3, $4, $5, $6 WHERE NOT EXISTS (SELECT 1 FROM ledger_accounts WHERE tenant_id = $1 AND legal_entity_id IS NOT DISTINCT FROM $2 AND code = $3)
       ON CONFLICT DO NOTHING`,
      [tenantId, entityId, code, name, type, currency]);
  }
}

export interface LineIn { account_code: string; debit_minor?: number; credit_minor?: number }

/** Entity-scoped finance access. null = unrestricted (no active grants: the role's permissions apply tenant-wide).
 *  Otherwise the user may read only the granted entities' books and post only where access = 'post'; the
 *  unattributed general book is out of scope for restricted users. */
export type EntityScope = { read: Set<string>; post: Set<string> } | null;
export async function entityScope(db: Db, userId: string): Promise<EntityScope> {
  const rows = (await db.query(`SELECT legal_entity_id, access FROM entity_access_grants WHERE user_id = $1 AND revoked_at IS NULL`, [userId])).rows;
  if (!rows.length) return null;
  return { read: new Set(rows.map((r) => r.legal_entity_id)), post: new Set(rows.filter((r) => r.access === 'post').map((r) => r.legal_entity_id)) };
}
export async function assertCanPost(db: Db, userId: string, entityId: string | null) {
  const s = await entityScope(db, userId);
  if (s && (!entityId || !s.post.has(entityId)))
    throw new AppError(403, 'entity_scope', entityId ? 'Your finance access does not allow posting in this legal entity\'s books' : 'Your finance access is limited to specific legal entities; the general book is outside it');
}

export async function postEntry(db: Db, tenantId: string, actor: { type: 'user' | 'system' | 'agent'; id: string; userId?: string | null },
  input: { memo: string; period?: string; lines: LineIn[]; idempotency_key?: string; reversal_of?: string; approval_id?: string; entity_id?: string | null; business_id?: string | null }) {
  const entityId = input.entity_id ?? null;
  if (actor.type === 'user' && actor.userId) await assertCanPost(db, actor.userId, entityId);
  if (input.idempotency_key) {
    const ex = await db.query(`SELECT id FROM journal_entries WHERE tenant_id = $1 AND idempotency_key = $2`, [tenantId, input.idempotency_key]);
    if (ex.rowCount) return { id: ex.rows[0].id as string, replayed: true };
  }
  if (input.lines.length < 2) throw badRequest('A journal entry needs at least two lines');
  const d = input.lines.reduce((s, l) => s + (l.debit_minor ?? 0), 0);
  const c = input.lines.reduce((s, l) => s + (l.credit_minor ?? 0), 0);
  if (d !== c || d <= 0) throw new AppError(422, 'unbalanced', `Debits (${d}) must equal credits (${c}) and be positive`);
  await ensureChart(db, tenantId, entityId);
  const period = input.period ?? new Date().toISOString().slice(0, 7);
  const e = await db.query(
    `INSERT INTO journal_entries (tenant_id, legal_entity_id, business_id, memo, period, reversal_of, idempotency_key, approval_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [tenantId, entityId, input.business_id ?? null, input.memo, period, input.reversal_of ?? null, input.idempotency_key ?? null, input.approval_id ?? null, actor.userId ?? null]);
  for (const l of input.lines) {
    const acc = await db.query(`SELECT id FROM ledger_accounts WHERE tenant_id = $1 AND legal_entity_id IS NOT DISTINCT FROM $3 AND code = $2`, [tenantId, l.account_code, entityId]);
    if (!acc.rowCount) throw badRequest(`Unknown account ${l.account_code}`);
    await db.query(`INSERT INTO journal_lines (tenant_id, entry_id, account_id, debit_minor, credit_minor) VALUES ($1,$2,$3,$4,$5)`,
      [tenantId, e.rows[0].id, acc.rows[0].id, l.debit_minor ?? 0, l.credit_minor ?? 0]);
  }
  await db.query('SET CONSTRAINTS journal_balanced IMMEDIATE'); // surface imbalance now, not at commit
  await audit(db, { tenantId, actorType: actor.type, actorId: actor.id, action: 'finance.journal.posted', targetType: 'journal_entry', targetId: e.rows[0].id, detail: { memo: input.memo, total_minor: d, legal_entity_id: entityId } });
  bus.publish({ tenantId, type: 'finance.posted', payload: { entry_id: e.rows[0].id, total_minor: d } });
  return { id: e.rows[0].id as string, replayed: false };
}

export async function reverseEntry(db: Db, p: Principal, entryId: string, approvalId?: string) {
  const lines = await db.query(
    `SELECT a.code, jl.debit_minor, jl.credit_minor, je.memo, je.legal_entity_id, je.business_id FROM journal_lines jl JOIN ledger_accounts a ON a.id = jl.account_id
      JOIN journal_entries je ON je.id = jl.entry_id WHERE jl.entry_id = $1`, [entryId]);
  if (!lines.rowCount) throw notFound('Journal entry not found');
  return postEntry(db, p.tenantId!, { type: 'user', id: p.userId, userId: p.userId }, {
    memo: `Reversal of: ${lines.rows[0].memo}`, reversal_of: entryId, approval_id: approvalId, idempotency_key: `reversal:${entryId}`, entity_id: lines.rows[0].legal_entity_id, business_id: lines.rows[0].business_id,
    lines: lines.rows.map((l) => ({ account_code: l.code, debit_minor: l.credit_minor, credit_minor: l.debit_minor })),
  });
}

/** Account balances of ONE book: a legal entity's, or (entityId null) the tenant's general book. Books are never mixed. */
export async function balances(db: Db, tenantId: string, entityId: string | null = null) {
  const r = await db.query(
    `SELECT a.code, a.name, a.type, a.currency, coalesce(sum(jl.debit_minor),0)::bigint debit_minor, coalesce(sum(jl.credit_minor),0)::bigint credit_minor
       FROM ledger_accounts a LEFT JOIN journal_lines jl ON jl.account_id = a.id
      WHERE a.tenant_id = $1 AND a.legal_entity_id IS NOT DISTINCT FROM $2 GROUP BY a.id ORDER BY a.code`, [tenantId, entityId]);
  return r.rows.map((x) => ({ ...x, balance_minor: ['asset', 'expense'].includes(x.type) ? x.debit_minor - x.credit_minor : x.credit_minor - x.debit_minor }));
}

// ───────────── Payments state machine ─────────────
export const TRANSITIONS: Record<string, string[]> = {
  initiated: ['authorized', 'failed'],
  authorized: ['captured', 'failed', 'reversed'],
  captured: ['settled', 'refunded', 'disputed', 'reversed'],
  settled: ['paid_out', 'refunded', 'disputed', 'reconciled'],
  paid_out: ['reconciled'],
  disputed: ['chargeback', 'settled'],
  chargeback: ['reconciled'],
  refunded: ['reconciled'], reversed: ['reconciled'],
  reconciled: [], failed: [],
};
export const APPROVAL_REQUIRED = new Set(['refunded', 'reversed', 'paid_out']);
/** Accounts the payment state machine posts into (see transitionPayment). */
const PAYMENT_ACCOUNTS = ['1000', '1100', '2100', '4000', '5000', '5200'];

export interface PaymentIn {
  reference: string; direction: 'inbound' | 'outbound'; amount_minor: number; currency: string; counterparty: string; idempotency_key: string;
  /** Book the payment belongs to: explicit, or derived from the business (brand) it was for. Both given → must agree. */
  legal_entity_id?: string | null; business_id?: string | null;
  /** Intercompany: the other legal entity of this tenant on the other side of the payment. */
  counterparty_entity_id?: string | null;
  /** Receipt / bill payment: the issued invoice this payment settles (entity, currency and direction follow it). */
  invoice_id?: string | null;
}

/** Open amount of an issued invoice: total − issued credit notes − payments received/paid − payments still in progress. */
export async function invoiceOpenAmount(db: Db, invoiceId: string) {
  const r = (await db.query(
    `SELECT i.total_minor
            - coalesce((SELECT sum(c.total_minor) FROM invoices c WHERE c.original_invoice_id = i.id AND c.status = 'issued'), 0)
            - coalesce((SELECT sum(p.amount_minor) FROM payments p WHERE p.invoice_id = i.id AND p.state = ANY($2::text[])), 0) AS open_minor
       FROM invoices i WHERE i.id = $1`, [invoiceId, [...INVOICE_PAID_STATES, ...INVOICE_PENDING_STATES]])).rows[0];
  return Number(r?.open_minor ?? 0);
}

/** Payment states that count as money received/paid against an invoice (a chargeback re-opens the amount). */
export const INVOICE_PAID_STATES = ['captured', 'settled', 'paid_out', 'disputed', 'reconciled'];
/** States still in progress: they reserve part of the open balance so it cannot be collected twice. */
const INVOICE_PENDING_STATES = ['initiated', 'authorized'];

export async function createPayment(db: Db, p: Principal, input: PaymentIn) {
  const ex = await db.query(`SELECT * FROM payments WHERE tenant_id = $1 AND idempotency_key = $2`, [p.tenantId, input.idempotency_key]);
  if (ex.rowCount) return { payment: ex.rows[0], replayed: true };
  if (input.invoice_id) {
    // A receipt or bill payment follows its invoice: same book, currency and brand; the right direction; within the open balance.
    const inv = (await db.query(`SELECT * FROM invoices WHERE id = $1 FOR UPDATE`, [input.invoice_id])).rows[0];
    if (!inv) throw badRequest('Invoice not found in this tenant');
    if (inv.status !== 'issued' || inv.kind !== 'invoice') throw new AppError(409, 'invoice_not_open', 'Payments can only be recorded against an issued invoice');
    const dir = inv.direction === 'receivable' ? 'inbound' : 'outbound';
    if (input.direction !== dir) throw badRequest(`A payment against this ${inv.direction === 'receivable' ? 'customer invoice' : 'supplier bill'} must be ${dir}`);
    if (input.legal_entity_id && input.legal_entity_id !== inv.legal_entity_id) throw new AppError(409, 'entity_mismatch', 'The payment must be recorded in the invoice\'s legal entity');
    const open = await invoiceOpenAmount(db, inv.id);
    if (input.amount_minor > open) throw new AppError(422, 'exceeds_balance', `The amount exceeds the open balance of this invoice (${(open / 100).toFixed(2)} ${inv.currency.trim()})`);
    input = { ...input, legal_entity_id: inv.legal_entity_id, business_id: input.business_id ?? inv.business_id, counterparty_entity_id: null };
  }
  // Which legal entity's books: explicit, or the operating entity of the business. Never inferred from names.
  let entityId = input.legal_entity_id ?? null;
  if (input.business_id) {
    const biz = (await db.query(`SELECT legal_entity_id FROM businesses WHERE id = $1`, [input.business_id])).rows[0];
    if (!biz) throw badRequest('Business not found in this tenant');
    if (entityId && biz.legal_entity_id && biz.legal_entity_id !== entityId) throw new AppError(409, 'entity_mismatch', 'This business is operated by a different legal entity than the one selected');
    entityId = entityId ?? biz.legal_entity_id ?? null;
  }
  await assertCanPost(db, p.userId, entityId);   // entity-scoped users: only their granted books, never the general book
  if (entityId) {
    const ent = (await db.query(`SELECT status FROM legal_entities WHERE id = $1`, [entityId])).rows[0];
    if (!ent) throw badRequest('Legal entity not found in this tenant');
    if (ent.status !== 'active') throw new AppError(409, 'entity_inactive', 'This legal entity is inactive and cannot record new payments');
  }
  if (input.counterparty_entity_id) {
    if (input.counterparty_entity_id === entityId) throw badRequest('An intercompany payment needs two different legal entities');
    if (!(await db.query(`SELECT 1 FROM legal_entities WHERE id = $1`, [input.counterparty_entity_id])).rowCount) throw badRequest('Counterparty entity not found in this tenant');
  }
  // Never mix currencies in one set of books: a payment must be in the currency of the book it will post into.
  const cur = input.currency.toUpperCase();
  const bookCurrency = entityId ? (await db.query(`SELECT functional_currency FROM legal_entities WHERE id = $1`, [entityId])).rows[0].functional_currency.trim() : null;
  const books = bookCurrency ? [bookCurrency]
    : [...new Set((await db.query(`SELECT currency FROM ledger_accounts WHERE legal_entity_id IS NULL AND code = ANY($1::text[])`, [PAYMENT_ACCOUNTS])).rows.map((r) => String(r.currency).trim()))];
  if (books.length && books.some((c) => c !== cur))
    throw new AppError(422, 'currency_not_supported', `${bookCurrency ? 'This legal entity keeps its books' : 'This ledger keeps its books'} in ${books.join('/')}. A ${cur} payment cannot be posted into ${books.join('/')} accounts — record it in ${books[0]} or use an entity whose books are in ${cur}.`);
  const r = await db.query(
    `INSERT INTO payments (tenant_id, reference, direction, amount_minor, currency, counterparty, state, idempotency_key, created_by, legal_entity_id, business_id, counterparty_entity_id, invoice_id)
     VALUES ($1,$2,$3,$4,$5,$6,'initiated',$7,$8,$9,$10,$11,$12) RETURNING *`,
    [p.tenantId, input.reference, input.direction, input.amount_minor, cur, input.counterparty, input.idempotency_key, p.userId, entityId, input.business_id ?? null, input.counterparty_entity_id ?? null, input.invoice_id ?? null]);
  await db.query(`INSERT INTO payment_events (tenant_id, payment_id, from_state, to_state, actor_type, actor_id, note) VALUES ($1,$2,NULL,'initiated','user',$3,'recorded')`, [p.tenantId, r.rows[0].id, p.userId]);
  await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'finance.payment.initiated', targetType: 'payment', targetId: r.rows[0].id, detail: { amount_minor: input.amount_minor, currency: input.currency } });
  bus.publish({ tenantId: p.tenantId, type: 'payment.event', payload: { state: 'initiated', amount_minor: input.amount_minor } });
  return { payment: r.rows[0], replayed: false };
}

/** Transition a payment. Refund / reversal / payout need finance.approve or an approved approval. */
export async function transitionPayment(db: Db, actor: { tenantId: string; type: 'user' | 'agent'; id: string; perms: Set<string> },
  paymentId: string, to: string, opts: { note?: string; approvalId?: string } = {}) {
  const pay = (await db.query(`SELECT * FROM payments WHERE id = $1 FOR UPDATE`, [paymentId])).rows[0];
  if (!pay) throw notFound('Payment not found');
  if (!TRANSITIONS[pay.state]?.includes(to)) throw new AppError(422, 'invalid_transition', `Cannot move payment from ${pay.state} to ${to}`);
  if (pay.invoice_id && to === 'refunded') throw new AppError(409, 'use_credit_note', 'This payment settles an invoice: issue a credit note against the invoice instead of refunding the payment');
  if (actor.type === 'user') await assertCanPost(db, actor.id, pay.legal_entity_id);
  if (APPROVAL_REQUIRED.has(to)) {
    let approved = false;
    if (opts.approvalId) {
      const a = await db.query(`SELECT status, payload FROM approvals WHERE id = $1`, [opts.approvalId]);
      const pl = a.rows[0]?.payload ?? {};
      approved = a.rows[0]?.status === 'approved' && (pl.payment_id === paymentId || pl.input?.payment_id === paymentId);
    }
    if (!approved && !(actor.type === 'user' && hasPerm(actor.perms, 'finance.approve'))) {
      const a = await db.query(
        `INSERT INTO approvals (tenant_id, kind, requested_by_type, requested_by, summary, payload) VALUES ($1,'finance.payment',$2,$3,$4,$5) RETURNING id`,
        [actor.tenantId, actor.type, actor.id, `${to} ${pay.amount_minor / 100} ${pay.currency} — ${pay.reference}`, JSON.stringify({ payment_id: paymentId, to, note: opts.note ?? null })]);
      bus.publish({ tenantId: actor.tenantId, type: 'approval.requested', payload: { kind: 'finance.payment', to } });
      return { pending_approval: a.rows[0].id as string };
    }
  }
  await db.query(`UPDATE payments SET state = $2, updated_at = now() WHERE id = $1`, [paymentId, to]);
  await db.query(`INSERT INTO payment_events (tenant_id, payment_id, from_state, to_state, actor_type, actor_id, approval_id, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [actor.tenantId, paymentId, pay.state, to, actor.type, actor.id, opts.approvalId ?? null, opts.note ?? null]);
  // Ledger recognition of internal records (idempotent per payment+state)
  const amt = Number(pay.amount_minor); const actorRef = { type: actor.type, id: actor.id, userId: actor.type === 'user' ? actor.id : null } as const;
  const post = (memo: string, dr: string, cr: string) => postEntry(db, actor.tenantId, actorRef, { memo: `${memo} — ${pay.reference}`, idempotency_key: `payment:${paymentId}:${to}`, approval_id: opts.approvalId, entity_id: pay.legal_entity_id, business_id: pay.business_id,
    lines: [{ account_code: dr, debit_minor: amt }, { account_code: cr, credit_minor: amt }] });
  if (pay.invoice_id) {
    // Invoice-linked: revenue/expense was recognised when the invoice was issued; payments only move AR/AP and cash.
    if (pay.direction === 'inbound' && to === 'settled') await post('Invoice receipt settled', '1000', '1100');
    // Cash was booked only if the receipt settled; a chargeback before settlement simply re-opens the invoice.
    if (pay.direction === 'inbound' && to === 'chargeback' && (await db.query(`SELECT 1 FROM payment_events WHERE payment_id = $1 AND to_state = 'settled'`, [paymentId])).rowCount)
      await post('Invoice receipt charged back (amount re-opened)', '1100', '1000');
    if (pay.direction === 'outbound' && to === 'captured') await post('Bill payment approved', '2000', '2100');
    if (pay.direction === 'outbound' && to === 'paid_out') await post('Bill payment paid out', '2100', '1000');
  } else {
    if (pay.direction === 'inbound' && to === 'captured') await post('Payment captured', '1100', '4000');
    if (pay.direction === 'inbound' && to === 'settled') await post('Payment settled', '1000', '1100');
    if (pay.direction === 'inbound' && to === 'refunded') await post('Refund recorded', '5200', pay.state === 'captured' ? '1100' : '1000');
    if (pay.direction === 'inbound' && to === 'chargeback') await post('Chargeback recorded', '5200', '1000');
    if (pay.direction === 'outbound' && to === 'captured') await post('Payable recognised', '5000', '2100');
    if (pay.direction === 'outbound' && to === 'paid_out') await post('Payout recorded', '2100', '1000');
  }
  await audit(db, { tenantId: actor.tenantId, actorType: actor.type, actorId: actor.id, action: 'finance.payment.transition', targetType: 'payment', targetId: paymentId, detail: { from: pay.state, to, approval_id: opts.approvalId } });
  bus.publish({ tenantId: actor.tenantId, type: 'payment.event', payload: { state: to, amount_minor: amt } });
  return { state: to };
}

/** Reconciliation: every payment state that should have a ledger posting must have exactly that posting. */
export async function reconciliation(db: Db, tenantId: string) {
  const expected: Record<string, string[]> = { inbound: ['captured', 'settled', 'refunded', 'chargeback'], outbound: ['captured', 'paid_out'] };
  const expectedInvoice: Record<string, string[]> = { inbound: ['settled', 'chargeback'], outbound: ['captured', 'paid_out'] };   // see transitionPayment
  const ev = await db.query(`SELECT pe.payment_id, pe.to_state, p.direction, p.reference, p.amount_minor, p.invoice_id FROM payment_events pe JOIN payments p ON p.id = pe.payment_id WHERE pe.tenant_id = $1`, [tenantId]);
  const keys = new Set((await db.query(`SELECT idempotency_key FROM journal_entries WHERE tenant_id = $1 AND idempotency_key LIKE 'payment:%'`, [tenantId])).rows.map((r) => r.idempotency_key));
  const settled = new Set(ev.rows.filter((e) => e.to_state === 'settled').map((e) => e.payment_id));
  const missing = ev.rows.filter((e) => (e.invoice_id ? expectedInvoice : expected)[e.direction].includes(e.to_state)
    && !(e.invoice_id && e.to_state === 'chargeback' && !settled.has(e.payment_id))   // invoice chargeback before settlement posts nothing
    && !keys.has(`payment:${e.payment_id}:${e.to_state}`));
  const tb = await db.query(`SELECT coalesce(sum(debit_minor),0)::bigint d, coalesce(sum(credit_minor),0)::bigint c FROM journal_lines WHERE tenant_id = $1`, [tenantId]);
  // Each book must balance on its own (a balanced total could hide offsetting errors between entities).
  const perBook = (await db.query(
    `SELECT je.legal_entity_id, coalesce(sum(jl.debit_minor),0)::bigint d, coalesce(sum(jl.credit_minor),0)::bigint c
       FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id WHERE jl.tenant_id = $1 GROUP BY je.legal_entity_id`, [tenantId])).rows
    .map((b) => ({ legal_entity_id: b.legal_entity_id, balanced: b.d === b.c, debits_minor: b.d, credits_minor: b.c }));
  return { trial_balance_balanced: tb.rows[0].d === tb.rows[0].c && perBook.every((b) => b.balanced), total_debits_minor: tb.rows[0].d, total_credits_minor: tb.rows[0].c, books: perBook, payment_events_checked: ev.rowCount, missing_postings: missing };
}
