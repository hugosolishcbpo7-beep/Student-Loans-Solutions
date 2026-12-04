import { createMigrationPool } from './postgres.server.ts';
import { applyPlatformMigrations } from './migrations.server.ts';

const pool = createMigrationPool();

try {
  const result = await applyPlatformMigrations(pool);
  for (const version of result.applied) console.log(`[aetherion-db] applied ${version}`);
  for (const version of result.alreadyApplied) console.log(`[aetherion-db] already applied ${version}`);
  console.log(`[aetherion-db] migration run complete: ${result.applied.length} applied, ${result.alreadyApplied.length} unchanged`);
} catch (error) {
  console.error('[aetherion-db] migration failed:', error instanceof Error ? error.message : 'unknown error');
  process.exitCode = 1;
} finally {
  await pool.end();
}
