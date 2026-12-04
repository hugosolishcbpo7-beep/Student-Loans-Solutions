import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createAuthChallenge,
  findAuthChallenge,
  findTotpForVerifiedChallenge,
} from './identity.repository.server.ts';
import type { SqlTransactionClient } from '../db/tenant-transaction.server.ts';

const hash = 'a'.repeat(64);
const pinHash = 'b'.repeat(64);
const userId = '10000000-0000-4000-8000-000000000001';
const createPool = (responses: Array<{ rows: unknown[]; rowCount: number }>) => {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  let released = false;
  const client: SqlTransactionClient = {
    query: async <Row = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
      calls.push({ sql, values });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] as Row[], rowCount: 0 };
      const response = responses.shift() ?? { rows: [], rowCount: 0 };
      return { rows: response.rows as Row[], rowCount: response.rowCount };
    },
    release: () => { released = true; },
  };
  return { calls, pool: { connect: async () => client }, released: () => released };
};

test('challenge creation delegates atomic invalidation and issuance to PostgreSQL', async () => {
  const h = createPool([{ rows: [{ create_auth_challenge: 'challenge-1' }], rowCount: 1 }]);
  const expiresAt = new Date(Date.now() + 180_000);
  const id = await createAuthChallenge(h.pool, {
    userId, challengeHash: hash, purpose: 'login', channel: 'email',
    target: 'owner@example.com', pinHash, expiresAt,
  });
  assert.equal(id, 'challenge-1');
  const statement = h.calls.find((call) => call.sql.includes('identity.create_auth_challenge'));
  assert.ok(statement);
  assert.deepEqual(statement.values, [
    userId, hash, 'login', 'email', 'owner@example.com', pinHash, expiresAt,
  ]);
  assert.equal(h.released(), true);
});

test('challenge creation rejects malformed hash material before acquiring a connection', async () => {
  let connectCalled = false;
  const pool = { connect: async () => { connectCalled = true; throw new Error('unexpected'); } };
  await assert.rejects(createAuthChallenge(pool, {
    userId, challengeHash: 'bad', purpose: 'login', channel: 'email',
    target: 'owner@example.com', pinHash, expiresAt: new Date(Date.now() + 60_000),
  }), /SHA-256 hex/);
  assert.equal(connectCalled, false);
});

test('challenge lookup rejects malformed hashes and uses the narrow database function', async () => {
  const invalid = createPool([]);
  assert.equal(await findAuthChallenge(invalid.pool, 'bad'), null);
  assert.equal(invalid.calls.length, 0);

  const challenge = {
    challenge_id: 'challenge-1',
    user_id: userId,
    purpose: 'login',
    delivery_channel: 'email',
    delivery_target: 'owner@example.com',
    pin_hash: pinHash,
    failed_attempts: 0,
    created_at: new Date(),
    expires_at: new Date(Date.now() + 60_000),
    verified_at: null,
    consumed_at: null,
    account_email: 'owner@example.com',
    account_display_name: 'Platform Owner',
    account_status: 'active',
    account_phone: null,
    phone_verified_at: null,
  };
  const h = createPool([{ rows: [challenge], rowCount: 1 }]);
  assert.equal((await findAuthChallenge(h.pool, hash))?.challenge_id, 'challenge-1');
  assert.ok(h.calls.some((call) => call.sql.includes('identity.lookup_auth_challenge')));
});

test('TOTP material lookup is restricted to verified, live login challenges by PostgreSQL', async () => {
  const factor = {
    factor_id: 'factor-1',
    user_id: userId,
    secret_ciphertext: Buffer.from('encrypted'),
    secret_nonce: Buffer.alloc(12),
    secret_auth_tag: Buffer.alloc(16),
    encryption_key_id: 'key-v1',
  };
  const invalid = createPool([]);
  assert.equal(await findTotpForVerifiedChallenge(invalid.pool, 'bad'), null);
  assert.equal(invalid.calls.length, 0);

  const h = createPool([{ rows: [factor], rowCount: 1 }]);
  const result = await findTotpForVerifiedChallenge(h.pool, hash);
  assert.equal(result?.factor_id, 'factor-1');
  assert.ok(h.calls.some((call) => call.sql.includes('identity.lookup_totp_for_verified_challenge')));
});
