/**
 * Aetherion Sentinel — cryptography.
 *  - AES-256-GCM authenticated encryption with associated data (tenant binding)
 *  - Versioned key ring stored OUTSIDE the database and storage directories (AETHERION_KEY_DIR)
 *  - Key separation: independent keys for data encryption, PIN HMAC, file encryption
 *  - Rotation: new data is written with the newest key; old versions remain readable
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

type Purpose = 'data' | 'pin' | 'file' | 'backup';
const PURPOSES: Purpose[] = ['data', 'pin', 'file', 'backup'];

interface KeyRing { current: number; keys: Map<number, Buffer>; }
const rings = new Map<Purpose, KeyRing>();

function keyDir() {
  const dir = config.AETHERION_KEY_DIR;
  if (path.resolve(dir).startsWith(path.resolve(config.STORAGE_DIR))) throw new Error('Key directory must not be inside the storage directory');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function loadRing(purpose: Purpose): KeyRing {
  const cached = rings.get(purpose);
  if (cached) return cached;
  const dir = keyDir();
  const files = fs.readdirSync(dir).filter((f) => f.startsWith(`${purpose}-v`) && f.endsWith('.key'));
  if (files.length === 0) {
    // After the startup key guard has verified the key ring, a missing key is an operational fault — never paper over
    // it with a fresh key, which would make existing encrypted data unreadable.
    if (keyGenerationLocked) throw new Error(`Encryption key "${purpose}" is missing from ${dir}. Restore the key directory from backup; Aetherion will not generate a replacement key.`);
    fs.writeFileSync(path.join(dir, `${purpose}-v1.key`), crypto.randomBytes(32).toString('base64'), { mode: 0o600 });
    files.push(`${purpose}-v1.key`);
  }
  const keys = new Map<number, Buffer>();
  for (const f of files) {
    const v = Number(f.slice(purpose.length + 2, -4));
    const k = Buffer.from(fs.readFileSync(path.join(dir, f), 'utf8').trim(), 'base64');
    if (k.length !== 32) throw new Error(`Key ${f} is not 256 bits`);
    keys.set(v, k);
  }
  const ring = { current: Math.max(...keys.keys()), keys };
  rings.set(purpose, ring);
  return ring;
}

export function initKeys() { PURPOSES.forEach(loadRing); }

let keyGenerationLocked = false;
/** Called by the startup key guard once the key ring is verified: from then on missing keys are never auto-generated. */
export function lockKeyGeneration() { keyGenerationLocked = true; }
export const isKeyGenerationLocked = () => keyGenerationLocked;

export function rotateKey(purpose: Purpose): number {
  const ring = loadRing(purpose);
  const next = ring.current + 1;
  const k = crypto.randomBytes(32);
  fs.writeFileSync(path.join(keyDir(), `${purpose}-v${next}.key`), k.toString('base64'), { mode: 0o600 });
  ring.keys.set(next, k); ring.current = next;
  return next;
}

export function keyStatus() {
  return PURPOSES.map((p) => { const r = loadRing(p); return { purpose: p, current_version: r.current, versions: r.keys.size }; });
}

/** Format: v{ver}.{iv b64}.{tag b64}.{ciphertext b64} */
export function encrypt(plaintext: string | Buffer, aad: string, purpose: Purpose = 'data'): string {
  const ring = loadRing(purpose);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', ring.keys.get(ring.current)!, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return `v${ring.current}.${iv.toString('base64')}.${c.getAuthTag().toString('base64')}.${ct.toString('base64')}`;
}

export function decryptBuffer(blob: string, aad: string, purpose: Purpose = 'data'): Buffer {
  const [vs, ivb, tagb, ctb] = blob.split('.');
  const key = loadRing(purpose).keys.get(Number(vs.slice(1)));
  if (!key) throw new Error('Unknown key version');
  const d = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(ivb, 'base64'));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(tagb, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ctb, 'base64')), d.final()]);
}
export const decrypt = (blob: string, aad: string, purpose: Purpose = 'data') => decryptBuffer(blob, aad, purpose).toString('utf8');
export const currentKeyVersion = (purpose: Purpose) => loadRing(purpose).current;
/** Raw key access for streaming ciphers (backups). Never log or persist the returned buffer. */
export function keyFor(purpose: Purpose, version?: number) {
  const ring = loadRing(purpose); const v = version ?? ring.current; const key = ring.keys.get(v);
  if (!key) throw new Error(`Unknown ${purpose} key version ${v}`);
  return { version: v, key };
}

/** Keyed hash for short secrets (PINs) — resists offline brute force without the key. */
export function hmac(value: string, purpose: Purpose = 'pin'): string {
  const ring = loadRing(purpose);
  return `v${ring.current}:` + crypto.createHmac('sha256', ring.keys.get(ring.current)!).update(value).digest('hex');
}
export function hmacVerify(value: string, stored: string, purpose: Purpose = 'pin'): boolean {
  const [vs, hex] = stored.split(':');
  const key = loadRing(purpose).keys.get(Number(vs.slice(1)));
  if (!key) return false;
  const a = Buffer.from(crypto.createHmac('sha256', key).update(value).digest('hex'));
  const b = Buffer.from(hex);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString('base64url');
export const sha256 = (v: string | Buffer) => crypto.createHash('sha256').update(v).digest('hex');
export const randomPin = () => crypto.randomInt(0, 1_000_000).toString().padStart(6, '0');
