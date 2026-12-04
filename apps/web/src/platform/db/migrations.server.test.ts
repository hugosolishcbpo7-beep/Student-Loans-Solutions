import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyPlatformMigrations } from './migrations.server.ts';
import type { SqlTransactionClient } from './tenant-transaction.server.ts';

const createPool = () => {
  const records = new Map<string, string>();
  const statements: string[] = [];
  const client: SqlTransactionClient = {
    query: async <Row = Record<string, unknown>>(sql: string, parameters: readonly unknown[] = []) => {
      statements.push(sql);
      if (sql.startsWith('SELECT checksum_sha256')) {
        const checksum = records.get(String(parameters[0]));
        return { rows: (checksum ? [{ checksum_sha256: checksum }] : []) as Row[], rowCount: checksum ? 1 : 0 };
      }
      if (sql.startsWith('INSERT INTO platform.schema_migrations')) records.set(String(parameters[0]), String(parameters[1]));
      return { rows: [] as Row[], rowCount: 0 };
    },
    release: () => {},
  };
  return { pool: { connect: async () => client }, statements };
};

test('migration runner applies once, records checksum, and rejects edits after apply', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aetherion-migration-'));
  const file = join(directory, '0001_test.sql');
  try {
    await writeFile(file, 'CREATE SCHEMA test_space;');
    const harness = createPool();
    const migrations = [{ version: '0001_test', fileUrl: pathToFileURL(file) }];
    assert.deepEqual(await applyPlatformMigrations(harness.pool, migrations), { applied: ['0001_test'], alreadyApplied: [] });
    assert.deepEqual(await applyPlatformMigrations(harness.pool, migrations), { applied: [], alreadyApplied: ['0001_test'] });
    assert.equal(harness.statements.filter((sql) => sql === 'CREATE SCHEMA test_space;').length, 1);
    await writeFile(file, 'CREATE SCHEMA changed_space;');
    await assert.rejects(applyPlatformMigrations(harness.pool, migrations), /has changed/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});