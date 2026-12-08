import { Router } from 'express';
import { z } from 'zod';
import { ah, AppError, badRequest, forbidden } from '../lib/errors.js';
import { externalGuard, authenticate, requirePerm, requireTenant, login, revokeSession, requestPin, verifyPin, SESSION_COOKIE, hashPassword, validatePasswordStrength, requestPasswordReset, completePasswordReset } from '../auth/service.js';
import { rateLimit } from '../auth/ratelimit.js';
import { securityOverview, changePassword, enableMfa, issueRecoveryCodes, useRecoveryCode, requestPhoneEnrollment, verifyPhoneEnrollment } from '../auth/account.js';
import { withPlatform, withTenant, withScope, pingDb } from '../db/pool.js';
import { audit } from '../sentinel/audit.js';
import { PERMISSIONS, SYSTEM_ROLES, OWNER_ONLY } from '../auth/permissions.js';
import { config, publicBaseUrl } from '../config.js';
import { bootstrapTenant } from '../db/bootstrap.js';
import { bus } from '../events/bus.js';
import { applyAdoptedSignatureToWaiting } from './agreements/service.js';
import { kickDelivery } from '../ops/delivery.js';

export const coreRouter = Router();
const started = Date.now();

// ───── Health ─────
coreRouter.get('/health', ah(async (_req, res) => {
  const db = await pingDb();
  res.status(db.ok ? 200 : 503).json({ status: db.ok ? 'ok' : 'degraded', service: 'aetherion-boss', version: '0.1.0', uptime_s: Math.round((Date.now() - started) / 1000), database: db });
}));

