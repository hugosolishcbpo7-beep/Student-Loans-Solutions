import test from 'node:test';
import assert from 'node:assert/strict';
import { findLoginCandidate, recordPinAttempt, consumeVerifiedChallenge, revokeSession } from './identity.repository.server.ts';
import type { SqlTransactionClient } from '../db/tenant-transaction.server.ts';

const hash = 'a'.repeat(64);
const createPool = (responses: Array<{ rows: unknown[]; rowCount: number }>) => {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const client: SqlTransactionClient = {
    query: async <Row = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
      calls.push({ sql, values });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK') return { rows: [] as Row[], rowCount: 0 };
      const response = responses.shift() ?? { rows: [], rowCount: 0 };
      return { rows: response.rows as Row[], rowCount: response.rowCount };
    },
    release: () => {},
  };
  return { calls, pool: { connect: async () => client } };
};

test('login lookup normalizes email and uses a narrow server function', async () => {
  const h = createPool([{ rows: [{ user_id: 'user-1', password_hash: 'private' }], rowCount: 1 }]);
  const result = await findLoginCandidate(h.pool, ' OWNER@EXAMPLE.COM ');
  assert.equal(result?.user_id, 'user-1');
  assert.equal(h.calls[1].sql, 'SELECT * FROM identity.lookup_login_candidate($1)');
  assert.deepEqual(h.calls[1].values, ['owner@example.com']);
});

test('malformed emails and challenge digests are rejected before queries', async () => {
  const h = createPool([]);
  assert.equal(await findLoginCandidate(h.pool, 'not-an-email'), null);
  assert.equal(await recordPinAttempt(h.pool, 'bad', hash), null);
  assert.equal(await consumeVerifiedChallenge(h.pool, 'bad'), null);
  assert.equal(h.calls.length, 0);
});

test('PIN attempts call the atomic SQL function rather than read-then-write logic', async () => {
  const h = createPool([{ rows: [{ user_id: 'user-1', pin_matches: false, failed_attempts: 4 }], rowCount: 1 }]);
  const result = await recordPinAttempt(h.pool, hash, 'b'.repeat(64));
  assert.deepEqual(result, { userId: 'user-1', matches: false, failedAttempts: 4 });
  assert.equal(h.calls[1].sql, 'SELECT * FROM identity.verify_pin_attempt($1,$2)');
});

test('challenge redemption and session revocation use atomic server functions', async () => {
  const challenge = createPool([{ rows: [{ user_id: 'user-1', purpose: 'login', delivery_channel: 'email' }], rowCount: 1 }]);
  assert.equal((await consumeVerifiedChallenge(challenge.pool, hash))?.purpose, 'login');
  assert.equal(challenge.calls[1].sql, 'SELECT * FROM identity.consume_verified_challenge($1)');
  const session = createPool([{ rows: [{ revoke_session: true }], rowCount: 1 }]);
  assert.equal(await revokeSession(session.pool, hash), true);
  assert.equal(session.calls[1].sql, 'SELECT identity.revoke_session($1) AS revoke_session');
});