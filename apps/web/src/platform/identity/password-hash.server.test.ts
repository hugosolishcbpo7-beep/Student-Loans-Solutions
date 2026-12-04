import test from 'node:test';
import assert from 'node:assert/strict';
import { hashPassword, verifyPassword } from './password-hash.server.ts';

test('scrypt password hash verifies correct password and rejects an incorrect password', async () => {
  const first = await hashPassword('correct horse battery staple');
  assert.notEqual(first, await hashPassword('correct horse battery staple'));
  assert.equal(await verifyPassword('correct horse battery staple', first), true);
  assert.equal(await verifyPassword('incorrect horse battery staple', first), false);
});

test('password hash rejects malformed encodings and weak input', async () => {
  await assert.rejects(hashPassword('short'), /between 12 and 1024/);
  assert.equal(await verifyPassword('password', 'not-a-valid-hash'), false);
});