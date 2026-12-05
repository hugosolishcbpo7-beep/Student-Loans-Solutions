#!/usr/bin/env bash
# Operational PocketBase scan (release gate). PocketBase is retired; PostgreSQL is the only backend.
#
# Fails if any tracked, executable or configuration file still depends on PocketBase: the SDK package, imports,
# client construction, collection API calls, PocketBase environment variables, a PocketBase service/binary,
# hooks or migrations folders — or if the application imports the isolated legacy migration utility.
#
# Not scanned (and reported separately): Markdown documentation and .gitignore (history and a data-safety ignore),
# and the isolated one-time migration utility aetherion-boss/legacy-migration/ with its own test
# aetherion-boss/tests/pocketbase-import.test.ts, which read a PocketBase SQLite export read-only.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"

excludes=(':!*.md' ':!.gitignore' ':!aetherion-boss/legacy-migration/**' ':!aetherion-boss/tests/pocketbase-import.test.ts'
          ':!scripts/check-no-pocketbase.sh')
pattern='from ["'"'"']pocketbase|require\(["'"'"']pocketbase|import\(["'"'"']pocketbase|"pocketbase"\s*:|"pocketbase@|new PocketBase|\.collection\(["'"'"'][a-z_]+["'"'"']\)|/api/collections/|POCKETBASE_|PB_URL|pocketbase serve|pb_hooks|pb_migrations|pocketbase\.exe'

status=0
echo "== Executable/configuration PocketBase dependencies (must be empty)"
if git grep -nIiE "$pattern" -- "${excludes[@]}"; then status=1; else echo "(none)"; fi

echo "== Application code importing the legacy migration utility (must be empty)"
if git grep -nIE "legacy-migration" -- 'aetherion-boss/server/**' 'aetherion-boss/client/**' 'apps/**' ':!*.md'; then status=1; else echo "(none)"; fi

echo "== Remaining mentions by classification (informational)"
echo "-- LEGACY MIGRATION ONLY (isolated utility, not loaded by the application):"
git grep -lIi "pocketbase" -- 'aetherion-boss/legacy-migration/**' 'aetherion-boss/tests/pocketbase-import.test.ts' 'aetherion-boss/server/migrations/006_legacy_pocketbase_import.sql' || true
echo "-- Comments in application source (no executable use):"
git grep -lIi "pocketbase" -- 'aetherion-boss/server/src/**' 'aetherion-boss/client/**' 'apps/**' ':!*.md' || true
echo "-- DOCUMENTATION ONLY:"
git grep -lIi "pocketbase" -- '*.md' '.gitignore' || true

if [ "$status" -ne 0 ]; then echo "FAIL: PocketBase operational dependency found"; exit 1; fi
echo "PASS: no PocketBase runtime, SDK, service, startup script, API call or application import"
