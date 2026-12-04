import test from 'node:test';
import assert from 'node:assert/strict';
import { createTenantLead, listTenantLeads } from './leads.repository.server.ts';
import type { SqlTransactionClient } from '../db/tenant-transaction.server.ts';

const tenantId = '10000000-0000-4000-8000-000000000001';
const actorId = '20000000-0000-4000-8000-000000000002';
const harness = (responses: Array<{ rows: unknown[]; rowCount: number }>) => {
  const calls: Array<{ sql: string; values?: readonly unknown[] }> = [];
  const client: SqlTransactionClient = {
    query: async <Row = Record<string, unknown>>(sql: string, values?: readonly unknown[]) => {
      calls.push({ sql, values });
      if (sql === 'BEGIN' || sql === 'COMMIT' || sql === 'ROLLBACK' || sql.startsWith("SELECT set_config('app.tenant_id'")) return { rows: [] as Row[], rowCount: 0 };
      const response = responses.shift() ?? { rows: [], rowCount: 0 };
      return { rows: response.rows as Row[], rowCount: response.rowCount };
    },
    release: () => {},
  };
  return { calls, pool: { connect: async () => client } };
};

test('lead create binds the active tenant and authenticated actor as query parameters', async () => {
  const expected = { id: 'lead-1', tenant_id: tenantId, full_name: 'Test Borrower' };
  const h = harness([{ rows: [expected], rowCount: 1 }]);
  const item = await createTenantLead(h.pool, { tenantId, actorId }, {
    fullName: ' Test Borrower ', email: 'TEST@example.com', consent: false,
  });
  assert.equal(item.id, 'lead-1');
  const insert = h.calls.find((call) => call.sql.startsWith('INSERT INTO crm.leads'));
  assert.ok(insert);
  assert.equal(insert.values?.[0], tenantId);
  assert.equal(insert.values?.[1], 'Test Borrower');
  assert.equal(insert.values?.[2], 'test@example.com');
  assert.equal(insert.values?.[12], actorId);
});

test('lead list scopes every query by tenant and uses bound search input', async () => {
  const h = harness([
    { rows: [{ count: '1' }], rowCount: 1 },
    { rows: [{ id: 'lead-1', tenant_id: tenantId }], rowCount: 1 },
  ]);
  const result = await listTenantLeads(h.pool, { tenantId, actorId }, { search: "x%' OR true --", page: 1 });
  assert.equal(result.total, 1);
  const queries = h.calls.filter((call) => call.sql.startsWith('SELECT count(*)') || call.sql.startsWith('SELECT id, tenant_id'));
  assert.equal(queries.length, 2);
  assert.ok(queries.every((call) => call.values?.[0] === tenantId));
  assert.ok(queries.every((call) => call.sql.includes('ILIKE $2')));
  assert.equal(queries[0].values?.[1], "%x%' OR true --%");
  assert.equal(queries[1].values?.[1], "%x%' OR true --%");
});

test('lead create requires a consent timestamp when the borrower grants consent', async () => {
  const h = harness([]);
  await assert.rejects(createTenantLead(h.pool, { tenantId, actorId }, { fullName: 'Borrower', consent: true }), /Consent timestamp/);
  assert.equal(h.calls.length, 0);
});

test('invalid scope is rejected before a database connection is acquired', async () => {
  let connectCalled = false;
  const pool = { connect: async () => { connectCalled = true; throw new Error('unexpected'); } };
  await assert.rejects(listTenantLeads(pool, { tenantId: 'bad', actorId }), /valid tenant ID/);
  assert.equal(connectCalled, false);
});