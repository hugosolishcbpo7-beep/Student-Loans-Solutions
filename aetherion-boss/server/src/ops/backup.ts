/**
 * Encrypted backups and verified restoration.
 *
 * A backup directory contains:
 *   db.dump.enc      pg_dump custom-format, streamed through AES-256-GCM (purpose key 'backup', AAD binds the backup id)
 *   storage/…        the document store, copied as-is (every file is already AES-256-GCM encrypted)
 *   manifest.json    hashes of every part, GCM IV/tag, key version, migrations, per-table row counts, audit-chain head
 *   manifest.hmac    HMAC-SHA256 of the manifest with the backup key (detects tampering / substitution)
 * Encryption keys are NEVER written into a backup. Back up the key directory separately (see docs/BACKUP_AND_RESTORE.md).
 *
 * verifyBackup() restores into a temporary scratch database, compares row counts with the manifest, re-verifies the
 * audit hash chain inside the restored copy, checks document hashes, then drops the scratch database.
 * restoreToNewDatabase() restores into a NEW database name only — it never overwrites the running database.
 */
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import pg from 'pg';
import { config } from '../config.js';
import { keyFor } from '../sentinel/crypto.js';
import { withPlatform } from '../db/pool.js';
import { audit } from '../sentinel/audit.js';
import { logger } from '../lib/logger.js';

/**
 * pg_dump/pg_restore must match the SERVER's major version: a newer pg_dump writes settings (e.g. transaction_timeout in 17+)
 * that an older server rejects on restore, which broke CI on runners whose default client tools are newer.
 * Resolution order: PG_BIN → version-matched install directories → PATH (only if its major matches) → clear error.
 */
let pgBinDir: Promise<string | null> | null = null;
const exeName = (n: string) => (process.platform === 'win32' ? `${n}.exe` : n);
function toolMajor(file: string): Promise<number | null> {
  return new Promise((resolve) => { const p = spawn(file, ['--version'], { stdio: ['ignore', 'pipe', 'ignore'] }); let o = '';
    p.stdout.on('data', (d) => (o += d)); p.on('error', () => resolve(null)); p.on('close', () => { const m = o.match(/(\d+)(?:\.\d+)?/); resolve(m ? Number(m[1]) : null); }); });
}
export async function resolvePgTools(): Promise<{ dir: string | null; server_major: number; tool_major: number | null }> {
  const c = await ownerClient(); let server: number;
  try { server = Math.floor(Number((await c.query('SHOW server_version_num')).rows[0].server_version_num) / 10000); } finally { await c.end(); }
  pgBinDir ??= (async () => {
    if (config.PG_BIN) return config.PG_BIN;
    const candidates = [`/usr/lib/postgresql/${server}/bin`, `/usr/pgsql-${server}/bin`, `/opt/homebrew/opt/postgresql@${server}/bin`, `/usr/local/opt/postgresql@${server}/bin`,
      `C:\\Program Files\\PostgreSQL\\${server}\\bin`];
    for (const d of candidates) if (fs.existsSync(path.join(d, exeName('pg_dump'))) && fs.existsSync(path.join(d, exeName('pg_restore')))) return d;
    const onPath = await toolMajor('pg_dump');
    if (onPath === server) return null;
    throw new Error(onPath === null ? `pg_dump not found. Install the PostgreSQL ${server} client tools or set PG_BIN.`
      : `pg_dump on PATH is version ${onPath} but the database server is ${server}. Install the PostgreSQL ${server} client tools or set PG_BIN to their bin directory.`);
  })();
  const dir = await pgBinDir.catch((e) => { pgBinDir = null; throw e; });
  return { dir, server_major: server, tool_major: await toolMajor(dir ? path.join(dir, exeName('pg_dump')) : 'pg_dump') };
}
const bin = async (name: string) => { const { dir } = await resolvePgTools(); return dir ? path.join(dir, exeName(name)) : name; };
const ownerUrl = () => new URL(config.DATABASE_OWNER_URL);
const dbName = () => ownerUrl().pathname.slice(1);
function pgEnv(): NodeJS.ProcessEnv {
  const u = ownerUrl();
  return { ...process.env, PGHOST: u.hostname, PGPORT: u.port || '5432', PGUSER: decodeURIComponent(u.username), PGPASSWORD: decodeURIComponent(u.password) };
}
const fileSha = async (f: string) => { const h = crypto.createHash('sha256'); await pipeline(fs.createReadStream(f), h); return h.digest('hex'); };
const hmac = (s: string) => crypto.createHmac('sha256', keyFor('backup').key).update(s).digest('hex');

