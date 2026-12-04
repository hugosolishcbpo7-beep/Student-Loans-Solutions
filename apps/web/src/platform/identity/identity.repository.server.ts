import { withActorTransaction, withTransaction, type SqlConnectionPool } from '../db/tenant-transaction.server.ts';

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
  failed_attempts: number;
  created_at: Date;
  expires_at: Date;
  verified_at: Date | null;
  totp_verified_at: Date | null;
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


export type ActorTotpFactor = {
  factor_id: string;
  secret_ciphertext: Buffer;
  secret_nonce: Buffer;
  secret_auth_tag: Buffer;
  encryption_key_id: string;
  enabled_at: Date | null;
};

export const challengeRequiresTotp = async (
  pool: SqlConnectionPool, challengeHash: string,
): Promise<boolean> => {
  if (!isSha256Hex(challengeHash)) return false;
  return withTransaction(pool, async (client) => {
    const result = await client.query<{ challenge_requires_totp: boolean }>(
      'SELECT identity.challenge_requires_totp($1) AS challenge_requires_totp', [challengeHash],
    );
    return result.rows[0]?.challenge_requires_totp === true;
  });
};

export const markTotpVerified = async (
  pool: SqlConnectionPool, challengeHash: string, timeStep: number,
): Promise<boolean> => {
  if (!isSha256Hex(challengeHash) || !Number.isSafeInteger(timeStep) || timeStep < 0) return false;
  return withTransaction(pool, async (client) => {
    const result = await client.query<{ mark_totp_verified: boolean }>(
      'SELECT identity.mark_totp_verified($1,$2) AS mark_totp_verified', [challengeHash, timeStep],
    );
    return result.rows[0]?.mark_totp_verified === true;
  });
};

export const recordTotpFailure = async (
  pool: SqlConnectionPool, challengeHash: string,
): Promise<number | null> => {
  if (!isSha256Hex(challengeHash)) return null;
  return withTransaction(pool, async (client) => {
    const result = await client.query<{ record_totp_failure: number | null }>(
      'SELECT identity.record_totp_failure($1) AS record_totp_failure', [challengeHash],
    );
    return result.rows[0]?.record_totp_failure ?? null;
  });
};

export const consumeRecoveryCodeForChallenge = async (
  pool: SqlConnectionPool, challengeHash: string, codeHash: string,
): Promise<boolean> => {
  if (!isSha256Hex(challengeHash) || !isSha256Hex(codeHash)) return false;
  return withTransaction(pool, async (client) => {
    const result = await client.query<{ consume_recovery_code_for_challenge: boolean }>(
      'SELECT identity.consume_recovery_code_for_challenge($1,$2) AS consume_recovery_code_for_challenge',
      [challengeHash, codeHash],
    );
    return result.rows[0]?.consume_recovery_code_for_challenge === true;
  });
};

export const setPendingPhone = async (
  pool: SqlConnectionPool, actorId: string, phone: string,
): Promise<boolean> => {
  if (!/^\+[1-9][0-9]{7,14}$/.test(phone)) return false;
  return withActorTransaction(pool, actorId, async (client) => {
    const result = await client.query<{ set_pending_phone: boolean }>(
      'SELECT identity.set_pending_phone($1,$2) AS set_pending_phone', [actorId, phone],
    );
    return result.rows[0]?.set_pending_phone === true;
  });
};

export const completePhoneVerification = async (
  pool: SqlConnectionPool, actorId: string, challengeHash: string,
): Promise<boolean> => {
  if (!isSha256Hex(challengeHash)) return false;
  return withActorTransaction(pool, actorId, async (client) => {
    const result = await client.query<{ complete_phone_verification: boolean }>(
      'SELECT identity.complete_phone_verification($1) AS complete_phone_verification', [challengeHash],
    );
    return result.rows[0]?.complete_phone_verification === true;
  });
};

export const findTotpForActor = async (
  pool: SqlConnectionPool, actorId: string,
): Promise<ActorTotpFactor | null> => withActorTransaction(pool, actorId, async (client) => {
  const result = await client.query<ActorTotpFactor>(
    'SELECT * FROM identity.lookup_totp_for_user($1)', [actorId],
  );
  return result.rows[0] ?? null;
});

export const saveTotpEnrollment = async (
  pool: SqlConnectionPool,
  actorId: string,
  input: {
    ciphertext: Buffer;
    nonce: Buffer;
    authTag: Buffer;
    encryptionKeyId: string;
    label?: string;
  },
): Promise<string> => {
  if (!input.ciphertext.length || input.nonce.length !== 12 || input.authTag.length !== 16 ||
      !input.encryptionKeyId || input.encryptionKeyId.length > 80) {
    throw new TypeError('Invalid encrypted TOTP enrollment material.');
  }
  return withActorTransaction(pool, actorId, async (client) => {
    const result = await client.query<{ save_totp_enrollment: string }>(
      'SELECT identity.save_totp_enrollment($1,$2,$3,$4,$5,$6) AS save_totp_enrollment',
      [actorId, input.ciphertext, input.nonce, input.authTag, input.encryptionKeyId, input.label ?? 'Authenticator'],
    );
    const id = result.rows[0]?.save_totp_enrollment;
    if (!id) throw new Error('TOTP enrollment was not saved.');
    return id;
  });
};

export const confirmTotpEnrollment = async (
  pool: SqlConnectionPool,
  actorId: string,
  timeStep: number,
  recoveryCodeHashes: string[],
): Promise<boolean> => {
  if (!Number.isSafeInteger(timeStep) || timeStep < 0 ||
      recoveryCodeHashes.length !== 10 || recoveryCodeHashes.some((hash) => !isSha256Hex(hash)) ||
      new Set(recoveryCodeHashes).size !== 10) return false;
  return withActorTransaction(pool, actorId, async (client) => {
    const result = await client.query<{ confirm_totp_enrollment: boolean }>(
      'SELECT identity.confirm_totp_enrollment($1,$2,$3::text[]) AS confirm_totp_enrollment',
      [actorId, timeStep, recoveryCodeHashes],
    );
    return result.rows[0]?.confirm_totp_enrollment === true;
  });
};

export const disableTotp = async (
  pool: SqlConnectionPool, actorId: string,
): Promise<boolean> => withActorTransaction(pool, actorId, async (client) => {
  const result = await client.query<{ disable_totp: boolean }>(
    'SELECT identity.disable_totp($1) AS disable_totp', [actorId],
  );
  return result.rows[0]?.disable_totp === true;
});

export const revokeAllUserSessions = async (
  pool: SqlConnectionPool, actorId: string,
): Promise<number> => withActorTransaction(pool, actorId, async (client) => {
  const result = await client.query<{ revoke_all_user_sessions: number }>(
    'SELECT identity.revoke_all_user_sessions($1) AS revoke_all_user_sessions', [actorId],
  );
  return result.rows[0]?.revoke_all_user_sessions ?? 0;
});
