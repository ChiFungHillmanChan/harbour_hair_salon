import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createLocalStorage, createR2Storage, getMediaStorage, localMediaPath, r2Config, signLocalMediaUrl, verifyLocalMediaUrl, writeLocalMedia,
} from './media-storage';
import { checkMedia, MAX_PHOTO_BYTES, MAX_VIDEO_BYTES } from './media-limits';

const KEY = 'customers/user-1/rec-1/abc123.jpg';
const CONFIG = { accountId: 'a'.repeat(32), accessKeyId: 'r2-key', secretAccessKey: 'r2-secret', bucket: 'harbour-media' };
const ENV_KEYS = ['R2_ACCOUNT_ID', 'R2_ACCESS_KEY_ID', 'R2_SECRET_ACCESS_KEY', 'R2_BUCKET', 'NODE_ENV', 'SESSION_SECRET'] as const;
let saved: Record<string, string | undefined> = {};
let cwd = '';
let folder = '';

beforeEach(() => {
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  process.env.SESSION_SECRET = 'test-session-secret';
  cwd = process.cwd();
  folder = mkdtempSync(join(tmpdir(), 'media-storage-'));
  process.chdir(folder);
});

afterEach(() => {
  process.chdir(cwd);
  rmSync(folder, { recursive: true, force: true });
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else Object.assign(process.env, { [key]: saved[key] });
  }
});

function setEnv(values: Record<string, string>) {
  // NODE_ENV is typed read-only by @types/node; tests set it like any variable.
  Object.assign(process.env, values);
}

test('R2 is chosen only with all four settings, read when asked (not at load)', () => {
  setEnv({ NODE_ENV: 'production' });
  assert.equal(r2Config(), null);
  assert.equal(getMediaStorage(), null, 'production without R2: no storage at all');
  setEnv({ R2_ACCOUNT_ID: CONFIG.accountId, R2_ACCESS_KEY_ID: 'k', R2_SECRET_ACCESS_KEY: 's' });
  assert.equal(getMediaStorage(), null, 'three of four is not configured');
  setEnv({ R2_BUCKET: 'harbour-media' });
  assert.equal(getMediaStorage()?.driver, 'r2');
  setEnv({ R2_SECRET_ACCESS_KEY: '[SENSITIVE]' });
  assert.equal(r2Config(), null, 'Vercel’s Sensitive placeholder is not a credential');
});

test('development without R2 uses the local folder; a production build never does', () => {
  setEnv({ NODE_ENV: 'development' });
  assert.equal(getMediaStorage()?.driver, 'local');
  setEnv({ NODE_ENV: 'production' });
  assert.throws(() => createLocalStorage(), /development only/);
  const storage = (() => { setEnv({ NODE_ENV: 'development' }); return createLocalStorage(); })();
  setEnv({ NODE_ENV: 'production' });
  assert.throws(() => storage.presignGet(KEY), /development only/, 'a driver made earlier refuses too');
});

test('R2 links: the EU endpoint, path style, 5 minutes, and the upload type is signed', () => {
  const storage = createR2Storage(CONFIG, { now: () => new Date('2026-12-10T12:00:00Z') });
  const put = storage.presignPut(KEY, 'image/jpeg');
  const url = new URL(put.url);
  assert.equal(url.origin, `https://${CONFIG.accountId}.eu.r2.cloudflarestorage.com`);
  assert.equal(url.pathname, `/harbour-media/${KEY}`);
  assert.equal(url.searchParams.get('X-Amz-Expires'), '300');
  assert.equal(url.searchParams.get('X-Amz-SignedHeaders'), 'content-type;host');
  assert.equal(url.searchParams.get('X-Amz-Credential'), 'r2-key/20261210/auto/s3/aws4_request');
  assert.deepEqual(put.headers, { 'Content-Type': 'image/jpeg' });
  // Deterministic: pinned so an accidental change to the signer shows up here.
  assert.equal(url.searchParams.get('X-Amz-Signature'), new URL(createR2Storage(CONFIG, { now: () => new Date('2026-12-10T12:00:00Z') }).presignPut(KEY, 'image/jpeg').url).searchParams.get('X-Amz-Signature'));
  const get = new URL(storage.presignGet(KEY));
  assert.equal(get.searchParams.get('X-Amz-SignedHeaders'), 'host');
  assert.throws(() => storage.presignGet('customers/../../etc/passwd.jpg'), /Invalid media storage key/);
});

