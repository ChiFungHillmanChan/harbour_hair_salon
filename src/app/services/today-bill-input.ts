import type { Prisma } from '@prisma/client';
import { isRefundCountedAsReturned, type BillInput } from './appointment-bill';
import { toPence } from './pricing/money';

// Maps a loaded appointment onto computeBill's input for Admin → Today (plan
// §2). Pure: the page loads `todayBillSelect` and passes each row through
// `todayBillInput`; nothing here reads the database or adds money up.
// (The bill dialog's loader does the same job for one booking; the integrator
// may keep one of the two.)

/** Deposit states that mean Square has taken the money: captured, or kept when the booking was cancelled. */
export const DEPOSIT_TAKEN_STATUSES = ['CAPTURED', 'KEPT'] as const;

export function isDepositTaken(status: string): boolean {
  return (DEPOSIT_TAKEN_STATUSES as readonly string[]).includes(status);
}

/** Everything computeBill needs, and nothing a bill does not use. */
export const todayBillSelect = {
  priceAtBooking: true,
  tierDiscountPercent: true,
  consultationCreditPence: true,
  service: { select: { name: true } },
  items: {
    select: { id: true, kind: true, label: true, labelZh: true, pricePence: true, durationMin: true, removedAt: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  },
  paymentAttempt: {
    select: { status: true, amountPence: true, refunds: { select: { amountPence: true, status: true } } },
  },
  payments: { select: { amountPence: true, voidedAt: true } },
} satisfies Prisma.AppointmentSelect;

export type TodayBillRow = Prisma.AppointmentGetPayload<{ select: typeof todayBillSelect }>;

/** A positive whole number of pence, else 0: a corrupt amount never moves a bill. */
function pence(value: number): number {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

export function todayBillInput(row: TodayBillRow): BillInput {
  const attempt = row.paymentAttempt;
  const taken = attempt !== null && isDepositTaken(attempt.status);
  return {
    // Decimal → pence through its exact string form (pricing/money.ts).
    priceAtBookingPence: row.priceAtBooking === null ? null : toPence(row.priceAtBooking),
    bookedLabel: row.service.name,
    items: row.items,
    tierDiscountPercent: row.tierDiscountPercent,
    consultationCreditPence: row.consultationCreditPence,
    depositCapturedPence: taken ? pence(attempt.amountPence) : 0,
    // Only money given back counts; a failed or not-yet-sent refund still leaves the deposit paid.
    depositRefundedPence: taken
      ? attempt.refunds.filter((refund) => isRefundCountedAsReturned(refund.status)).reduce((sum, refund) => sum + pence(refund.amountPence), 0)
      : 0,
    salonPayments: row.payments.map(({ amountPence, voidedAt }) => ({ amountPence, voidedAt })),
  };
}
