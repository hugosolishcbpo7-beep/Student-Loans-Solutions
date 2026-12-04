import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCallback) as (
  password: string | Buffer,
  salt: string | Buffer,
  keyLength: number,
  options: { N: number; r: number; p: number; maxmem: number },
) => Promise<Buffer>;

const PARAMETERS = { N: 32_768, r: 8, p: 1, maxmem: 128 * 1024 * 1024 } as const;
const KEY_LENGTH = 64;
const SALT_LENGTH = 16;
const MAX_PASSWORD_LENGTH = 1024;
const ENCODING = 'base64url' as const;

/** Uses Node's built-in scrypt KDF; no hosted identity service or password API. */
export const hashPassword = async (password: string): Promise<string> => {
  if (typeof password !== 'string' || password.length < 12 || password.length > MAX_PASSWORD_LENGTH) {
    throw new TypeError('Password must contain between 12 and 1024 characters.');
  }
  const salt = randomBytes(SALT_LENGTH);
  const derived = await scrypt(password, salt, KEY_LENGTH, PARAMETERS);
  return [
    'aetherion', 'scrypt', 'v=1', 'N=32768,r=8,p=1',
    salt.toString(ENCODING), derived.toString(ENCODING),
  ].join('$');
};

export const verifyPassword = async (password: string, encoded: string): Promise<boolean> => {
  if (typeof password !== 'string' || password.length > MAX_PASSWORD_LENGTH || typeof encoded !== 'string') return false;
  const parts = encoded.split('$');
  if (parts.length !== 6 || parts[0] !== 'aetherion' || parts[1] !== 'scrypt'
    || parts[2] !== 'v=1' || parts[3] !== 'N=32768,r=8,p=1') return false;
  try {
    const salt = Buffer.from(parts[4], ENCODING);
    const expected = Buffer.from(parts[5], ENCODING);
    if (salt.length !== SALT_LENGTH || expected.length !== KEY_LENGTH
      || salt.toString(ENCODING) !== parts[4] || expected.toString(ENCODING) !== parts[5]) return false;
    const actual = await scrypt(password, salt, KEY_LENGTH, PARAMETERS);
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
};