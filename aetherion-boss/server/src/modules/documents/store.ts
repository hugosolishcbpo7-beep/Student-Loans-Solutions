/** Owner-controlled encrypted document storage (tenant-separated directory, AES-256-GCM, SHA-256 integrity). */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import type { Db } from '../../db/pool.js';
import { config } from '../../config.js';
import { encrypt, decryptBuffer, sha256, currentKeyVersion } from '../../sentinel/crypto.js';
import { AppError } from '../../lib/errors.js';

export async function storeDocument(db: Db, tenantId: string, d: { name: string; mime: string; buf: Buffer; category: string; related_type?: string; related_id?: string; uploaded_by?: string | null }) {
  const id = crypto.randomUUID();
  const dir = path.join(config.STORAGE_DIR, tenantId);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const ref = `${tenantId}/${id}.enc`;
  fs.writeFileSync(path.join(config.STORAGE_DIR, ref), encrypt(d.buf, `doc:${tenantId}:${id}`, 'file'), { mode: 0o600 });
  const prior = await db.query(`SELECT max(version)::int v FROM documents WHERE name = $1 AND coalesce(related_id::text,'') = coalesce($2,'')`, [d.name, d.related_id ?? null]);
  const hash = sha256(d.buf);
  await db.query(
    `INSERT INTO documents (id, tenant_id, name, category, mime, size_bytes, sha256, storage_ref, key_version, version, related_type, related_id, uploaded_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [id, tenantId, d.name, d.category, d.mime, d.buf.length, hash, ref, currentKeyVersion('file'), (prior.rows[0].v ?? 0) + 1, d.related_type ?? null, d.related_id ?? null, d.uploaded_by ?? null]);
  return { id, sha256: hash };
}

export async function readDocument(db: Db, id: string): Promise<{ row: any; buf: Buffer }> {
  const row = (await db.query(`SELECT * FROM documents WHERE id = $1`, [id])).rows[0];
  if (!row) throw new AppError(404, 'not_found', 'Document not found');
  const buf = decryptBuffer(fs.readFileSync(path.join(config.STORAGE_DIR, row.storage_ref), 'utf8'), `doc:${row.tenant_id}:${row.id}`, 'file');
  if (sha256(buf) !== row.sha256) throw new AppError(500, 'integrity_failure', 'Stored document failed integrity verification');
  return { row, buf };
}
