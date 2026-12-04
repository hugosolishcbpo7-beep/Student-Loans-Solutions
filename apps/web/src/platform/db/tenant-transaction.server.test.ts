import test from 'node:test';
import assert from 'node:assert/strict';
import { isPlatformUuid, withActorTransaction, withTenantTransaction, type SqlTransactionClient } from './tenant-transaction.server.ts';

const tenantId = '10000000-0000-4000-8000-000000000001';
const actorId = '20000000-0000-4000-8000-000000000002';
const harness = (failRollback = false) => {
  const calls: Array<{ statement: string; parameters?: readonly unknown[] }> = [];
  let released = false;
  const client: SqlTransactionClient = {
    query: async <Row = Record<string, unknown>>(statement: string, parameters?: readonly unknown[]) => {
      calls.push({ statement, parameters });
      if (statement === 'ROLLBACK' && failRollback) throw new Error('synthetic rollback failure');
      return { rows: [] as Row[], rowCount: 0 };
    },
    release: () => { released = true; },
  };
  return { calls, pool: { connect: async () => client }, released: () => released };
};

test('platform UUID validation rejects malformed and nil UUIDs', () => {
  assert.equal(isPlatformUuid(tenantId), true);
  assert.equal(isPlatformUuid('bad'), false);
  assert.equal(isPlatformUuid('00000000-0000-0000-0000-000000000000'), false);
});
test('tenant context is transaction-local and the connection is always released', async () => {
  const h = harness();
  const value = await withTenantTransaction(h.pool, { tenantId, actorId }, async (client) => {
    await client.query('SELECT 1');
    return 42;
  });
  assert.equal(value, 42);
  assert.deepEqual(h.calls.map((x) => x.statement), [
    'BEGIN',
    "SELECT set_config('app.tenant_id', $1, true), set_config('app.actor_id', $2, true)",
    'SELECT 1',
    'COMMIT',
  ]);
  assert.deepEqual(h.calls[1].parameters, [tenantId, actorId]);
  assert.equal(h.released(), true);
});
test('failed work rolls back and releases connection', async () => {
  const h = harness();
  await assert.rejects(withTenantTransaction(h.pool, { tenantId, actorId }, async () => {
    throw new Error('synthetic work failure');
  }), /synthetic work failure/);
  assert.equal(h.calls.at(-1)?.statement, 'ROLLBACK');
  assert.equal(h.released(), true);
});
test('invalid tenant is rejected before opening a connection', async () => {
  let connectCalled = false;
  const pool = { connect: async () => { connectCalled = true; throw new Error('unexpected'); } };
  await assert.rejects(withTenantTransaction(pool, { tenantId: 'bad', actorId }, async () => 1), /valid tenant ID/);
  assert.equal(connectCalled, false);
});
test('rollback failure retains both original and rollback errors', async () => {
  const h = harness(true);
  await assert.rejects(withTenantTransaction(h.pool, { tenantId, actorId }, async () => {
    throw new Error('primary failure');
  }), (error: unknown) => error instanceof AggregateError && error.errors.length === 2);
  assert.equal(h.released(), true);
});

test('actor context is transaction-local and the connection is always released', async () => {
  const h = harness();
  const value = await withActorTransaction(h.pool, actorId, async (client) => {
    await client.query('SELECT 1');
    return 'ok';
  });
  assert.equal(value, 'ok');
  assert.deepEqual(h.calls.map((x) => x.statement), [
    'BEGIN',
    "SELECT set_config('app.actor_id', $1, true)",
    'SELECT 1',
    'COMMIT',
  ]);
  assert.deepEqual(h.calls[1].parameters, [actorId]);
  assert.equal(h.released(), true);
});

test('invalid actor is rejected before opening an identity transaction', async () => {
  let connectCalled = false;
  const pool = { connect: async () => { connectCalled = true; throw new Error('unexpected'); } };
  await assert.rejects(withActorTransaction(pool, 'bad', async () => 1), /valid authenticated actor ID/);
  assert.equal(connectCalled, false);
});

test('actor transaction rolls back and releases connection when identity work fails', async () => {
  const h = harness();
  await assert.rejects(withActorTransaction(h.pool, actorId, async () => {
    throw new Error('identity mutation failed');
  }), /identity mutation failed/);
  assert.equal(h.calls.at(-1)?.statement, 'ROLLBACK');
  assert.equal(h.released(), true);
});
