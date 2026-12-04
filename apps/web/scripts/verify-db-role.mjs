import { Client } from 'pg';

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error('[aetherion-db] DATABASE_URL is required.');
  process.exit(1);
}

const client = new Client({
  connectionString,
  connectionTimeoutMillis: 5000,
  application_name: 'aetherion-boss-db-verification',
});

const fail = (message) => {
  throw new Error(message);
};

try {
  await client.connect();

  const identity = await client.query(`
    SELECT current_user AS role_name,
           r.rolsuper,
           r.rolcreatedb,
           r.rolcreaterole,
           r.rolbypassrls
      FROM pg_roles r
     WHERE r.rolname = current_user
  `);
  const role = identity.rows[0];
  if (!role || role.role_name !== 'aetherion_runtime') fail('DATABASE_URL must connect as aetherion_runtime.');
  if (role.rolsuper || role.rolcreatedb || role.rolcreaterole || role.rolbypassrls) {
    fail('Runtime role must not be superuser, create databases, create roles, or bypass row-level security.');
  }

  const migrations = await client.query<{ count: string }>(
    'SELECT count(*)::text AS count FROM platform.schema_migrations',
  );
  if (Number(migrations.rows[0]?.count ?? 0) < 5) {
    fail('Expected all five first-party platform migrations to be applied.');
  }

  const rls = await client.query(`
    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'platform'
       AND c.relname IN ('workspaces', 'custom_fields', 'configuration_versions')
  `);
  if (rls.rows.length !== 3 || rls.rows.some((row) => !row.relrowsecurity || !row.relforcerowsecurity)) {
    fail('System Designer tables must have ENABLE and FORCE ROW LEVEL SECURITY.');
  }

  const sensitive = await client.query(`
    SELECT
      has_table_privilege(current_user, 'identity.password_credentials', 'SELECT') AS can_read_passwords,
      has_table_privilege(current_user, 'identity.auth_challenges', 'SELECT') AS can_read_challenges,
      has_table_privilege(current_user, 'identity.user_mfa_factors', 'SELECT') AS can_read_mfa_secrets,
      has_table_privilege(current_user, 'identity.recovery_codes', 'SELECT') AS can_read_recovery_codes
  `);
  if (Object.values(sensitive.rows[0] ?? {}).some(Boolean)) {
    fail('Runtime role must not directly read password, challenge, MFA secret, or recovery-code tables.');
  }

  console.log('[aetherion-db] runtime role, migration ledger, tenant RLS, and sensitive identity grants verified.');
} catch (error) {
  console.error('[aetherion-db] verification failed:', error instanceof Error ? error.message : 'unknown error');
  process.exitCode = 1;
} finally {
  await client.end().catch(() => {});
}
