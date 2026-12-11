// Maps an appointment as Prisma returns it to computeBill's input, so every
// page that shows a bill (the booking dialog, the admin board, My Bookings, the
// admin Today page) reads the same columns and adds them up the same way.
// Pure: spread `billSelect` into a query, then pass the row to loadBillInput.
import type { Prisma } from '@prisma/client';
import { toPence } from './pricing/money';
import { parseQuote } from './pricing/quote';
import { computeBill, isRefundCountedAsReturned, type Bill, type BillInput, type BillItemInput } from './appointment-bill';

/** One bill line's columns (AppointmentItem), oldest first. */
export const billItemSelect = {
  id: true,
  kind: true,
  label: true,
  labelZh: true,
  pricePence: true,
  durationMin: true,
  removedAt: true,
} satisfies Prisma.AppointmentItemSelect;

/**
 * Everything computeBill needs from an appointment. Spread it into a larger
 * select; a caller that already selects `service` or `paymentAttempt` must keep
 * at least these fields in its own (the deposit fields equal
 * lib/deposit-display.ts depositViewSelect, so either works).
 */
export const billSelect = {
  priceAtBooking: true,
  // The recorded quote says whether the booked line is NHS/student-priced, and
  // tierDiscountPence is then that line's frozen discount (computeBill).
  quoteJson: true,
  tierDiscountPercent: true,
  tierDiscountPence: true,
  consultationCreditPence: true,
  service: { select: { name: true } },
  // Removed lines are read too: the bill drops them, the admin history keeps them.
  items: { select: billItemSelect, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
  payments: { select: { amountPence: true, voidedAt: true } },
  paymentAttempt: { select: { status: true, amountPence: true, refunds: { select: { status: true, amountPence: true } } } },
} satisfies Prisma.AppointmentSelect;

/** The shape billSelect returns, written structurally so a wider select fits too. */
export type BillSource = {
  priceAtBooking: { toString(): string } | number | null;
  /**
   * Required, never defaulted: a caller that forgot it would bill an
   * NHS/student booking at the VIP percent instead of its frozen discount.
   */
  quoteJson: string | null;
  tierDiscountPercent: number | null;
  tierDiscountPence: number | null;
  consultationCreditPence: number | null;
  service: { name: string };
  items: BillItemInput[];
  /** Salon payments; omitted by a caller that never shows them (counted as none). */
  payments?: { amountPence: number; voidedAt: Date | null }[];
  paymentAttempt?: { status: string; amountPence: number; refunds?: { status: string; amountPence: number }[] } | null;
};

/**
 * A card deposit that was taken: CAPTURED, or KEPT (taken, and kept when the
 * booking was cancelled). Held, voided or failed attempts paid nothing.
 */
/** Deposit states that mean Square has taken the money: captured, or kept when the booking was cancelled. */
export const DEPOSIT_TAKEN_STATUSES = ['CAPTURED', 'KEPT'] as const;
const CAPTURED_DEPOSIT_STATUSES: readonly string[] = DEPOSIT_TAKEN_STATUSES;

export function isDepositTaken(status: string): boolean {
  return CAPTURED_DEPOSIT_STATUSES.includes(status);
}

function depositCapturedPence(attempt: BillSource['paymentAttempt']): number {
  if (!attempt || !CAPTURED_DEPOSIT_STATUSES.includes(attempt.status)) return 0;
  return Number.isSafeInteger(attempt.amountPence) && attempt.amountPence > 0 ? attempt.amountPence : 0;
}

function depositRefundedPence(attempt: BillSource['paymentAttempt']): number {
  if (!attempt || depositCapturedPence(attempt) === 0) return 0;
  return (attempt.refunds ?? [])
    .filter((refund) => isRefundCountedAsReturned(refund.status))
    // A corrupt amount never moves a bill.
    .reduce((sum, refund) => sum + (Number.isSafeInteger(refund.amountPence) && refund.amountPence > 0 ? refund.amountPence : 0), 0);
}

/**
 * An NHS/student-priced booking's frozen discount on its own line (owner rule
 * 2026-12-10/11: a tier customer pays the cheaper of the NHS price and the
 * standard price less the tier discount; pricing/tier-quote.ts priceForTier).
 * Read only when the recorded quote is NHS: a standard booking's line takes the
 * percent, so a price staff set later is discounted as a VIP's should be.
 * Bookings made before 2026-12-11 froze 0 here, as they were quoted.
 */
function bookedLineTierDiscountPence(appointment: Pick<BillSource, 'quoteJson' | 'tierDiscountPence'>): number | null {
  if (parseQuote(appointment.quoteJson)?.priceType !== 'NHS') return null;
  const pence = appointment.tierDiscountPence;
  return typeof pence === 'number' && Number.isSafeInteger(pence) && pence > 0 ? pence : 0;
}

/** computeBill's input for one appointment row (see billSelect). */
export function loadBillInput(appointment: BillSource): BillInput {
  return {
    priceAtBookingPence: appointment.priceAtBooking === null ? null : toPence(appointment.priceAtBooking),
    bookedLabel: appointment.service.name,
    items: appointment.items.map(({ id, kind, label, labelZh, pricePence, durationMin, removedAt }) => ({
      id, kind, label, labelZh, pricePence, durationMin, removedAt,
    })),
    tierDiscountPercent: appointment.tierDiscountPercent,
    bookedLineTierDiscountPence: bookedLineTierDiscountPence(appointment),
    consultationCreditPence: appointment.consultationCreditPence,
    depositCapturedPence: depositCapturedPence(appointment.paymentAttempt),
    depositRefundedPence: depositRefundedPence(appointment.paymentAttempt),
    salonPayments: (appointment.payments ?? []).map(({ amountPence, voidedAt }) => ({ amountPence, voidedAt })),
  };
}

/** The bill for one appointment row (see billSelect). */
export function loadBill(appointment: BillSource): Bill {
  return computeBill(loadBillInput(appointment));
}

/** True once staff have edited the bill: it has a line that is not removed. */
export function hasBillItems(appointment: Pick<BillSource, 'items'>): boolean {
  return appointment.items.some((item) => item.removedAt === null);
}

/**
 * The booked service's own minutes: the booking's length less the minutes of
 * the other live lines, never below 0. A line's minutes were added to the
 * length when it was saved, so this is what the booked work itself takes.
 */
export function bookedLineMinutes(
  bookingMinutes: number,
  items: Pick<BillItemInput, 'kind' | 'durationMin' | 'removedAt'>[],
): number {
  const added = items
    .filter((item) => item.removedAt === null && item.kind !== 'BOOKED')
    .reduce((sum, item) => sum + item.durationMin, 0);
  return Math.max(0, bookingMinutes - added);
}
