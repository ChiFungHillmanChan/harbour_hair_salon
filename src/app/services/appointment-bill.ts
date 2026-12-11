// An appointment's bill: total, paid, left to pay (plan §2, §3, §7b in
// docs/superpowers/plans/2026-12-10-client-requests-plan.md). The single source
// for these numbers on the admin Today page, the booking dialog, My Bookings
// and the emails: never add them up anywhere else. Pure: no database, and the
// caller converts Decimal columns to pence (pricing/money.ts toPence) first.

/** AppointmentItem.kind. ADJUSTMENT is a manual price change and may be negative. */
export const BILL_ITEM_KINDS = ['BOOKED', 'ADDED', 'CUSTOM', 'ADJUSTMENT'] as const;
export type BillItemKind = (typeof BILL_ITEM_KINDS)[number];

/** AppointmentPayment.method: money taken in the salon. */
export const SALON_PAYMENT_METHODS = ['CASH', 'CARD_TERMINAL', 'BANK_TRANSFER', 'OTHER'] as const;
export type SalonPaymentMethod = (typeof SALON_PAYMENT_METHODS)[number];

/**
 * PaymentRefund statuses that count as money given back to the customer.
 * PENDING is included: Square accepted the refund, and the bill must not keep
 * showing the deposit as paid while the bank processes it (plan §7b).
 */
export const REFUND_STATUSES_COUNTED_AS_RETURNED = ['PENDING', 'COMPLETED', 'SETTLED_EXTERNALLY'] as const;

export function isRefundCountedAsReturned(status: string): boolean {
  return (REFUND_STATUSES_COUNTED_AS_RETURNED as readonly string[]).includes(status);
}

export type BillItemInput = {
  id: string;
  kind: BillItemKind | string;
  label: string;
  labelZh: string | null;
  pricePence: number;
  durationMin: number;
  removedAt: Date | null;
};

export type BillInput = {
  /** Appointment.priceAtBooking in pence (null = unknown). */
  priceAtBookingPence: number | null;
  /** The service name for the virtual BOOKED line. */
  bookedLabel: string;
  items: BillItemInput[];
  /**
   * Appointment.tierDiscountPercent: 0, 10 or 20, taken off every positive
   * non-ADJUSTMENT line (a VIP's discount also applies to lines staff add,
   * owner decision 2026-12-10 round 3). 100 (or more) is a legacy close
   * customer's free consultation: see LEGACY_FREE_BOOKED_LINE_PERCENT.
   */
  tierDiscountPercent: number | null;
  /**
   * An NHS/student-priced booking only (appointment-bill-loader.ts reads it
   * from Appointment.tierDiscountPence when the recorded quote is NHS): the
   * BOOKED line's own tier discount, frozen at booking, in place of the
   * percent. A tier customer pays the cheaper of the NHS price and the
   * standard price less their tier discount (owner rule 2026-12-10, made true
   * 2026-12-11), and that difference is not a percent of the NHS line. Never
   * more than the booked line; the percent still applies to lines staff add.
   * null / absent: the percent covers the booked line too.
   */
  bookedLineTierDiscountPence?: number | null;
  consultationCreditPence: number | null;
  /** Captured online deposit (0 if none, or only held). */
  depositCapturedPence: number;
  /** Refunds counted as money back: REFUND_STATUSES_COUNTED_AS_RETURNED. */
  depositRefundedPence: number;
  salonPayments: { amountPence: number; voidedAt: Date | null }[];
};

export type BillLine = {
  /** null for the virtual BOOKED line built from priceAtBooking. */
  id: string | null;
  kind: string;
  label: string;
  labelZh: string | null;
  pricePence: number;
  durationMin: number;
};

export type Bill = {
  lines: BillLine[];
  /** False when the booked service's price is unknown: the price totals are then 0 and the UI shows "unknown". */
  known: boolean;
  itemsTotalPence: number;
  tierDiscountPence: number;
  creditPence: number;
  dueTotalPence: number;
  depositNetPence: number;
  paidInSalonPence: number;
  paidTotalPence: number;
  /** Negative = overpaid. Never clamped: the UI says "overpaid". */
  leftToPayPence: number;
};

