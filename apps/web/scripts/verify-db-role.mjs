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
           r.rolbypassrls,
           r.rolinherit,
           has_database_privilege(current_user, current_database(), 'CREATE') AS can_create_database,
           has_schema_privilege(current_user, 'public', 'CREATE') AS can_create_public_objects
      FROM pg_roles r
     WHERE r.rolname = current_user
  `);
  const role = identity.rows[0];
  if (!role || role.role_name !== 'aetherion_runtime') fail('DATABASE_URL must connect as aetherion_runtime.');
  if (role.rolsuper || role.rolcreatedb || role.rolcreaterole || role.rolbypassrls || role.rolinherit || role.can_create_database || role.can_create_public_objects) {
    fail('Runtime role must not be superuser, create databases, create roles, or bypass row-level security.');
  }

  const migrations = await client.query(
    'SELECT count(*)::text AS count FROM platform.schema_migrations',
  );
  if (Number(migrations.rows[0]?.count ?? 0) < 12) {
    fail('Expected all twelve first-party platform migrations to be applied.');
  }

  const rls = await client.query(`
    SELECT n.nspname, c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE (n.nspname, c.relname) IN (
       ('platform','tenants'), ('platform','legal_entities'),
       ('platform','business_identities'), ('platform','business_units'),
       ('platform','tenant_memberships'), ('platform','tenant_membership_roles'),
       ('platform','platform_role_assignments'), ('platform','legacy_record_map'),
       ('platform','workspaces'), ('platform','workspace_modules'),
       ('platform','custom_entities'), ('platform','custom_fields'),
       ('platform','record_layouts'), ('platform','pipelines'),
       ('platform','pipeline_stages'), ('platform','pipeline_transitions'),
       ('platform','workflow_definitions'), ('platform','workflow_versions'),
       ('platform','workflow_runs'), ('platform','dashboards'),
       ('platform','dashboard_widgets'), ('platform','saved_views'),
       ('platform','report_definitions'), ('platform','content_templates'),
       ('platform','configuration_drafts'), ('platform','configuration_versions'),
       ('platform','configuration_audit'), ('crm','customer_accounts'),
       ('crm','contacts'), ('crm','leads'), ('agreements','templates'),
       ('agreements','packets'), ('agreements','packet_documents'),
       ('agreements','signatures'), ('agreements','audit_events'), ('audit','events')
     )
  `);
  if (rls.rows.length !== 36 || rls.rows.some((row) => !row.relrowsecurity || !row.relforcerowsecurity)) {
    fail('All tenant-bearing platform, CRM, Agreement Center, and audit tables must enable and force row-level security.');
  }

  const identityRls = await client.query(`
    SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'identity'
       AND c.relname IN ('users','password_credentials','sessions','auth_challenges','user_mfa_factors','recovery_codes')
  `);
  if (identityRls.rows.length !== 6 || identityRls.rows.some((row) => !row.relrowsecurity)) {
    fail('All identity tables must enable row-level security.');
  }

  const sensitive = await client.query(`
    SELECT
      has_table_privilege(current_user, 'identity.password_credentials', 'SELECT') AS can_read_passwords,
      has_table_privilege(current_user, 'identity.auth_challenges', 'SELECT') AS can_read_challenges,
      has_table_privilege(current_user, 'identity.user_mfa_factors', 'SELECT') AS can_read_mfa_secrets,
      has_table_privilege(current_user, 'identity.recovery_codes', 'SELECT') AS can_read_recovery_codes,
      has_table_privilege(current_user, 'platform.bootstrap_state', 'SELECT') AS can_read_bootstrap_state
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
