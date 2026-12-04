import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { withTransaction, type SqlConnectionPool } from './tenant-transaction.server.ts';

export type PlatformMigration = { version: string; fileUrl: URL };
const defaultMigrations: readonly PlatformMigration[] = [
  { version: '0001_platform_core', fileUrl: new URL('../../../db/migrations/0001_platform_core.sql', import.meta.url) },
  { version: '0002_platform_authorization_guards', fileUrl: new URL('../../../db/migrations/0002_platform_authorization_guards.sql', import.meta.url) },
  { version: '0003_identity_security', fileUrl: new URL('../../../db/migrations/0003_identity_security.sql', import.meta.url) },
  { version: '0004_universal_system_designer', fileUrl: new URL('../../../db/migrations/0004_universal_system_designer.sql', import.meta.url) },
  { version: '0005_configuration_immutability', fileUrl: new URL('../../../db/migrations/0005_configuration_immutability.sql', import.meta.url) },
  { version: '0006_auth_challenge_lifecycle', fileUrl: new URL('../../../db/migrations/0006_auth_challenge_lifecycle.sql', import.meta.url) },
  { version: '0007_identity_lifecycle_operations', fileUrl: new URL('../../../db/migrations/0007_identity_lifecycle_operations.sql', import.meta.url) },
  { version: '0008_auth_factor_completion', fileUrl: new URL('../../../db/migrations/0008_auth_factor_completion.sql', import.meta.url) },
  { version: '0009_auth_proof_hardening', fileUrl: new URL('../../../db/migrations/0009_auth_proof_hardening.sql', import.meta.url) },
  { version: '0010_totp_enrollment_proof', fileUrl: new URL('../../../db/migrations/0010_totp_enrollment_proof.sql', import.meta.url) },
  { version: '0011_platform_owner_bootstrap_and_session_proof', fileUrl: new URL('../../../db/migrations/0011_platform_owner_bootstrap_and_session_proof.sql', import.meta.url) },
  { version: '0012_runtime_schema_privileges', fileUrl: new URL('../../../db/migrations/0012_runtime_schema_privileges.sql', import.meta.url) },
];
const digest = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

export const applyPlatformMigrations = async (
  pool: SqlConnectionPool, migrations: readonly PlatformMigration[] = defaultMigrations,
): Promise<{ applied: string[]; alreadyApplied: string[] }> => {
  const applied: string[] = [];
  const alreadyApplied: string[] = [];
  const seen = new Set<string>();
  for (const migration of migrations) {
    if (!/^[0-9]{4}_[a-z0-9_]+$/.test(migration.version) || seen.has(migration.version)) {
      throw new TypeError('Migration versions must be unique and use the expected numeric naming format.');
    }
    seen.add(migration.version);
    const sql = await readFile(migration.fileUrl, 'utf8');
    if (!sql.trim()) throw new Error('Migration ' + migration.version + ' is empty.');
    const checksum = digest(sql);
    const outcome = await withTransaction(pool, async (client) => {
      // The connection authenticates as aetherion_migrator. DDL is performed
      // as the NOLOGIN schema owner so objects and default privileges have a
      // stable owner independent of the operator account.
      await client.query('SET LOCAL ROLE aetherion_owner');
      await client.query('SELECT pg_advisory_xact_lock(410234520001::bigint)');
      await client.query('CREATE SCHEMA IF NOT EXISTS platform');
      await client.query('CREATE TABLE IF NOT EXISTS platform.schema_migrations (' +
        'version varchar(120) PRIMARY KEY, checksum_sha256 char(64) NOT NULL, ' +
        'applied_at timestamptz NOT NULL DEFAULT now(), execution_ms integer)');
      const existing = await client.query<{ checksum_sha256: string }>(
        'SELECT checksum_sha256 FROM platform.schema_migrations WHERE version = $1', [migration.version],
      );
      if (existing.rows.length) {
        if (existing.rows[0].checksum_sha256 !== checksum) {
          throw new Error('Applied migration ' + migration.version + ' has changed. Add a new migration instead.');
        }
        return 'already' as const;
      }
      const started = Date.now();
      await client.query(sql);
      await client.query(
        'INSERT INTO platform.schema_migrations (version, checksum_sha256, execution_ms) VALUES ($1,$2,$3)',
        [migration.version, checksum, Date.now() - started],
      );
      return 'applied' as const;
    });
    if (outcome === 'applied') applied.push(migration.version);
    else alreadyApplied.push(migration.version);
  }
  return { applied, alreadyApplied };
};
