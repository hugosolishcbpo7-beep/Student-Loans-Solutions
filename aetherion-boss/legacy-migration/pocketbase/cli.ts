/** ISOLATED ONE-TIME MIGRATION UTILITY — not part of the Aetherion application.
 *  Nothing under server/ or client/ imports this folder; the server starts, runs and backs up without it.
 *  Remove this folder (and tests/pocketbase-import.test.ts) once the PocketBase import has been run,
 *  reconciled and approved. See docs/POCKETBASE_RETIREMENT.md.
 *
 *  npm run legacy:pocketbase:import -- <pb_data/data.db> [pb_data/storage] [--dry-run]
 *  npm run legacy:pocketbase:verify -- <pb_data/data.db>
 *  The source database is opened READ-ONLY; it is never modified or deleted. */
import { appPool, withPlatform } from '../../server/src/db/pool.js';
import { initKeys, lockKeyGeneration } from '../../server/src/sentinel/crypto.js';
import { guardKeyring } from '../../server/src/sentinel/keyguard.js';
import { config } from '../../server/src/config.js';
import { importPocketBase, verifyImport } from './importer.js';

const argv = process.argv.slice(2); const dry = argv.includes('--dry-run'); const [cmd, a, b] = argv.filter((x) => x !== '--dry-run');
try {
  // Same key-ring guard as server startup: never run against missing or replaced keys, never generate replacements.
  await withPlatform((db) => guardKeyring(db, config.AETHERION_KEY_DIR, initKeys, lockKeyGeneration));
  if (cmd === 'import') { if (!a) throw new Error('usage: import <data.db> [storage_dir] [--dry-run]'); console.log(JSON.stringify(await importPocketBase({ dbPath: a, storageDir: b, dryRun: dry }), null, 2)); }
  else if (cmd === 'verify') { if (!a) throw new Error('usage: verify <data.db>'); const v = await verifyImport(a); console.log(JSON.stringify(v, null, 2)); if (!v.ok) process.exitCode = 2; }
  else throw new Error('commands: import <data.db> [storage] [--dry-run] | verify <data.db>');
} catch (e) { console.error((e as Error).message); process.exitCode = 1; } finally { await appPool.end(); }
