# Local Aetherion PostgreSQL

This stack is only the database dependency. It does not deploy the application or
switch production traffic. PostgreSQL 16 is the sole Aetherion database; there is no
PocketBase or other secondary backend.

The single application is `aetherion-boss/` and its single migration system is
`aetherion-boss/server/migrations` (applied by `npm run migrate`). The public website
(`apps/web`) has no database; it forwards to Aetherion.

## Start a local database

1. Copy `.env.example` to `.env` in this directory and replace the admin password with
   a random value of at least 32 characters.
2. Start PostgreSQL:

   ```sh
   docker compose --env-file .env -f docker-compose.yml up -d
   ```

3. Create the Aetherion roles and databases, then apply migrations:

   ```sh
   cd aetherion-boss
   npm run setup -- "postgres://postgres:<ADMIN_PASSWORD>@127.0.0.1:5432/postgres"
   npm run migrate
   ```

## Role boundaries (created by `npm run setup`)

- `aetherion_owner` owns the schema, applies migrations and runs backup/restore.
- `aetherion_app` is the runtime identity: non-superuser, cannot create databases or
  roles, and has no RLS bypass (`NOBYPASSRLS`), so row-level security always applies.
- The cluster administrator is used only for local provisioning.

Do not point these commands at production until the source database, backup,
target database, schema ownership and migration window have been reviewed and approved.
