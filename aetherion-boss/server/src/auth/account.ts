/**
 * Self-service account security (Sentinel): password change, MFA enablement, one-time recovery codes and verified phone
 * enrollment. Sensitive changes require the current password; disabling MFA is NOT self-service (administrators only).
 */
import argon2 from 'argon2';
import crypto from 'node:crypto';
import { config } from '../config.js';
import { withPlatform, type Db } from '../db/pool.js';
import { AppError, badRequest } from '../lib/errors.js';
import { hmac, hmacVerify, randomPin, encrypt, decrypt } from '../sentinel/crypto.js';
import { audit, securityEvent } from '../sentinel/audit.js';
import { hashPassword, validatePasswordStrength, PIN_TTL_MS, PIN_MAX_ATTEMPTS, type Principal } from './service.js';

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';   // no 0/O/1/I ambiguity
const newCode = () => { const b = crypto.randomBytes(10); const s = [...b].map((x) => ALPHABET[x % ALPHABET.length]).join(''); return `${s.slice(0, 5)}-${s.slice(5)}`; };
const normalize = (c: string) => c.toUpperCase().replace(/[^A-Z0-9]/g, '');

async function checkPassword(db: Db, userId: string, password: string) {
  const u = (await db.query('SELECT password_hash FROM users WHERE id = $1', [userId])).rows[0];
  const ok = u && !u.password_hash.startsWith('legacy-bcrypt$') && await argon2.verify(u.password_hash, password).catch(() => false);
  if (!ok) { await securityEvent(db, null, 'account.reauth_failed', 'warning', { user_id: userId }); throw new AppError(401, 'reauth_failed', 'Current password is incorrect'); }
}

export async function securityOverview(p: Principal) {
  return withPlatform(async (db) => {
    const u = (await db.query('SELECT email, phone, phone_verified_at, mfa_required FROM users WHERE id = $1', [p.userId])).rows[0];
    const codes = (await db.query('SELECT count(*) FILTER (WHERE used_at IS NULL)::int remaining, count(*)::int issued FROM mfa_recovery_codes WHERE user_id = $1', [p.userId])).rows[0];
    const mask = (s: string | null, keep = 4) => (s ? `${'•'.repeat(Math.max(0, s.length - keep))}${s.slice(-keep)}` : null);
    return { email: u.email, phone: mask(u.phone), phone_verified: !!u.phone_verified_at, mfa_required: u.mfa_required, recovery_codes_remaining: codes.remaining, recovery_codes_issued: codes.issued, external_delivery: config.EXTERNAL_DELIVERY_ENABLED };
  });
}

export async function changePassword(p: Principal, current: string, next: string) {
  validatePasswordStrength(next);
  if (current === next) throw badRequest('The new password must differ from the current one');
  return withPlatform(async (db) => {
    await checkPassword(db, p.userId, current);
    await db.query('UPDATE users SET password_hash = $2 WHERE id = $1', [p.userId, await hashPassword(next)]);
    const r = await db.query('UPDATE sessions SET revoked_at = now() WHERE user_id = $1 AND id <> $2 AND revoked_at IS NULL', [p.userId, p.sessionId]);
    await audit(db, { tenantId: p.homeTenantId, actorType: 'user', actorId: p.userId, action: 'auth.password.changed', targetType: 'user', targetId: p.userId, detail: { other_sessions_revoked: r.rowCount } });
    return { ok: true, other_sessions_revoked: r.rowCount };
  });
}

export async function enableMfa(p: Principal, password: string) {
  return withPlatform(async (db) => {
    await checkPassword(db, p.userId, password);
    await db.query('UPDATE users SET mfa_required = true WHERE id = $1', [p.userId]);
    await audit(db, { tenantId: p.homeTenantId, actorType: 'user', actorId: p.userId, action: 'auth.mfa.enabled', targetType: 'user', targetId: p.userId });
    return { ok: true };
  });
}

/** Issues 10 new one-time codes (all earlier unused codes are revoked). Codes are shown once and stored only as HMACs. */
export async function issueRecoveryCodes(p: Principal, password: string) {
  return withPlatform(async (db) => {
    await checkPassword(db, p.userId, password);
    await db.query('UPDATE mfa_recovery_codes SET used_at = now() WHERE user_id = $1 AND used_at IS NULL', [p.userId]);
    const codes = Array.from({ length: 10 }, newCode);
    for (const c of codes) await db.query('INSERT INTO mfa_recovery_codes (user_id, code_hash) VALUES ($1,$2)', [p.userId, hmac(normalize(c))]);
    await audit(db, { tenantId: p.homeTenantId, actorType: 'user', actorId: p.userId, action: 'auth.recovery_codes.issued', targetType: 'user', targetId: p.userId, detail: { count: codes.length } });
    return { codes };
  });
}

