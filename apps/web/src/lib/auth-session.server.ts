import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { RecordModel } from 'pocketbase';
import PocketBase from 'pocketbase';
import { pocketbaseAdmin } from '@/lib/pocketbase-client.server';

const COOKIE_SESSION = 'aetherion_session';
const COOKIE_CSRF = 'aetherion_csrf';
export const SESSION_TTL_SECONDS = 12 * 60 * 60;
export const CHALLENGE_TTL_SECONDS = 3 * 60;
export const MAX_CHALLENGE_ATTEMPTS = 5;
const PB_URL = () => process.env.POCKETBASE_URL || 'http://localhost:8090';

const keyBytes = (): Buffer => {
  const raw = process.env.MFA_ENCRYPTION_KEY || '';
  const key = /^[a-f0-9]{64}$/i.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64');
  if (key.length !== 32) throw new Error('MFA_ENCRYPTION_KEY must be a 32-byte hex or base64 value');
  return key;
};
const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const keyedHash = (value: string) => createHmac('sha256', keyBytes()).update(value, 'utf8').digest('hex');
const equalText = (left: string, right: string) => {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && timingSafeEqual(a, b);
};
const filter = (expression: string, params: Record<string, unknown>) => pocketbaseAdmin.filter(expression, params);
const nowIso = () => new Date().toISOString();

export type SafeUser = { id: string; email: string; name: string; role: string };
export type AuthSession = { session: RecordModel; user: RecordModel };

export const safeUser = (user: RecordModel): SafeUser => ({
  id: user.id,
  email: String(user.email || ''),
  name: String(user.name || ''),
  role: String(user.role || 'member'),
});

export const assertSameOrigin = (request: Request): boolean => {
  const origin = request.headers.get('origin');
  const host = request.headers.get('host');
  if (!origin || !host) return false;
  try {
    const parsed = new URL(origin);
    return ['http:', 'https:'].includes(parsed.protocol) && parsed.host.toLowerCase() === host.toLowerCase();
  } catch {
    return false;
  }
};

const parseCookies = (header: string | null): Record<string, string> => {
  const result: Record<string, string> = {};
  for (const part of (header || '').split(';')) {
    const index = part.indexOf('=');
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    try { result[name] = decodeURIComponent(part.slice(index + 1).trim()); } catch { /* ignore malformed cookie */ }
  }
  return result;
};
export const readCookie = (request: Request, name: string) => parseCookies(request.headers.get('cookie'))[name] || '';

export const sessionCookie = (value: string, maxAge: number) =>
  `${COOKIE_SESSION}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;
export const csrfCookie = (value: string, maxAge: number) =>
  `${COOKIE_CSRF}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; Secure; SameSite=Strict`;
export const clearAuthCookies = () => [
  `${COOKIE_SESSION}=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Lax`,
  `${COOKIE_CSRF}=; Path=/; Max-Age=0; Secure; SameSite=Strict`,
];

export const authenticatePassword = async (email: string, password: string): Promise<RecordModel | null> => {
  const client = new PocketBase(PB_URL());
  client.autoCancellation(false);
  try {
    const result = await client.collection('users').authWithPassword(email, password);
    const user = result.record as RecordModel;
    client.authStore.clear();
    if (user.status === 'disabled' || user.active === false) return null;
    return user;
  } catch {
    client.authStore.clear();
    return null;
  }
};

const findOne = async (collection: string, expression: string, params: Record<string, unknown>) => {
  const result = await pocketbaseAdmin.listRecords<RecordModel>(collection, {
    filter: filter(expression, params),
    perPage: 1,
  });
  return result.items[0] || null;
};

export const getMfaRecord = async (userId: string): Promise<RecordModel | null> =>
  findOne('user_mfa', 'user = {:user}', { user: userId });

const encryptSecret = (secret: string) => {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', keyBytes(), iv);
  const ciphertext = Buffer.concat([cipher.update(secret, 'utf8'), cipher.final()]);
  return { ciphertext: ciphertext.toString('base64url'), iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url') };
};
const decryptSecret = (record: RecordModel) => {
  const decipher = createDecipheriv('aes-256-gcm', keyBytes(), Buffer.from(String(record.totp_secret_iv), 'base64url'));
  decipher.setAuthTag(Buffer.from(String(record.totp_secret_tag), 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(String(record.totp_secret_ciphertext), 'base64url')),
    decipher.final(),
  ]).toString('utf8');
};

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const base32Encode = (input: Buffer) => {
  let bits = 0, value = 0, output = '';
  for (const byte of input) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { output += BASE32[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) output += BASE32[(value << (5 - bits)) & 31];
  return output;
};
const base32Decode = (input: string) => {
  let bits = 0, value = 0;
  const bytes: number[] = [];
  for (const char of input.toUpperCase().replace(/=+$/g, '')) {
    const index = BASE32.indexOf(char);
    if (index < 0) throw new Error('Invalid TOTP secret');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) { bytes.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(bytes);
};
const totpAt = (secret: string, timestamp: number) => {
  const counter = Math.floor(timestamp / 30000);
  const counterBytes = Buffer.alloc(8);
  counterBytes.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac('sha1', base32Decode(secret)).update(counterBytes).digest();
  const offset = digest[digest.length - 1] & 15;
  const binary = ((digest[offset] & 127) << 24) | ((digest[offset + 1] & 255) << 16) | ((digest[offset + 2] & 255) << 8) | (digest[offset + 3] & 255);
  return String(binary % 1000000).padStart(6, '0');
};
export const verifyTotp = (secret: string, code: string, now = Date.now()) => {
  if (!/^\d{6}$/.test(code)) return false;
  for (const drift of [-30000, 0, 30000]) if (equalText(totpAt(secret, now + drift), code)) return true;
  return false;
};
export const createTotpSecret = () => base32Encode(randomBytes(20));
export const createTotpUri = (email: string, secret: string) =>
  `otpauth://totp/Aetherion%20BOSS:${encodeURIComponent(email)}?secret=${secret}&issuer=Aetherion%20BOSS&algorithm=SHA1&digits=6&period=30`;

