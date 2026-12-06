/**
 * Legal Entity and Portfolio Architecture (blueprint §2.2, §2.3, §5, §7.2).
 *
 * - Legal entities are configured explicitly (legal name, form, jurisdiction, functional currency); nothing is inferred
 *   from brand names. Tax IDs are encrypted; only the last 4 characters are ever listed; full reveal is audited.
 * - Ownership/control/management relationships carry effective dates, are never deleted (they are ended), and the
 *   database refuses cycles and >100 % ownership.
 * - Business identities (brands) are assigned to their operating entity explicitly; re-assignment never moves past
 *   payments or journal entries (they stay in the book they were recorded in).
 * - Each entity has its own book (chart of accounts in its functional currency). The consolidated portfolio report is a
 *   derived, read-only view: per currency (no conversion), intercompany amounts listed and NOT eliminated.
 * Configuration needs tenant.manage; books and reports need finance.read. Tenant RLS applies to every query.
 */
import { Router } from 'express';
import { z } from 'zod';
import { ah, AppError, badRequest, forbidden, notFound } from '../lib/errors.js';
import { hasPerm, type Permission } from '../auth/permissions.js';
import { requirePerm, requireTenant } from '../auth/service.js';
import { withTenant, type Db } from '../db/pool.js';
import { audit } from '../sentinel/audit.js';
import { encrypt, decrypt } from '../sentinel/crypto.js';
import { balances, ensureChart, entityScope } from './finance/service.js';

export const portfolioRouter = Router();
portfolioRouter.use('/portfolio', requireTenant);

const LEGAL_FORMS = ['llc', 'corporation', 's_corporation', 'partnership', 'sole_proprietorship', 'nonprofit', 'trust', 'other'] as const;
const uuid = z.string().uuid();
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const entityIn = z.object({
  legal_name: z.string().trim().min(2).max(200),
  legal_form: z.enum(LEGAL_FORMS),
  jurisdiction_country: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/, 'two-letter country code, e.g. US'),
  jurisdiction_region: z.string().trim().max(60).nullish(),
  registration_number: z.string().trim().max(60).nullish(),
  tax_id: z.string().trim().regex(/^[0-9A-Za-z-]{4,20}$/, '4–20 letters, digits or dashes').nullish(),
  functional_currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, 'ISO currency code, e.g. USD'),
  fiscal_year_start_month: z.number().int().min(1).max(12).default(1),
  notes: z.string().trim().max(2000).nullish(),
}).strict();
const last4 = (taxId: string) => taxId.replace(/[^0-9A-Za-z]/g, '').slice(-4);
const P = (req: any) => req.principal!;

/** Public shape: the encrypted tax ID never leaves the server; only its last 4 characters. */
const shape = (e: any) => { const { tax_id_enc: _t, ...rest } = e; return { ...rest, tax_id_masked: e.tax_id_last4 ? `•••• ${e.tax_id_last4}` : null }; };

async function entityOr404(db: Db, id: string) {
  const e = (await db.query(`SELECT * FROM legal_entities WHERE id = $1`, [id])).rows[0];
  if (!e) throw notFound('Legal entity not found');
  return e;
}

/** Minimal list for choosing a book when recording payments (no tax or registration data). */
portfolioRouter.get('/portfolio/entity-options', ah(async (req, res) => {
  const p = P(req);
  if (!['finance.read', 'finance.post', 'tenant.manage'].some((x) => hasPerm(p.permissions, x as Permission))) throw forbidden('Missing permission: finance.read');
  res.json(await withTenant(p.tenantId, async (db) => {
    const s = await entityScope(db, p.userId);
    return (await db.query(`SELECT id, legal_name, trim(functional_currency) functional_currency, status FROM legal_entities
      WHERE ($1::uuid[] IS NULL OR id = ANY($1::uuid[])) ORDER BY legal_name`, [s ? [...s.read] : null])).rows
      .map((e) => ({ ...e, can_post: hasPerm(p.permissions, 'finance.post') && (!s || s.post.has(e.id)) }));   // role AND grant scope
  }));
}));