// ───── Auth ─────
// Per source-IP + account (targeted brute force) and per source-IP overall (spraying).
const loginLimiter = rateLimit({ windowMs: 15 * 60_000, max: 8, key: (req) => `${req.ip}|${String(req.body?.email ?? '').toLowerCase()}` });
const loginIpLimiter = rateLimit({ windowMs: 15 * 60_000, max: config.NODE_ENV === 'test' ? 500 : 100 });
coreRouter.post('/auth/login', loginIpLimiter, loginLimiter, ah(async (req, res) => {
  const b = z.object({ email: z.string().email().max(200), password: z.string().min(1).max(200) }).parse(req.body);
  const s = await login(b.email, b.password, req.ip ?? '', req.get('user-agent') ?? '');
  res.cookie(SESSION_COOKIE, s.token, { httpOnly: true, sameSite: 'strict', secure: config.NODE_ENV === 'production', expires: s.expiresAt, path: '/' });
  res.json({ ok: true, mfa_required: s.mfaRequired, expires_at: s.expiresAt, token: req.get('x-aetherion-client') === 'api' ? s.token : undefined });
}));
// Forgotten password: identical response whether or not the account exists; per-IP and per-address limits.
const resetIpLimiter = rateLimit({ windowMs: 60 * 60_000, max: config.NODE_ENV === 'test' ? 200 : 20 });
const resetAddrLimiter = rateLimit({ windowMs: 60 * 60_000, max: 3, key: (req) => `reset|${String(req.body?.email ?? '').toLowerCase()}` });
coreRouter.post('/auth/password-reset/request', resetIpLimiter, resetAddrLimiter, ah(async (req, res) => {
  const b = z.object({ email: z.string().email().max(200) }).strict().parse(req.body);
  await requestPasswordReset(b.email, req.ip ?? '', publicBaseUrl(req));
  res.status(202).json({ ok: true, message: 'If an active account uses this address, a reset link has been sent. It expires in 30 minutes.' });
}));
coreRouter.post('/auth/password-reset/complete', resetIpLimiter, ah(async (req, res) => {
  const b = z.object({ token: z.string().min(20).max(200), new_password: z.string().min(1).max(200) }).strict().parse(req.body);
  res.json(await completePasswordReset(b.token, b.new_password, req.ip ?? ''));
}));
coreRouter.post('/auth/logout', authenticate({ allowUnverifiedMfa: true }), ah(async (req, res) => {
  await revokeSession(req.principal!.sessionId, req.principal!);
  res.clearCookie(SESSION_COOKIE, { path: '/' }).json({ ok: true });
}));
const pinLimiter = rateLimit({ windowMs: 10 * 60_000, max: 10 });
coreRouter.post('/auth/pin/request', pinLimiter, authenticate({ allowUnverifiedMfa: true }), ah(async (req, res) => {
  const b = z.object({ channel: z.enum(['email', 'sms']) }).strict().parse(req.body);
  const c = await requestPin(req.principal!, b.channel);
  res.json({ challenge_id: c.challengeId, channel: c.channel, expires_at: c.expiresAt, delivery: c.delivery,
    delivery_note: c.delivery === 'held_local' ? 'External delivery is disabled. The encrypted message is held in the local outbox (npm run outbox).' : undefined });
}));
coreRouter.post('/auth/pin/verify', pinLimiter, authenticate({ allowUnverifiedMfa: true }), ah(async (req, res) => {
  const b = z.object({ challenge_id: z.string().uuid(), pin: z.string().max(10) }).parse(req.body);
  const r = await verifyPin(req.principal!, b.challenge_id, b.pin);
  res.status(r.ok ? 200 : 400).json(r.ok ? r : { error: { code: 'pin_incorrect', message: 'Incorrect PIN', details: { remaining: r.remaining } } });
}));
coreRouter.get('/auth/me', authenticate({ allowUnverifiedMfa: true }), ah(async (req, res) => {
  const p = req.principal!;
  const tenants = p.homeTenantId === null
    ? await withPlatform(async (db) => (await db.query(`SELECT id, slug, name, is_demo FROM tenants WHERE status = 'active' ORDER BY name`)).rows)
    : await withTenant(p.homeTenantId, async (db) => (await db.query(`SELECT id, slug, name, is_demo FROM tenants`)).rows);
  res.json({ user: { id: p.userId, email: p.email, display_name: p.displayName }, home_tenant_id: p.homeTenantId, tenant_id: p.tenantId,
    platform: p.homeTenantId === null, mfa_verified: p.mfaVerified, permissions: [...p.permissions], tenants });
}));
// ───── Self-service account security ─────
const reauthLimiter = rateLimit({ windowMs: 15 * 60_000, max: 10 });
coreRouter.post('/auth/mfa/recovery', pinLimiter, authenticate({ allowUnverifiedMfa: true }), ah(async (req, res) => {
  const b = z.object({ code: z.string().min(8).max(20) }).parse(req.body);
  const r = await useRecoveryCode(req.principal!, b.code);
  if (!r.ok) throw new AppError(401, 'recovery_code_invalid', 'That recovery code is not valid or was already used');
  res.json(r);
}));
coreRouter.get('/auth/security', authenticate(), ah(async (req, res) => res.json(await securityOverview(req.principal!))));
// ───── My signature: an agent adopts a signature once and may authorize it to be applied automatically to the service
// agreements of clients assigned to them (applied when the client signs, dated that day). Own row only.
const pngSig = z.string().regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/).max(300_000)
  .refine((v) => { const b = Buffer.from(v.slice(v.indexOf(',') + 1), 'base64'); return b.length >= 67 && b.length <= 200_000 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])); }, 'The signature must be a PNG image of at most 200 KB');
/** My name as shown everywhere (agreements, emails, assignments). Login username/email is unchanged. Own account only.
 *  An adopted signature is tied to the name, so changing the name asks the user to adopt it again. */
