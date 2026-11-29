import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSigningToken,
  hashSigningToken,
  equalHexDigest,
  hashAuditEvent,
  verifyAuditChain,
  isSigningRequestActive,
} from './agreement-security.server.ts';

test('signing tokens are high entropy and hashed before storage', () => {
  const token = createSigningToken();
  assert.equal(Buffer.from(token, 'base64url').length, 32);
  assert.notEqual(hashSigningToken(token), token);
  assert.equal(hashSigningToken(token).length, 64);
});

test('digest comparison rejects malformed and mismatched values', () => {
  const digest = hashSigningToken('synthetic-token');
  assert.equal(equalHexDigest(digest, digest), true);
  assert.equal(equalHexDigest(digest, '0'.repeat(64)), false);
  assert.equal(equalHexDigest('bad', digest), false);
});

test('audit events form a verifiable tamper-evident chain', () => {
  const first = {
    agreementId: 'agreement-test',
    leadId: 'lead-test',
    eventType: 'prepared',
    actorType: 'employee' as const,
    occurredAt: '2026-11-29T12:00:00.000Z',
    eventData: { version: 1, fields: { name: 'Synthetic Borrower' } },
    previousHash: '',
  };
  const firstHash = hashAuditEvent(first);
  const second = {
    ...first,
    eventType: 'sent',
    occurredAt: '2026-11-29T12:01:00.000Z',
    previousHash: firstHash,
  };
  const secondHash = hashAuditEvent(second);
  assert.equal(verifyAuditChain([{ ...first, eventHash: firstHash }, { ...second, eventHash: secondHash }]), true);
  assert.equal(verifyAuditChain([{ ...first, eventHash: 'f'.repeat(64) }]), false);
});

test('signing requests expire and revoked or completed requests cannot be used', () => {
  const now = new Date('2026-11-29T12:00:00.000Z');
  assert.equal(isSigningRequestActive({ status: 'sent', expiresAt: '2026-11-30T12:00:00.000Z', now }), true);
  assert.equal(isSigningRequestActive({ status: 'sent', expiresAt: '2026-11-28T12:00:00.000Z', now }), false);
  assert.equal(isSigningRequestActive({ status: 'sent', expiresAt: '2026-11-30T12:00:00.000Z', revokedAt: now.toISOString(), now }), false);
  assert.equal(isSigningRequestActive({ status: 'signed', expiresAt: '2026-11-30T12:00:00.000Z', now }), false);
});