async function ownerClient(database = dbName()) {
  const u = ownerUrl(); u.pathname = `/${database}`;
  const c = new pg.Client({ connectionString: u.toString() });
  await c.connect();
  await c.query(`SET app.platform = 'on'`);   // owner is subject to FORCE RLS like everyone else
  return c;
}
async function tableCounts(c: pg.Client) {
  const tables = (await c.query(`SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`)).rows.map((r) => r.tablename as string);
  const out: Record<string, number> = {};
  for (const t of tables) out[t] = Number((await c.query(`SELECT count(*) n FROM "${t}"`)).rows[0].n);
  return out;
}
async function run(cmd: string, args: string[], opts: { stdout?: NodeJS.WritableStream } = {}) {
  const exe = await bin(cmd);
  return new Promise<void>((resolve, reject) => {
    const p = spawn(exe, args, { env: pgEnv(), stdio: ['ignore', opts.stdout ? 'pipe' : 'ignore', 'pipe'] });
    let err = '';
    p.stderr?.on('data', (d) => (err += d));
    if (opts.stdout) p.stdout!.pipe(opts.stdout);
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`${cmd} exited ${code}: ${err.slice(0, 500)}`))));
  });
}
function copyTree(src: string, dst: string, rel = ''): { path: string; abs: string }[] {
  if (!fs.existsSync(src)) return [];
  const out: { path: string; abs: string }[] = [];
  for (const e of fs.readdirSync(path.join(src, rel), { withFileTypes: true })) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) out.push(...copyTree(src, dst, r));
    else if (e.isFile()) { fs.mkdirSync(path.join(dst, rel), { recursive: true }); fs.copyFileSync(path.join(src, r), path.join(dst, r)); out.push({ path: r.split(path.sep).join('/'), abs: path.join(dst, r) }); }
  }
  return out;
}

export async function createBackup(trigger: 'scheduled' | 'manual' | 'test', actorId: string | null = null) {
  const id = crypto.randomUUID();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = path.join(config.BACKUP_DIR, `aetherion-${stamp}-${id.slice(0, 8)}`);
  await withPlatform((db) => db.query(`INSERT INTO backup_runs (id, trigger, status, location) VALUES ($1,$2,'running',$3)`, [id, trigger, dir]));
  try {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    // 1. Database: pg_dump → AES-256-GCM → file
    const { version, key } = keyFor('backup');
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(`aetherion-backup:${id}`));
    const dumpFile = path.join(dir, 'db.dump.enc');
    const out = fs.createWriteStream(dumpFile, { mode: 0o600 });
    const done = pipeline(cipher, out);
    await run('pg_dump', ['-Fc', '--no-owner', dbName()], { stdout: cipher });
    await done;
    const tag = cipher.getAuthTag().toString('base64');
    // 2. Document store (already encrypted per file)
    const files = copyTree(config.STORAGE_DIR, path.join(dir, 'storage'));
    const storage = [];
    for (const f of files) storage.push({ path: f.path, sha256: await fileSha(f.abs), bytes: fs.statSync(f.abs).size });
    // 3. Facts for verification
    const c = await ownerClient();
    let counts: Record<string, number>, migrations: string[], auditHead: string | null, chain: any;
    try {
      counts = await tableCounts(c);
      migrations = (await c.query(`SELECT name FROM schema_migrations ORDER BY name`)).rows.map((r) => r.name);
      auditHead = (await c.query(`SELECT hash FROM audit_log ORDER BY seq DESC LIMIT 1`)).rows[0]?.hash ?? null;
      const v = (await c.query(`SELECT * FROM audit_verify()`)).rows[0];
      chain = { ok: v.ok, checked: Number(v.checked), first_broken: v.first_broken === null ? null : Number(v.first_broken) };
    } finally { await c.end(); }
    const manifest = {
      format: 'aetherion-backup/1', id, created_at: new Date().toISOString(), trigger, database: dbName(),
      db: { file: 'db.dump.enc', sha256: await fileSha(dumpFile), bytes: fs.statSync(dumpFile).size, cipher: 'AES-256-GCM', iv: iv.toString('base64'), tag, key_purpose: 'backup', key_version: version },
      storage, migrations, table_counts: counts, audit_head: auditHead, audit_chain: chain, pg_tools: await resolvePgTools(),
      note: 'Encryption keys are not included. Restore requires the key directory backed up separately.',
    };
    const mtext = JSON.stringify(manifest, null, 2);
    fs.writeFileSync(path.join(dir, 'manifest.json'), mtext, { mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'manifest.hmac'), hmac(mtext), { mode: 0o600 });
    const bytes = manifest.db.bytes + storage.reduce((s, f) => s + f.bytes, 0);
    const msha = crypto.createHash('sha256').update(mtext).digest('hex');
    await withPlatform(async (db) => {
      await db.query(`UPDATE backup_runs SET status = 'succeeded', finished_at = now(), bytes = $2, manifest_sha256 = $3 WHERE id = $1`, [id, bytes, msha]);
      await audit(db, { tenantId: null, actorType: actorId ? 'user' : 'system', actorId: actorId ?? 'backup-scheduler', action: 'backup.created', targetType: 'backup', targetId: id, detail: { bytes, files: storage.length } });
    });
    await applyRetention();
    return { id, dir, bytes, manifest_sha256: msha };
  } catch (e) {
    await withPlatform((db) => db.query(`UPDATE backup_runs SET status = 'failed', finished_at = now(), error = $2 WHERE id = $1`, [id, (e as Error).message.slice(0, 1000)]));
    throw e;
  }
}

