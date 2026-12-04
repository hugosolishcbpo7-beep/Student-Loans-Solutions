import test from 'node:test';
import assert from 'node:assert/strict';
import {
  generateTotpAtStep,
  matchingTotpStep,
  totpStepAt,
  verifyTotp,
} from './totp.server.ts';

const secret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

test('matches the exact current TOTP time-step', () => {
  const now = 1_700_000_000_000;
  const step = totpStepAt(now);
  const code = generateTotpAtStep(secret, step);
  assert.equal(matchingTotpStep(secret, code, now), step);
  assert.equal(verifyTotp(secret, code, now), true);
});

test('accepts one adjacent time-step and returns the matched step for replay protection', () => {
  const now = 1_700_000_000_000;
  const current = totpStepAt(now);
  const previous = generateTotpAtStep(secret, current - 1);
  const next = generateTotpAtStep(secret, current + 1);
  assert.equal(matchingTotpStep(secret, previous, now), current - 1);
  assert.equal(matchingTotpStep(secret, next, now), current + 1);
});

test('rejects malformed codes, invalid secrets, and invalid timestamps', () => {
  const now = 1_700_000_000_000;
  assert.equal(matchingTotpStep(secret, '12345', now), null);
  assert.equal(matchingTotpStep(secret, '1234567', now), null);
  assert.equal(matchingTotpStep('not-base32!', '123456', now), null);
  assert.equal(matchingTotpStep('A', '123456', now), null);
  assert.equal(matchingTotpStep(secret, '123456', Number.NaN), null);
  assert.equal(matchingTotpStep(secret, '123456', -1), null);
});

test('rejects invalid generation steps and noncanonical Base32 padding', () => {
  assert.throws(() => generateTotpAtStep(secret, -1), /non-negative safe integer/);
  assert.throws(() => generateTotpAtStep(secret, 1.5), /non-negative safe integer/);
  assert.equal(matchingTotpStep('MZ======', '000000', 30_000), null);
});
