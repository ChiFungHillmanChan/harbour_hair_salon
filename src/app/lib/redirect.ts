/** Longer than any path + query the site builds (the booking wizard's is ~120 characters). */
export const REDIRECT_MAX_LENGTH = 2048;

const UNSAFE_CHARACTERS = /[\x00-\x1F\x7F\\]/;
const OTHER_HOST = (path: string) => path.startsWith('//') || path.startsWith('/\\');

/**
 * Only allow same-origin relative paths as post-auth redirect targets. Rejects
 * absolute URLs, protocol-relative `//host`, backslash tricks (`/\host` and
 * `/\\host` normalise to `//host` in the WHATWG URL parser and in browsers),
 * and any control characters that could smuggle a second target.
 *
 * A query string and #anchor are kept: since 2026-12-10 the booking wizard
 * keeps the customer's choices in its query, and signing in must return them
 * there (plan §5 A0). The path is also checked after percent-decoding, up to
 * three layers, so `/%2F%2Fhost` or `/%5Chost` cannot become a second host in
 * any layer that decodes before redirecting; malformed escapes are refused.
 */
export function sanitizeRedirect(url: string | null): string {
  if (!url || url.length > REDIRECT_MAX_LENGTH) return '/';
  if (!url.startsWith('/')) return '/';
  if (OTHER_HOST(url)) return '/';
  if (UNSAFE_CHARACTERS.test(url)) return '/';

  const pathEnd = url.search(/[?#]/);
  let path = pathEnd === -1 ? url : url.slice(0, pathEnd);
  for (let layer = 0; layer < 3; layer++) {
    let decoded: string;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      return '/';
    }
    if (decoded === path) break;
    if (OTHER_HOST(decoded) || UNSAFE_CHARACTERS.test(decoded)) return '/';
    path = decoded;
  }
  // Belt and braces: whatever is left must resolve on the origin it came from.
  try {
    if (new URL(url, 'https://same-origin.invalid').origin !== 'https://same-origin.invalid') return '/';
  } catch {
    return '/';
  }
  return url;
}
