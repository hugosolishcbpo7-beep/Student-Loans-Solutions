import argon2 from 'argon2';
import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import { withPlatform, type Db } from '../db/pool.js';
import { forbidden, unauthorized, AppError } from '../lib/errors.js';
import { hasPerm, type Permission } from './permissions.js';
import { randomToken, sha256, randomPin, hmac, hmacVerify, encrypt } from '../sentinel/crypto.js';
import { audit, securityEvent } from '../sentinel/audit.js';

export const SESSION_COOKIE = 'aeth_session';
export const PIN_TTL_MS = 3 * 60 * 1000;
export const PIN_MAX_ATTEMPTS = 5;
const LOCK_AFTER = 10;

export interface Principal {
  userId: string; email: string; displayName: string;
  homeTenantId: string | null;      // NULL for platform users
  tenantId: string | null;          // tenant this request acts in
  platform: boolean;                // platform user acting without tenant
  permissions: Set<string>;
  sessionId: string; mfaVerified: boolean;
}
declare module 'express-serve-static-core' { interface Request { principal?: Principal; eventId?: string } }

let _dummy: Promise<string> | null = null;
const dummyHash = () => (_dummy ??= hashPassword(randomToken()));

export const hashPassword =(pw: string) => argon2.hash(pw, { type: argon2.argon2id, memoryCost: 65536, timeCost: 3, parallelism: 1 });

export function validatePasswordStrength(pw: string) {
  if (pw.length < 12) throw new AppError(400, 'weak_password', 'Password must be at least 12 characters');
}

async function loadPermissions(db: Db, userId: string) {
  const r = await db.query('SELECT r.permissions FROM user_roles ur JOIN roles r ON r.id = ur.role_id WHERE ur.user_id = $1', [userId]);
  return new Set<string>(r.rows.flatMap((x) => x.permissions));
}

export async function login(email: string, password: string, ip: string, ua: string) {
  return withPlatform(async (db) => {
    const r = await db.query('SELECT * FROM users WHERE lower(email) = lower($1)', [email]);
    const u = r.rows[0];
    // Constant-ish time: always run a verify even for unknown users.
    const hash = u?.password_hash ?? (await dummyHash());
    // Argon2id only. A non-Argon2id value (e.g. 'reset-required') never verifies; that account uses password reset.
    const ok = await argon2.verify(hash, password).catch(() => false);
    if (!u || !ok || u.status !== 'active' || (u.locked_until && new Date(u.locked_until) > new Date())) {
      if (u) {
        const fails = u.failed_logins + 1;
        await db.query('UPDATE users SET failed_logins = $2::int, locked_until = CASE WHEN $2::int >= $3::int THEN now() + interval \'15 minutes\' ELSE locked_until END WHERE id = $1', [u.id, fails, LOCK_AFTER]);
        await securityEvent(db, u.tenant_id, 'login.failed', fails >= LOCK_AFTER ? 'critical' : 'warning', { user_id: u.id, ip, fails });
      } else {
        await securityEvent(db, null, 'login.unknown_user', 'warning', { ip });
      }
      return null; // failure is recorded (committed) before the error is raised
    }
    await db.query('UPDATE users SET failed_logins = 0, locked_until = NULL WHERE id = $1', [u.id]);
    const token = randomToken();
    const s = await db.query(
      `INSERT INTO sessions (user_id, tenant_id, token_hash, mfa_verified, ip, user_agent, expires_at)
       VALUES ($1,$2,$3,$4,$5,$6, now() + make_interval(mins => $7)) RETURNING id, expires_at`,
      [u.id, u.tenant_id, sha256(token), !u.mfa_required, ip, ua.slice(0, 300), config.SESSION_TTL_MINUTES],
    );
    await audit(db, { tenantId: u.tenant_id, actorType: 'user', actorId: u.id, action: 'auth.login', targetType: 'session', targetId: s.rows[0].id });
    return { token, sessionId: s.rows[0].id as string, expiresAt: s.rows[0].expires_at as Date, mfaRequired: !!u.mfa_required };
  }).then((r) => { if (!r) throw new AppError(401, 'invalid_credentials', 'Invalid email or password'); return r; });
}

