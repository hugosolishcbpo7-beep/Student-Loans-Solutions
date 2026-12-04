-- Run with a PostgreSQL cluster/database administrator against the target database.
-- Then set independent passwords interactively:
--   psql "$DATABASE_ADMIN_URL" -c "\password aetherion_migrator"
--   psql "$DATABASE_ADMIN_URL" -c "\password aetherion_runtime"
-- Never put passwords in this file, shell history, or source control.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aetherion_migrator') THEN
    CREATE ROLE aetherion_migrator LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aetherion_runtime') THEN
    CREATE ROLE aetherion_runtime LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOBYPASSRLS;
  END IF;
END;
$$;

-- The migration account owns application schemas. The app account receives
-- explicit data privileges but is never schema/table owner or BYPASSRLS.
CREATE SCHEMA IF NOT EXISTS platform AUTHORIZATION aetherion_migrator;
CREATE SCHEMA IF NOT EXISTS identity AUTHORIZATION aetherion_migrator;
CREATE SCHEMA IF NOT EXISTS crm AUTHORIZATION aetherion_migrator;
CREATE SCHEMA IF NOT EXISTS agreements AUTHORIZATION aetherion_migrator;
CREATE SCHEMA IF NOT EXISTS audit AUTHORIZATION aetherion_migrator;

GRANT USAGE ON SCHEMA platform, identity, crm, agreements, audit TO aetherion_runtime;

ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_migrator IN SCHEMA platform
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO aetherion_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_migrator IN SCHEMA identity
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO aetherion_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_migrator IN SCHEMA crm
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO aetherion_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_migrator IN SCHEMA agreements
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO aetherion_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_migrator IN SCHEMA audit
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO aetherion_runtime;

ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_migrator IN SCHEMA platform
  GRANT USAGE, SELECT ON SEQUENCES TO aetherion_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_migrator IN SCHEMA identity
  GRANT USAGE, SELECT ON SEQUENCES TO aetherion_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_migrator IN SCHEMA crm
  GRANT USAGE, SELECT ON SEQUENCES TO aetherion_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_migrator IN SCHEMA agreements
  GRANT USAGE, SELECT ON SEQUENCES TO aetherion_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_migrator IN SCHEMA audit
  GRANT USAGE, SELECT ON SEQUENCES TO aetherion_runtime;

ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_migrator IN SCHEMA platform
  GRANT EXECUTE ON FUNCTIONS TO aetherion_runtime;