// ───────────── entity-scoped finance access (accountants, auditors, entity staff) ─────────────
portfolioRouter.get('/portfolio/access', requirePerm('tenant.manage'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId, async (db) => (await db.query(
    `SELECT g.*, u.display_name user_name, u.email user_email, e.legal_name entity_name, gb.display_name granted_by_name, rb.display_name revoked_by_name
       FROM entity_access_grants g JOIN users u ON u.id = g.user_id JOIN legal_entities e ON e.id = g.legal_entity_id
       LEFT JOIN users gb ON gb.id = g.granted_by LEFT JOIN users rb ON rb.id = g.revoked_by
      ORDER BY g.revoked_at NULLS FIRST, u.display_name, e.legal_name`)).rows));
}));

portfolioRouter.post('/portfolio/access', requirePerm('tenant.manage'), ah(async (req, res) => {
  const b = z.object({ user_id: uuid, legal_entity_id: uuid, access: z.enum(['read', 'post']), purpose: z.string().trim().min(3).max(300) }).strict().parse(req.body); const p = P(req);
  res.status(201).json(await withTenant(p.tenantId, async (db) => {
    const u = (await db.query(`SELECT id, display_name FROM users WHERE id = $1 AND tenant_id = $2 AND status = 'active'`, [b.user_id, p.tenantId])).rows[0];
    if (!u) throw notFound('Active user not found in this tenant');
    if (u.id === p.userId) throw badRequest('You cannot change your own finance access');
    const e = await entityOr404(db, b.legal_entity_id);
    if ((await db.query(`SELECT 1 FROM entity_access_grants WHERE user_id = $1 AND legal_entity_id = $2 AND revoked_at IS NULL`, [b.user_id, b.legal_entity_id])).rowCount)
      throw new AppError(409, 'duplicate', 'This user already has access to this entity; revoke it first to change it');
    const g = (await db.query(`INSERT INTO entity_access_grants (tenant_id, user_id, legal_entity_id, access, purpose, granted_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [p.tenantId, b.user_id, b.legal_entity_id, b.access, b.purpose, p.userId])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'portfolio.access.granted', targetType: 'entity_access_grant', targetId: g.id,
      detail: { user: u.display_name, entity: e.legal_name, access: b.access, purpose: b.purpose } });
    return g;
  }));
}));

portfolioRouter.post('/portfolio/access/:id/revoke', requirePerm('tenant.manage'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id); const p = P(req);
  res.json(await withTenant(p.tenantId, async (db) => {
    const g = (await db.query(`UPDATE entity_access_grants SET revoked_at = now(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING *`, [id, p.userId])).rows[0];
    if (!g) throw notFound('Active grant not found');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'portfolio.access.revoked', targetType: 'entity_access_grant', targetId: id });
    return g;
  }));
}));

// ───────────── legal entities ─────────────
portfolioRouter.get('/portfolio/entities', requirePerm('tenant.manage'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId, async (db) => {
    const rows = (await db.query(
      `SELECT e.*,
              (SELECT coalesce(json_agg(json_build_object('id', b.id, 'name', b.name, 'vertical', b.vertical) ORDER BY b.name), '[]') FROM businesses b WHERE b.legal_entity_id = e.id) brands,
              (SELECT count(*)::int FROM journal_entries j WHERE j.legal_entity_id = e.id) journal_entries,
              (SELECT count(*)::int FROM payments p WHERE p.legal_entity_id = e.id) payments
         FROM legal_entities e ORDER BY e.legal_name`)).rows;
    return rows.map(shape);
  }));
}));

portfolioRouter.post('/portfolio/entities', requirePerm('tenant.manage'), ah(async (req, res) => {
  const b = entityIn.parse(req.body); const p = P(req);
  res.status(201).json(await withTenant(p.tenantId, async (db) => {
    if ((await db.query(`SELECT 1 FROM legal_entities WHERE lower(legal_name) = lower($1)`, [b.legal_name])).rowCount) throw new AppError(409, 'duplicate', 'A legal entity with this name already exists');
    const e = (await db.query(
      `INSERT INTO legal_entities (tenant_id, legal_name, legal_form, jurisdiction_country, jurisdiction_region, registration_number, tax_id_last4, functional_currency, fiscal_year_start_month, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [p.tenantId, b.legal_name, b.legal_form, b.jurisdiction_country, b.jurisdiction_region ?? null, b.registration_number ?? null, b.tax_id ? last4(b.tax_id) : null,
        b.functional_currency, b.fiscal_year_start_month, b.notes ?? null, p.userId])).rows[0];
    if (b.tax_id) await db.query(`UPDATE legal_entities SET tax_id_enc = $2 WHERE id = $1`, [e.id, encrypt(b.tax_id, `taxid:${e.id}`)]);
    await ensureChart(db, p.tenantId, e.id);   // the entity's own book, in its functional currency
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'portfolio.entity.created', targetType: 'legal_entity', targetId: e.id,
      detail: { legal_name: b.legal_name, legal_form: b.legal_form, jurisdiction: `${b.jurisdiction_country}${b.jurisdiction_region ? `-${b.jurisdiction_region}` : ''}`, functional_currency: b.functional_currency, tax_id_recorded: !!b.tax_id } });
    return shape((await db.query(`SELECT * FROM legal_entities WHERE id = $1`, [e.id])).rows[0]);
  }));
}));

