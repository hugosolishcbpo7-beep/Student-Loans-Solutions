import { withApi, apiError, json, readJsonBody } from '@/lib/api.server';
import { clientIdentifier, createRateLimiter } from '@/lib/rate-limit.server';
import { pocketbaseAdmin } from '@/lib/pocketbase-client.server';
import {
  assertSameOrigin, authenticatePassword, bootstrapCsrf, clearAuthCookies, createRecoveryCodes,
  createSession, createTotpSecret, createTotpUri, decryptTotpSecret, encryptTotpSecret,
  getActiveSession, getChallenge, getMfaRecord, hashRecoveryCode, issueChallenge,
  MAX_CHALLENGE_ATTEMPTS, revokeAllUserSessions, revokeSession, safeUser,
  verifyPinHash, verifyTotp, validateCsrf, issuePhoneVerificationChallenge,
} from '@/lib/auth-session.server';
import type { RecordModel } from 'pocketbase';

const allowLoginIp = createRateLimiter({ maxRequests: 10, windowSeconds: 15 * 60 });
const allowLoginAccount = createRateLimiter({ maxRequests: 5, windowSeconds: 15 * 60 });
const allowVerifyIp = createRateLimiter({ maxRequests: 20, windowSeconds: 15 * 60 });
const noStore = { headers: { 'Cache-Control': 'no-store' } };

type Body = {
  mode?: string; email?: string; password?: string; channel?: 'email' | 'sms';
  challengeId?: string; pin?: string; totpCode?: string; recoveryCode?: string;
};

const consumeAttempt = async (challenge: RecordModel) => {
  const attempts = Number(challenge.attempts || 0) + 1;
  await pocketbaseAdmin.updateRecord('auth_challenges', challenge.id, {
    attempts,
    ...(attempts >= MAX_CHALLENGE_ATTEMPTS ? { consumed_at: new Date().toISOString() } : {}),
  });
};

