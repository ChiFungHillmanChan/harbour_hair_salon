import type { CustomerBillView } from '@/app/lib/customer-bill-view';
import type { Translate } from '@/i18n/translator';
import type { Messages } from '@/i18n/messages/types-client';

/**
 * A bill the salon changed, on the customer's booking card (My Bookings): the
 * lines, any VIP discount or consultation credit, the new total, what is paid
 * and what is left to pay. Every amount was worked out on the server (computeBill).
 * The card hands down its own translator and price format: no hooks here.
 */
export function AppointmentBillLines({ bill, t, formatPrice }: {
  bill: CustomerBillView;
  t: Translate<Messages['billing']>;
  formatPrice: (pence: number) => string;
}) {
  return (
    <div className="mt-2 max-w-sm rounded border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm tabular-nums">
      <p className="font-medium text-zinc-900">{t('customer.heading')}</p>
      <p className="text-xs text-zinc-500">{t('customer.note')}</p>
      <ul className="mt-1 space-y-0.5 text-zinc-700">
        {bill.lines.map((line, index) => (
          <li key={index} className="flex justify-between gap-3">
            <span className="min-w-0 break-words">{line.label}</span>
            <span className="shrink-0">{formatPrice(line.pricePence)}</span>
          </li>
        ))}
        {bill.tierDiscountPence > 0 && (
          <li className="flex justify-between gap-3"><span>{t('customer.discount')}</span><span>{`−${formatPrice(bill.tierDiscountPence)}`}</span></li>
        )}
        {bill.creditPence > 0 && (
          <li className="flex justify-between gap-3"><span>{t('customer.credit')}</span><span>{`−${formatPrice(bill.creditPence)}`}</span></li>
        )}
      </ul>
      <dl className="mt-1 space-y-0.5 border-t border-zinc-200 pt-1">
        <div className="flex justify-between gap-3 font-semibold text-zinc-900"><dt>{t('total')}</dt><dd>{formatPrice(bill.dueTotalPence)}</dd></div>
        {bill.paidTotalPence > 0 && (
          <div className="flex justify-between gap-3 text-zinc-700"><dt>{t('paid')}</dt><dd>{formatPrice(bill.paidTotalPence)}</dd></div>
        )}
        <div className="flex justify-between gap-3 font-semibold text-zinc-900">
          <dt>{t('leftToPay')}</dt>
          <dd>{bill.leftToPayPence < 0 ? t('overpaid', { amount: formatPrice(-bill.leftToPayPence) }) : formatPrice(bill.leftToPayPence)}</dd>
        </div>
      </dl>
    </div>
  );
}
