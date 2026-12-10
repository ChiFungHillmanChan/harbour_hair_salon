import type { DepositView } from '@/app/lib/deposit-display';
import type { Translate } from '@/i18n/translator';
import type { Messages } from '@/i18n/messages/types-client';

/**
 * My Bookings, under "Deposit refunded: £X" (plan §7b): while Square still
 * reports the refund pending (`inTransit`), when the customer can expect to
 * see it — the same sentence as their email and /booking-terms. Nothing
 * otherwise. A refund can come with the booking still standing (staff
 * refunded the deposit without cancelling) or with a cancellation. No hooks:
 * the card passes the `depositRefund` translator.
 */
export function DepositRefundedNote({ deposit, t }: { deposit: DepositView | null | undefined; t: Translate<Messages['depositRefund']> }) {
  if (!deposit || deposit.state !== 'REFUNDED' || !deposit.inTransit) return null;
  return <p className="text-xs text-zinc-500">{t('timingCustomer')}</p>;
}
