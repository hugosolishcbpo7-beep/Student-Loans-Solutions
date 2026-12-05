/** npm run backup | npm run backup:verify -- <dir> | npm run restore -- <dir> <new_database_name> */
import { createBackup, verifyBackup, restoreToNewDatabase } from './backup.js';
import { appPool, withPlatform } from '../db/pool.js';
import { initKeys, lockKeyGeneration } from '../sentinel/crypto.js';
import { guardKeyring } from '../sentinel/keyguard.js';
import { config } from '../config.js';
const [cmd, a, b] = process.argv.slice(2);
try {
  // Same key-ring guard as server startup: never run against missing or replaced keys, never generate replacements.
  await withPlatform((db) => guardKeyring(db, config.AETHERION_KEY_DIR, initKeys, lockKeyGeneration));
  if (cmd === 'backup') { const r = await createBackup('manual'); console.log('backup created:', r.dir, `${r.bytes} bytes`); const v = await verifyBackup(r.dir); console.log('verify:', JSON.stringify(v)); if (!v.ok) process.exitCode = 2; }
  else if (cmd === 'verify') { const v = await verifyBackup(a); console.log(JSON.stringify(v, null, 2)); if (!v.ok) process.exitCode = 2; }
  else if (cmd === 'restore') { if (!a || !b) throw new Error('usage: restore <backup_dir> <new_database_name>'); console.log(JSON.stringify(await restoreToNewDatabase(a, b), null, 2)); console.log('Point DATABASE_OWNER_URL / DATABASE_APP_URL at the new database and STORAGE_DIR at the restored storage directory, then restart.'); }
  else throw new Error('commands: backup | verify <dir> | restore <dir> <new_db>');
} catch (e) { console.error((e as Error).message); process.exitCode = 1; } finally { await appPool.end(); }