export async function resolveSession(token: string): Promise<Principal | null> {
  return withPlatform(async (db) => {
    const r = await db.query(
      `SELECT s.id sid, s.mfa_verified, s.expires_at, s.revoked_at, u.* FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.token_hash = $1`, [sha256(token)]);
    const row = r.rows[0];
    if (!row || row.revoked_at || new Date(row.expires_at) <= new Date() || row.status !== 'active') return null;
    await db.query('UPDATE sessions SET last_seen_at = now() WHERE id = $1', [row.sid]);
    return {
      userId: row.id, email: row.email, displayName: row.display_name,
      homeTenantId: row.tenant_id, tenantId: row.tenant_id, platform: row.tenant_id === null,
      permissions: await loadPermissions(db, row.id), sessionId: row.sid, mfaVerified: row.mfa_verified,
    };
  });
}

export async function revokeSession(sessionId: string, actor: Principal) {
  await withPlatform(async (db) => {
    await db.query('UPDATE sessions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL', [sessionId]);
    await audit(db, { tenantId: actor.homeTenantId, actorType: 'user', actorId: actor.userId, action: 'auth.logout', targetType: 'session', targetId: sessionId });
  });
}

export const RESET_TTL_MS = 30 * 60 * 1000;

/** Forgotten-password request. Always succeeds from the caller's point of view (no account enumeration). For an active
 *  account it stores only the SHA-256 of a random single-use token, invalidates earlier open requests, and places the
 *  reset link in the encrypted outbox (external delivery follows EXTERNAL_DELIVERY_ENABLED). */
export async function requestPasswordReset(email: string, ip: string, baseUrl: string) {
  await withPlatform(async (db) => {
    const u = (await db.query('SELECT id, tenant_id, email, status FROM users WHERE lower(email) = lower($1)', [email])).rows[0];
    if (!u || u.status !== 'active') { await securityEvent(db, null, 'password_reset.unknown_or_inactive', 'info', { ip }); return; }
    await db.query('UPDATE password_resets SET consumed_at = now() WHERE user_id = $1 AND consumed_at IS NULL', [u.id]);
    const token = randomToken();
    const r = (await db.query(
      `INSERT INTO password_resets (user_id, tenant_id, token_hash, requested_ip, expires_at) VALUES ($1,$2,$3,$4, now() + make_interval(secs => $5)) RETURNING id`,
      [u.id, u.tenant_id, sha256(token), ip.slice(0, 100), RESET_TTL_MS / 1000])).rows[0];
    const body = `A password reset was requested for your Aetherion account. Open this link within 30 minutes to choose a new password:\n${baseUrl}/reset-password#${token}\nIf you did not request this, ignore this message; your password is unchanged.`;
    await db.query(
      `INSERT INTO outbox_messages (tenant_id, channel, recipient, subject, body_enc, delivery_status) VALUES ($1,'email',$2,$3,$4,$5)`,
      [u.tenant_id, u.email, 'Aetherion password reset', encrypt(body, `outbox:${u.email}`), config.EXTERNAL_DELIVERY_ENABLED ? 'queued_external' : 'held_local']);
    await audit(db, { tenantId: u.tenant_id, actorType: 'user', actorId: u.id, action: 'auth.password_reset.requested', targetType: 'password_reset', targetId: r.id, detail: { ip } });
  });
}

/** Complete a reset: single use, unexpired, active account. Sets an Argon2id hash, clears lockout, consumes every open
 *  reset for the account and revokes all of its sessions. MFA is still required at the next sign-in. */
