import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { NextRequest } from 'next/server';
import { signLocalMediaUrl } from './media-storage';
import { GET, PUT } from '../api/dev-media/[...key]/route';

// The dev-only stand-in for R2 (lib/media-storage.ts local driver), route
// api/dev-media/[...key]: tested from here because node --test reads [...] in a
// path as a glob.

const KEY = 'customers/user-1/rec-1/abc123.jpg';
let saved: { env?: string; secret?: string } = {};
let cwd = '';
let folder = '';

beforeEach(() => {
  saved = { env: process.env.NODE_ENV, secret: process.env.SESSION_SECRET };
  Object.assign(process.env, { NODE_ENV: 'development', SESSION_SECRET: 'route-test-secret' });
  cwd = process.cwd();
  folder = mkdtempSync(join(tmpdir(), 'dev-media-'));
  process.chdir(folder);
});

afterEach(() => {
  process.chdir(cwd);
  rmSync(folder, { recursive: true, force: true });
  Object.assign(process.env, { NODE_ENV: saved.env, SESSION_SECRET: saved.secret });
});

const context = (key = KEY) => ({ params: Promise.resolve({ key: key.split('/') }) });
const request = (path: string, init?: ConstructorParameters<typeof NextRequest>[1]) => new NextRequest(new URL(path, 'http://localhost:3107'), init);

test('a signed upload is stored and served back with its type, privately', async () => {
  const put = await PUT(request(signLocalMediaUrl('PUT', KEY, 'image/jpeg'), { method: 'PUT', body: new Uint8Array([9, 8, 7]), headers: { 'content-type': 'image/jpeg' } }), context());
  assert.equal(put.status, 200);
  const get = await GET(request(signLocalMediaUrl('GET', KEY)), context());
  assert.equal(get.status, 200);
  assert.equal(get.headers.get('content-type'), 'image/jpeg');
  assert.equal(get.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(new Uint8Array(await get.arrayBuffer()), new Uint8Array([9, 8, 7]));
});

test('unsigned, wrongly typed or tampered requests are refused', async () => {
  assert.equal((await GET(request(`/api/dev-media/${KEY}`), context())).status, 403);
  const signed = signLocalMediaUrl('PUT', KEY, 'image/jpeg');
  const wrongType = await PUT(request(signed, { method: 'PUT', body: new Uint8Array([1]), headers: { 'content-type': 'image/png' } }), context());
  assert.equal(wrongType.status, 403, 'the type it was signed for, exactly');
  const otherKey = await PUT(request(signed, { method: 'PUT', body: new Uint8Array([1]), headers: { 'content-type': 'image/jpeg' } }), context(KEY.replace('abc', 'xyz')));
  assert.equal(otherKey.status, 403);
  assert.equal((await GET(request(signLocalMediaUrl('GET', KEY)), context())).status, 404, 'nothing was stored');
});

test('a production build answers 404 to everything, signed or not', async () => {
  const signedPut = signLocalMediaUrl('PUT', KEY, 'image/jpeg');
  const signedGet = signLocalMediaUrl('GET', KEY);
  Object.assign(process.env, { NODE_ENV: 'production' });
  assert.equal((await PUT(request(signedPut, { method: 'PUT', body: new Uint8Array([1]), headers: { 'content-type': 'image/jpeg' } }), context())).status, 404);
  assert.equal((await GET(request(signedGet), context())).status, 404);
});