portfolioRouter.patch('/portfolio/entities/:id', requirePerm('tenant.manage'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id); const p = P(req);
  const b = entityIn.partial().extend({ status: z.enum(['active', 'inactive']).optional() }).strict().parse(req.body);
  res.json(await withTenant(p.tenantId, async (db) => {
    const before = await entityOr404(db, id);
    if (b.functional_currency && b.functional_currency !== before.functional_currency.trim()) {
      const used = (await db.query(`SELECT count(*)::int n FROM journal_entries WHERE legal_entity_id = $1`, [id])).rows[0].n;
      if (used) throw new AppError(409, 'currency_locked', 'The functional currency cannot change after journal entries exist in this entity\'s book');
      await db.query(`UPDATE ledger_accounts SET currency = $2 WHERE legal_entity_id = $1`, [id, b.functional_currency]);
    }
    if (b.legal_name && (await db.query(`SELECT 1 FROM legal_entities WHERE lower(legal_name) = lower($1) AND id <> $2`, [b.legal_name, id])).rowCount) throw new AppError(409, 'duplicate', 'A legal entity with this name already exists');
    const sets: string[] = []; const vals: unknown[] = [id]; const changed: string[] = [];
    const put = (col: string, v: unknown) => { vals.push(v); sets.push(`${col} = $${vals.length}`); changed.push(col); };
    for (const k of ['legal_name', 'legal_form', 'jurisdiction_country', 'jurisdiction_region', 'registration_number', 'functional_currency', 'fiscal_year_start_month', 'notes', 'status'] as const)
      if (b[k] !== undefined) put(k, b[k] ?? null);
    if (b.tax_id !== undefined) { put('tax_id_enc', b.tax_id ? encrypt(b.tax_id, `taxid:${id}`) : null); put('tax_id_last4', b.tax_id ? last4(b.tax_id) : null); }
    if (!sets.length) throw badRequest('Nothing to change');
    await db.query(`UPDATE legal_entities SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, vals);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'portfolio.entity.updated', targetType: 'legal_entity', targetId: id,
      detail: { changed: changed.map((c) => (c === 'tax_id_enc' ? 'tax_id' : c)).filter((c) => c !== 'tax_id_last4') } });
    return shape(await entityOr404(db, id));
  }));
}));

/** Full tax ID: tenant.manage only, every reveal audited. */
portfolioRouter.post('/portfolio/entities/:id/reveal-tax-id', requirePerm('tenant.manage'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id); const p = P(req);
  res.json(await withTenant(p.tenantId, async (db) => {
    const e = await entityOr404(db, id);
    if (!e.tax_id_enc) throw notFound('No tax ID recorded for this entity');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'portfolio.entity.tax_id_revealed', targetType: 'legal_entity', targetId: id });
    return { tax_id: decrypt(e.tax_id_enc, `taxid:${id}`) };
  }));
}));

// ───────────── ownership / control / management ─────────────
portfolioRouter.get('/portfolio/relationships', requirePerm('tenant.manage'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId, async (db) => (await db.query(
    `SELECT r.*, pe.legal_name parent_name, ce.legal_name child_name,
            (r.effective_to IS NULL OR r.effective_to >= current_date) AND r.effective_from <= current_date AS active
       FROM entity_relationships r JOIN legal_entities pe ON pe.id = r.parent_entity_id JOIN legal_entities ce ON ce.id = r.child_entity_id
      ORDER BY ce.legal_name, r.effective_from DESC`)).rows));
}));

portfolioRouter.post('/portfolio/relationships', requirePerm('tenant.manage'), ah(async (req, res) => {
  const b = z.object({
    parent_entity_id: uuid, child_entity_id: uuid, kind: z.enum(['owns', 'controls', 'manages']),
    ownership_pct: z.number().gt(0).lte(100).nullish(), effective_from: isoDate.optional(), notes: z.string().trim().max(1000).nullish(),
  }).strict().parse(req.body); const p = P(req);
  if ((b.kind === 'owns') !== (b.ownership_pct != null)) throw badRequest(b.kind === 'owns' ? 'An ownership relationship needs an ownership percentage' : 'Only ownership relationships carry a percentage');
  if (b.parent_entity_id === b.child_entity_id) throw badRequest('An entity cannot have a relationship with itself');
  res.status(201).json(await withTenant(p.tenantId, async (db) => {
    await entityOr404(db, b.parent_entity_id); await entityOr404(db, b.child_entity_id);
    const r = (await db.query(
      `INSERT INTO entity_relationships (tenant_id, parent_entity_id, child_entity_id, kind, ownership_pct, effective_from, notes, created_by)
       VALUES ($1,$2,$3,$4,$5,coalesce($6::date, current_date),$7,$8) RETURNING *`,
      [p.tenantId, b.parent_entity_id, b.child_entity_id, b.kind, b.ownership_pct ?? null, b.effective_from ?? null, b.notes ?? null, p.userId])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'portfolio.relationship.created', targetType: 'entity_relationship', targetId: r.id,
      detail: { parent: b.parent_entity_id, child: b.child_entity_id, kind: b.kind, ownership_pct: b.ownership_pct ?? null, effective_from: r.effective_from } });
    return r;
  }));
}));

/** Relationships are history: they are ended with an effective date, never deleted. */
portfolioRouter.post('/portfolio/relationships/:id/end', requirePerm('tenant.manage'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id); const p = P(req);
  const b = z.object({ effective_to: isoDate }).strict().parse(req.body);
  res.json(await withTenant(p.tenantId, async (db) => {
    const r = (await db.query(`SELECT * FROM entity_relationships WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!r) throw notFound('Relationship not found');
    if (r.effective_to) throw new AppError(409, 'already_ended', 'This relationship has already ended');
    if (b.effective_to < new Date(r.effective_from).toISOString().slice(0, 10)) throw badRequest('The end date cannot be before the start date');
    const u = (await db.query(`UPDATE entity_relationships SET effective_to = $2 WHERE id = $1 RETURNING *`, [id, b.effective_to])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'portfolio.relationship.ended', targetType: 'entity_relationship', targetId: id, detail: { effective_to: b.effective_to } });
    return u;
  }));
}));

