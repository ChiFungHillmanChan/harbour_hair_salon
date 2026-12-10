import type { Prisma } from '@prisma/client';
import { computeBill, isRefundCountedAsReturned, type Bill } from './appointment-bill';
import { toPence } from './pricing/money';

// Reads what computeBill needs from an appointment row (the customer record,
// plan §4). computeBill (services/appointment-bill.ts) stays the only place the
// numbers are added up; this only turns database columns into its input.
// NOTE for the integrator: the bill-editing feature (plan §3) has its own
// loader for the same input; keep one of the two.

export const appointmentBillSelect = {
  priceAtBooking: true,
  tierDiscountPercent: true,
  consultationCreditPence: true,
  service: { select: { name: true } },
  items: { select: { id: true, kind: true, label: true, labelZh: true, pricePence: true, durationMin: true, removedAt: true } },
  payments: { select: { amountPence: true, voidedAt: true } },
  paymentAttempt: { select: { status: true, amountPence: true, refunds: { select: { amountPence: true, status: true } } } },
} satisfies Prisma.AppointmentSelect;

export type AppointmentBillRow = Prisma.AppointmentGetPayload<{ select: typeof appointmentBillSelect }>;

/** CAPTURED, or KEPT when staff kept it on cancelling: either way the salon has the money. */
const DEPOSIT_TAKEN_STATUSES = new Set(['CAPTURED', 'KEPT']);

export function billFromAppointment(row: AppointmentBillRow): Bill {
  const attempt = row.paymentAttempt;
  const captured = attempt && DEPOSIT_TAKEN_STATUSES.has(attempt.status) && attempt.amountPence > 0 ? attempt.amountPence : 0;
  const refunded = (attempt?.refunds ?? [])
    .filter((refund) => isRefundCountedAsReturned(refund.status))
    .reduce((sum, refund) => sum + refund.amountPence, 0);
  return computeBill({
    priceAtBookingPence: row.priceAtBooking === null ? null : toPence(row.priceAtBooking),
    bookedLabel: row.service.name,
    items: row.items,
    tierDiscountPercent: row.tierDiscountPercent,
    consultationCreditPence: row.consultationCreditPence,
    depositCapturedPence: captured,
    depositRefundedPence: refunded,
    salonPayments: row.payments,
  });
}
