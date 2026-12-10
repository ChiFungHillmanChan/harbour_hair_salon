import 'server-only';
import { unstable_cache } from 'next/cache';
import type { Locale } from '@/i18n/config';

/**
 * What /book shows a signed-out visitor before they choose anything: the
 * catalogue, the stylists and the review summary (guest browsing, plan §5 A0,
 * 2026-12-10). Until then a signed-out /book cost no query at all; with the
 * wizard open to guests, these reads would wake Neon on every crawler and
 * visitor hit (neon-budget.md), so they come from the Data Cache instead.
 *
 * A day's expiry, because a timed expiry is itself a poll. Changes reach it
 * sooner through the page's path: every service publish and Admin → Settings
 * save already revalidate /book (both languages), as stylist saves do since
 * 2026-12-10, and that drops this entry too (Next.js tags it with the page's
 * implicit path tags). Review moderation does not: the star summary a guest
 * sees can be a day old. A signed-in customer always reads live data, and
 * every price is checked again at submit (QUOTE_CHANGED / PRICE_CHANGED).
 *
 * Never catch inside `load`: a fallback would be cached for the day.
 */
export const BOOK_GUEST_TAG = 'book-guest';

export function cachedForGuests<T>(locale: Locale, load: () => Promise<T>): Promise<T> {
  return unstable_cache(load, ['book-guest-data', locale], { revalidate: 24 * 60 * 60, tags: [BOOK_GUEST_TAG] })();
}
