/**
 * Public intake — websites submit inquiries straight into the Aetherion CRM (first-party).
 * A website's server calls POST /api/public/intake/inquiries with `Authorization: Bearer <intake key>`. The key
 * identifies the tenant and business; only its SHA-256 hash is stored. Inquiries become CRM leads (or attach to the
 * existing client with the same email), are rate-limited, and are written to the audit chain. Responses never expose
 * internal identifiers.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { ah, AppError, notFound } from '../lib/errors.js';
import { requirePerm, requireTenant } from '../auth/service.js';
import { withPlatform, withTenant } from '../db/pool.js';
import { audit } from '../sentinel/audit.js';
import { randomToken, sha256 } from '../sentinel/crypto.js';
import { rateLimit } from '../auth/ratelimit.js';
import { config } from '../config.js';
import { FILE_TYPES } from './clientfile.routes.js';

const intakeLimiter = rateLimit({ windowMs: 10 * 60_000, max: config.NODE_ENV === 'test' ? 1000 : 30, key: (req) => `${req.ip}|${String(req.get('authorization') ?? '').slice(-12)}` });
const unauthorized = () => new AppError(401, 'invalid_intake_key', 'A valid intake key is required');

// ═════════ Public endpoint (no session) ═════════
export const intakePublicRouter = Router();
const inquiry = z.object({
  name: z.string().trim().min(1).max(120),
  email: z.string().trim().toLowerCase().max(254).email(),
  phone: z.string().trim().max(40).optional().default(''),
  loan_type: z.string().trim().max(60).optional(),
  balance: z.string().trim().max(60).optional(),
  employment: z.string().trim().max(60).optional(),
  message: z.string().trim().max(3000).optional().default(''),
  consent: z.literal(true, { message: 'Consent to be contacted is required' }),
  source_page: z.string().trim().max(200).optional(),
}).strict();
intakePublicRouter.post('/inquiries', intakeLimiter, ah(async (req: Request, res) => {
  const m = /^Bearer\s+(aik_[A-Za-z0-9_-]{20,100})$/.exec(req.get('authorization') ?? '');
  if (!m) throw unauthorized();
  const key = await withPlatform(async (db) => (await db.query(`UPDATE intake_keys SET last_used_at = now() WHERE key_hash = $1 AND revoked_at IS NULL RETURNING id, tenant_id, business_id, file_type`, [sha256(m[1])])).rows[0]);
  if (!key) throw unauthorized();
  const b = inquiry.parse(req.body);
  const [first, ...rest] = b.name.split(/\s+/);
  const details = { loan_type: b.loan_type ?? null, balance: b.balance ?? null, employment: b.employment ?? null, source_page: b.source_page ?? null, contact_consent: true, consent_at: new Date().toISOString() };
  const out = await withTenant(key.tenant_id, async (db) => {
    const existing = (await db.query(`SELECT id FROM leads WHERE lower(email) = $1 AND archived_at IS NULL ORDER BY created_at LIMIT 1`, [b.email])).rows[0];
    let leadId: string; let created = false;
    if (existing) leadId = existing.id;
    else {
      const l = (await db.query(`INSERT INTO leads (tenant_id, business_id, first_name, last_name, email, phone, source, file_type, custom)
        VALUES ($1,$2,$3,$4,$5,$6,'website',$7,$8) RETURNING id`, [key.tenant_id, key.business_id, first, rest.join(' '), b.email, b.phone || null, key.file_type, JSON.stringify({ intake: details })])).rows[0];
      leadId = l.id; created = true;
    }
    const summary = [b.loan_type && `loan type: ${b.loan_type}`, b.balance && `balance: ${b.balance}`, b.employment && `employment: ${b.employment}`].filter(Boolean).join(' · ');
    await db.query(`INSERT INTO activities (tenant_id, subject_type, subject_id, kind, body, actor_type, actor_id) VALUES ($1,'lead',$2,'note',$3,'system',$4)`,
      [key.tenant_id, leadId, `Website inquiry${created ? '' : ' (returning contact)'}${summary ? ` — ${summary}` : ''}${b.message ? `\n${b.message}` : ''}`.slice(0, 5000), `intake:${key.id}`]);
    await audit(db, { tenantId: key.tenant_id, actorType: 'system', actorId: `intake:${key.id}`, action: created ? 'crm.intake.lead_created' : 'crm.intake.inquiry_attached', targetType: 'lead', targetId: leadId });
    return { created };
  });
  res.status(out.created ? 201 : 200).json({ ok: true, received: true });
}));

// ═════════ Staff: manage intake keys ═════════
export const intakeAdminRouter = Router();
intakeAdminRouter.use('/tenant/intake-keys', requireTenant, requirePerm('tenant.manage'));
intakeAdminRouter.get('/tenant/intake-keys', ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(
    `SELECT k.id, k.label, k.file_type, k.key_prefix, k.created_at, k.last_used_at, k.revoked_at, b.name business_name FROM intake_keys k JOIN businesses b ON b.id = k.business_id ORDER BY k.created_at DESC`)).rows));
}));
intakeAdminRouter.post('/tenant/intake-keys', ah(async (req, res) => {
  const p = req.principal!;
  const b = z.object({ business_id: z.string().uuid(), label: z.string().trim().min(2).max(80), file_type: z.enum(FILE_TYPES).default('general') }).strict().parse(req.body);
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    if (!(await db.query(`SELECT 1 FROM businesses WHERE id = $1`, [b.business_id])).rowCount) throw notFound('Business not found');
    const plaintext = `aik_${randomToken(32)}`;
    const k = (await db.query(`INSERT INTO intake_keys (tenant_id, business_id, label, file_type, key_hash, key_prefix, created_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id, label, file_type, key_prefix, created_at`,
      [p.tenantId, b.business_id, b.label, b.file_type, sha256(plaintext), plaintext.slice(0, 10), p.userId])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'tenant.intake_key.created', targetType: 'intake_key', targetId: k.id });
    return { ...k, key: plaintext, note: 'Store this key in the website server environment now. It is shown only once.' };
  }));
}));
intakeAdminRouter.post('/tenant/intake-keys/:kid/revoke', ah(async (req, res) => {
  const p = req.principal!; const kid = z.string().uuid().parse(req.params.kid);
  res.json(await withTenant(p.tenantId!, async (db) => {
    const k = (await db.query(`UPDATE intake_keys SET revoked_at = now(), revoked_by = $2 WHERE id = $1 AND revoked_at IS NULL RETURNING id`, [kid, p.userId])).rows[0];
    if (!k) throw notFound('Active intake key not found');
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'tenant.intake_key.revoked', targetType: 'intake_key', targetId: kid });
    return { revoked: true };
  }));
}));