export const issueChallenge = async (user: RecordModel, channel: 'email' | 'sms') => {
  const id = randomBytes(32).toString('base64url');
  const pin = String(randomInt(0, 1000000)).padStart(6, '0');
  const existing = await pocketbaseAdmin.listRecords<RecordModel>('auth_challenges', {
    filter: filter('user = {:user} && consumed_at = ""', { user: user.id }),
    perPage: 100,
  });
  for (const item of existing.items) {
    await pocketbaseAdmin.updateRecord('auth_challenges', item.id, { consumed_at: nowIso() });
  }
  const mfa = await getMfaRecord(user.id);
  const challenge = await pocketbaseAdmin.createRecord<RecordModel>('auth_challenges', {
    challenge_hash: sha256(id),
    user: user.id,
    pin_hash: keyedHash(pin),
    channel,
    purpose: 'sign_in',
    target_phone: '',
    expires_at: new Date(Date.now() + CHALLENGE_TTL_SECONDS * 1000).toISOString(),
    attempts: 0,
    pin_verified_at: '',
    consumed_at: '',
  });
  try {
    if (channel === 'email') {
      await pocketbaseAdmin.send('/api/aetherion/mfa/email', {
        method: 'POST',
        body: { to: String(user.email), pin },
      });
    } else {
      await sendSmsPin(String(user.phone || ''), pin);
    }
  } catch {
    await pocketbaseAdmin.updateRecord('auth_challenges', challenge.id, { consumed_at: nowIso() });
    throw new Error('MFA delivery failed');
  }
  return { challengeId: id, totpRequired: Boolean(mfa?.totp_enabled) };
};

