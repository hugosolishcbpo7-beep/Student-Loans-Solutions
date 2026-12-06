/** npm run backup | npm run backup:verify -- <dir> | npm run restore -- <dir> <new_database_name> | npm run mail:test -- <recipient> */
import { createBackup, verifyBackup, restoreToNewDatabase } from './backup.js';
import { appPool, withPlatform } from '../db/pool.js';
import { initKeys, lockKeyGeneration, encrypt } from '../sentinel/crypto.js';
import { deliverQueued } from './delivery.js';
import { guardKeyring } from '../sentinel/keyguard.js';
import { config } from '../config.js';
const [cmd, a, b] = process.argv.slice(2);
try {
  // Same key-ring guard as server startup: never run against missing or replaced keys, never generate replacements.
  await withPlatform((db) => guardKeyring(db, config.AETHERION_KEY_DIR, initKeys, lockKeyGeneration));
  if (cmd === 'backup') { const r = await createBackup('manual'); console.log('backup created:', r.dir, `${r.bytes} bytes`); const v = await verifyBackup(r.dir); console.log('verify:', JSON.stringify(v)); if (!v.ok) process.exitCode = 2; }
  else if (cmd === 'verify') { const v = await verifyBackup(a); console.log(JSON.stringify(v, null, 2)); if (!v.ok) process.exitCode = 2; }
  else if (cmd === 'restore') { if (!a || !b) throw new Error('usage: restore <backup_dir> <new_database_name>'); console.log(JSON.stringify(await restoreToNewDatabase(a, b), null, 2)); console.log('Point DATABASE_OWNER_URL / DATABASE_APP_URL at the new database and STORAGE_DIR at the restored storage directory, then restart.'); }
  else if (cmd === 'mail-test') {
    // Sends one message through the real outbox → SMTP path and prints the mail server's answer.
    if (!a || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(a)) throw new Error('usage: mail-test <recipient@example.com>');
    if (!config.EXTERNAL_DELIVERY_ENABLED) throw new Error('EXTERNAL_DELIVERY_ENABLED is not true; set it and the SMTP_* / MAIL_FROM values in .env first');
    const body = `This is an Aetherion BOSS delivery test sent ${new Date().toISOString()}.\nIf you received it, outgoing email through ${config.SMTP_HOST} works.`;
    const id = await withPlatform(async (db) => (await db.query(`INSERT INTO outbox_messages (channel, recipient, subject, body_enc, delivery_status) VALUES ('email',$1,$2,$3,'queued_external') RETURNING id`,
      [a, 'Aetherion BOSS email delivery test', encrypt(body, `outbox:${a}`)])).rows[0].id);
    await deliverQueued(1, id);
    const r = await withPlatform(async (db) => (await db.query(`SELECT delivery_status, attempts, provider_message_id, provider_response, last_error FROM outbox_messages WHERE id = $1`, [id])).rows[0]);
    console.log(JSON.stringify({ outbox_id: id, ...r }, null, 2));
    if (r.delivery_status !== 'delivered') process.exitCode = 2;
  }
  else throw new Error('commands: backup | verify <dir> | restore <dir> <new_db> | mail-test <recipient>');
} catch (e) { console.error((e as Error).message); process.exitCode = 1; } finally { await appPool.end(); }
