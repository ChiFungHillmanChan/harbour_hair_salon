'use client';

import type { ComponentProps, MouseEvent } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { signInHref } from '@/app/lib/sign-in-link';
import Link from '@/i18n/link';
import { useLocale } from '@/i18n/client';
import { localizeHref } from '@/i18n/paths';

/**
 * A "Sign in" link that brings the visitor back to the page they are on,
 * query included (plan §5 A0, 2026-12-10). The rendered href carries the
 * path; a plain click reads the live address instead, so choices a page keeps
 * in its query (the booking wizard updates it as you go) come back too.
 */
export function SignInLink({ onClick, ...props }: Omit<ComponentProps<typeof Link>, 'href'>) {
  const pathname = usePathname();
  const router = useRouter();
  const locale = useLocale();
  const navigate = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    router.push(localizeHref(locale, signInHref(`${window.location.pathname}${window.location.search}`)));
  };
  return <Link {...props} href={signInHref(pathname)} onClick={navigate} />;
}
