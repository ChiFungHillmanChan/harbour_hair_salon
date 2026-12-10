import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signInHref } from './sign-in-link';

test('every sign-in link carries the page it was pressed on, query included', () => {
  assert.equal(signInHref('/book?service=cut&step=confirm'), '/auth/signin?redirect=%2Fbook%3Fservice%3Dcut%26step%3Dconfirm');
  assert.equal(signInHref('/zh-hk/appointments'), '/auth/signin?redirect=%2Fzh-hk%2Fappointments');
  assert.equal(signInHref('/reviews/new?appointmentId=a1', '/auth/register'), '/auth/register?redirect=%2Freviews%2Fnew%3FappointmentId%3Da1');
});

test('the home page and the auth pages need no return target', () => {
  for (const current of ['/', '/zh-hk', '/zh-hk/', '/auth/signin?redirect=%2Fbook', '/zh-hk/auth/register', null, undefined, '']) {
    assert.equal(signInHref(current), '/auth/signin', String(current));
  }
});

test('nothing hostile becomes a return target', () => {
  for (const hostile of ['//evil.example', 'https://evil.example/book', '/%2F%2Fevil.example', '/\\evil.example']) {
    assert.equal(signInHref(hostile), '/auth/signin', hostile);
  }
});
