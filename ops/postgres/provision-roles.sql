-- Aetherion BOSS PostgreSQL role provisioning.
-- Execute as the database/cluster administrator with psql:
--   psql "$DATABASE_ADMIN_URL" -v ON_ERROR_STOP=1 -f ops/postgres/provision-roles.sql
--
-- Supply independent secrets through the process environment. The script reads
-- them without putting credentials in command-line arguments or source control.
-- Each run applies the supplied passwords, so rerunning also rotates credentials.

\getenv runtime_password AETHERION_RUNTIME_DB_PASSWORD
\getenv migrator_password AETHERION_MIGRATOR_DB_PASSWORD

\if :{?runtime_password}
\else
  \echo 'AETHERION_RUNTIME_DB_PASSWORD is required.'
  \quit 1
\endif
\if :{?migrator_password}
\else
  \echo 'AETHERION_MIGRATOR_DB_PASSWORD is required.'
  \quit 1
\endif

SELECT length(:'runtime_password') >= 32
   AND length(:'migrator_password') >= 32
   AND :'runtime_password' <> :'migrator_password' AS credentials_valid
\gset
\if :credentials_valid
\else
  \echo 'Use two different database passwords of at least 32 characters.'
  \quit
\endif

-- CREATE ROLE is issued with \gexec because role DDL is not a PL/pgSQL
-- statement. Identifiers are fixed and password literals are escaped by
-- PostgreSQL format(%L).
SELECT format(
  'CREATE ROLE aetherion_migrator LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS',
  :'migrator_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aetherion_migrator')
\gexec

SELECT format(
  'CREATE ROLE aetherion_runtime LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOBYPASSRLS',
  :'runtime_password'
)
WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aetherion_runtime')
\gexec

ALTER ROLE aetherion_migrator WITH LOGIN PASSWORD :'migrator_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOBYPASSRLS;
ALTER ROLE aetherion_runtime WITH LOGIN PASSWORD :'runtime_password'
  NOSUPERUSER NOCREATEDB NOCREATEROLE INHERIT NOBYPASSRLS;

-- The migrator owns application schemas and all objects created by migrations.
CREATE SCHEMA IF NOT EXISTS platform AUTHORIZATION aetherion_migrator;
CREATE SCHEMA IF NOT EXISTS identity AUTHORIZATION aetherion_migrator;
CREATE SCHEMA IF NOT EXISTS crm AUTHORIZATION aetherion_migrator;
CREATE SCHEMA IF NOT EXISTS agreements AUTHORIZATION aetherion_migrator;
CREATE SCHEMA IF NOT EXISTS audit AUTHORIZATION aetherion_migrator;

ALTER SCHEMA platform OWNER TO aetherion_migrator;
ALTER SCHEMA identity OWNER TO aetherion_migrator;
ALTER SCHEMA crm OWNER TO aetherion_migrator;
ALTER SCHEMA agreements OWNER TO aetherion_migrator;
ALTER SCHEMA audit OWNER TO aetherion_migrator;

SELECT current_database() AS database_name \gset
GRANT CONNECT ON DATABASE :"database_name" TO aetherion_migrator, aetherion_runtime;
GRANT TEMP, CREATE ON DATABASE :"database_name" TO aetherion_migrator;
GRANT USAGE ON SCHEMA platform, identity, crm, agreements, audit TO aetherion_runtime;

-- Future objects created by the migration owner receive explicit runtime
-- privileges. Security-sensitive identity tables/functions are narrowed by
-- migrations 0002 and 0003 after these defaults are applied.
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
ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_migrator IN SCHEMA identity
  GRANT EXECUTE ON FUNCTIONS TO aetherion_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_migrator IN SCHEMA crm
  GRANT EXECUTE ON FUNCTIONS TO aetherion_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_migrator IN SCHEMA agreements
  GRANT EXECUTE ON FUNCTIONS TO aetherion_runtime;
ALTER DEFAULT PRIVILEGES FOR ROLE aetherion_migrator IN SCHEMA audit
  GRANT EXECUTE ON FUNCTIONS TO aetherion_runtime;

\echo 'Aetherion PostgreSQL roles and schema privileges provisioned.'