export async function completePasswordReset(token: string, newPassword: string, ip: string) {
  validatePasswordStrength(newPassword);
  const hash = await hashPassword(newPassword);
  return withPlatform(async (db) => {
    const r = (await db.query(
      `SELECT pr.*, u.status FROM password_resets pr JOIN users u ON u.id = pr.user_id WHERE pr.token_hash = $1 FOR UPDATE OF pr`, [sha256(token)])).rows[0];
    if (!r || r.consumed_at || new Date(r.expires_at) <= new Date() || r.status !== 'active') {
      await securityEvent(db, r?.tenant_id ?? null, 'password_reset.rejected', 'warning', { ip, reason: !r ? 'unknown' : r.consumed_at ? 'used' : r.status !== 'active' ? 'inactive' : 'expired' });
      return null;
    }
    await db.query('UPDATE users SET password_hash = $2, failed_logins = 0, locked_until = NULL WHERE id = $1', [r.user_id, hash]);
    await db.query('UPDATE password_resets SET consumed_at = now() WHERE user_id = $1 AND consumed_at IS NULL', [r.user_id]);
    const s = await db.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [r.user_id]);
    await audit(db, { tenantId: r.tenant_id, actorType: 'user', actorId: r.user_id, action: 'auth.password_reset.completed', targetType: 'password_reset', targetId: r.id, detail: { sessions_revoked: s.rowCount } });
    await securityEvent(db, r.tenant_id, 'password.reset', 'info', { user_id: r.user_id, ip });
    return { ok: true as const };
  }).then((r) => { if (!r) throw new AppError(400, 'reset_invalid', 'This reset link is invalid or has expired. Request a new one.'); return r; });
}

/** Create a PIN challenge on exactly one channel. The PIN is HMAC-protected at rest; the
 *  outgoing message is AES-256-GCM encrypted in the local outbox. External carriers are not contacted. */
export async function requestPin(p: Principal, channel: 'email' | 'sms') {
  return withPlatform(async (db) => {
    const u = (await db.query('SELECT email, phone FROM users WHERE id = $1', [p.userId])).rows[0];
    const recipient = channel === 'email' ? u.email : u.phone;
    if (!recipient) throw new AppError(400, 'channel_unavailable', `No ${channel} destination on file`);
    // invalidate earlier open challenges for this session
    await db.query('UPDATE pin_challenges SET consumed_at = now() WHERE session_id = $1 AND consumed_at IS NULL', [p.sessionId]);
    const pin = randomPin();
    const c = await db.query(
      `INSERT INTO pin_challenges (user_id, tenant_id, session_id, channel, pin_hash, expires_at)
       VALUES ($1,$2,$3,$4,$5, now() + make_interval(secs => $6)) RETURNING id, expires_at`,
      [p.userId, p.homeTenantId, p.sessionId, channel, hmac(pin), PIN_TTL_MS / 1000]);
    const body = `Your Aetherion verification PIN is ${pin}. It expires in 3 minutes.`;
    await db.query(
      `INSERT INTO outbox_messages (tenant_id, channel, recipient, subject, body_enc, delivery_status) VALUES ($1,$2,$3,$4,$5,$6)`,
      [p.homeTenantId, channel, recipient, 'Aetherion verification PIN', encrypt(body, `outbox:${recipient}`), config.EXTERNAL_DELIVERY_ENABLED ? 'queued_external' : 'held_local']);
    await audit(db, { tenantId: p.homeTenantId, actorType: 'user', actorId: p.userId, action: 'auth.pin.requested', targetType: 'pin_challenge', targetId: c.rows[0].id, detail: { channel } });
    return { challengeId: c.rows[0].id as string, channel, expiresAt: c.rows[0].expires_at as Date, delivery: config.EXTERNAL_DELIVERY_ENABLED ? 'queued_external' : 'held_local' };
    // test hook: returned only to in-process callers, never serialized by routes
  }).then((r) => r);
}

