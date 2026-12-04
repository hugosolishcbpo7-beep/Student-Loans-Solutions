import { withTransaction, type SqlConnectionPool } from '../db/tenant-transaction.server.ts';

export type LoginCandidate = {
  user_id: string; normalized_email: string; display_name: string; account_status: string;
  password_hash: string; hash_algorithm: string; password_parameters: Record<string, unknown>;
};
export type ActiveSession = {
  session_id: string; user_id: string; active_tenant_id: string | null; csrf_token_hash: string;
  expires_at: Date; last_seen_at: Date; display_name: string; email: string; account_status: string;
};
export type VerifiedChallenge = { user_id: string; purpose: string; delivery_channel: string };

const isSha256Hex = (value: string): boolean => /^[a-f0-9]{64}$/i.test(value);

export const findLoginCandidate = async (pool: SqlConnectionPool, email: string): Promise<LoginCandidate | null> => {
  const normalizedEmail = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail) || normalizedEmail.length > 254) return null;
  return withTransaction(pool, async (client) => {
    const result = await client.query<LoginCandidate>(
      'SELECT * FROM identity.lookup_login_candidate($1)', [normalizedEmail],
    );
    return result.rows[0] ?? null;
  });
};

export const createUserSession = async (
  pool: SqlConnectionPool,
  input: { userId: string; tenantId: string | null; sessionHash: string; csrfHash: string; expiresAt: Date },
): Promise<string> => {
  if (!isSha256Hex(input.sessionHash) || !isSha256Hex(input.csrfHash)) throw new TypeError('Session hashes must be SHA-256 hex values.');
  return withTransaction(pool, async (client) => {
    const result = await client.query<{ create_session: string }>(
      'SELECT identity.create_session($1,$2,$3,$4,$5) AS create_session',
      [input.userId, input.tenantId, input.sessionHash, input.csrfHash, input.expiresAt],
    );
    const sessionId = result.rows[0]?.create_session;
    if (!sessionId) throw new Error('Session creation did not return a session identifier.');
    return sessionId;
  });
};

export const findActiveSession = async (pool: SqlConnectionPool, sessionHash: string): Promise<ActiveSession | null> => {
  if (!isSha256Hex(sessionHash)) return null;
  return withTransaction(pool, async (client) => {
    const result = await client.query<ActiveSession>(
      'SELECT * FROM identity.lookup_active_session($1)', [sessionHash],
    );
    return result.rows[0] ?? null;
  });
};

export const recordPinAttempt = async (
  pool: SqlConnectionPool, challengeHash: string, candidatePinHash: string,
): Promise<{ userId: string; matches: boolean; failedAttempts: number } | null> => {
  if (!isSha256Hex(challengeHash) || !isSha256Hex(candidatePinHash)) return null;
  return withTransaction(pool, async (client) => {
    const result = await client.query<{ user_id: string; pin_matches: boolean; failed_attempts: number }>(
      'SELECT * FROM identity.verify_pin_attempt($1,$2)', [challengeHash, candidatePinHash],
    );
    const row = result.rows[0];
    return row ? { userId: row.user_id, matches: row.pin_matches, failedAttempts: row.failed_attempts } : null;
  });
};

export const consumeVerifiedChallenge = async (pool: SqlConnectionPool, challengeHash: string): Promise<VerifiedChallenge | null> => {
  if (!isSha256Hex(challengeHash)) return null;
  return withTransaction(pool, async (client) => {
    const result = await client.query<VerifiedChallenge>(
      'SELECT * FROM identity.consume_verified_challenge($1)', [challengeHash],
    );
    return result.rows[0] ?? null;
  });
};

export const revokeSession = async (pool: SqlConnectionPool, sessionHash: string): Promise<boolean> => {
  if (!isSha256Hex(sessionHash)) return false;
  return withTransaction(pool, async (client) => {
    const result = await client.query<{ revoke_session: boolean }>(
      'SELECT identity.revoke_session($1) AS revoke_session', [sessionHash],
    );
    return result.rows[0]?.revoke_session === true;
  });
};

export const consumeRecoveryCode = async (pool: SqlConnectionPool, userId: string, codeHash: string): Promise<boolean> => {
  if (!isSha256Hex(codeHash)) return false;
  return withTransaction(pool, async (client) => {
    const result = await client.query<{ consume_recovery_code: boolean }>(
      'SELECT identity.consume_recovery_code($1,$2) AS consume_recovery_code', [userId, codeHash],
    );
    return result.rows[0]?.consume_recovery_code === true;
  });
};
export type AuthChallenge = {
  challenge_id: string;
  user_id: string;
  purpose: string;
  delivery_channel: 'email' | 'sms';
  delivery_target: string;
  pin_hash: string;
  failed_attempts: number;
  created_at: Date;
  expires_at: Date;
  verified_at: Date | null;
  consumed_at: Date | null;
  account_email: string;
  account_display_name: string;
  account_status: string;
  account_phone: string | null;
  phone_verified_at: Date | null;
};

export type EncryptedTotpFactor = {
  factor_id: string;
  user_id: string;
  secret_ciphertext: Buffer;
  secret_nonce: Buffer;
  secret_auth_tag: Buffer;
  encryption_key_id: string;
};

/** Atomically invalidates the previous live challenge and creates a new one. */
export const createAuthChallenge = async (
  pool: SqlConnectionPool,
  input: {
    userId: string;
    challengeHash: string;
    purpose: 'login' | 'phone_verification' | 'email_verification' | 'password_reset' | 'account_recovery';
    channel: 'email' | 'sms';
    target: string;
    pinHash: string;
    expiresAt: Date;
  },
): Promise<string> => {
  if (!isSha256Hex(input.challengeHash) || !isSha256Hex(input.pinHash)) {
    throw new TypeError('Challenge and PIN hashes must be SHA-256 hex values.');
  }
  if (!input.target.trim() || input.target.length > 254) {
    throw new TypeError('A valid challenge delivery target is required.');
  }
  return withTransaction(pool, async (client) => {
    const result = await client.query<{ create_auth_challenge: string }>(
      'SELECT identity.create_auth_challenge($1,$2,$3,$4,$5,$6,$7) AS create_auth_challenge',
      [input.userId, input.challengeHash, input.purpose, input.channel, input.target, input.pinHash, input.expiresAt],
    );
    const id = result.rows[0]?.create_auth_challenge;
    if (!id) throw new Error('Challenge creation did not return an identifier.');
    return id;
  });
};

/** Reads only a non-consumed, non-expired challenge for an active account. */
export const findAuthChallenge = async (
  pool: SqlConnectionPool,
  challengeHash: string,
): Promise<AuthChallenge | null> => {
  if (!isSha256Hex(challengeHash)) return null;
  return withTransaction(pool, async (client) => {
    const result = await client.query<AuthChallenge>(
      'SELECT * FROM identity.lookup_auth_challenge($1)', [challengeHash],
    );
    return result.rows[0] ?? null;
  });
};

/** Returns encrypted TOTP material only after the PIN stage of a live login challenge. */
export const findTotpForVerifiedChallenge = async (
  pool: SqlConnectionPool,
  challengeHash: string,
): Promise<EncryptedTotpFactor | null> => {
  if (!isSha256Hex(challengeHash)) return null;
  return withTransaction(pool, async (client) => {
    const result = await client.query<EncryptedTotpFactor>(
      'SELECT * FROM identity.lookup_totp_for_verified_challenge($1)', [challengeHash],
    );
    return result.rows[0] ?? null;
  });
};
