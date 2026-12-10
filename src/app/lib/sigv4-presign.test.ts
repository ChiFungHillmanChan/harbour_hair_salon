import test from 'node:test';
import assert from 'node:assert/strict';
import { presignUrl, uriEncode } from './sigv4-presign';

// AWS's published example for a presigned GET ("Authenticating Requests: Using
// Query Parameters (AWS Signature Version 4)", Amazon S3 API reference): the
// same key, time and object must give exactly AWS's signature.
const AWS_EXAMPLE = {
  accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
  secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
  region: 'us-east-1',
};

test('a presigned GET matches AWS’s published example signature', () => {
  const url = presignUrl({
    ...AWS_EXAMPLE,
    method: 'GET',
    url: 'https://examplebucket.s3.amazonaws.com/test.txt',
    expiresSeconds: 86400,
    now: new Date('2013-05-24T00:00:00Z'),
  });
  assert.equal(
    url,
    'https://examplebucket.s3.amazonaws.com/test.txt'
      + '?X-Amz-Algorithm=AWS4-HMAC-SHA256'
      + '&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request'
      + '&X-Amz-Date=20130524T000000Z'
      + '&X-Amz-Expires=86400'
      + '&X-Amz-SignedHeaders=host'
      + '&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404',
  );
});

test('signing is deterministic, and every input changes the signature', () => {
  const base = {
    accessKeyId: 'R2KEY', secretAccessKey: 'r2-secret', region: 'auto', method: 'PUT' as const,
    url: 'https://acct.eu.r2.cloudflarestorage.com/bucket/customers/u1/r1/m1.jpg', expiresSeconds: 300,
    now: new Date('2026-12-10T12:00:00Z'), headers: { 'Content-Type': 'image/jpeg' },
  };
  const signature = (url: string) => new URL(url).searchParams.get('X-Amz-Signature');
  const first = presignUrl(base);
  assert.equal(presignUrl(base), first, 'same inputs, same URL');
  assert.match(first, /X-Amz-SignedHeaders=content-type%3Bhost/, 'the content type is signed, so the upload must send exactly it');
  assert.match(first, /X-Amz-Credential=R2KEY%2F20261210%2Fauto%2Fs3%2Faws4_request/);
  for (const change of [
    { secretAccessKey: 'other' }, { method: 'GET' as const }, { expiresSeconds: 301 },
    { now: new Date('2026-12-10T12:00:01Z') }, { headers: { 'Content-Type': 'video/mp4' } },
    { url: base.url.replace('m1.jpg', 'm2.jpg') },
  ]) {
    assert.notEqual(signature(presignUrl({ ...base, ...change })), signature(first), JSON.stringify(change));
  }
});

test('keys are encoded the way S3 expects: segments encoded, slashes kept', () => {
  assert.equal(uriEncode('a b/c+d', false), 'a%20b/c%2Bd');
  assert.equal(uriEncode('a/b', true), 'a%2Fb');
  assert.equal(uriEncode("!'()*~._-", true), "%21%27%28%29%2A~._-");
  const url = presignUrl({ ...AWS_EXAMPLE, method: 'GET', url: 'https://h.example/bucket/a%20b.jpg', expiresSeconds: 60, now: new Date('2026-01-01T00:00:00Z') });
  assert.ok(url.startsWith('https://h.example/bucket/a%20b.jpg?'), 'an encoded path is not encoded twice');
});

test('an expiry outside 1 second to 7 days is refused', () => {
  for (const expiresSeconds of [0, -1, 604801, 1.5]) {
    assert.throws(() => presignUrl({ ...AWS_EXAMPLE, method: 'GET', url: 'https://h.example/x', expiresSeconds }), /expiry/i);
  }
});