// ───────────── brand → operating entity ─────────────
portfolioRouter.get('/portfolio/businesses', requirePerm('tenant.manage'), ah(async (req, res) => {
  res.json(await withTenant(P(req).tenantId, async (db) => (await db.query(
    `SELECT b.id, b.name, b.vertical, b.status, b.legal_entity_id, e.legal_name entity_name FROM businesses b LEFT JOIN legal_entities e ON e.id = b.legal_entity_id ORDER BY b.name`)).rows));
}));

portfolioRouter.put('/portfolio/businesses/:id/entity', requirePerm('tenant.manage'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id); const p = P(req);
  const b = z.object({ legal_entity_id: uuid.nullable() }).strict().parse(req.body);
  res.json(await withTenant(p.tenantId, async (db) => {
    const biz = (await db.query(`SELECT id, name, legal_entity_id FROM businesses WHERE id = $1 FOR UPDATE`, [id])).rows[0];
    if (!biz) throw notFound('Business not found');
    if (b.legal_entity_id) { const e = await entityOr404(db, b.legal_entity_id); if (e.status !== 'active') throw new AppError(409, 'entity_inactive', 'Assign brands to an active legal entity'); }
    await db.query(`UPDATE businesses SET legal_entity_id = $2 WHERE id = $1`, [id, b.legal_entity_id]);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'portfolio.business.entity_assigned', targetType: 'business', targetId: id,
      detail: { business: biz.name, from: biz.legal_entity_id, to: b.legal_entity_id, note: 'Existing payments and journal entries stay in the book they were recorded in' } });
    return { id, legal_entity_id: b.legal_entity_id };
  }));
}));

