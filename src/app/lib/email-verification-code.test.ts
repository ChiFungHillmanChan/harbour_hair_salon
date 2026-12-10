import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { emailCodeHashesMatch, generateEmailCode, hashEmailCode, normalizeEmailCode } from './email-verification-code';

function withSecret(t: TestContext) {
  const prior = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'email-code-test-secret-32-characters!';
  t.after(() => { if (prior === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = prior; });
}

test('a code is always six digits, leading zeros kept, and they vary', () => {
  const codes = Array.from({ length: 500 }, generateEmailCode);
  assert.ok(codes.every((code) => /^\d{6}$/.test(code)), 'six digits');
  assert.ok(new Set(codes).size > 490, 'random, not a sequence');
});

test('what the customer types is read as a code, or not at all', () => {
  assert.equal(normalizeEmailCode('012345'), '012345');
  assert.equal(normalizeEmailCode(' 012 345 '), '012345');
  assert.equal(normalizeEmailCode('012-345'), '012345');
  for (const junk of ['12345', '1234567', 'abcdef', '', null, undefined, 123456, '１２３４５６', '0'.repeat(40)]) {
    assert.equal(normalizeEmailCode(junk), null, String(junk));
  }
});

test('the stored hash binds the account, the address and the code, under a key of its own', (t) => {
  withSecret(t);
  const account = { id: 'user-1', email: 'ada@example.test' };
  const hash = hashEmailCode(account, '123456');
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.ok(!hash.includes('123456'), 'never the code itself');
  assert.equal(hashEmailCode({ id: 'user-1', email: ' Ada@Example.Test ' }, '123456'), hash, 'the address is compared as stored');
  assert.notEqual(hashEmailCode(account, '123457'), hash);
  assert.notEqual(hashEmailCode({ ...account, id: 'user-2' }, '123456'), hash);
  assert.notEqual(hashEmailCode({ ...account, email: 'new@example.test' }, '123456'), hash, 'a changed address voids the code');
  const rawKeyed = createHmac('sha256', process.env.SESSION_SECRET!).update('user-1\nada@example.test\n123456').digest('hex');
  assert.notEqual(rawKeyed, hash, 'not the session key');
});

test('hashes compare in constant time and never match when malformed', (t) => {
  withSecret(t);
  const hash = hashEmailCode({ id: 'user-1', email: 'ada@example.test' }, '123456');
  assert.equal(emailCodeHashesMatch(hash, hash), true);
  assert.equal(emailCodeHashesMatch(hash, hashEmailCode({ id: 'user-1', email: 'ada@example.test' }, '654321')), false);
  assert.equal(emailCodeHashesMatch(hash, hash.slice(0, 32)), false, 'a different length is not a match (and does not throw)');
  assert.equal(emailCodeHashesMatch('', ''), false);
});

test('without SESSION_SECRET nothing is hashed', (t) => {
  const prior = process.env.SESSION_SECRET;
  delete process.env.SESSION_SECRET;
  t.after(() => { if (prior !== undefined) process.env.SESSION_SECRET = prior; });
  assert.throws(() => hashEmailCode({ id: 'user-1', email: 'ada@example.test' }, '123456'), /SESSION_SECRET/);
});
