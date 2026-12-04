import { Pool, type PoolConfig } from 'pg';

const integerSetting = (name: string, fallback: number, min: number, max: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^[0-9]+$/.test(raw)) throw new Error(`Invalid ${name}: expected an integer.`);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`Invalid ${name}: expected a value between ${min} and ${max}.`);
  }
  return value;
};

const requiredDatabaseUrl = (name: string): string => {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required. Configure a PostgreSQL connection; PocketBase is not a fallback.`);
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new Error(`${name} must be a valid PostgreSQL URL.`); }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol) || !parsed.hostname || !parsed.pathname.slice(1)) {
    throw new Error(`${name} must use postgres:// or postgresql:// with a host and database name.`);
  }
  return value;
};

const poolConfig = (urlName: string, applicationName: string): PoolConfig => ({
  connectionString: requiredDatabaseUrl(urlName),
  application_name: applicationName,
  max: integerSetting('AETHERION_DB_POOL_MAX', 10, 1, 50),
  min: integerSetting('AETHERION_DB_POOL_MIN', 0, 0, 20),
  connectionTimeoutMillis: integerSetting('AETHERION_DB_CONNECT_TIMEOUT_MS', 5000, 250, 60000),
  idleTimeoutMillis: integerSetting('AETHERION_DB_IDLE_TIMEOUT_MS', 30000, 1000, 300000),
  statement_timeout: integerSetting('AETHERION_DB_STATEMENT_TIMEOUT_MS', 15000, 100, 120000),
  query_timeout: integerSetting('AETHERION_DB_QUERY_TIMEOUT_MS', 20000, 100, 120000),
  allowExitOnIdle: false,
});

const attachPoolErrorHandler = (pool: Pool, label: string): Pool => {
  pool.on('error', (error: Error) => {
    // Never log connection strings, query parameters, or customer data.
    console.error(`[aetherion-db] ${label} idle client error:`, error.message);
  });
  return pool;
};

/** Application pool. Its URL must authenticate as the least-privilege runtime role. */
export const createRuntimePool = (): Pool =>
  attachPoolErrorHandler(new Pool(poolConfig('DATABASE_URL', 'aetherion-boss-runtime')), 'runtime');

/** Migration pool. Kept separate and only used by the explicit migration command. */
export const createMigrationPool = (): Pool =>
  attachPoolErrorHandler(new Pool({
    ...poolConfig('MIGRATOR_DATABASE_URL', 'aetherion-boss-migrator'),
    max: 2,
    min: 0,
  }), 'migrator');

export const runtimePool = createRuntimePool();

export const verifyDatabaseReadiness = async (): Promise<void> => {
  const result = await runtimePool.query<{ database_name: string; current_role: string; migration_count: string | null }>(
    `SELECT current_database() AS database_name,
            current_user AS current_role,
            (SELECT count(*)::text FROM platform.schema_migrations) AS migration_count`,
  );
  const row = result.rows[0];
  if (!row || Number(row.migration_count) < 4) {
    throw new Error('Aetherion database schema is not ready. Apply all first-party migrations with the dedicated migrator connection.');
  }
  if (row.current_role === 'postgres' || row.current_role === 'aetherion_migrator') {
    throw new Error('DATABASE_URL must use the restricted aetherion_runtime role, not a database owner or migrator role.');
  }
};

export const closeDatabasePools = async (): Promise<void> => {
  await runtimePool.end();
};
