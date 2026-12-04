/** Owner-side CLI: read the local (encrypted) outbox while external delivery is disabled. Requires server key access. */
import { withPlatform, appPool } from './pool.js';
import { decrypt } from '../sentinel/crypto.js';

const rows = await withPlatform(async (db) => (await db.query(`SELECT created_at, channel, recipient, subject, body_enc, delivery_status FROM outbox_messages ORDER BY created_at DESC LIMIT 10`)).rows);
for (const r of rows) console.log(`[${new Date(r.created_at).toISOString()}] ${r.channel} → ${r.recipient} (${r.delivery_status})\n  ${r.subject}\n  ${decrypt(r.body_enc, `outbox:${r.recipient}`)}\n`);
await appPool.end();
