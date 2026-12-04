import { createHmac, timingSafeEqual } from 'node:crypto';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const DIGITS = 6;

const base32Decode = (input: string): Buffer => {
  const normalized = input.toUpperCase().replace(/=+$/u, '');
  if (!normalized || !/^[A-Z2-7]+$/u.test(normalized)) {
    throw new TypeError('TOTP secret must be valid Base32.');
  }

  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const character of normalized) {
    const index = BASE32.indexOf(character);
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }

  // Base32 padding leaves fewer than five non-data bits. Non-zero trailing
  // bits are rejected so one secret cannot have multiple textual encodings.
  if (bits > 0 && (value & ((1 << bits) - 1)) !== 0) {
    throw new TypeError('TOTP secret has invalid Base32 padding bits.');
  }
  const decoded = Buffer.from(bytes);
  if (decoded.length < 16 || decoded.length > 64) {
    throw new TypeError('TOTP secret must decode to between 16 and 64 bytes.');
  }
  return decoded;
};

const totpAtStep = (key: Buffer, step: number): string => {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const digest = createHmac('sha1', key).update(counter).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary = (
    ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff)
  );
  return String(binary % (10 ** DIGITS)).padStart(DIGITS, '0');
};

const constantTimeEqual = (left: string, right: string): boolean => {
  const a = Buffer.from(left, 'ascii');
  const b = Buffer.from(right, 'ascii');
  return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * Return the exact 30-second counter that produced the submitted TOTP.
 * The caller passes this counter to PostgreSQL, which enforces one-time use.
 */
export const matchingTotpStep = (
  secret: string,
  code: string,
  now = Date.now(),
): number | null => {
  if (!/^\d{6}$/u.test(code) || !Number.isFinite(now) || now < 0) return null;

  let key: Buffer;
  try {
    key = base32Decode(secret);
  } catch {
    return null;
  }

  const currentStep = Math.floor(now / (STEP_SECONDS * 1000));
  for (const step of [currentStep - 1, currentStep, currentStep + 1]) {
    if (step < 0) continue;
    if (constantTimeEqual(totpAtStep(key, step), code)) return step;
  }
  return null;
};

export const verifyTotp = (secret: string, code: string, now = Date.now()): boolean =>
  matchingTotpStep(secret, code, now) !== null;

export const generateTotpAtStep = (secret: string, step: number): string => {
  if (!Number.isSafeInteger(step) || step < 0) throw new TypeError('TOTP step must be a non-negative safe integer.');
  let key: Buffer;
  try {
    key = base32Decode(secret);
  } catch (error) {
    throw error instanceof Error ? error : new TypeError('Invalid TOTP secret.');
  }
  return totpAtStep(key, step);
};

export const totpStepAt = (timestampMs = Date.now()): number => {
  if (!Number.isFinite(timestampMs) || timestampMs < 0) throw new TypeError('TOTP timestamp must be a non-negative finite number.');
  return Math.floor(timestampMs / (STEP_SECONDS * 1000));
};
