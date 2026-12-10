import { sanitizeRedirect } from '@/app/lib/redirect';
import { splitLocalePath } from '@/i18n/paths';

/**
 * The sign-in (or register) page, asked to bring the visitor back to
 * `current` — the page they are on, with its query (plan §5 A0: "go back to
 * the page where they continue"). The home page and the auth pages
 * themselves need no return target. Administrators still land on /admin
 * (postSignInPath decides that, not this link).
 */
export function signInHref(current: string | null | undefined, page: '/auth/signin' | '/auth/register' = '/auth/signin'): string {
  const target = sanitizeRedirect(current ?? '/');
  const { path } = splitLocalePath(target.split(/[?#]/)[0]);
  if (path === '/' || path === '/auth' || path.startsWith('/auth/')) return page;
  return `${page}?redirect=${encodeURIComponent(target)}`;
}