coreRouter.put('/auth/profile', authenticate(), ah(async (req, res) => {
  const p = req.principal!; const b = z.object({ display_name: z.string().trim().min(2).max(120) }).strict().parse(req.body);
  const name = b.display_name.replace(/\s+/g, ' ');
  res.json(await withPlatform(async (db) => {
    const prev = (await db.query(`SELECT display_name FROM users WHERE id = $1`, [p.userId])).rows[0]?.display_name;
    await db.query(`UPDATE users SET display_name = $2 WHERE id = $1`, [p.userId, name]);
    if (prev !== name) await db.query(`UPDATE user_signatures SET signature_image = NULL, signature_name = NULL, initials_image = NULL, auto_sign = false WHERE user_id = $1`, [p.userId]);
    await audit(db, { tenantId: p.homeTenantId ?? null, actorType: 'user', actorId: p.userId, action: 'account.name_changed', targetType: 'user', targetId: p.userId, detail: { from: prev, to: name } });
    return { display_name: name, signature_reset: prev !== name };
  }));
}));
/** Email signature only (no adopted signature needed): the closing block of emails sent to the agent's clients. */
coreRouter.put('/auth/email-signature', authenticate(), ah(async (req, res) => {
  const p = req.principal!; const b = z.object({ email_signature: z.string().trim().max(600) }).strict().parse(req.body);
  res.json(await withPlatform(async (db) => (await db.query(`INSERT INTO user_signatures (user_id, email_signature) VALUES ($1, $2)
    ON CONFLICT (user_id) DO UPDATE SET email_signature = EXCLUDED.email_signature RETURNING email_signature`, [p.userId, b.email_signature || null])).rows[0]));
}));
/** Notification bell: the alerts this user has opened or marked as read (own rows only; kept 90 days). */
coreRouter.get('/auth/notification-reads', authenticate(), ah(async (req, res) => {
  const p = req.principal!;
  res.json(await withPlatform(async (db) => (await db.query(`SELECT key FROM notification_reads WHERE user_id = $1`, [p.userId])).rows.map((r) => r.key as string)));
}));
coreRouter.post('/auth/notification-reads', authenticate(), ah(async (req, res) => {
  const p = req.principal!; const b = z.object({ keys: z.array(z.string().min(1).max(300)).min(1).max(200) }).strict().parse(req.body);
  await withPlatform(async (db) => {
    await db.query(`INSERT INTO notification_reads (user_id, key) SELECT $1, k FROM unnest($2::text[]) k ON CONFLICT DO NOTHING`, [p.userId, [...new Set(b.keys)]]);
    await db.query(`DELETE FROM notification_reads WHERE user_id = $1 AND read_at < now() - interval '90 days'`, [p.userId]);
  });
  res.json({ ok: true });
}));
coreRouter.get('/auth/signature', authenticate(), ah(async (req, res) => {
  const p = req.principal!;
  res.json(await withPlatform(async (db) => (await db.query(`SELECT signature_name, signature_image, initials_image, style, auto_sign, adopted_at, auto_sign_authorized_at, email_signature FROM user_signatures WHERE user_id = $1`, [p.userId])).rows[0] ?? null));
}));
coreRouter.put('/auth/signature', authenticate(), ah(async (req, res) => {
  const p = req.principal!;
  const b = z.object({ signature_name: z.string().trim().min(2).max(120), signature_image: pngSig, initials_image: pngSig.optional(), style: z.enum(['drawn', 'typed']), auto_sign: z.boolean(),
    email_signature: z.string().trim().max(600).nullable().optional() }).strict().parse(req.body);
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  if (norm(b.signature_name) !== norm(p.displayName)) throw new AppError(400, 'name_mismatch', `Type your full name exactly as it appears on your account: ${p.displayName}`);
  const r = await withPlatform(async (db) => {
    const r = (await db.query(`INSERT INTO user_signatures (user_id, signature_name, signature_image, style, auto_sign, auto_sign_authorized_at, email_signature, initials_image) VALUES ($1,$2,$3,$4,$5, CASE WHEN $5 THEN now() END, $6, $7)
      ON CONFLICT (user_id) DO UPDATE SET signature_name = EXCLUDED.signature_name, signature_image = EXCLUDED.signature_image, style = EXCLUDED.style, auto_sign = EXCLUDED.auto_sign, initials_image = coalesce(EXCLUDED.initials_image, user_signatures.initials_image),
        adopted_at = now(), auto_sign_authorized_at = CASE WHEN EXCLUDED.auto_sign THEN now() END, email_signature = coalesce($6, user_signatures.email_signature)
      RETURNING signature_name, signature_image, initials_image, style, auto_sign, adopted_at, auto_sign_authorized_at, email_signature`, [p.userId, b.signature_name, b.signature_image, b.style, b.auto_sign, b.email_signature ?? null, b.initials_image ?? null])).rows[0];
    await audit(db, { tenantId: p.homeTenantId ?? null, actorType: 'user', actorId: p.userId, action: 'account.signature.adopted', targetType: 'user', targetId: p.userId, detail: { style: b.style, auto_sign: b.auto_sign } });
    return r;
  });
  // agreements the client already finished that were waiting for this signature complete now (after the adoption committed)
  const completed = r.auto_sign ? await applyAdoptedSignatureToWaiting(p.userId) : [];
  if (completed.length) {
    kickDelivery();
    for (const t of new Set(completed.map((c) => c.tenantId))) bus.publish({ tenantId: t, type: 'data.changed', payload: { area: 'agreements', lead_id: null, route: 'agent signature applied', by: p.userId } });
  }
  res.json({ ...r, completed_waiting: completed.length });
}));
coreRouter.delete('/auth/signature', authenticate(), ah(async (req, res) => {
  const p = req.principal!;
  await withPlatform(async (db) => {
    await db.query(`DELETE FROM user_signatures WHERE user_id = $1`, [p.userId]);
    await audit(db, { tenantId: p.homeTenantId ?? null, actorType: 'user', actorId: p.userId, action: 'account.signature.removed', targetType: 'user', targetId: p.userId });
  });
  res.json({ ok: true });
}));
coreRouter.post('/auth/password', reauthLimiter, authenticate(), ah(async (req, res) => {
  const b = z.object({ current_password: z.string().min(1), new_password: z.string().min(1) }).parse(req.body);
  res.json(await changePassword(req.principal!, b.current_password, b.new_password));
}));
coreRouter.post('/auth/mfa/enable', reauthLimiter, authenticate(), ah(async (req, res) => {
  res.json(await enableMfa(req.principal!, z.object({ password: z.string().min(1) }).parse(req.body).password));
}));
coreRouter.post('/auth/recovery-codes', reauthLimiter, authenticate(), ah(async (req, res) => {
  res.json(await issueRecoveryCodes(req.principal!, z.object({ password: z.string().min(1) }).parse(req.body).password));
}));
coreRouter.post('/auth/phone', pinLimiter, authenticate(), ah(async (req, res) => {
  res.json(await requestPhoneEnrollment(req.principal!, z.object({ phone: z.string().min(7).max(25) }).parse(req.body).phone));
}));
coreRouter.post('/auth/phone/verify', pinLimiter, authenticate(), ah(async (req, res) => {
  const b = z.object({ challenge_id: z.string().uuid(), pin: z.string().max(10) }).parse(req.body);
  const r = await verifyPhoneEnrollment(req.principal!, b.challenge_id, b.pin);
  if (!r.ok) throw new AppError(401, 'pin_invalid', `Incorrect PIN (${r.remaining} attempts left)`);
  res.json(r);
}));
coreRouter.get('/auth/sessions', authenticate(), ah(async (req, res) => {
  const rows = await withPlatform(async (db) => (await db.query(`SELECT id, ip, user_agent, created_at, last_seen_at, expires_at, revoked_at, id = $2 AS current FROM sessions WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`, [req.principal!.userId, req.principal!.sessionId])).rows);
  res.json(rows);
}));
coreRouter.post('/auth/sessions/:id/revoke', authenticate(), ah(async (req, res) => {
  const own = await withPlatform(async (db) => (await db.query(`SELECT 1 FROM sessions WHERE id = $1 AND user_id = $2`, [req.params.id, req.principal!.userId])).rowCount);
  if (!own) throw forbidden();
  await revokeSession(req.params.id, req.principal!);
  res.json({ ok: true });
}));