/**
 * A stored tierDiscountPercent of 100 means a close customer's consultation or
 * patch test, priced free at booking from 2026-12-10 until the owner's
 * correction of 2026-12-11 ("it is not free, it is just no booking fee"); new
 * bookings store 0. Production bookings made in between keep it. Rule chosen
 * for them: the 100 covers the BOOKED line only, the one the customer was
 * quoted and emailed as free, and never a line staff add afterwards (a £120
 * colour added to such a consultation is £120 due, not £0). Charging the
 * consultation itself after telling the customer it was free would break the
 * quote they accepted; staff who must charge it add an ADJUSTMENT line, which
 * no tier discount ever touches.
 */
export const LEGACY_FREE_BOOKED_LINE_PERCENT = 100;

/** Half a penny or more rounds up (the amounts here are never negative). */
function percentOf(pence: number, percent: number): number {
  return Math.floor((pence * percent + 50) / 100);
}

/**
 * Lines are the live items (removedAt null). With no live BOOKED item the
 * booked service is a virtual line priced from priceAtBooking (there was no
 * backfill); if that is null too, the bill is not known.
 *
 * - tier discount = percent of the positive non-ADJUSTMENT lines, half a penny up
 *   (a staff adjustment is already the price staff chose); a legacy 100 frees
 *   the BOOKED line only (LEGACY_FREE_BOOKED_LINE_PERCENT); an NHS/student
 *   booking's BOOKED line takes its frozen bookedLineTierDiscountPence instead;
 * - the consultation credit never takes the total below 0;
 * - deposit net = captured − refunded, at least 0;
 * - left to pay = due − deposit net − non-voided salon payments.
 */
export function computeBill(input: BillInput): Bill {
  const live = input.items.filter((item) => item.removedAt === null);
  const lines: BillLine[] = live.map(({ id, kind, label, labelZh, pricePence, durationMin }) => ({
    id,
    kind,
    label,
    labelZh,
    pricePence,
    durationMin,
  }));
  const hasBooked = live.some((item) => item.kind === 'BOOKED');
  if (!hasBooked && input.priceAtBookingPence !== null) {
    lines.unshift({
      id: null,
      kind: 'BOOKED',
      label: input.bookedLabel,
      labelZh: null,
      pricePence: input.priceAtBookingPence,
      durationMin: 0,
    });
  }
  const known = hasBooked || input.priceAtBookingPence !== null;

  const depositNetPence = Math.max(0, input.depositCapturedPence - input.depositRefundedPence);
  const paidInSalonPence = input.salonPayments
    .filter((payment) => payment.voidedAt === null)
    .reduce((sum, payment) => sum + payment.amountPence, 0);
  const paidTotalPence = depositNetPence + paidInSalonPence;

  if (!known) {
    return {
      lines,
      known,
      itemsTotalPence: 0,
      tierDiscountPence: 0,
      creditPence: 0,
      dueTotalPence: 0,
      depositNetPence,
      paidInSalonPence,
      paidTotalPence,
      leftToPayPence: 0,
    };
  }

  const itemsTotalPence = lines.reduce((sum, line) => sum + line.pricePence, 0);
  const discountableLines = lines.filter((line) => line.kind !== 'ADJUSTMENT' && line.pricePence > 0);
  const sumOf = (some: BillLine[]) => some.reduce((sum, line) => sum + line.pricePence, 0);
  const percent = Math.max(0, input.tierDiscountPercent ?? 0);
  const bookedPence = sumOf(discountableLines.filter((line) => line.kind === 'BOOKED'));
  const otherPence = sumOf(discountableLines.filter((line) => line.kind !== 'BOOKED'));
  const frozen = input.bookedLineTierDiscountPence;
  const tierDiscountPence = percent >= LEGACY_FREE_BOOKED_LINE_PERCENT
    ? bookedPence
    : typeof frozen === 'number' && Number.isSafeInteger(frozen)
      ? Math.min(Math.max(0, frozen), bookedPence) + percentOf(otherPence, percent)
      : percentOf(bookedPence + otherPence, percent);
  const afterDiscount = Math.max(0, itemsTotalPence - tierDiscountPence);
  const creditPence = Math.min(Math.max(0, input.consultationCreditPence ?? 0), afterDiscount);
  const dueTotalPence = afterDiscount - creditPence;

  return {
    lines,
    known,
    itemsTotalPence,
    tierDiscountPence,
    creditPence,
    dueTotalPence,
    depositNetPence,
    paidInSalonPence,
    paidTotalPence,
    leftToPayPence: dueTotalPence - paidTotalPence,
  };
}
