import 'server-only';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';
import { MEDIA_KEY_RE, MEDIA_URL_TTL_SECONDS } from './media-limits';
import { presignUrl } from './sigv4-presign';

// Private object storage for treatment photos and videos (plan §4, owner
// decision 2026-12-10: Cloudflare R2, EU jurisdiction). Nothing here is ever
// public: the browser uploads and views through 5-minute signed URLs, and the
// database keeps only the object key (TreatmentMedia.storageKey).
//
// Drivers:
// - r2: R2's S3-compatible API with SigV4 presigned URLs (lib/sigv4-presign.ts).
//   Needs R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET.
// - local: files under <repo>/.local-media/, uploaded and served by the dev-only
//   route /api/dev-media/… with HMAC-signed links. Never in a production build:
//   it refuses there, and the route answers 404.
// With no R2 configuration a production build has no storage at all: the media
// UI says so and every upload is refused.

export type StoredObject = { bytes: number; contentType: string | null };

export interface MediaStorage {
  readonly driver: 'r2' | 'local';
  /** A 5-minute URL the browser PUTs the file to, sending exactly these headers. */
  presignPut(key: string, contentType: string): { url: string; headers: Record<string, string> };
  /** A 5-minute URL for an <img>/<video> tag. */
  presignGet(key: string): string;
  /** The stored object's size and type, or null when nothing is stored under the key. */
  head(key: string): Promise<StoredObject | null>;
  /** Delete the object. Succeeds when it is already gone; throws when storage did not confirm. */
  remove(key: string): Promise<void>;
}

export type R2Config = { accountId: string; accessKeyId: string; secretAccessKey: string; bucket: string };

/** Read at call time, never at module level (CLAUDE.md §8). */
export function r2Config(): R2Config | null {
  const accountId = process.env.R2_ACCOUNT_ID?.trim();
  const accessKeyId = process.env.R2_ACCESS_KEY_ID?.trim();
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY?.trim();
  const bucket = process.env.R2_BUCKET?.trim();
  if (!accountId || !accessKeyId || !secretAccessKey || !bucket) return null;
  // Vercel's Sensitive placeholder is not a credential.
  if ([accountId, accessKeyId, secretAccessKey, bucket].some((value) => value === '[SENSITIVE]')) return null;
  if (!/^[a-f0-9]{32}$/i.test(accountId) || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucket)) return null;
  return { accountId, accessKeyId, secretAccessKey, bucket };
}

export function isProductionBuild(): boolean {
  return process.env.NODE_ENV === 'production';
}

/** R2 when configured; the local folder in development; otherwise none (production without R2). */
export function getMediaStorage(): MediaStorage | null {
  const config = r2Config();
  if (config) return createR2Storage(config);
  if (!isProductionBuild()) return createLocalStorage();
  return null;
}

function assertKey(key: string) {
  if (!MEDIA_KEY_RE.test(key)) throw new Error('Invalid media storage key');
}

const STORAGE_TIMEOUT_MS = 10_000;

export function createR2Storage(config: R2Config, deps: { fetch?: typeof fetch; now?: () => Date } = {}): MediaStorage {
  const doFetch = deps.fetch ?? fetch;
  // The EU jurisdiction endpoint: a bucket created with EU jurisdiction is only reachable here.
  const objectUrl = (key: string) => `https://${config.accountId}.eu.r2.cloudflarestorage.com/${config.bucket}/${key}`;
  const sign = (method: 'GET' | 'PUT' | 'HEAD' | 'DELETE', key: string, expiresSeconds: number, headers?: Record<string, string>) => {
    assertKey(key);
    return presignUrl({
      accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey, region: 'auto',
      method, url: objectUrl(key), expiresSeconds, headers, now: deps.now?.(),
    });
  };
  return {
    driver: 'r2',
    presignPut(key, contentType) {
      const headers = { 'Content-Type': contentType };
      return { url: sign('PUT', key, MEDIA_URL_TTL_SECONDS, headers), headers };
    },
    presignGet: (key) => sign('GET', key, MEDIA_URL_TTL_SECONDS),
    async head(key) {
      const response = await doFetch(sign('HEAD', key, 60), { method: 'HEAD', signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS), cache: 'no-store' });
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`Media storage HEAD answered ${response.status}`);
      const length = Number(response.headers.get('content-length'));
      return { bytes: Number.isSafeInteger(length) ? length : -1, contentType: response.headers.get('content-type') };
    },
    async remove(key) {
      const response = await doFetch(sign('DELETE', key, 60), { method: 'DELETE', signal: AbortSignal.timeout(STORAGE_TIMEOUT_MS), cache: 'no-store' });
      if (response.ok || response.status === 404) return;
      throw new Error(`Media storage DELETE answered ${response.status}`);
    },
  };
}