// Everything below requires an authenticated, PIN-verified (when required) session.
export const authed = Router();
authed.use(authenticate());
authed.use(externalGuard);

// ───── Platform administration ─────
authed.get('/platform/tenants', requirePerm('platform.admin'), ah(async (_req, res) => {
  res.json(await withPlatform(async (db) => (await db.query(
    `SELECT t.*, (SELECT count(*)::int FROM businesses b WHERE b.tenant_id = t.id) businesses, (SELECT count(*)::int FROM users u WHERE u.tenant_id = t.id) users,
            (SELECT count(*)::int FROM leads l WHERE l.tenant_id = t.id) leads FROM tenants t ORDER BY t.created_at`)).rows));
}));
authed.post('/platform/tenants', requirePerm('platform.admin'), ah(async (req, res) => {
  const b = z.object({ slug: z.string().regex(/^[a-z0-9-]{2,60}$/), name: z.string().min(2).max(120), is_demo: z.boolean().default(false),
    admin: z.object({ email: z.string().email(), display_name: z.string().min(1), password: z.string() }) }).parse(req.body);
  validatePasswordStrength(b.admin.password);
  const out = await withPlatform(async (db) => {
    const t = (await db.query(`INSERT INTO tenants (slug, name, is_demo) VALUES ($1,$2,$3) RETURNING *`, [b.slug, b.name, b.is_demo])).rows[0];
    const admin = await bootstrapTenant(db, t.id, b.admin.email, b.admin.display_name, await hashPassword(b.admin.password));
    await audit(db, { tenantId: null, actorType: 'user', actorId: req.principal!.userId, action: 'platform.tenant.created', targetType: 'tenant', targetId: t.id });
    return { tenant: t, admin_user_id: admin };
  });
  bus.publish({ tenantId: null, type: 'tenant.created', payload: { name: b.name } });
  res.status(201).json(out);
}));
authed.get('/platform/permissions', (_req, res) => res.json({ permissions: PERMISSIONS, system_roles: SYSTEM_ROLES }));