export const sendSmsPin = async (phone: string, pin: string) => {
  const sid = process.env.TWILIO_ACCOUNT_SID || '';
  const token = process.env.TWILIO_AUTH_TOKEN || '';
  const from = process.env.TWILIO_FROM_NUMBER || '';
  if (!sid || !token || !from || !/^\+[1-9]\d{7,14}$/.test(phone)) throw new Error('SMS delivery is not configured');
  const body = new URLSearchParams({ To: phone, From: from, Body: `Your Aetherion BOSS verification code is ${pin}. It expires in 3 minutes.` });
  const response = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Messages.json`, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body,
  });
  if (!response.ok) throw new Error('SMS delivery failed');
};


export const issuePhoneVerificationChallenge = async (user: RecordModel, phone: string) => {
  const id = randomBytes(32).toString('base64url');
  const pin = String(randomInt(0, 1000000)).padStart(6, '0');
  const existing = await pocketbaseAdmin.listRecords<RecordModel>('auth_challenges', {
    filter: filter('user = {:user} && purpose = "phone" && consumed_at = ""', { user: user.id }),
    perPage: 100,
  });
  for (const item of existing.items) await pocketbaseAdmin.updateRecord('auth_challenges', item.id, { consumed_at: nowIso() });
  const challenge = await pocketbaseAdmin.createRecord<RecordModel>('auth_challenges', {
    challenge_hash: sha256(id), user: user.id, pin_hash: keyedHash(pin), channel: 'sms',
    purpose: 'phone', target_phone: phone,
    expires_at: new Date(Date.now() + CHALLENGE_TTL_SECONDS * 1000).toISOString(),
    attempts: 0, pin_verified_at: '', consumed_at: '',
  });
  try { await sendSmsPin(phone, pin); }
  catch {
    await pocketbaseAdmin.updateRecord('auth_challenges', challenge.id, { consumed_at: nowIso() });
    throw new Error('Phone verification delivery failed');
  }
  return { challengeId: id };
};

export const getActiveSession = async (request: Request): Promise<AuthSession | null> => {
  const raw = readCookie(request, COOKIE_SESSION);
  if (!raw) return null;
  const session = await findOne('app_sessions', 'session_hash = {:hash}', { hash: sha256(raw) });
  if (!session || session.revoked_at || Date.parse(String(session.expires_at)) <= Date.now()) return null;
  if (Date.now() - Date.parse(String(session.last_seen_at)) > 30 * 60 * 1000) { await revokeSession(session); return null; }
  if (Date.now() - Date.parse(String(session.last_seen_at)) > 60 * 1000) await pocketbaseAdmin.updateRecord('app_sessions', session.id, { last_seen_at: nowIso() });
  const userId = String(session.user || '');
  if (!userId) return null;
  let user: RecordModel;
  try { user = await pocketbaseAdmin.getRecord<RecordModel>('users', userId); } catch { return null; }
  if (user.status === 'disabled' || user.active === false) return null;
  return { session, user };
};

export const validateCsrf = (request: Request, session: RecordModel) => {
  if (!assertSameOrigin(request)) return false;
  const header = request.headers.get('x-csrf-token') || '';
  const cookie = readCookie(request, COOKIE_CSRF);
  if (!header || !cookie || !equalText(header, cookie)) return false;
  return equalText(keyedHash(header), String(session.csrf_hash || ''));
};

export const bootstrapCsrf = async (request: Request, session: RecordModel) => {
  const cookie = readCookie(request, COOKIE_CSRF);
  const hash = cookie ? keyedHash(cookie) : '';
  if (cookie && equalText(hash, String(session.csrf_hash || ''))) return { token: cookie, setCookie: null };
  const token = randomBytes(32).toString('base64url');
  await pocketbaseAdmin.updateRecord('app_sessions', session.id, { csrf_hash: keyedHash(token), last_seen_at: nowIso() });
  return { token, setCookie: csrfCookie(token, SESSION_TTL_SECONDS) };
};

export const createSession = async (user: RecordModel, request: Request) => {
  const sessionId = randomBytes(32).toString('base64url');
  const csrf = randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_TTL_SECONDS * 1000).toISOString();
  const ip = request.headers.get('x-real-ip') || '';
  const ua = request.headers.get('user-agent') || '';
  await pocketbaseAdmin.createRecord('app_sessions', {
    session_hash: sha256(sessionId),
    user: user.id,
    csrf_hash: keyedHash(csrf),
    expires_at: expires,
    last_seen_at: nowIso(),
    revoked_at: '',
    ip_hash: ip ? keyedHash(ip) : '',
    user_agent_hash: ua ? keyedHash(ua) : '',
  });
  return {
    user: safeUser(user),
    cookies: [sessionCookie(sessionId, SESSION_TTL_SECONDS), csrfCookie(csrf, SESSION_TTL_SECONDS)],
    csrfToken: csrf,
  };
};

export const revokeSession = async (session: RecordModel) => {
  await pocketbaseAdmin.updateRecord('app_sessions', session.id, { revoked_at: nowIso() });
};

export const revokeAllUserSessions = async (userId: string) => {
  const sessions = await pocketbaseAdmin.listRecords<RecordModel>('app_sessions', {
    filter: filter('user = {:user} && revoked_at = ""', { user: userId }),
    perPage: 500,
  });
  for (const session of sessions.items) await revokeSession(session);
};

export const getChallenge = async (challengeId: string) =>
  findOne('auth_challenges', 'challenge_hash = {:hash}', { hash: sha256(challengeId) });

export const verifyPinHash = (pin: string, expected: string) =>
  /^\d{6}$/.test(pin) && equalText(keyedHash(pin), expected);

export const decryptTotpSecret = decryptSecret;
export const encryptTotpSecret = encryptSecret;
export const hashRecoveryCode = (code: string) => keyedHash(code.trim().toUpperCase());

export const createRecoveryCodes = () => Array.from({ length: 10 }, () => randomBytes(6).toString('hex').toUpperCase());


/** Validate a WebSocket's server-held session hash without retaining the raw cookie. */
export const validateSessionHash = async (sessionHash: string, userId: string): Promise<boolean> => {
  if (!/^[a-f0-9]{64}$/i.test(sessionHash) || !userId) return false;
  const session = await findOne('app_sessions', 'session_hash = {:hash} && user = {:user}', { hash: sessionHash, user: userId });
  if (!session || session.revoked_at || Date.parse(String(session.expires_at)) <= Date.now()) return false;
  if (Date.now() - Date.parse(String(session.last_seen_at)) > 30 * 60 * 1000) return false;
  let user: RecordModel;
  try { user = await pocketbaseAdmin.getRecord<RecordModel>('users', userId); } catch { return false; }
  if (user.status === 'disabled' || user.active === false || String(user.role || '') !== 'admin') return false;
  if (Date.now() - Date.parse(String(session.last_seen_at)) > 60 * 1000) {
    await pocketbaseAdmin.updateRecord('app_sessions', session.id, { last_seen_at: nowIso() });
  }
  return true;
};
