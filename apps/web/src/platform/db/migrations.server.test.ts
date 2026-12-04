import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyPlatformMigrations } from './migrations.server.ts';
import type { SqlTransactionClient } from './tenant-transaction.server.ts';

const makePool = () => {
  const records = new Map<string, string>();
  const statements: string[] = [];
  const client: SqlTransactionClient = {
    query: async (statement, parameters = []) => {
      statements.push(statement);
      if (statement.startsWith('SELECT checksum_sha256')) {
        const checksum = records.get(String(parameters[0]));
        return { rows: checksum ? [{ checksum_sha256: checksum }] : [], rowCount: checksum ? 1 : 0 };
      }
      if (statement.startsWith('INSERT INTO platform.schema_migrations')) {
        records.set(String(parameters[0]), String(parameters[1]));
      }
      return { rows: [], rowCount: 0 };
    },
    release: () => {},
  };
  return { pool: { connect: async () => client }, statements };
};

test('checksums, applies once, and refuses to rewrite an applied migration', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'aetherion-migration-'));
  const path = join(directory, '0001_test.sql');
  try {
    await writeFile(path, 'CREATE SCHEMA test_space;');
    const h = makePool();
    const migrations = [{ version: '0001_test', fileUrl: pathToFileURL(path) }];
    assert.deepEqual(await applyPlatformMigrations(h.pool, migrations), {
      applied: ['0001_test'], alreadyApplied: [],
    });
    assert.deepEqual(await applyPlatformMigrations(h.pool, migrations), {
      applied: [], alreadyApplied: ['0001_test'],
    });
    assert.equal(h.statements.filter((x) => x === 'CREATE SCHEMA test_space;').length, 1);
    await writeFile(path, 'CREATE SCHEMA changed_space;');
    await assert.rejects(applyPlatformMigrations(h.pool, migrations), /has changed/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
