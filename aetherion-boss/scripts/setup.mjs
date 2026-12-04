#!/usr/bin/env node
/**
 * One-time local setup (Windows, macOS, Linux).
 * Creates the owner and runtime database roles, the dev + test databases, a .env with generated secrets,
 * and a key directory OUTSIDE the project. Never touches existing databases with other names.
 *
 *   node scripts/setup.mjs "postgres://postgres:<superuser-password>@127.0.0.1:5432/postgres"
 */
import pg from 'pg';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const superUrl = process.argv[2] ?? process.env.PG_SUPERUSER_URL;
if (!superUrl) { console.error('Usage: node scripts/setup.mjs "postgres://postgres:PASSWORD@127.0.0.1:5432/postgres"'); process.exit(1); }
if (fs.existsSync(path.join(root, '.env'))) { console.error('.env already exists — refusing to overwrite. Delete it first if you really want to regenerate.'); process.exit(1); }

const u = new URL(superUrl);
const host = u.hostname, port = u.port || '5432';
const ownerPw = crypto.randomBytes(18).toString('hex'), appPw = crypto.randomBytes(18).toString('hex');
const c = new pg.Client({ connectionString: superUrl });
await c.connect();
const exists = async (sql, v) => (await c.query(sql, [v])).rowCount > 0;
// owner: schema owner used only by migrations and backup/restore (CREATEDB for restore verification, BYPASSRLS so pg_restore can load rows).
// app: the runtime role — never owner, never BYPASSRLS.
for (const [role, pw, extra] of [['aetherion_owner', ownerPw, ' CREATEDB BYPASSRLS'], ['aetherion_app', appPw, ' NOSUPERUSER NOBYPASSRLS NOCREATEDB']]) {
  if (await exists('SELECT 1 FROM pg_roles WHERE rolname = $1', role)) await c.query(`ALTER ROLE ${role} WITH LOGIN PASSWORD '${pw}'${extra}`);
  else await c.query(`CREATE ROLE ${role} LOGIN PASSWORD '${pw}'${extra}`);
}
for (const db of ['aetherion', 'aetherion_test']) {
  if (!(await exists('SELECT 1 FROM pg_database WHERE datname = $1', db))) await c.query(`CREATE DATABASE ${db} OWNER aetherion_owner`);
}
await c.end();

const keyDir = path.join(os.homedir(), '.aetherion-keys');
fs.mkdirSync(keyDir, { recursive: true, mode: 0o700 });
const url = (r, pw, db) => `postgres://${r}:${pw}@${host}:${port}/${db}`;
fs.writeFileSync(path.join(root, '.env'), [
  'NODE_ENV=development', 'PORT=4100',
  `DATABASE_OWNER_URL=${url('aetherion_owner', ownerPw, 'aetherion')}`, `DATABASE_APP_URL=${url('aetherion_app', appPw, 'aetherion')}`,
  `TEST_DATABASE_OWNER_URL=${url('aetherion_owner', ownerPw, 'aetherion_test')}`, `TEST_DATABASE_APP_URL=${url('aetherion_app', appPw, 'aetherion_test')}`,
  `AETHERION_KEY_DIR=${keyDir}`,
  '# Sun Studio gateway (existing installation). Configure in the UI or here.', 'SUNSTUDIO_URL=', 'SUNSTUDIO_TOKEN=', 'AETHERION_CALLBACK_URL=http://127.0.0.1:4100',
  'EXTERNAL_DELIVERY_ENABLED=false',
  `BACKUP_DIR=${path.join(os.homedir(), 'AetherionBackups')}`, 'BACKUP_INTERVAL_HOURS=24', 'BACKUP_RETENTION=14', 'BACKUP_VERIFY=true',
  '# PG_BIN=C:\\Program Files\\PostgreSQL\\16\\bin', '',
].join('\n'), { mode: 0o600 });
console.log(`Created roles aetherion_owner / aetherion_app, databases aetherion / aetherion_test, .env, and key directory ${keyDir}`);
console.log('Back up the key directory separately from the database: without it, encrypted data cannot be read.');
console.log('Next: npm run migrate && npm run seed && npm run build && npm start');
