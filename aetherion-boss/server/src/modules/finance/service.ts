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
  ['2000', 'Accounts Payable', 'liability'], ['2100', 'Payouts Payable', 'liability'],
  ['3000', "Owner's Equity", 'equity'], ['4000', 'Revenue', 'revenue'],
  ['5000', 'Operating Expenses', 'expense'], ['5100', 'Commissions Expense', 'expense'], ['5200', 'Refunds & Chargebacks', 'expense'],
] as const;

export async function ensureChart(db: Db, tenantId: string) {
  for (const [code, name, type] of DEFAULT_CHART) {
    await db.query(`INSERT INTO ledger_accounts (tenant_id, code, name, type) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, code) DO NOTHING`, [tenantId, code, name, type]);
  }
}

export interface LineIn { account_code: string; debit_minor?: number; credit_minor?: number }

export async function postEntry(db: Db, tenantId: string, actor: { type: 'user' | 'system' | 'agent'; id: string; userId?: string | null },
  input: { memo: string; period?: string; lines: LineIn[]; idempotency_key?: string; reversal_of?: string; approval_id?: string }) {
  if (input.idempotency_key) {
    const ex = await db.query(`SELECT id FROM journal_entries WHERE tenant_id = $1 AND idempotency_key = $2`, [tenantId, input.idempotency_key]);
    if (ex.rowCount) return { id: ex.rows[0].id as string, replayed: true };
  }
  if (input.lines.length < 2) throw badRequest('A journal entry needs at least two lines');
  const d = input.lines.reduce((s, l) => s + (l.debit_minor ?? 0), 0);
  const c = input.lines.reduce((s, l) => s + (l.credit_minor ?? 0), 0);
  if (d !== c || d <= 0) throw new AppError(422, 'unbalanced', `Debits (${d}) must equal credits (${c}) and be positive`);
  await ensureChart(db, tenantId);
  const period = input.period ?? new Date().toISOString().slice(0, 7);
  const e = await db.query(
    `INSERT INTO journal_entries (tenant_id, memo, period, reversal_of, idempotency_key, approval_id, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [tenantId, input.memo, period, input.reversal_of ?? null, input.idempotency_key ?? null, input.approval_id ?? null, actor.userId ?? null]);
  for (const l of input.lines) {
    const acc = await db.query(`SELECT id FROM ledger_accounts WHERE tenant_id = $1 AND code = $2`, [tenantId, l.account_code]);
    if (!acc.rowCount) throw badRequest(`Unknown account ${l.account_code}`);
    await db.query(`INSERT INTO journal_lines (tenant_id, entry_id, account_id, debit_minor, credit_minor) VALUES ($1,$2,$3,$4,$5)`,
      [tenantId, e.rows[0].id, acc.rows[0].id, l.debit_minor ?? 0, l.credit_minor ?? 0]);
  }
  await db.query('SET CONSTRAINTS journal_balanced IMMEDIATE'); // surface imbalance now, not at commit
  await audit(db, { tenantId, actorType: actor.type, actorId: actor.id, action: 'finance.journal.posted', targetType: 'journal_entry', targetId: e.rows[0].id, detail: { memo: input.memo, total_minor: d } });
  bus.publish({ tenantId, type: 'finance.posted', payload: { entry_id: e.rows[0].id, total_minor: d } });
  return { id: e.rows[0].id as string, replayed: false };
}

export async function reverseEntry(db: Db, p: Principal, entryId: string, approvalId?: string) {
  const lines = await db.query(
    `SELECT a.code, jl.debit_minor, jl.credit_minor, je.memo FROM journal_lines jl JOIN ledger_accounts a ON a.id = jl.account_id
      JOIN journal_entries je ON je.id = jl.entry_id WHERE jl.entry_id = $1`, [entryId]);
  if (!lines.rowCount) throw notFound('Journal entry not found');
  return postEntry(db, p.tenantId!, { type: 'user', id: p.userId, userId: p.userId }, {
    memo: `Reversal of: ${lines.rows[0].memo}`, reversal_of: entryId, approval_id: approvalId, idempotency_key: `reversal:${entryId}`,
    lines: lines.rows.map((l) => ({ account_code: l.code, debit_minor: l.credit_minor, credit_minor: l.debit_minor })),
  });
}

export async function balances(db: Db, tenantId: string) {
  const r = await db.query(
    `SELECT a.code, a.name, a.type, a.currency, coalesce(sum(jl.debit_minor),0)::bigint debit_minor, coalesce(sum(jl.credit_minor),0)::bigint credit_minor
       FROM ledger_accounts a LEFT JOIN journal_lines jl ON jl.account_id = a.id WHERE a.tenant_id = $1 GROUP BY a.id ORDER BY a.code`, [tenantId]);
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

export async function createPayment(db: Db, p: Principal, input: { reference: string; direction: 'inbound' | 'outbound'; amount_minor: number; currency: string; counterparty: string; idempotency_key: string }) {
  const ex = await db.query(`SELECT * FROM payments WHERE tenant_id = $1 AND idempotency_key = $2`, [p.tenantId, input.idempotency_key]);
  if (ex.rowCount) return { payment: ex.rows[0], replayed: true };
  // Never mix currencies in one set of books: a payment must be in the currency of the accounts it will post into.
  const cur = input.currency.toUpperCase();
  const books = [...new Set((await db.query(`SELECT currency FROM ledger_accounts WHERE code = ANY($1::text[])`, [PAYMENT_ACCOUNTS])).rows.map((r) => String(r.currency).trim()))];
  if (books.length && books.some((c) => c !== cur))
    throw new AppError(422, 'currency_not_supported', `This ledger keeps its books in ${books.join('/')}. A ${cur} payment cannot be posted into ${books.join('/')} accounts — record it in ${books[0]} or set up a ${cur} ledger first.`);
  const r = await db.query(
    `INSERT INTO payments (tenant_id, reference, direction, amount_minor, currency, counterparty, state, idempotency_key, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,'initiated',$7,$8) RETURNING *`,
    [p.tenantId, input.reference, input.direction, input.amount_minor, input.currency.toUpperCase(), input.counterparty, input.idempotency_key, p.userId]);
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
  const post = (memo: string, dr: string, cr: string) => postEntry(db, actor.tenantId, actorRef, { memo: `${memo} — ${pay.reference}`, idempotency_key: `payment:${paymentId}:${to}`, approval_id: opts.approvalId,
    lines: [{ account_code: dr, debit_minor: amt }, { account_code: cr, credit_minor: amt }] });
  if (pay.direction === 'inbound' && to === 'captured') await post('Payment captured', '1100', '4000');
  if (pay.direction === 'inbound' && to === 'settled') await post('Payment settled', '1000', '1100');
  if (pay.direction === 'inbound' && to === 'refunded') await post('Refund recorded', '5200', pay.state === 'captured' ? '1100' : '1000');
  if (pay.direction === 'inbound' && to === 'chargeback') await post('Chargeback recorded', '5200', '1000');
  if (pay.direction === 'outbound' && to === 'captured') await post('Payable recognised', '5000', '2100');
  if (pay.direction === 'outbound' && to === 'paid_out') await post('Payout recorded', '2100', '1000');
  await audit(db, { tenantId: actor.tenantId, actorType: actor.type, actorId: actor.id, action: 'finance.payment.transition', targetType: 'payment', targetId: paymentId, detail: { from: pay.state, to, approval_id: opts.approvalId } });
  bus.publish({ tenantId: actor.tenantId, type: 'payment.event', payload: { state: to, amount_minor: amt } });
  return { state: to };
}

/** Reconciliation: every payment state that should have a ledger posting must have exactly that posting. */
export async function reconciliation(db: Db, tenantId: string) {
  const expected: Record<string, string[]> = { inbound: ['captured', 'settled', 'refunded', 'chargeback'], outbound: ['captured', 'paid_out'] };
  const ev = await db.query(`SELECT pe.payment_id, pe.to_state, p.direction, p.reference, p.amount_minor FROM payment_events pe JOIN payments p ON p.id = pe.payment_id WHERE pe.tenant_id = $1`, [tenantId]);
  const keys = new Set((await db.query(`SELECT idempotency_key FROM journal_entries WHERE tenant_id = $1 AND idempotency_key LIKE 'payment:%'`, [tenantId])).rows.map((r) => r.idempotency_key));
  const missing = ev.rows.filter((e) => expected[e.direction].includes(e.to_state) && !keys.has(`payment:${e.payment_id}:${e.to_state}`));
  const tb = await db.query(`SELECT coalesce(sum(debit_minor),0)::bigint d, coalesce(sum(credit_minor),0)::bigint c FROM journal_lines WHERE tenant_id = $1`, [tenantId]);
  return { trial_balance_balanced: tb.rows[0].d === tb.rows[0].c, total_debits_minor: tb.rows[0].d, total_credits_minor: tb.rows[0].c, payment_events_checked: ev.rowCount, missing_postings: missing };
}
