/**
 * Encryption-key guard. The key ring lives outside the database (AETHERION_KEY_DIR). Losing it — or silently replacing
 * it — makes every encrypted value, stored file and backup unreadable. At startup we:
 *   1. inventory every source of data that depends on the keys (every *_enc column found in the catalog, encrypted
 *      document files, encrypted backups, HMAC'd recovery codes),
 *   2. compare the key files on disk with the fingerprint recorded in the database,
 *   3. refuse to start on missing, replaced or incomplete keys while dependent data exists,
 *   4. then load the keys and lock key generation for the life of the process.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/pool.js';

export const V1_KEYS = ['data', 'pin', 'file', 'backup'] as const;

export interface KeyDirStatus { fingerprint: string | null; present: string[]; missing: string[] }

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

/** Every place in the database that holds data readable only with the current keys. Platform scope (bypasses RLS). */
export async function encryptedDataInventory(db: Db): Promise<string[]> {
  const found: string[] = [];
  const cols = (await db.query(`SELECT c.table_name, c.column_name FROM information_schema.columns c JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name
    WHERE c.table_schema = 'public' AND t.table_type = 'BASE TABLE' AND c.column_name LIKE '%\\_enc' ESCAPE '\\' ORDER BY 1, 2`)).rows as { table_name: string; column_name: string }[];
  const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;   // names come from the catalog, quoted defensively
  for (const { table_name: t, column_name: c } of cols)
    if ((await db.query(`SELECT EXISTS (SELECT 1 FROM ${ident(t)} WHERE ${ident(c)} IS NOT NULL) AS x`)).rows[0].x) found.push(`${t}.${c}`);
  const extra: [string, string][] = [
    ['documents (encrypted files)', `SELECT EXISTS (SELECT 1 FROM documents) AS x`],
    ['backup_runs (encrypted backups)', `SELECT EXISTS (SELECT 1 FROM backup_runs WHERE status = 'succeeded') AS x`],
    ['mfa_recovery_codes (HMAC)', `SELECT EXISTS (SELECT 1 FROM mfa_recovery_codes WHERE used_at IS NULL) AS x`],
  ];
  for (const [name, sql] of extra) { try { if ((await db.query(sql)).rows[0].x) found.push(name); } catch { /* table absent in an older schema */ } }
  return found;
}

export type KeyDecision = 'ok' | 'record';
/** Pure decision from the recorded fingerprint, the key directory and the data that depends on the keys. */
export function decideKeyring(recorded: string | null, disk: KeyDirStatus, dependents: string[], dir: string): KeyDecision {
  const data = dependents.length ? ` Data that depends on these keys: ${dependents.join(', ')}.` : '';
  if (recorded && !disk.fingerprint)
    throw new Error(`Encryption keys are missing from ${dir}. This database holds data encrypted with them — restore the key directory from your key backup. Aetherion will not generate new keys, because that would make existing data unreadable.${data}`);
  if (recorded && disk.fingerprint !== recorded)
    throw new Error(`The encryption keys in ${dir} are not the keys this database was encrypted with${disk.missing.length ? ` (missing: ${disk.missing.join(', ')})` : ''}. Point AETHERION_KEY_DIR at the original key directory or restore it from backup.${data}`);
  if (!recorded && dependents.length && disk.missing.length)
    throw new Error(`The key directory ${dir} is ${disk.present.length ? `incomplete (missing: ${disk.missing.join(', ')})` : 'empty'}, but the database already contains encrypted data. Restore the key directory from your key backup before starting.${data}`);
  return recorded ? 'ok' : 'record';
}

/** Run at startup, before any encryption is used. Records the fingerprint on first run and locks key generation. */
export async function guardKeyring(db: Db, dir: string, initKeys: () => void, lockKeyGeneration: () => void) {
  const recorded = (await db.query(`SELECT value FROM platform_meta WHERE key = 'keyring_fingerprint'`)).rows[0]?.value ?? null;
  const decision = decideKeyring(recorded, keyDirStatus(dir), await encryptedDataInventory(db), dir);
  initKeys();             // fresh install: creates the four v1 keys; otherwise loads the verified ring
  lockKeyGeneration();    // from here on, a missing key is an error, never a silent replacement
  if (decision === 'record') {
    const fp = keyDirStatus(dir).fingerprint;
    if (fp) await db.query(`INSERT INTO platform_meta (key, value) VALUES ('keyring_fingerprint', $1) ON CONFLICT (key) DO NOTHING`, [fp]);
  }
  return decision;
}
