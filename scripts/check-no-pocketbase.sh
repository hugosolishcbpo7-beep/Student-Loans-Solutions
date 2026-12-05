#!/usr/bin/env bash
# Permanent backend guard (runs first in every workflow). PocketBase is retired; Aetherion BOSS on PostgreSQL is the
# only backend, with one migration system. This script fails the build if any of that changes.
#
#  1. PocketBase operational use anywhere: SDK package or import, client construction, collection API calls,
#     environment variables, service/binary, hooks or migrations folders.
#  2. Any mention of PocketBase outside the decision record (docs/AETHERION_BOSS_BLUEPRINT_COMPLIANCE_MATRIX.md,
#     docs/AETHERION_BOSS_MASTER_BLUEPRINT.md) and this guard (this script, the workflows that run it).
#  3. A second migration system: any .sql file, or a migrations/prisma/drizzle folder, outside aetherion-boss/server/migrations.
#  4. A second database or hosted backend: a database driver, ORM or backend-as-a-service package in any manifest other
#     than aetherion-boss/package.json (which may use only `pg`), or a direct database connection outside aetherion-boss.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
fail=0
section() { echo "== $1"; }
none() { echo "(none)"; }

GUARD=(':!scripts/check-no-pocketbase.sh' ':!.github/workflows/*.yml')
RECORD=(':!docs/AETHERION_BOSS_BLUEPRINT_COMPLIANCE_MATRIX.md' ':!docs/AETHERION_BOSS_MASTER_BLUEPRINT.md')

section "1. PocketBase operational use (SDK, imports, API calls, env, service) — must be empty"
op='from ["'"'"']pocketbase|require\(["'"'"']pocketbase|import\(["'"'"']pocketbase|"pocketbase"\s*:|"pocketbase@|new PocketBase|/api/collections/|POCKETBASE_|PB_URL|pocketbase serve|pb_hooks|pb_migrations|pb_data|pocketbase\.exe'
if git grep -nIiE "$op" -- "${GUARD[@]}" ':!*.md'; then fail=1; else none; fi

section "2. PocketBase mentioned outside the decision record and the guard — must be empty"
if git grep -nIiE "pocket[ _-]?base" -- "${GUARD[@]}" "${RECORD[@]}"; then fail=1; else none; fi
if git ls-files | grep -iE "pocket[ _-]?base|pb_data" | grep -v "^scripts/check-no-pocketbase\.sh$"; then fail=1; fi

section "3. Second migration system — must be empty"
if git ls-files | grep -iE "\.sql$" | grep -vE "^aetherion-boss/server/migrations/[0-9]{3}_[a-z0-9_]+\.sql$"; then fail=1; else none; fi
if git ls-files | grep -iE "(^|/)(migrations|prisma|drizzle|pb_migrations)/" | grep -v "^aetherion-boss/server/migrations/"; then fail=1; fi

section "4. Second database or hosted backend — must be empty"
db='"(pg|pg-promise|postgres|@neondatabase/[^"]+|mysql2?|sqlite3|better-sqlite3|@libsql/[^"]+|mongodb|mongoose|redis|ioredis|knex|typeorm|sequelize|prisma|@prisma/client|drizzle-orm|@supabase/[^"]+|firebase|firebase-admin|@firebase/[^"]+|appwrite|parse|pocketbase|@aws-sdk/[^"]+|aws-sdk)"\s*:'
for m in $(git ls-files '*package.json' | grep -v node_modules); do
  if [ "$m" = "aetherion-boss/package.json" ]; then
    git grep -nIE "$db" -- "$m" | grep -vE '"pg"\s*:' && fail=1 || true
  else
    git grep -nIE "$db" -- "$m" && fail=1 || true
  fi
done
if git grep -nIE "node:sqlite|from ['\"]pg['\"]|require\(['\"]pg['\"]\)|new (pg\.)?(Pool|Client)\(" -- ':!aetherion-boss/**' ':!*.md' "${GUARD[@]}"; then fail=1; fi
echo "(checked)"

if [ "$fail" -ne 0 ]; then echo "FAIL: backend guard violated (see sections above)"; exit 1; fi
echo "PASS: no PocketBase; one database (PostgreSQL via aetherion-boss); one migration system (aetherion-boss/server/migrations)"