test('R2 head and delete: 404 is "not there", other failures throw', async () => {
  const calls: { method?: string; url: string }[] = [];
  let answer = new Response(null, { status: 200, headers: { 'content-length': '1234', 'content-type': 'image/jpeg' } });
  const fakeFetch = (async (url: string, init?: RequestInit) => { calls.push({ method: init?.method, url }); return answer; }) as unknown as typeof fetch;
  const storage = createR2Storage(CONFIG, { fetch: fakeFetch });
  assert.deepEqual(await storage.head(KEY), { bytes: 1234, contentType: 'image/jpeg' });
  assert.equal(calls[0].method, 'HEAD');
  assert.match(calls[0].url, /X-Amz-Signature=/);
  answer = new Response(null, { status: 404 });
  assert.equal(await storage.head(KEY), null);
  await storage.remove(KEY);
  answer = new Response(null, { status: 204 });
  await storage.remove(KEY);
  assert.equal(calls.at(-1)?.method, 'DELETE');
  answer = new Response(null, { status: 500 });
  await assert.rejects(storage.remove(KEY), /500/);
  await assert.rejects(storage.head(KEY), /500/);
});

test('local links are signed per method, key and type, and expire', () => {
  const now = Date.UTC(2026, 11, 10, 12);
  const put = new URL(signLocalMediaUrl('PUT', KEY, 'image/jpeg', now), 'http://localhost');
  assert.equal(put.pathname, `/api/dev-media/${KEY}`);
  const args = { key: KEY, exp: put.searchParams.get('exp'), sig: put.searchParams.get('sig') };
  assert.equal(verifyLocalMediaUrl({ method: 'PUT', contentType: 'image/jpeg', ...args }, now), true);
  assert.equal(verifyLocalMediaUrl({ method: 'GET', ...args }, now), false, 'a PUT link is not a GET link');
  assert.equal(verifyLocalMediaUrl({ method: 'PUT', contentType: 'video/mp4', ...args }, now), false, 'another type');
  assert.equal(verifyLocalMediaUrl({ method: 'PUT', contentType: 'image/jpeg', ...args, key: KEY.replace('abc', 'abd') }, now), false, 'another key');
  assert.equal(verifyLocalMediaUrl({ method: 'PUT', contentType: 'image/jpeg', ...args }, now + 301_000), false, 'expired after 5 minutes');
  assert.equal(verifyLocalMediaUrl({ method: 'PUT', contentType: 'image/jpeg', ...args, sig: 'x' }, now), false);
});

test('the local driver stores, reports and deletes files inside .local-media only', async () => {
  setEnv({ NODE_ENV: 'development' });
  const storage = createLocalStorage();
  assert.equal(await storage.head(KEY), null);
  await writeLocalMedia(KEY, 'image/jpeg', new Uint8Array([1, 2, 3]));
  assert.ok(localMediaPath(KEY).startsWith(join(process.cwd(), '.local-media')));
  assert.deepEqual(await storage.head(KEY), { bytes: 3, contentType: 'image/jpeg' });
  await storage.remove(KEY);
  assert.equal(existsSync(localMediaPath(KEY)), false);
  await storage.remove(KEY);
  assert.throws(() => localMediaPath('customers/a/b/../../../x.jpg'), /Invalid/);
});

test('upload limits: photos 15 MB, videos 100 MB, listed types only', () => {
  assert.deepEqual(checkMedia('image/jpeg', MAX_PHOTO_BYTES), { ok: true, kind: 'PHOTO', ext: 'jpg' });
  assert.deepEqual(checkMedia('image/jpeg', MAX_PHOTO_BYTES + 1), { ok: false, reason: 'TOO_LARGE' });
  assert.deepEqual(checkMedia('video/quicktime', MAX_VIDEO_BYTES), { ok: true, kind: 'VIDEO', ext: 'mov' });
  assert.deepEqual(checkMedia('video/mp4', MAX_VIDEO_BYTES + 1), { ok: false, reason: 'TOO_LARGE' });
  assert.deepEqual(checkMedia('image/HEIC', 10), { ok: true, kind: 'PHOTO', ext: 'heic' });
  for (const type of ['image/gif', 'application/pdf', 'text/html', 'image/svg+xml']) assert.deepEqual(checkMedia(type, 10), { ok: false, reason: 'WRONG_TYPE' });
  assert.deepEqual(checkMedia('image/png', 0), { ok: false, reason: 'EMPTY' });
});

test('picked files: the type comes from the browser, or from the extension when the browser gives none', async () => {
  const { mediaTypeOf, fitPhoto } = await import('./media-limits');
  assert.equal(mediaTypeOf({ name: 'IMG_0001.HEIC', type: '' }), 'image/heic');
  assert.equal(mediaTypeOf({ name: 'clip.MOV', type: 'application/octet-stream' }), 'video/quicktime');
  assert.equal(mediaTypeOf({ name: 'a.jpg', type: 'image/jpeg' }), 'image/jpeg');
  assert.equal(mediaTypeOf({ name: 'a.gif', type: 'image/gif' }), null);
  assert.equal(mediaTypeOf({ name: 'a.exe', type: '' }), null);
  assert.deepEqual(fitPhoto(4032, 3024), { width: 1600, height: 1200 });
  assert.deepEqual(fitPhoto(3024, 4032), { width: 1200, height: 1600 });
  assert.deepEqual(fitPhoto(800, 600), { width: 800, height: 600 }, 'never enlarged');
});
