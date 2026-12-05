/** npm run backup | npm run backup:verify -- <dir> | npm run restore -- <dir> <new_database_name>
 *  npm run import:pocketbase -- <pb_data/data.db> [pb_data/storage] [--dry-run] | npm run import:pocketbase:verify -- <pb_data/data.db> */
import { createBackup, verifyBackup, restoreToNewDatabase } from './backup.js';
import { appPool, withPlatform } from '../db/pool.js';
import { initKeys, lockKeyGeneration } from '../sentinel/crypto.js';
import { guardKeyring } from '../sentinel/keyguard.js';
import { config } from '../config.js';
const argv = process.argv.slice(2); const dry = argv.includes('--dry-run'); const [cmd, a, b] = argv.filter((x) => x !== '--dry-run');
try {
  // Same key-ring guard as server startup: never run against missing or replaced keys, never generate replacements.
  await withPlatform((db) => guardKeyring(db, config.AETHERION_KEY_DIR, initKeys, lockKeyGeneration));
  // The PocketBase importer is a one-time legacy migration utility: loaded only for its own commands, never at runtime.
  const legacy = () => import('./pocketbase-import.js');
  const { importPocketBase, verifyImport } = cmd === 'import-pocketbase' || cmd === 'verify-pocketbase' ? await legacy() : ({} as Awaited<ReturnType<typeof legacy>>);
  if (cmd === 'backup') { const r = await createBackup('manual'); console.log('backup created:', r.dir, `${r.bytes} bytes`); const v = await verifyBackup(r.dir); console.log('verify:', JSON.stringify(v)); if (!v.ok) process.exitCode = 2; }
  else if (cmd === 'verify') { const v = await verifyBackup(a); console.log(JSON.stringify(v, null, 2)); if (!v.ok) process.exitCode = 2; }
  else if (cmd === 'restore') { if (!a || !b) throw new Error('usage: restore <backup_dir> <new_database_name>'); console.log(JSON.stringify(await restoreToNewDatabase(a, b), null, 2)); console.log('Point DATABASE_OWNER_URL / DATABASE_APP_URL at the new database and STORAGE_DIR at the restored storage directory, then restart.'); }
  else if (cmd === 'import-pocketbase') { if (!a) throw new Error('usage: import-pocketbase <data.db> [storage_dir] [--dry-run]'); console.log(JSON.stringify(await importPocketBase({ dbPath: a, storageDir: b, dryRun: dry }), null, 2)); }
  else if (cmd === 'verify-pocketbase') { const v = await verifyImport(a); console.log(JSON.stringify(v, null, 2)); if (!v.ok) process.exitCode = 2; }
  else throw new Error('commands: backup | verify <dir> | restore <dir> <new_db> | import-pocketbase <data.db> [storage] [--dry-run] | verify-pocketbase <data.db>');
} catch (e) { console.error((e as Error).message); process.exitCode = 1; } finally { await appPool.end(); }