function readVerifiedManifest(dir: string) {
  const mtext = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8');
  const mac = fs.readFileSync(path.join(dir, 'manifest.hmac'), 'utf8').trim();
  const expect = hmac(mtext);
  if (mac.length !== expect.length || !crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expect))) throw new Error('Manifest signature invalid (tampered, or a different backup key)');
  return JSON.parse(mtext);
}

async function decryptDump(dir: string, m: any, target: string) {
  if ((await fileSha(path.join(dir, m.db.file))) !== m.db.sha256) throw new Error('Database dump hash mismatch');
  const d = crypto.createDecipheriv('aes-256-gcm', keyFor('backup', m.db.key_version).key, Buffer.from(m.db.iv, 'base64'));
  d.setAAD(Buffer.from(`aetherion-backup:${m.id}`));
  d.setAuthTag(Buffer.from(m.db.tag, 'base64'));
  await pipeline(fs.createReadStream(path.join(dir, m.db.file)), d, fs.createWriteStream(target, { mode: 0o600 }));   // throws if tag fails
}

async function restoreInto(dir: string, database: string) {
  const m = readVerifiedManifest(dir);
  const tmp = path.join(dir, `.restore-${crypto.randomBytes(4).toString('hex')}.dump`);
  try {
    await decryptDump(dir, m, tmp);
    const admin = await ownerClient();
    try { await admin.query(`CREATE DATABASE "${database}"`); } finally { await admin.end(); }
    await run('pg_restore', ['--no-owner', '--exit-on-error', '-d', database, tmp]);
  } finally { fs.rmSync(tmp, { force: true }); }
  return m;
}

export async function verifyBackup(dir: string, actorId: string | null = null) {
  const scratch = `aetherion_verify_${crypto.randomBytes(4).toString('hex')}`;
  const detail: Record<string, unknown> = {};
  let ok = false; let m: any = null;
  try {
    m = await restoreInto(dir, scratch);
    const c = await ownerClient(scratch);
    try {
      const counts = await tableCounts(c);
      const mismatched = Object.entries(m.table_counts).filter(([t, n]) => counts[t] !== n).map(([t, n]) => ({ table: t, expected: n, restored: counts[t] }));
      const chain = (await c.query(`SELECT * FROM audit_verify()`)).rows[0];
      const head = (await c.query(`SELECT hash FROM audit_log ORDER BY seq DESC LIMIT 1`)).rows[0]?.hash ?? null;
      const migrations = (await c.query(`SELECT name FROM schema_migrations ORDER BY name`)).rows.map((r) => r.name);
      let storageBad = 0;
      for (const f of m.storage) if ((await fileSha(path.join(dir, 'storage', f.path))) !== f.sha256) storageBad++;
      const restoredChain = { ok: chain.ok, checked: Number(chain.checked), first_broken: chain.first_broken === null ? null : Number(chain.first_broken) };
      const chainMatches = JSON.stringify(restoredChain) === JSON.stringify(m.audit_chain);
      Object.assign(detail, { tables: Object.keys(counts).length, rows: Object.values(counts).reduce((a, b) => a + b, 0), mismatched,
        audit_chain_matches_source: chainMatches, source_audit_chain_ok: m.audit_chain?.ok, restored_audit_chain: restoredChain,
        audit_head_matches: head === m.audit_head, migrations_match: JSON.stringify(migrations) === JSON.stringify(m.migrations), storage_files: m.storage.length, storage_hash_failures: storageBad });
      // ok = the restore is faithful. A source chain that was already broken is reported separately (source_audit_chain_ok=false).
      ok = mismatched.length === 0 && chainMatches && head === m.audit_head && detail.migrations_match === true && storageBad === 0;
    } finally { await c.end(); }
  } catch (e) {
    detail.error = (e as Error).message;
  } finally {
    const admin = await ownerClient();
    try { await admin.query(`DROP DATABASE IF EXISTS "${scratch}" WITH (FORCE)`); } finally { await admin.end(); }
  }
  if (m?.id) await withPlatform(async (db) => {
    await db.query(`UPDATE backup_runs SET verified_at = now(), verify_status = $2, verify_detail = $3 WHERE id = $1`, [m.id, ok ? 'passed' : 'failed', JSON.stringify(detail)]);
    await audit(db, { tenantId: null, actorType: actorId ? 'user' : 'system', actorId: actorId ?? 'backup-scheduler', action: `backup.verify.${ok ? 'passed' : 'failed'}`, targetType: 'backup', targetId: m.id });
  });
  return { ok, ...detail };
}