export const action = withApi(async ({ request }) => {
  if (request.method !== 'POST') return apiError(405, 'Method not allowed.');
  if (!assertSameOrigin(request)) return apiError(403, 'Request origin rejected.');

  let body: Body;
  try { body = await readJsonBody<Body>(request); } catch { return apiError(400, 'Invalid request.'); }

  if (body.mode === 'login') {
    const ip = clientIdentifier(request);
    const email = String(body.email || '').trim().toLowerCase();
    if (!(await allowLoginIp(ip)) || !(await allowLoginAccount(email || 'invalid'))) return apiError(429, 'Too many sign-in attempts. Try again later.');
    if (!email || email.length > 254 || typeof body.password !== 'string' || body.password.length < 1 || body.password.length > 256) {
      return apiError(400, 'Enter a valid email address and password.');
    }
    const channel = body.channel === 'sms' ? 'sms' : body.channel === 'email' ? 'email' : null;
    if (!channel) return apiError(400, 'Choose one verification method.');
    const user = await authenticatePassword(email, body.password);
    if (!user) return apiError(401, 'Unable to sign in. Check your email and password.');
    if (channel === 'sms' && (!/^\+[1-9]\d{7,14}$/.test(String(user.phone || '')) || user.phone_verified !== true)) return apiError(400, 'A mobile number is not configured for this account.');
    try {
      const challenge = await issueChallenge(user, channel);
      return json({ ok: true, challengeId: challenge.challengeId, channel, totpRequired: challenge.totpRequired }, noStore);
    } catch {
      return apiError(503, 'The selected verification method is unavailable. No alternate channel was used.');
    }
  }

  if (body.mode === 'verify-pin' || body.mode === 'verify-totp') {
    const ip = clientIdentifier(request);
    if (!(await allowVerifyIp(ip))) return apiError(429, 'Too many verification attempts. Try again later.');
    const challengeId = String(body.challengeId || '');
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(challengeId)) return apiError(400, 'Invalid or expired verification challenge.');
    const challenge = await getChallenge(challengeId);
    if (!challenge || challenge.consumed_at || Date.parse(String(challenge.expires_at)) <= Date.now() || Number(challenge.attempts || 0) >= MAX_CHALLENGE_ATTEMPTS) {
      return apiError(401, 'Invalid or expired verification challenge.');
    }
    const user = await pocketbaseAdmin.getRecord<RecordModel>('users', String(challenge.user));
    if (user.status === 'disabled' || user.active === false) return apiError(401, 'Account is disabled.');
    const mfa = await getMfaRecord(user.id);

    if (body.mode === 'verify-pin') {
      if (challenge.pin_verified_at) return apiError(409, 'This verification step has already been completed.');
      if (!verifyPinHash(String(body.pin || ''), String(challenge.pin_hash))) {
        await consumeAttempt(challenge);
        return apiError(401, 'The verification code is incorrect or expired.');
      }
      if (mfa?.totp_enabled) {
        await pocketbaseAdmin.updateRecord('auth_challenges', challenge.id, { pin_verified_at: new Date().toISOString() });
        return json({ ok: true, totpRequired: true }, noStore);
      }
    } else {
      if (!challenge.pin_verified_at || !mfa?.totp_enabled) return apiError(401, 'Complete the previous verification step first.');
      const secret = decryptTotpSecret(mfa);
      let valid = verifyTotp(secret, String(body.totpCode || ''));
      const recoveryHashes = Array.isArray(mfa.recovery_hashes) ? [...mfa.recovery_hashes] as string[] : [];
      if (!valid && body.recoveryCode) {
        const hash = hashRecoveryCode(String(body.recoveryCode));
        const index = recoveryHashes.findIndex(item => item === hash);
        if (index >= 0) {
          recoveryHashes.splice(index, 1);
          valid = true;
          await pocketbaseAdmin.updateRecord('user_mfa', mfa.id, { recovery_hashes: recoveryHashes });
        }
      }
      if (!valid) {
        await consumeAttempt(challenge);
        return apiError(401, 'The authenticator or recovery code is incorrect.');
      }
    }

    await pocketbaseAdmin.updateRecord('auth_challenges', challenge.id, { consumed_at: new Date().toISOString() });
    const created = await createSession(user, request);
    const response = json({ ok: true, user: created.user, csrfToken: created.csrfToken }, noStore);
    for (const cookie of created.cookies) response.headers.append('Set-Cookie', cookie);
    return response;
  }

  if (body.mode === 'session') {
    const active = await getActiveSession(request);
    if (!active) return json({ authenticated: false }, noStore);
    const csrf = await bootstrapCsrf(request, active.session);
    const response = json({ authenticated: true, user: safeUser(active.user), csrfToken: csrf.token }, noStore);
    if (csrf.setCookie) response.headers.append('Set-Cookie', csrf.setCookie);
    return response;
  }

  if (body.mode === 'logout') {
    const active = await getActiveSession(request);
    if (active) {
      if (!validateCsrf(request, active.session)) return apiError(403, 'Security validation failed.');
      await revokeSession(active.session);
    }
    const response = json({ ok: true }, noStore);
    for (const cookie of clearAuthCookies()) response.headers.append('Set-Cookie', cookie);
    return response;
  }


  if (body.mode === 'phone-start') {
    const active = await getActiveSession(request);
    if (!active) return apiError(401, 'Sign in required.');
    if (!validateCsrf(request, active.session)) return apiError(403, 'Security validation failed.');
    const phone = String((body as Body & { phone?: string }).phone || '').trim();
    if (!/^\\+[1-9]\\d{7,14}$/.test(phone)) return apiError(400, 'Enter a valid international mobile number.');
    try {
      // Changing the number immediately removes the previous number's verified status.
      await pocketbaseAdmin.updateRecord('users', active.user.id, { phone, phone_verified: false });
      const challenge = await issuePhoneVerificationChallenge(active.user, phone);
      return json({ ok: true, challengeId: challenge.challengeId, expiresInSeconds: 180 }, noStore);
    } catch {
      return apiError(503, 'SMS verification is unavailable. The new number remains unverified.');
    }
  }

  if (body.mode === 'phone-confirm') {
    const active = await getActiveSession(request);
    if (!active) return apiError(401, 'Sign in required.');
    if (!validateCsrf(request, active.session)) return apiError(403, 'Security validation failed.');
    const ip = clientIdentifier(request);
    if (!(await allowVerifyIp(ip))) return apiError(429, 'Too many verification attempts. Try again later.');
    const challengeId = String(body.challengeId || '');
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(challengeId)) return apiError(400, 'Invalid or expired verification challenge.');
    const challenge = await getChallenge(challengeId);
    if (!challenge || challenge.user !== active.user.id || challenge.purpose !== 'phone' ||
        challenge.consumed_at || Date.parse(String(challenge.expires_at)) <= Date.now() ||
        Number(challenge.attempts || 0) >= MAX_CHALLENGE_ATTEMPTS ||
        challenge.target_phone !== active.user.phone || active.user.phone_verified === true) {
      return apiError(401, 'Invalid or expired verification challenge.');
    }
    if (!verifyPinHash(String(body.pin || ''), String(challenge.pin_hash))) {
      await consumeAttempt(challenge);
      return apiError(401, 'The verification code is incorrect or expired.');
    }
    await pocketbaseAdmin.updateRecord('auth_challenges', challenge.id, { consumed_at: new Date().toISOString() });
    await pocketbaseAdmin.updateRecord('users', active.user.id, { phone_verified: true });
    return json({ ok: true, phoneVerified: true }, noStore);
  }

  if (body.mode === 'totp-enroll') {
    const active = await getActiveSession(request);
    if (!active) return apiError(401, 'Sign in required.');
    if (!validateCsrf(request, active.session)) return apiError(403, 'Security validation failed.');
    const existing = await getMfaRecord(active.user.id);
    if (existing?.totp_enabled) return apiError(409, 'An authenticator is already enabled.');
    const secret = createTotpSecret();
    const encrypted = encryptTotpSecret(secret);
    if (existing) {
      await pocketbaseAdmin.updateRecord('user_mfa', existing.id, { ...encrypted, totp_enabled: false, recovery_hashes: [] });
    } else {
      await pocketbaseAdmin.createRecord('user_mfa', { user: active.user.id, ...encrypted, totp_enabled: false, recovery_hashes: [] });
    }
    return json({ ok: true, secret, otpauthUri: createTotpUri(String(active.user.email), secret) }, noStore);
  }

  if (body.mode === 'totp-confirm') {
    const active = await getActiveSession(request);
    if (!active) return apiError(401, 'Sign in required.');
    if (!validateCsrf(request, active.session)) return apiError(403, 'Security validation failed.');
    const mfa = await getMfaRecord(active.user.id);
    if (!mfa || mfa.totp_enabled) return apiError(409, 'No authenticator enrollment is pending.');
    if (!verifyTotp(decryptTotpSecret(mfa), String(body.totpCode || ''))) return apiError(400, 'The authenticator code is incorrect.');
    const codes = createRecoveryCodes();
    await pocketbaseAdmin.updateRecord('user_mfa', mfa.id, { totp_enabled: true, recovery_hashes: codes.map(hashRecoveryCode) });
    return json({ ok: true, recoveryCodes: codes }, noStore);
  }

  if (body.mode === 'totp-disable') {
    const active = await getActiveSession(request);
    if (!active) return apiError(401, 'Sign in required.');
    if (!validateCsrf(request, active.session)) return apiError(403, 'Security validation failed.');
    const mfa = await getMfaRecord(active.user.id);
    if (!mfa?.totp_enabled || !verifyTotp(decryptTotpSecret(mfa), String(body.totpCode || ''))) return apiError(400, 'Authenticator verification failed.');
    await pocketbaseAdmin.updateRecord('user_mfa', mfa.id, { totp_enabled: false, recovery_hashes: [], totp_secret_ciphertext: '', totp_secret_iv: '', totp_secret_tag: '' });
    await revokeAllUserSessions(active.user.id);
    const response = json({ ok: true, signedOut: true }, noStore);
    for (const cookie of clearAuthCookies()) response.headers.append('Set-Cookie', cookie);
    return response;
  }

  return apiError(400, 'Unknown authentication operation.');
});