// ───── Tenant structure ─────
authed.get('/tenant/structure', requireTenant, ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => ({
    tenant: (await db.query(`SELECT * FROM tenants`)).rows[0],
    businesses: (await db.query(`SELECT * FROM businesses ORDER BY name`)).rows,
    departments: (await db.query(`SELECT * FROM departments ORDER BY name`)).rows,
    teams: (await db.query(`SELECT * FROM teams ORDER BY name`)).rows,
  })));
}));
authed.post('/tenant/businesses', requireTenant, requirePerm('tenant.manage'), ah(async (req, res) => {
  const b = z.object({ slug: z.string().regex(/^[a-z0-9-]{2,60}$/), name: z.string().min(2), vertical: z.string().min(2), disclosures: z.string().optional() }).parse(req.body);
  const r = await withTenant(req.principal!.tenantId!, async (db) => {
    const row = (await db.query(`INSERT INTO businesses (tenant_id, slug, name, vertical, disclosures) VALUES ($1,$2,$3,$4,$5) RETURNING *`, [req.principal!.tenantId, b.slug, b.name, b.vertical, b.disclosures ?? null])).rows[0];
    await audit(db, { tenantId: req.principal!.tenantId, actorType: 'user', actorId: req.principal!.userId, action: 'tenant.business.created', targetType: 'business', targetId: row.id });
    return row;
  });
  res.status(201).json(r);
}));
authed.post('/tenant/departments', requireTenant, requirePerm('tenant.manage'), ah(async (req, res) => {
  const b = z.object({ business_id: z.string().uuid(), name: z.string().min(1) }).parse(req.body);
  res.status(201).json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(`INSERT INTO departments (tenant_id, business_id, name) VALUES ($1,$2,$3) RETURNING *`, [req.principal!.tenantId, b.business_id, b.name])).rows[0]));
}));
authed.post('/tenant/teams', requireTenant, requirePerm('tenant.manage'), ah(async (req, res) => {
  const b = z.object({ department_id: z.string().uuid(), name: z.string().min(1) }).parse(req.body);
  res.status(201).json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(`INSERT INTO teams (tenant_id, department_id, name) VALUES ($1,$2,$3) RETURNING *`, [req.principal!.tenantId, b.department_id, b.name])).rows[0]));
}));

