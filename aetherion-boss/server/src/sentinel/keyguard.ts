/**
 * Encryption-key guard. The key ring lives outside the database (AETHERION_KEY_DIR). Losing it — or silently replacing
 * it — makes encrypted values, stored files and backups unreadable. At startup we:
 *   1. inventory every source of data that depends on a key, tagged with the key it needs:
 *        data   → every *_enc column found in the catalog (SSNs, bank accounts, outbox, agreements, …)
 *        file   → encrypted document files
 *        backup → encrypted backups
 *        pin    → HMAC'd recovery codes
 *   2. compare the key files on disk with the fingerprint recorded in the database,
 *   3. refuse to start when a key that existing data depends on is missing or replaced,
 *   4. load the ring (creating only keys nothing depends on yet) and lock key generation for the process lifetime.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/pool.js';

export const V1_KEYS = ['data', 'pin', 'file', 'backup'] as const;
export type KeyPurpose = (typeof V1_KEYS)[number];
export interface KeyDirStatus { fingerprint: string | null; present: string[]; missing: string[] }
export interface Dependent { source: string; purpose: KeyPurpose }

/** Status of the four version-1 keys. Rotation adds versions; v1 never changes, so the fingerprint is stable. */
export function keyDirStatus(dir: string): KeyDirStatus {
  const present: string[] = []; const missing: string[] = [];
  const h = crypto.createHash('sha256');
  for (const p of V1_KEYS) {
    const f = path.join(dir, `${p}-v1.key`);
    if (fs.existsSync(f)) { present.push(`${p}-v1.key`); h.update(`${p}-v1.key:${fs.readFileSync(f, 'utf8').trim()}\n`); }
    else { missing.push(`${p}-v1.key`); h.update(`${p}-v1.key:missing\n`); }
  }
  return { fingerprint: present.length ? h.digest('hex') : null, present, missing };
}
/** Backward-compatible helper. */
export const keyringFingerprint = (dir: string) => keyDirStatus(dir).fingerprint;

/** Every place in the database that holds data readable only with a given key. Platform scope (bypasses RLS). */
export async function encryptedDataInventory(db: Db): Promise<Dependent[]> {
  const found: Dependent[] = [];
  const cols = (await db.query(`SELECT c.table_name, c.column_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.column_name LIKE '%\\_enc' ESCAPE '\\' ORDER BY 1, 2`)).rows as { table_name: string; column_name: string }[];
  const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;   // names come from the catalog, quoted defensively
  for (const { table_name: t, column_name: c } of cols)
    if ((await db.query(`SELECT EXISTS (SELECT 1 FROM ${ident(t)} WHERE ${ident(c)} IS NOT NULL) AS x`)).rows[0].x) found.push({ source: `${t}.${c}`, purpose: 'data' });
  const extra: [string, KeyPurpose, string][] = [
    ['documents (encrypted files)', 'file', `SELECT EXISTS (SELECT 1 FROM documents) AS x`],
    ['backup_runs (encrypted backups)', 'backup', `SELECT EXISTS (SELECT 1 FROM backup_runs WHERE status = 'succeeded') AS x`],
    ['mfa_recovery_codes (HMAC)', 'pin', `SELECT EXISTS (SELECT 1 FROM mfa_recovery_codes WHERE used_at IS NULL) AS x`],
  ];
  for (const [source, purpose, sql] of extra) { try { if ((await db.query(sql)).rows[0].x) found.push({ source, purpose }); } catch { /* table absent in an older schema */ } }
  return found;
}

export type KeyDecision = 'ok' | 'record';
/** Pure decision from the recorded fingerprint, the key directory and the data that depends on each key. */
export function decideKeyring(recorded: string | null, disk: KeyDirStatus, dependents: Dependent[], dir: string): KeyDecision {
  const list = (ds: Dependent[]) => (ds.length ? ` Data that depends on these keys: ${ds.map((d) => `${d.source} [${d.purpose}]`).join(', ')}.` : '');
  if (recorded && !disk.fingerprint)
    throw new Error(`Encryption keys are missing from ${dir}. This database holds data encrypted with them — restore the key directory from your key backup. Aetherion will not generate new keys, because that would make existing data unreadable.${list(dependents)}`);
  if (recorded && disk.fingerprint !== recorded)
    throw new Error(`The encryption keys in ${dir} are not the keys this database was encrypted with${disk.missing.length ? ` (missing: ${disk.missing.join(', ')})` : ''}. Point AETHERION_KEY_DIR at the original key directory or restore it from backup.${list(dependents)}`);
  if (!recorded) {
    // No fingerprint yet (fresh install, or an install upgrading to the guard). A missing key is acceptable only when no
    // existing data needs it — keys are created lazily, so e.g. a seed that only stored files has only the file key.
    const missingPurposes = new Set(disk.missing.map((f) => f.replace(/-v1\.key$/, '')));
    const blocked = dependents.filter((d) => missingPurposes.has(d.purpose));
    if (blocked.length)
      throw new Error(`The key directory ${dir} is missing ${[...new Set(blocked.map((d) => `${d.purpose}-v1.key`))].join(', ')}, but the database already contains data encrypted with ${blocked.length === 1 ? 'it' : 'them'}. Restore the key directory from your key backup before starting.${list(blocked)}`);
  }
  return recorded ? 'ok' : 'record';
}

/** Run at startup, before any encryption is used. Records the fingerprint on first run and locks key generation. */
export async function guardKeyring(db: Db, dir: string, initKeys: () => void, lockKeyGeneration: () => void) {
  const recorded = (await db.query(`SELECT value FROM platform_meta WHERE key = 'keyring_fingerprint'`)).rows[0]?.value ?? null;
  const decision = decideKeyring(recorded, keyDirStatus(dir), await encryptedDataInventory(db), dir);
  initKeys();             // creates only keys nothing depends on yet; otherwise loads the verified ring
  lockKeyGeneration();    // from here on, a missing key is an error, never a silent replacement
  if (decision === 'record') {
    const fp = keyDirStatus(dir).fingerprint;   // full four-key ring after initKeys()
    if (fp) await db.query(`INSERT INTO platform_meta (key, value) VALUES ('keyring_fingerprint', $1) ON CONFLICT (key) DO NOTHING`, [fp]);
  }
  return decision;
}
