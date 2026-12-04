-- Aetherion BOSS PostgreSQL role provisioning (PostgreSQL 16+).
-- Run once per application database as its database administrator:
--   AETHERION_MIGRATOR_PASSWORD='...' AETHERION_RUNTIME_PASSWORD='...' \
--     psql "$AETHERION_ADMIN_DATABASE_URL" -v ON_ERROR_STOP=1 -f apps/web/db/provision-roles.sql
-- Passwords are read from the process environment and never committed here.

\set ON_ERROR_STOP on
\getenv migrator_password AETHERION_MIGRATOR_PASSWORD
\getenv runtime_password AETHERION_RUNTIME_PASSWORD

\if :{?migrator_password}
\else
  \echo 'AETHERION_MIGRATOR_PASSWORD is required.'
  \quit 1
\endif
\if :{?runtime_password}
\else
  \echo 'AETHERION_RUNTIME_PASSWORD is required.'
  \quit 1
\endif

SELECT length(:'migrator_password') >= 32 AS migrator_password_ok \gset
\if :migrator_password_ok
\else
  \echo 'AETHERION_MIGRATOR_PASSWORD must contain at least 32 characters.'
  \quit 1
\endif
SELECT length(:'runtime_password') >= 32 AS runtime_password_ok \gset
\if :runtime_password_ok
\else
  \echo 'AETHERION_RUNTIME_PASSWORD must contain at least 32 characters.'
  \quit 1
\endif

SELECT 'CREATE ROLE aetherion_owner' ||
       ' NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE' ||
       ' NOREPLICATION NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aetherion_owner')
\gexec

SELECT 'CREATE ROLE aetherion_migrator' ||
       ' LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE' ||
       ' NOREPLICATION NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aetherion_migrator')
\gexec

SELECT 'CREATE ROLE aetherion_runtime' ||
       ' LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE' ||
       ' NOREPLICATION NOBYPASSRLS'
 WHERE NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'aetherion_runtime')
\gexec

ALTER ROLE aetherion_owner
  NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
ALTER ROLE aetherion_migrator
  LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  PASSWORD :'migrator_password';
ALTER ROLE aetherion_runtime
  LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS
  PASSWORD :'runtime_password';

-- SET ROLE is the only privilege transition granted to the migration login.
GRANT aetherion_owner TO aetherion_migrator WITH INHERIT FALSE, SET TRUE;

SELECT current_database() AS database_name \gset
GRANT CONNECT ON DATABASE :"database_name" TO aetherion_migrator, aetherion_runtime;
GRANT CREATE ON DATABASE :"database_name" TO aetherion_owner;

-- Prevent implicit object creation in the public schema by untrusted roles.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO PUBLIC;

-- Conservative session defaults. Application code can set narrower values.
ALTER ROLE aetherion_runtime SET statement_timeout = '15000ms';
ALTER ROLE aetherion_runtime SET idle_in_transaction_session_timeout = '15000ms';
ALTER ROLE aetherion_migrator SET statement_timeout = '120000ms';
ALTER ROLE aetherion_migrator SET idle_in_transaction_session_timeout = '120000ms';

\echo 'Aetherion database roles provisioned. Runtime and migrator credentials are independent.'
