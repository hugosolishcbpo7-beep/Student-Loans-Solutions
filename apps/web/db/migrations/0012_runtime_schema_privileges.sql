-- Runtime grants and default privileges for the first-party application role.
-- The migration executes as aetherion_owner; the runtime role is never an object owner.
-- Sensitive identity tables and the one-time bootstrap state remain explicitly restricted.

GRANT USAGE ON SCHEMA platform, identity, crm, agreements, audit TO aetherion_runtime;

-- Platform configuration is readable through tenant RLS. Writes are limited to
-- the explicitly granted System Designer tables and narrow server-side functions.
GRANT SELECT ON ALL TABLES IN SCHEMA platform TO aetherion_runtime;
REVOKE ALL ON platform.bootstrap_state FROM aetherion_runtime;
GRANT SELECT ON platform.schema_migrations TO aetherion_runtime;

-- CRM and Agreement Center operational records are tenant-scoped by their
-- existing RLS policies. The append-only audit triggers remain authoritative.
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA crm, agreements TO aetherion_runtime;
GRANT SELECT, INSERT ON audit.events TO aetherion_runtime;
GRANT SELECT, INSERT ON agreements.audit_events TO aetherion_runtime;
REVOKE UPDATE, DELETE ON audit.events, agreements.audit_events FROM aetherion_runtime;

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA crm, agreements, audit TO aetherion_runtime;

-- Future operational tables created by the migration owner inherit the same
-- least-privilege grants. Identity and platform grants are intentionally not
-- made automatic so new sensitive tables are denied until reviewed.
ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_owner IN SCHEMA crm, agreements
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO aetherion_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_owner IN SCHEMA audit
  GRANT SELECT, INSERT ON TABLES TO aetherion_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_owner IN SCHEMA crm, agreements, audit
  GRANT USAGE, SELECT ON SEQUENCES TO aetherion_runtime;

COMMENT ON ROLE aetherion_owner IS
  'NOLOGIN owner of Aetherion first-party schemas; DDL is assumed only by aetherion_migrator.';
COMMENT ON ROLE aetherion_migrator IS
  'Dedicated deployment login; assumes aetherion_owner only while applying checksummed migrations.';
COMMENT ON ROLE aetherion_runtime IS
  'Restricted application login; never owns schemas, bypasses RLS, or reads authentication secrets.';
