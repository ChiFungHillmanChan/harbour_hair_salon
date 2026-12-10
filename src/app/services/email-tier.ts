import { HTML_LANG, type Locale } from '@/i18n/config';
import { translator } from '@/i18n/messages';
import { tierDiscountPence, type BookedTierDiscount } from '@/app/lib/booked-tier-discount';
import { formatGBP } from './pricing/money';

// The customer tier discount in appointment emails (owner decisions
// 2026-12-10): the booking's own frozen discount, queued with the email's
// snapshot (lib/booked-tier-discount.ts), never today's tier.

export { bookedTierDiscount, priceAfterTier } from '@/app/lib/booked-tier-discount';
/** As queued in the notification snapshot; absent on mail queued before tiers. */
export type EmailTierDiscount = BookedTierDiscount;

/** The "VIP 1 discount −£4.50" row, or nothing. */
export function tierRows(discount: EmailTierDiscount | null | undefined, locale: Locale): { label: string; value: string }[] {
  const pence = tierDiscountPence(discount);
  if (pence === 0) return [];
  const t = translator(locale, 'tiers');
  const tier = t.dynamic(`label.${discount!.tier}`, undefined, discount!.tier);
  return [{ label: t('discountLabel', { tier }), value: t('discountValue', { amount: formatGBP(pence, HTML_LANG[locale]) }) }];
}
