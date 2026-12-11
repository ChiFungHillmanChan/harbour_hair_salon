import type { CustomerTier } from '@/app/lib/customer-tier';
import type { Translate } from '@/i18n/translator';
import type { Messages } from '@/i18n/messages/types-client';

// The customer's tier on the booking page's price block (owner decisions
// 2026-12-10). The figures are the server's (previewBookingQuote reads the
// tier from the customer's row); nothing here works a discount out. No hooks
// and no 'use client': the wizard passes its translator and price formatter.

type TiersT = Translate<Messages['tiers']>;

/** What previewBookingQuote said about the tier. */
export type TierPreview = { tier: CustomerTier; tierDiscountPence: number; payablePence: number; amountPence: number };

/**
 * Rows under the total: "VIP 1 discount −£4.50" and "Your price £40.50". A
 * close customer gets no rows: nothing is free for them, only the deposit is
 * waived (owner 2026-12-11; TierNoDepositNotice says so). A VIP on an
 * NHS/student price is told which of the two prices applies.
 */
export function TierPriceRows({ t, formatPrice, preview, priceType }: {
  t: TiersT;
  formatPrice: (pence: number) => string;
  preview: TierPreview;
  priceType?: string | null;
}) {
  const { tier, tierDiscountPence, payablePence } = preview;
  if (tier === 'NONE') return null;
  const label = t(`label.${tier}`);
  // A VIP on an NHS/student option pays the cheaper of the NHS price and the
  // standard price less the VIP discount, never both (owner rule
  // 2026-12-10/11): the server worked out which; this says which it was.
  const vipOnNhs = (tier === 'VIP1' || tier === 'VIP2') && priceType === 'NHS';
  if (tierDiscountPence <= 0) {
    return vipOnNhs ? <p className="mt-2 text-xs text-zinc-500">{t('booking.nhsIsLower', { tier: label })}</p> : null;
  }
  return (
    <>
      <div className="mt-3 flex justify-between items-baseline gap-4">
        <dt className="text-zinc-600">{t('discountLabel', { tier: label })}</dt>
        <dd className="text-right text-zinc-700 tabular-nums">{t('discountValue', { amount: formatPrice(tierDiscountPence) })}</dd>
      </div>
      <div className="mt-1 flex justify-between items-baseline gap-4">
        <dt className="text-zinc-900 font-medium">{t('booking.priceAfter')}</dt>
        <dd className="text-right text-lg font-bold text-zinc-900 tabular-nums">
          {formatPrice(payablePence)}
        </dd>
      </div>
      {vipOnNhs && <p className="mt-2 text-xs text-zinc-500">{t('booking.standardIsLower', { tier: label })}</p>}
    </>
  );
}

/** A close customer owes no deposit: said instead of the card step. */
export function TierNoDepositNotice({ t }: { t: TiersT }) {
  return (
    <div className="rounded-lg border border-zinc-300 bg-zinc-50 p-4 text-sm text-zinc-800" role="status">
      {t('booking.noDeposit')}
    </div>
  );
}
