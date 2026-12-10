import type { Prisma } from '@prisma/client';
import { isRefundCountedAsReturned } from '@/app/services/appointment-bill';

// Pure and client-safe: My Bookings and the admin board describe a booking's
// card deposit (services/deposit-lifecycle.ts) the same way, from the
// attempt's status and its refunds. Only these facts reach the browser —
// never Square ids or the attempt itself.

/**
 * HELD: on the card, not taken. PROCESSING: being taken (or an unanswered
 * capture). PAID: taken. REFUND_PENDING / REFUNDED / REFUND_FAILED: a taken
 * deposit not yet accepted by Square, refunded (Square accepted it — the bank
 * may take days, plan §7b — or staff settled it by hand), or stuck. RELEASED: the hold was released or
 * ran out — nothing taken. KEPT: taken, the booking cancelled, and the
 * deposit kept as the booking terms say — staff chose to, or the customer
 * cancelled less than DEPOSIT_REFUND_NOTICE_HOURS ahead — the attempt says so (KEPT).
 */
export type DepositState = 'HELD' | 'PROCESSING' | 'PAID' | 'REFUND_PENDING' | 'REFUNDED' | 'REFUND_FAILED' | 'RELEASED' | 'KEPT';

/**
 * `refundToSettle` (admin board only, adminDepositView): a refund Square has
 * not confirmed that staff may mark settled outside the website — our own row
 * id and its amount, never a Square id. My Bookings never carries it.
 * `inTransit`: REFUNDED, and Square still reports a refund PENDING — the
 * customer may not see it yet, so the pages add the 2–3 / 7–10 working-day
 * sentence (`depositRefund.timing*`). `refundablePence` (admin board only):
 * what staff may still refund without cancelling ("Refund deposit",
 * actions/admin-deposit-refund.ts) — taken (or kept) less every refund that
 * returned money or still may; absent when nothing is.
 */
export type DepositView = {
  state: DepositState;
  amountPence: number;
  refundToSettle?: { id: string; amountPence: number };
  inTransit?: true;
  refundablePence?: number;
};

/**
 * Refund states staff may mark settled outside the website (refunded in the
 * Square Dashboard or in cash): never sent (REQUESTED), being sent — only once
 * its sender has gone quiet, checked on the server — (SUBMITTING), sent
 * without a usable answer (UNKNOWN), or past the automatic retries
 * (UNRESOLVED). Square has not answered any of them. The server applies the
 * same list (payment-refunds.ts settleRefundOutsideWebsite).
 */
export const SETTLEABLE_REFUND_STATUSES: readonly string[] = ['REQUESTED', 'SUBMITTING', 'UNKNOWN', 'UNRESOLVED'];

/** Refunds that have returned money, or still may (payment-refunds.ts REFUND_STATUSES_COUNTED): all but FAILED and REJECTED. */
const isLiveRefund = (refund: { status: string }) => refund.status !== 'FAILED' && refund.status !== 'REJECTED';

/** What a page selects to describe a booking's deposit. */
export const depositViewSelect = {
  status: true,
  amountPence: true,
  refunds: { select: { status: true, amountPence: true } },
} satisfies Prisma.PaymentAttemptSelect;

/** The admin board's selection: the same, plus our own refund ids (adminDepositView). */
export const adminDepositViewSelect = {
  status: true,
  amountPence: true,
  refunds: { select: { id: true, status: true, amountPence: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.PaymentAttemptSelect;

type DepositFacts = { status: string; amountPence: number; refunds?: { status: string; amountPence: number }[] };

/** A booking's deposit as the pages show it, or null when it has none worth showing. */
export function depositView(attempt: DepositFacts | null | undefined): DepositView | null {
  if (!attempt || !Number.isSafeInteger(attempt.amountPence) || attempt.amountPence <= 0) return null;
  const amountPence = attempt.amountPence;
  switch (attempt.status) {
    case 'AUTHORIZED':
      return { state: 'HELD', amountPence };
    case 'CAPTURING':
    case 'CAPTURE_UNKNOWN':
      return { state: 'PROCESSING', amountPence };
    case 'CAPTURED': {
      const refunds = attempt.refunds ?? [];
      // Refunds that have returned money or still may (payment-refunds.ts).
      const live = refunds.filter(isLiveRefund);
      if (live.length > 0) {
        const total = live.reduce((sum, refund) => sum + refund.amountPence, 0);
        // Refunded as soon as Square accepts it (PENDING): the same rule as the
        // bill (appointment-bill.ts REFUND_STATUSES_COUNTED_AS_RETURNED, plan §7b).
        if (!live.every((refund) => isRefundCountedAsReturned(refund.status))) return { state: 'REFUND_PENDING', amountPence: total };
        return { state: 'REFUNDED', amountPence: total, ...(live.some((refund) => refund.status === 'PENDING') ? { inTransit: true as const } : {}) };
      }
      if (refunds.length > 0) return { state: 'REFUND_FAILED', amountPence };
      // Taken. On a cancelled booking with neither a refund nor a keep
      // recorded, nobody decided to keep it: still "paid" (Operations flags it).
      return { state: 'PAID', amountPence };
    }
    case 'KEPT': {
      // A part refunded before it was kept (Refund deposit, then a late
      // cancellation) is not kept: what is left is.
      const refunded = (attempt.refunds ?? []).filter(isLiveRefund).reduce((sum, refund) => sum + refund.amountPence, 0);
      return { state: 'KEPT', amountPence: refunded > 0 && refunded < amountPence ? amountPence - refunded : amountPence };
    }
    case 'VOIDED':
    case 'EXPIRED':
      return { state: 'RELEASED', amountPence };
    default:
      // FAILED, UNKNOWN, INITIATED: nothing was held for this booking.
      return null;
  }
}

/**
 * What staff may still refund of a deposit without cancelling its booking:
 * taken (CAPTURED) or kept (KEPT), less every refund that has returned money
 * or still may. The server works it out again before any refund
 * (services/deposit-staff-refund.ts); this only decides what the dialog offers.
 */
export function refundableDepositPence(attempt: DepositFacts | null | undefined): number {
  if (!attempt || (attempt.status !== 'CAPTURED' && attempt.status !== 'KEPT')) return 0;
  const refunded = (attempt.refunds ?? []).filter(isLiveRefund).reduce((sum, refund) => sum + refund.amountPence, 0);
  return Math.max(0, attempt.amountPence - refunded);
}

/**
 * The admin board's view (booking dialog): `depositView`, plus the refund
 * staff may mark settled outside the website, when there is one (the first
 * Square has not answered), and what is still refundable.
 */
export function adminDepositView(
  attempt: { status: string; amountPence: number; refunds?: { id: string; status: string; amountPence: number }[] } | null | undefined,
): DepositView | null {
  const view = depositView(attempt);
  if (!view || !attempt) return view;
  const unsettled = (attempt.refunds ?? []).find((refund) => SETTLEABLE_REFUND_STATUSES.includes(refund.status));
  const refundablePence = refundableDepositPence(attempt);
  return {
    ...view,
    ...(unsettled ? { refundToSettle: { id: unsettled.id, amountPence: unsettled.amountPence } } : {}),
    ...(refundablePence > 0 ? { refundablePence } : {}),
  };
}
