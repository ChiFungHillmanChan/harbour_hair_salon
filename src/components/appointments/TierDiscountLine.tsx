import { tierDiscountPence, type BookedTierDiscount } from '@/app/lib/booked-tier-discount';
import type { Translate } from '@/i18n/translator';
import type { Messages } from '@/i18n/messages/types-client';

/**
 * "VIP 1 discount: −£4.50" on a My Bookings card: the discount frozen on the
 * booking when it was made (Appointment.tierDiscountPence), never today's
 * tier. No hooks: the card passes its translator and price formatter.
 */
export function TierDiscountLine({ discount, t, formatPrice }: {
  discount?: BookedTierDiscount | null;
  t: Translate<Messages['tiers']>;
  formatPrice: (pence: number) => string;
}) {
  const pence = tierDiscountPence(discount);
  if (pence === 0) return null;
  return (
    <p className="text-sm text-zinc-700">
      {t('discountLabel', { tier: t.dynamic(`label.${discount!.tier}`, undefined, discount!.tier) })}: {t('discountValue', { amount: formatPrice(pence) })}
    </p>
  );
}