/** Recovery: restore into a NEW database name (never touches the live one). The operator then points DATABASE_* at it. */
export async function restoreToNewDatabase(dir: string, newDatabase: string) {
  if (!/^[a-z][a-z0-9_]{2,62}$/.test(newDatabase)) throw new Error('Target database name must be lowercase letters, digits, underscore');
  if (newDatabase === dbName()) throw new Error('Refusing to restore over the running database');
  const m = await restoreInto(dir, newDatabase);
  const storageTarget = path.join(path.dirname(config.STORAGE_DIR), `storage-restored-${newDatabase}`);
  for (const f of m.storage) { const t = path.join(storageTarget, f.path); fs.mkdirSync(path.dirname(t), { recursive: true }); fs.copyFileSync(path.join(dir, 'storage', f.path), t); }
  const u = new URL(config.DATABASE_OWNER_URL);
  const c = new pg.Client({ connectionString: u.toString() }); await c.connect();
  try { await c.query(`GRANT CONNECT ON DATABASE "${newDatabase}" TO aetherion_app`); } finally { await c.end(); }
  return { database: newDatabase, storage_dir: storageTarget, backup_id: m.id };
}

export async function listBackups() {
  return withPlatform(async (db) => (await db.query(`SELECT * FROM backup_runs ORDER BY started_at DESC LIMIT 100`)).rows);
}

async function applyRetention() {
  const runs = await withPlatform(async (db) => (await db.query(`SELECT id, location FROM backup_runs WHERE status = 'succeeded' ORDER BY started_at DESC`)).rows);
  for (const r of runs.slice(config.BACKUP_RETENTION)) {
    if (r.location && path.resolve(r.location).startsWith(path.resolve(config.BACKUP_DIR)) && /aetherion-[\dT-]+Z-[0-9a-f]{8}$/.test(r.location)) {
      fs.rmSync(r.location, { recursive: true, force: true });
      await withPlatform((db) => db.query(`UPDATE backup_runs SET status = 'failed', error = 'removed by retention policy' WHERE id = $1`, [r.id]));
    }
  }
}

let timer: NodeJS.Timeout | null = null;
/** In-process scheduler: runs when the last successful backup is older than the interval; then verifies it. */
export function startBackupScheduler() {
  if (!config.BACKUP_INTERVAL_HOURS) return;
  const tick = async () => {
    try {
      const last = await withPlatform(async (db) => (await db.query(`SELECT max(started_at) t FROM backup_runs WHERE status = 'succeeded'`)).rows[0].t);
      if (last && Date.now() - new Date(last).getTime() < config.BACKUP_INTERVAL_HOURS * 3.6e6) return;
      const b = await createBackup('scheduled');
      logger.info({ backup: b.id, bytes: b.bytes }, 'scheduled backup created');
      if (config.BACKUP_VERIFY) { const v = await verifyBackup(b.dir); logger.info({ backup: b.id, ok: v.ok }, 'scheduled backup verified'); }
    } catch (e) { logger.error({ err: (e as Error).message }, 'scheduled backup failed'); }
  };
  setTimeout(tick, 60_000).unref();
  timer = setInterval(tick, 15 * 60_000); timer.unref();
}
