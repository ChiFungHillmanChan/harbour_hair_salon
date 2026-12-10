import { createHash, createHmac } from 'node:crypto';

// AWS Signature Version 4, query-string ("presigned URL") form, for the
// S3-compatible API of Cloudflare R2 (lib/media-storage.ts). Written here
// rather than pulled in as a dependency: it is ~60 lines, and the test pins it
// to AWS's own published example. The payload is never signed
// (UNSIGNED-PAYLOAD): the browser uploads straight to storage, and the server
// checks the stored object's size and type afterwards.

export type PresignInput = {
  accessKeyId: string;
  secretAccessKey: string;
  /** R2 uses "auto". */
  region: string;
  method: 'GET' | 'PUT' | 'HEAD' | 'DELETE';
  /** Absolute URL of the object; its path may already be percent-encoded. */
  url: string;
  expiresSeconds: number;
  now?: Date;
  /** Headers the request must send exactly as signed (e.g. Content-Type). Host is always signed. */
  headers?: Record<string, string>;
  service?: string;
};

const MAX_EXPIRY_SECONDS = 7 * 24 * 60 * 60;

/** RFC 3986 encoding as SigV4 wants it: only A-Z a-z 0-9 - _ . ~ stay; "/" too in a path. */
export function uriEncode(value: string, encodeSlash: boolean): string {
  let out = '';
  for (const char of value) {
    if (/[A-Za-z0-9\-_.~]/.test(char)) out += char;
    else if (char === '/' && !encodeSlash) out += char;
    else out += Array.from(Buffer.from(char, 'utf8'), (byte) => `%${byte.toString(16).toUpperCase().padStart(2, '0')}`).join('');
  }
  return out;
}

const sha256Hex = (value: string) => createHash('sha256').update(value, 'utf8').digest('hex');
const hmac = (key: Buffer | string, value: string) => createHmac('sha256', key).update(value, 'utf8').digest();

function amzDate(now: Date): string {
  return now.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
}

export function presignUrl(input: PresignInput): string {
  const { expiresSeconds } = input;
  if (!Number.isInteger(expiresSeconds) || expiresSeconds < 1 || expiresSeconds > MAX_EXPIRY_SECONDS) {
    throw new Error('Presigned URL expiry must be 1 second to 7 days');
  }
  const service = input.service ?? 's3';
  const url = new URL(input.url);
  const stamp = amzDate(input.now ?? new Date());
  const day = stamp.slice(0, 8);
  const scope = `${day}/${input.region}/${service}/aws4_request`;

  const headers = new Map<string, string>([['host', url.host]]);
  for (const [name, value] of Object.entries(input.headers ?? {})) headers.set(name.toLowerCase(), value.trim().replace(/\s+/g, ' '));
  const headerNames = [...headers.keys()].sort();
  const signedHeaders = headerNames.join(';');

  const query: [string, string][] = [
    ['X-Amz-Algorithm', 'AWS4-HMAC-SHA256'],
    ['X-Amz-Credential', `${input.accessKeyId}/${scope}`],
    ['X-Amz-Date', stamp],
    ['X-Amz-Expires', String(expiresSeconds)],
    ['X-Amz-SignedHeaders', signedHeaders],
  ];
  const canonicalQuery = query
    .map(([name, value]) => [uriEncode(name, true), uriEncode(value, true)] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([name, value]) => `${name}=${value}`)
    .join('&');
  // The path as the client sends it: decode once, then encode each segment.
  const canonicalPath = uriEncode(decodeURIComponent(url.pathname), false) || '/';
  const canonicalRequest = [
    input.method,
    canonicalPath,
    canonicalQuery,
    headerNames.map((name) => `${name}:${headers.get(name)}\n`).join(''),
    signedHeaders,
    'UNSIGNED-PAYLOAD',
  ].join('\n');
  const stringToSign = ['AWS4-HMAC-SHA256', stamp, scope, sha256Hex(canonicalRequest)].join('\n');
  const signingKey = hmac(hmac(hmac(hmac(`AWS4${input.secretAccessKey}`, day), input.region), service), 'aws4_request');
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex');

  return `${url.origin}${canonicalPath}?${canonicalQuery}&X-Amz-Signature=${signature}`;
}
