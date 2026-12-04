# Local Aetherion PostgreSQL

This stack is only the database dependency. It does not deploy the application or
switch production traffic. PostgreSQL 16 is the authoritative Aetherion database.

## Start a local database

1. Copy `.env.example` to `.env` in this directory.
2. Replace all three example passwords with independent random values of at
   least 32 characters. Keep the admin password different from both Aetherion
   role passwords.
3. Start PostgreSQL:

   ```sh
   docker compose --env-file .env -f docker-compose.yml up -d
   ```

4. Provision the restricted Aetherion roles and schema ownership:

   ```sh
   set -a
   . ./.env
   set +a
   psql "$DATABASE_ADMIN_URL" -v ON_ERROR_STOP=1 -f provision-roles.sql
   ```

5. Create `apps/web/.env` with the `DATABASE_URL` and
   `MIGRATOR_DATABASE_URL` values from this directory's `.env`. Keep that file
   local and untracked.
6. Apply Aetherion database migrations:

   ```sh
   cd apps/web
   npm run db:migrate
   ```

## Role boundaries

- `aetherion_migrator` owns Aetherion application schemas and applies versioned
  migrations. It is not the application runtime identity.
- `aetherion_runtime` is non-superuser, cannot create databases or roles, does
  not own application objects, and has no RLS bypass. Runtime SQL connects with
  this role only.
- The cluster administrator is used only for local cluster provisioning.

Do not point these commands at production until the source database, backup,
target database, schema ownership, and migration window have been reviewed and
approved. The existing PocketBase store remains untouched by these local steps.