export async function verifyPin(p: Principal, challengeId: string, pin: string) {
  return withPlatform(async (db) => {
    const r = await db.query('SELECT * FROM pin_challenges WHERE id = $1 AND user_id = $2 FOR UPDATE', [challengeId, p.userId]);
    const c = r.rows[0];
    if (!c) throw new AppError(400, 'pin_invalid', 'Challenge not found');
    if (c.consumed_at) throw new AppError(400, 'pin_used', 'Challenge already used');
    if (new Date(c.expires_at) <= new Date()) throw new AppError(400, 'pin_expired', 'PIN expired');
    if (c.attempts >= PIN_MAX_ATTEMPTS) throw new AppError(400, 'pin_locked', 'Too many failed attempts');
    if (!/^\d{6}$/.test(pin) || !hmacVerify(pin, c.pin_hash)) {
      const attempts = c.attempts + 1;
      await db.query('UPDATE pin_challenges SET attempts = $2::int, consumed_at = CASE WHEN $2::int >= $3::int THEN now() END WHERE id = $1', [c.id, attempts, PIN_MAX_ATTEMPTS]);
      await securityEvent(db, p.homeTenantId, 'pin.failed', attempts >= PIN_MAX_ATTEMPTS ? 'critical' : 'warning', { user_id: p.userId, attempts });
      return { ok: false as const, remaining: PIN_MAX_ATTEMPTS - attempts };
    }
    await db.query('UPDATE pin_challenges SET consumed_at = now() WHERE id = $1', [c.id]);
    await db.query('UPDATE sessions SET mfa_verified = true WHERE id = $1', [c.session_id]);
    await audit(db, { tenantId: p.homeTenantId, actorType: 'user', actorId: p.userId, action: 'auth.pin.verified', targetType: 'pin_challenge', targetId: c.id });
    return { ok: true as const };
  });
}

/** Authentication middleware. Resolves session cookie or Bearer token; applies tenant context. */
export function authenticate(opts: { allowUnverifiedMfa?: boolean } = {}) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : undefined;
      const token = (req.cookies?.[SESSION_COOKIE] as string | undefined) ?? bearer;
      if (!token) throw unauthorized();
      const p = await resolveSession(token);
      if (!p) throw unauthorized('Session invalid or expired');
      if (!p.mfaVerified && !opts.allowUnverifiedMfa) throw new AppError(401, 'mfa_required', 'PIN verification required');
      const requested = req.headers['x-aetherion-tenant'];
      if (typeof requested === 'string' && requested) {
        if (p.platform && hasPerm(p.permissions, 'platform.admin')) { p.tenantId = requested; p.platform = false; }
        else if (requested !== p.homeTenantId) throw forbidden('Cross-tenant access denied');
      }
      req.principal = p;
      next();
    } catch (e) { next(e); }
  };
}

export const requirePerm = (...perms: Permission[]) => (req: Request, _res: Response, next: NextFunction) => {
  const p = req.principal;
  if (!p) return next(unauthorized());
  for (const perm of perms) if (!hasPerm(p.permissions, perm)) return next(forbidden(`Missing permission: ${perm}`));
  next();
};

/** Routes that operate on tenant data require a tenant context (platform users pick one via X-Aetherion-Tenant). */
export const requireTenant = (req: Request, _res: Response, next: NextFunction) =>
  req.principal?.tenantId ? next() : next(new AppError(400, 'tenant_required', 'Select a tenant (X-Aetherion-Tenant) for this operation'));

/** Staff = holds any permission beyond the narrow external ones. */
export const EXTERNAL_PERMS = ['portal.customer', 'bpo.client', 'academy.learn'];
export const isStaff = (perms: Set<string>) => perms.has('*') || [...perms].some((p) => !EXTERNAL_PERMS.includes(p));
/** External principals (customers, BPO client users, students) may reach only their own surfaces. */
const EXTERNAL_ALLOWED = [/^\/portal\/customer(\/|$)/, /^\/bpo-client(\/|$)/, /^\/academy\/my(\/|$)/];
export function externalGuard(req: Request, _res: Response, next: NextFunction) {
  const p = req.principal;
  if (!p || isStaff(p.permissions)) return next();
  return EXTERNAL_ALLOWED.some((r) => r.test(req.path)) ? next() : next(forbidden('Not available to portal accounts'));
}
