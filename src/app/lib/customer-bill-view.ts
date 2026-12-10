// What My Bookings shows of a bill staff edited (plan §3, owner decision
// 2026-12-10 Q3.2: the customer sees the added lines and the new total). Only
// names and amounts reach the browser: never staff reasons, who changed what,
// or removed lines. A bill staff never touched shows nothing new.
import { hasBillItems, loadBill, type BillSource } from '@/app/services/appointment-bill-loader';
import type { Locale } from '@/i18n/config';

export type CustomerBillView = {
  lines: { label: string; pricePence: number }[];
  tierDiscountPence: number;
  creditPence: number;
  dueTotalPence: number;
  paidTotalPence: number;
  leftToPayPence: number;
};

/**
 * The bill for one booking in the page language, or null when there is
 * nothing to add to the card: no live lines, a price never recorded, or a
 * cancelled booking (whose bill is no longer owed).
 */
export function customerBillView(
  // Rows read without bill lines (older fixtures, other loaders) count as none.
  row: Omit<BillSource, 'items'> & { items?: BillSource['items']; status: string },
  options: { locale: Locale; bookedName: string },
): CustomerBillView | null {
  const items = row.items ?? [];
  if (row.status === 'CANCELLED' || !hasBillItems({ items })) return null;
  const bill = loadBill({ ...row, items });
  if (!bill.known) return null;
  return {
    lines: bill.lines.map((line) => ({
      // The booked service with no row of its own is named as the card names it.
      label: line.id === null ? options.bookedName : options.locale === 'zh-HK' && line.labelZh ? line.labelZh : line.label,
      pricePence: line.pricePence,
    })),
    tierDiscountPence: bill.tierDiscountPence,
    creditPence: bill.creditPence,
    dueTotalPence: bill.dueTotalPence,
    paidTotalPence: bill.paidTotalPence,
    leftToPayPence: bill.leftToPayPence,
  };
}