// ───────────── books and consolidated reporting ─────────────
const summarize = (rows: { type: string; balance_minor: number }[]) => {
  const sum = (t: string) => rows.filter((r) => r.type === t).reduce((s, r) => s + Number(r.balance_minor), 0);
  const revenue = sum('revenue'); const expenses = sum('expense');
  return { assets_minor: sum('asset'), liabilities_minor: sum('liability'), equity_minor: sum('equity'), revenue_minor: revenue, expenses_minor: expenses, net_income_minor: revenue - expenses };
};

/** One entity's own book: accounts, balances, totals. */
portfolioRouter.get('/portfolio/entities/:id/books', requirePerm('finance.read'), ah(async (req, res) => {
  const id = uuid.parse(req.params.id); const p = P(req);
  res.json(await withTenant(p.tenantId, async (db) => {
    const e = await entityOr404(db, id);
    const s = await entityScope(db, p.userId);
    if (s && !s.read.has(id)) throw new AppError(403, 'entity_scope', 'Your finance access does not include this entity');
    const accounts = await balances(db, p.tenantId, id);
    const tb = accounts.reduce((s, a) => ({ d: s.d + Number(a.debit_minor), c: s.c + Number(a.credit_minor) }), { d: 0, c: 0 });
    return { entity: shape(e), currency: e.functional_currency.trim(), accounts, totals: summarize(accounts), trial_balance: { debits_minor: tb.d, credits_minor: tb.c, balanced: tb.d === tb.c } };
  }));
}));

/** Consolidated portfolio view — DERIVED and read-only. Grouped by currency (never converted); intercompany payments are
 *  listed and totalled separately and are NOT eliminated (elimination rules need explicit accounting design). */
portfolioRouter.get('/portfolio/consolidated', requirePerm('finance.read'), ah(async (req, res) => {
  const p = P(req);
  res.json(await withTenant(p.tenantId, async (db) => {
    const s = await entityScope(db, p.userId); const allowed = s ? [...s.read] : null;
    const entities = (await db.query(`SELECT * FROM legal_entities WHERE ($1::uuid[] IS NULL OR id = ANY($1::uuid[])) ORDER BY legal_name`, [allowed])).rows;
    const books = [] as { legal_entity_id: string | null; name: string; currency: string; totals: ReturnType<typeof summarize> }[];
    for (const e of entities) books.push({ legal_entity_id: e.id, name: e.legal_name, currency: e.functional_currency.trim(), totals: summarize(await balances(db, p.tenantId, e.id)) });
    const general = s ? [] : await balances(db, p.tenantId, null);   // the general book is outside an entity-scoped user's access
    if (general.some((a) => Number(a.debit_minor) || Number(a.credit_minor)))
      books.push({ legal_entity_id: null, name: 'General book (not attributed to a legal entity)', currency: (general[0]?.currency ?? 'USD').trim(), totals: summarize(general) });
    const byCurrency: Record<string, ReturnType<typeof summarize> & { books: number }> = {};
    for (const b of books) {
      const t = (byCurrency[b.currency] ??= { assets_minor: 0, liabilities_minor: 0, equity_minor: 0, revenue_minor: 0, expenses_minor: 0, net_income_minor: 0, books: 0 });
      for (const k of Object.keys(b.totals) as (keyof typeof b.totals)[]) t[k] += b.totals[k];
      t.books++;
    }
    const intercompany = (await db.query(
      `SELECT p.id, p.reference, p.direction, p.amount_minor, p.currency, p.state, p.created_at, fe.legal_name entity_name, ce.legal_name counterparty_entity_name
         FROM payments p LEFT JOIN legal_entities fe ON fe.id = p.legal_entity_id JOIN legal_entities ce ON ce.id = p.counterparty_entity_id
        WHERE p.counterparty_entity_id IS NOT NULL AND ($1::uuid[] IS NULL OR p.legal_entity_id = ANY($1::uuid[])) ORDER BY p.created_at DESC LIMIT 500`, [allowed])).rows;
    const icTotals: Record<string, number> = {};
    for (const x of intercompany) icTotals[x.currency] = (icTotals[x.currency] ?? 0) + Number(x.amount_minor);
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'portfolio.consolidated.viewed', targetType: 'tenant', targetId: p.tenantId });
    return {
      basis: 'Derived view. Each entity keeps its own book; nothing is merged, transferred or rewritten. Amounts are grouped by currency and never converted. Intercompany payments are shown separately and are not eliminated.',
      books, by_currency: byCurrency, intercompany: { payments: intercompany, totals_by_currency: icTotals, eliminated: false },
    };
  }));
}));