/** Completes the MFA step with a recovery code instead of a PIN. Single use; every use raises a security event. */
export async function useRecoveryCode(p: Principal, code: string) {
  return withPlatform(async (db) => {
    const norm = normalize(code);
    const rows = (await db.query('SELECT id, code_hash FROM mfa_recovery_codes WHERE user_id = $1 AND used_at IS NULL FOR UPDATE', [p.userId])).rows;
    const hit = norm.length === 10 ? rows.find((r) => hmacVerify(norm, r.code_hash)) : undefined;
    if (!hit) { await securityEvent(db, p.homeTenantId, 'mfa.recovery_code_failed', 'warning', { user_id: p.userId }); return { ok: false as const }; }
    await db.query('UPDATE mfa_recovery_codes SET used_at = now() WHERE id = $1', [hit.id]);
    await db.query('UPDATE sessions SET mfa_verified = true WHERE id = $1', [p.sessionId]);
    await securityEvent(db, p.homeTenantId, 'mfa.recovery_code_used', 'warning', { user_id: p.userId, remaining: rows.length - 1 });
    await audit(db, { tenantId: p.homeTenantId, actorType: 'user', actorId: p.userId, action: 'auth.recovery_code.used', targetType: 'user', targetId: p.userId, detail: { remaining: rows.length - 1 } });
    return { ok: true as const, remaining: rows.length - 1 };
  });
}

/** Phone enrollment: a PIN goes to the NEW number; the number is saved only after that PIN is verified. */
export async function requestPhoneEnrollment(p: Principal, phone: string) {
  const norm = phone.replace(/[^+0-9]/g, '');
  if (!/^\+?[0-9]{8,15}$/.test(norm)) throw badRequest('Enter the phone number in international format, e.g. +15550102020');
  return withPlatform(async (db) => {
    await db.query(`UPDATE pin_challenges SET consumed_at = now() WHERE user_id = $1 AND purpose = 'phone_enrollment' AND consumed_at IS NULL`, [p.userId]);
    const pin = randomPin();
    const c = (await db.query(`INSERT INTO pin_challenges (user_id, tenant_id, session_id, channel, pin_hash, expires_at, purpose, target_enc)
        VALUES ($1,$2,$3,'sms',$4, now() + make_interval(secs => $5), 'phone_enrollment', $6) RETURNING id, expires_at`,
      [p.userId, p.homeTenantId, p.sessionId, hmac(pin), PIN_TTL_MS / 1000, encrypt(norm, `phone:${p.userId}`)])).rows[0];
    await db.query(`INSERT INTO outbox_messages (tenant_id, channel, recipient, subject, body_enc, delivery_status) VALUES ($1,'sms',$2,$3,$4,$5)`,
      [p.homeTenantId, norm, 'Aetherion phone verification', encrypt(`Your Aetherion phone verification PIN is ${pin}. It expires in 3 minutes.`, `outbox:${norm}`), config.EXTERNAL_DELIVERY_ENABLED ? 'queued_external' : 'held_local']);
    await audit(db, { tenantId: p.homeTenantId, actorType: 'user', actorId: p.userId, action: 'auth.phone.enrollment_requested', targetType: 'pin_challenge', targetId: c.id });
    return { challenge_id: c.id as string, expires_at: c.expires_at, delivery: config.EXTERNAL_DELIVERY_ENABLED ? 'queued_external' : 'held_local' };
  });
}
export async function verifyPhoneEnrollment(p: Principal, challengeId: string, pin: string) {
  return withPlatform(async (db) => {
    const c = (await db.query(`SELECT * FROM pin_challenges WHERE id = $1 AND user_id = $2 AND purpose = 'phone_enrollment' FOR UPDATE`, [challengeId, p.userId])).rows[0];
    if (!c) throw new AppError(400, 'pin_invalid', 'Challenge not found');
    if (c.consumed_at) throw new AppError(400, 'pin_used', 'Challenge already used');
    if (new Date(c.expires_at) <= new Date()) throw new AppError(400, 'pin_expired', 'PIN expired');
    if (!/^\d{6}$/.test(pin) || !hmacVerify(pin, c.pin_hash)) {
      const attempts = c.attempts + 1;
      await db.query('UPDATE pin_challenges SET attempts = $2::int, consumed_at = CASE WHEN $2::int >= $3::int THEN now() END WHERE id = $1', [c.id, attempts, PIN_MAX_ATTEMPTS]);
      return { ok: false as const, remaining: PIN_MAX_ATTEMPTS - attempts };
    }
    const phone = decrypt(c.target_enc, `phone:${p.userId}`);
    await db.query('UPDATE pin_challenges SET consumed_at = now() WHERE id = $1', [c.id]);
    await db.query('UPDATE users SET phone = $2, phone_verified_at = now() WHERE id = $1', [p.userId, phone]);
    await audit(db, { tenantId: p.homeTenantId, actorType: 'user', actorId: p.userId, action: 'auth.phone.verified', targetType: 'user', targetId: p.userId });
    return { ok: true as const };
  });
}