// ---- local (development only) ----

export const LOCAL_MEDIA_ROUTE = '/api/dev-media';

export function localMediaRoot(): string {
  return resolve(process.cwd(), '.local-media');
}

/** The file for a key, refused outside the folder (the key pattern already forbids "..", this is the second lock). */
export function localMediaPath(key: string): string {
  assertKey(key);
  const root = localMediaRoot();
  const path = resolve(root, key);
  if (!path.startsWith(root + sep)) throw new Error('Invalid media storage key');
  return path;
}

function localSecret(): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET is required for local media links');
  return secret;
}

function localSignature(method: 'GET' | 'PUT', key: string, contentType: string, expires: number): string {
  return createHmac('sha256', localSecret()).update(`local-media\n${method}\n${key}\n${contentType}\n${expires}`).digest('base64url');
}

export function signLocalMediaUrl(method: 'GET' | 'PUT', key: string, contentType = '', now = Date.now()): string {
  assertKey(key);
  const expires = Math.floor(now / 1000) + MEDIA_URL_TTL_SECONDS;
  const query = new URLSearchParams({ exp: String(expires), sig: localSignature(method, key, contentType, expires) });
  if (method === 'PUT') query.set('ct', contentType);
  return `${LOCAL_MEDIA_ROUTE}/${key}?${query}`;
}

/** The dev route's check of a signed local link: right method, key, type and not expired. */
export function verifyLocalMediaUrl(input: { method: 'GET' | 'PUT'; key: string; contentType?: string; exp: string | null; sig: string | null }, now = Date.now()): boolean {
  if (!MEDIA_KEY_RE.test(input.key) || !input.exp || !input.sig || !/^\d{1,12}$/.test(input.exp)) return false;
  const expires = Number(input.exp);
  if (expires * 1000 < now) return false;
  const expected = Buffer.from(localSignature(input.method, input.key, input.contentType ?? '', expires));
  const given = Buffer.from(input.sig);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

function assertLocalAllowed() {
  if (isProductionBuild()) throw new Error('Local media storage is for development only');
}

export function createLocalStorage(): MediaStorage {
  assertLocalAllowed();
  const meta = (key: string) => `${localMediaPath(key)}.meta.json`;
  return {
    driver: 'local',
    presignPut(key, contentType) {
      assertLocalAllowed();
      return { url: signLocalMediaUrl('PUT', key, contentType), headers: { 'Content-Type': contentType } };
    },
    presignGet(key) {
      assertLocalAllowed();
      return signLocalMediaUrl('GET', key);
    },
    async head(key) {
      assertLocalAllowed();
      try {
        const info = await stat(localMediaPath(key));
        const contentType = (JSON.parse(await readFile(meta(key), 'utf8')) as { contentType?: string }).contentType ?? null;
        return { bytes: info.size, contentType };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    async remove(key) {
      assertLocalAllowed();
      await rm(localMediaPath(key), { force: true });
      await rm(meta(key), { force: true });
    },
  };
}

/** Used by the dev route only: store an upload and the type it was sent with. */
export async function writeLocalMedia(key: string, contentType: string, body: Uint8Array): Promise<void> {
  assertLocalAllowed();
  const path = localMediaPath(key);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, body);
  await writeFile(`${path}.meta.json`, JSON.stringify({ contentType }));
}

export async function readLocalMedia(key: string): Promise<{ body: Buffer; contentType: string } | null> {
  assertLocalAllowed();
  try {
    const path = localMediaPath(key);
    const body = await readFile(path);
    const contentType = (JSON.parse(await readFile(`${path}.meta.json`, 'utf8')) as { contentType?: string }).contentType ?? 'application/octet-stream';
    return { body, contentType };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
}

