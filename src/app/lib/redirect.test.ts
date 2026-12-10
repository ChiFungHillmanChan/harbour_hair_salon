import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizeRedirect } from './redirect';

test('sanitizeRedirect — allows same-origin relative paths', () => {
  assert.equal(sanitizeRedirect('/book'), '/book');
  assert.equal(sanitizeRedirect('/appointments?tab=upcoming#top'), '/appointments?tab=upcoming#top');
});

test('sanitizeRedirect — falls back to / for empty/absolute/protocol-relative', () => {
  assert.equal(sanitizeRedirect(null), '/');
  assert.equal(sanitizeRedirect(''), '/');
  assert.equal(sanitizeRedirect('https://evil.com'), '/');
  assert.equal(sanitizeRedirect('//evil.com'), '/');
});

test('sanitizeRedirect — blocks backslash and control-character redirect tricks', () => {
  assert.equal(sanitizeRedirect('/\\evil.com'), '/'); // normalises to //evil.com in the URL parser
  assert.equal(sanitizeRedirect('/\tevil'), '/');
  assert.equal(sanitizeRedirect('/\nevil'), '/');
});

// Guest booking (plan §5 A0, 2026-12-10): the wizard's whole state rides in the
// query, and every sign-in route must bring the customer back to it intact.
test('sanitizeRedirect — keeps a booking page with its full query string', () => {
  const wizard = '/zh-hk/book?service=svc_1&stylist=any&date=2026-12-14&time=10%3A30&step=confirm';
  assert.equal(sanitizeRedirect(wizard), wizard);
  assert.equal(sanitizeRedirect('/book?service=a&for=b&step=date'), '/book?service=a&for=b&step=date');
  assert.equal(sanitizeRedirect('/reviews/new?appointmentId=a1'), '/reviews/new?appointmentId=a1');
  // A nested sign-in target is only text in the query: harmless.
  assert.equal(sanitizeRedirect('/auth/signin?redirect=%2Fbook'), '/auth/signin?redirect=%2Fbook');
});

test('sanitizeRedirect — refuses encoded and scheme tricks', () => {
  for (const hostile of [
    '//evil.com',
    '/\\evil.com',
    '%2F%2Fevil.com',
    '/%2F%2Fevil.com',
    '/%2f%2fevil.com',
    '/%5Cevil.com',
    '/%5cevil.com',
    '/%252F%252Fevil.com',
    '/%09/evil.com',
    '/%0d%0aLocation:%20https://evil.com',
    'javascript:alert(1)',
    'JavaScript:alert(1)',
    '/javascript:alert(1)'.slice(1),
    ' /book',
    'https:/evil.com',
    '/%E0%A4%A',
    `/${'a'.repeat(3000)}`,
  ]) {
    const result = sanitizeRedirect(hostile);
    assert.equal(result, '/', `${JSON.stringify(hostile)} → ${result}`);
  }
});

test('sanitizeRedirect — whatever it returns resolves on our own origin', () => {
  for (const candidate of ['/book?x=1', '/zh-hk/book', '/a/../b', '/%2e%2e/admin', '/book#step', '/?q=%2F%2F']) {
    const target = sanitizeRedirect(candidate);
    assert.equal(new URL(target, 'https://www.harbourhair.co.uk').origin, 'https://www.harbourhair.co.uk', candidate);
  }
});
