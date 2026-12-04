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