/** Profitability by legal entity × brand × vertical, from the ledger's revenue and expense accounts only. Brand: the
 *  entry's own brand or, for older payment postings, the payment's brand. Per currency; never converted. */
portfolioRouter.get('/portfolio/profitability', requirePerm('finance.read'), ah(async (req, res) => {
  const p = P(req); const q = z.object({ from: isoDate.optional(), to: isoDate.optional() }).parse(req.query);
  if (q.from && q.to && q.from > q.to) throw badRequest('The start date must be on or before the end date');
  res.json(await withTenant(p.tenantId, async (db) => {
    const s = await entityScope(db, p.userId);
    const rows = (await db.query(
      `SELECT je.legal_entity_id, e.legal_name entity_name, coalesce(je.business_id, pay.business_id) business_id, b.name business_name, b.vertical, trim(a.currency) currency,
              sum(CASE WHEN a.type = 'revenue' THEN jl.credit_minor - jl.debit_minor ELSE 0 END)::bigint revenue_minor,
              sum(CASE WHEN a.type = 'expense' THEN jl.debit_minor - jl.credit_minor ELSE 0 END)::bigint expenses_minor
         FROM journal_lines jl JOIN journal_entries je ON je.id = jl.entry_id JOIN ledger_accounts a ON a.id = jl.account_id
         LEFT JOIN payments pay ON je.business_id IS NULL AND je.idempotency_key LIKE 'payment:%' AND split_part(je.idempotency_key, ':', 2) = pay.id::text
         LEFT JOIN legal_entities e ON e.id = je.legal_entity_id
         LEFT JOIN businesses b ON b.id = coalesce(je.business_id, pay.business_id)
        WHERE a.type IN ('revenue','expense')
          AND ($1::uuid[] IS NULL OR je.legal_entity_id = ANY($1::uuid[]))
          AND ($2::date IS NULL OR je.posted_at >= $2::date) AND ($3::date IS NULL OR je.posted_at < $3::date + 1)
        GROUP BY 1, 2, 3, 4, 5, 6 ORDER BY 2 NULLS LAST, 4 NULLS LAST`, [s ? [...s.read] : null, q.from ?? null, q.to ?? null])).rows;
    const margin = (rev: number, net: number) => (rev > 0 ? Math.round((net / rev) * 1000) / 10 : null);
    const lines = rows.map((r) => {
      const rev = Number(r.revenue_minor), exp = Number(r.expenses_minor), net = rev - exp;
      return { legal_entity_id: r.legal_entity_id, entity_name: r.entity_name ?? 'General book (not attributed to a legal entity)', business_id: r.business_id,
        business_name: r.business_name ?? 'Not attributed to a brand', vertical: r.vertical ?? '—', currency: r.currency,
        revenue_minor: rev, expenses_minor: exp, net_minor: net, margin_pct: margin(rev, net) };
    });
    const byVertical: Record<string, { vertical: string; currency: string; revenue_minor: number; expenses_minor: number; net_minor: number; margin_pct: number | null }> = {};
    for (const l of lines) {
      const k = `${l.vertical}|${l.currency}`;
      const v = (byVertical[k] ??= { vertical: l.vertical, currency: l.currency, revenue_minor: 0, expenses_minor: 0, net_minor: 0, margin_pct: null });
      v.revenue_minor += l.revenue_minor; v.expenses_minor += l.expenses_minor; v.net_minor += l.net_minor; v.margin_pct = margin(v.revenue_minor, v.net_minor);
    }
    return {
      basis: 'From the ledger (revenue and expense accounts). Grouped by legal entity, brand, vertical and currency; amounts are never converted between currencies. Campaign-level attribution is not recorded yet.',
      period: { from: q.from ?? null, to: q.to ?? null }, lines, by_vertical: Object.values(byVertical),
    };
  }));
}));
