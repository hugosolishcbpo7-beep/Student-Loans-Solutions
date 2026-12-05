/**
 * Encryption-key guard. The key ring lives outside the database (AETHERION_KEY_DIR). If that folder is lost, the old
 * behaviour — silently generating fresh keys — would make every encrypted value and backup unreadable. At startup we
 * compare the keys on disk with a fingerprint recorded in the database and refuse to start on a missing or different
 * key ring, telling the operator to restore the key backup instead.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { Db } from '../db/pool.js';

const V1 = ['data', 'pin', 'file', 'backup'];

/** SHA-256 over the four version-1 keys, or null when none exist on disk. Rotation adds versions; v1 never changes. */
export function keyringFingerprint(dir: string): string | null {
  const files = V1.map((p) => path.join(dir, `${p}-v1.key`));
  if (!files.some((f) => fs.existsSync(f))) return null;
  const h = crypto.createHash('sha256');
  for (const f of files) h.update(fs.existsSync(f) ? `${path.basename(f)}:${fs.readFileSync(f, 'utf8').trim()}\n` : `${path.basename(f)}:missing\n`);
  return h.digest('hex');
}

export type KeyDecision = 'ok' | 'record';
/** Pure decision: what to do given the recorded fingerprint, the one on disk, and whether encrypted data exists. */
export function decideKeyring(recorded: string | null, onDisk: string | null, hasEncryptedData: boolean, dir: string): KeyDecision {
  if (recorded && !onDisk)
    throw new Error(`Encryption keys are missing from ${dir}. This database holds data encrypted with them — restore the key directory from your key backup. Aetherion will not generate new keys, because that would make existing data unreadable.`);
  if (recorded && onDisk && recorded !== onDisk)
    throw new Error(`The encryption keys in ${dir} are not the keys this database was encrypted with. Point AETHERION_KEY_DIR at the original key directory (or restore it from backup).`);
  if (!recorded && !onDisk && hasEncryptedData)
    throw new Error(`No encryption keys found in ${dir}, but the database already contains encrypted data. Restore the key directory from your key backup before starting.`);
  return recorded ? 'ok' : 'record';
}

/** Run at startup, BEFORE any encryption is used: verifies the key ring, then records its fingerprint on first run. */
export async function guardKeyring(db: Db, dir: string, initKeys: () => void) {
  const recorded = (await db.query(`SELECT value FROM platform_meta WHERE key = 'keyring_fingerprint'`)).rows[0]?.value ?? null;
  const hasEncrypted = (await db.query(`SELECT EXISTS (SELECT 1 FROM leads WHERE ssn_enc IS NOT NULL) OR EXISTS (SELECT 1 FROM documents) OR EXISTS (SELECT 1 FROM outbox_messages) AS x`)).rows[0].x as boolean;
  const decision = decideKeyring(recorded, keyringFingerprint(dir), hasEncrypted, dir);
  initKeys();
  if (decision === 'record') {
    const fp = keyringFingerprint(dir);
    if (fp) await db.query(`INSERT INTO platform_meta (key, value) VALUES ('keyring_fingerprint', $1) ON CONFLICT (key) DO NOTHING`, [fp]);
  }
  return decision;
}