// ───── Users & roles (Permission Designer backend) ─────
authed.get('/tenant/users', requireTenant, requirePerm('users.manage'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(
    `SELECT u.id, u.email, u.display_name, u.status, u.mfa_required, u.created_at, array_remove(array_agg(r.key), NULL) roles
       FROM users u LEFT JOIN user_roles ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id GROUP BY u.id ORDER BY u.created_at`)).rows));
}));
authed.post('/tenant/users', requireTenant, requirePerm('users.manage'), ah(async (req, res) => {
  const b = z.object({ email: z.string().email(), display_name: z.string().min(1), password: z.string(), phone: z.string().optional(), role_key: z.string(), mfa_required: z.boolean().default(false) }).parse(req.body);
  validatePasswordStrength(b.password);
  const hash = await hashPassword(b.password);
  const out = await withTenant(req.principal!.tenantId!, async (db) => {
    const role = (await db.query(`SELECT * FROM roles WHERE key = $1 AND tenant_id = $2`, [b.role_key, req.principal!.tenantId])).rows[0];
    if (!role) throw badRequest('Unknown role for this tenant');
    // nobody can create a user more powerful than themselves (e.g. the owner's super-admin role holds '*')
    const pr = req.principal!;
    if (!pr.permissions.has('*') && (role.permissions as string[]).some((x) => x === '*' || !pr.permissions.has(x))) throw new AppError(403, 'privilege_escalation', 'That role has permissions you do not hold');
    const u = (await db.query(`INSERT INTO users (tenant_id, email, phone, display_name, password_hash, mfa_required) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, email, display_name`,
      [req.principal!.tenantId, b.email, b.phone ?? null, b.display_name, hash, b.mfa_required])).rows[0];
    await db.query(`INSERT INTO user_roles (user_id, role_id, tenant_id) VALUES ($1,$2,$3)`, [u.id, role.id, req.principal!.tenantId]);
    await audit(db, { tenantId: req.principal!.tenantId, actorType: 'user', actorId: req.principal!.userId, action: 'users.created', targetType: 'user', targetId: u.id, detail: { role: b.role_key } });
    return u;
  });
  res.status(201).json(out);
}));
authed.get('/tenant/roles', requireTenant, requirePerm('users.manage'), ah(async (req, res) => {
  res.json(await withTenant(req.principal!.tenantId!, async (db) => (await db.query(`SELECT * FROM roles WHERE tenant_id = $1 ORDER BY is_system DESC, name`, [req.principal!.tenantId])).rows));
}));
authed.post('/tenant/roles', requireTenant, requirePerm('users.manage'), ah(async (req, res) => {
  const b = z.object({ key: z.string().regex(/^[a-z][a-z0-9_]{1,40}$/), name: z.string().min(1), permissions: z.array(z.string()) }).parse(req.body);
  const bad = b.permissions.filter((x) => !(x in PERMISSIONS) || x === 'platform.admin' || (OWNER_ONLY as string[]).includes(x));
  if (bad.length) throw new AppError(400, 'invalid_permissions', 'Unknown or platform-only permissions cannot be granted by a tenant (customizing the system is for the super admin only)', bad);
  // A tenant administrator cannot grant permissions they do not hold themselves.
  const p = req.principal!;
  if (!p.permissions.has('*')) { const esc = b.permissions.filter((x) => !p.permissions.has(x)); if (esc.length) throw new AppError(403, 'privilege_escalation', 'Cannot grant permissions you do not hold', esc); }
  res.status(201).json(await withTenant(p.tenantId!, async (db) => {
    const r = (await db.query(`INSERT INTO roles (tenant_id, key, name, permissions) VALUES ($1,$2,$3,$4) RETURNING *`, [p.tenantId, b.key, b.name, b.permissions])).rows[0];
    await audit(db, { tenantId: p.tenantId, actorType: 'user', actorId: p.userId, action: 'access.role.created', targetType: 'role', targetId: r.id, detail: { permissions: b.permissions } });
    return r;
  }));
}));

// ───── Live events (SSE) ─────
authed.get('/events/stream', (req, res) => {
  const p = req.principal!;
  res.set({ 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
  res.flushHeaders();
  const send = (e: any) => { if ((p.platform && !p.tenantId) || e.tenantId === p.tenantId) res.write(`data: ${JSON.stringify(e)}\n\n`); };
  bus.on('event', send);
  const ping = setInterval(() => res.write(': ping\n\n'), 25_000);
  req.on('close', () => { bus.off('event', send); clearInterval(ping); });
});
authed.get('/events/recent', ah(async (req, res) => { const p = req.principal!; res.json(bus.recentFor(p.tenantId, p.platform)); }));

// Re-export for scope-aware helpers used elsewhere
export { withScope };
