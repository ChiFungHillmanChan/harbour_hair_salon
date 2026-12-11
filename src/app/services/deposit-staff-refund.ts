import 'server-only';
import type { Prisma } from '@prisma/client';
import { appendAuditEvent } from '@/app/lib/audit';
import { refundableDepositPence } from '@/app/lib/deposit-display';
import { createRefundRequest, submitRefund, type PaymentRefundStatus } from './payment-refunds';
import type { createSquareGateway } from './square-gateway';

// Staff refunding a taken deposit WITHOUT cancelling its booking (plan §7b in
// docs/superpowers/plans/2026-12-10-client-requests-plan.md; Admin → Schedule →
// booking → "Refund deposit", actions/admin-deposit-refund.ts). Before this,
// the only way to give a deposit back was to cancel the booking: a customer
// already in the chair could not be refunded (2026-12-10). The money rules of
// every other refund hold (payment-refunds.ts):
//   - the PaymentRefund row (STAFF_REFUND, staff's note, who asked) is written
//     in a Serializable transaction that re-reads the booking and the deposit,
//     and never refunds more than was taken less every refund that returned
//     money or still may;
//   - Square is asked only after that commits, never inside it, with the row's
//     own idempotency key — the first send claimed (REQUESTED → SUBMITTING)
//     before Square is called (submitRefund);
//   - the booking itself never changes.
// Any booking status (owner rule, CLAUDE.md §7 "works whatever the status";
// made true 2026-12-11): what decides is the deposit, taken (CAPTURED or KEPT)
// with something left to refund. Until then only CONFIRMED / COMPLETED were
// let through, so the KEPT branch below could never run: staff could not give
// back, as goodwill, a deposit kept on a late cancellation or a no-show (a
// CANCELLED booking; the schema has no separate no-show status). A request
// whose deposit was taken (PENDING) is let through too: declining or lapsing
// it later refunds only what is left (refundableRemainderPence).
// A deposit staff had recorded as kept (KEPT) becomes CAPTURED again in the
// same transaction: it is no longer kept, and reconciliation, the attention
// list and the pages then read it like any other taken deposit with a refund.
// The attempt row is always written (a KEPT → CAPTURED move, or a CAPTURED
// touch), conditional on the row as read, so two refunds racing — a double
// click, a colleague, a Square Dashboard refund being recorded — conflict on
// it and only one goes through.

type StaffRefundDb = Pick<Prisma.TransactionClient, 'appointment' | 'paymentAttempt' | 'paymentRefund' | 'auditEvent'>;
type RefundGateway = Pick<ReturnType<typeof createSquareGateway>, 'refund'>;

/** The longest reason staff may give (stored on the refund row; never sent to Square). */
export const STAFF_REFUND_NOTE_MAX = 300;

export type StaffRefundInput = {
  appointmentId: string;
  amountPence: number;
  /** Staff's reason, already trimmed and checked (1–STAFF_REFUND_NOTE_MAX characters). */
  note: string;
  adminId: string;
  /** Whether the customer is to be emailed (recorded in the audit only; the action sends it). */
  notifyCustomer: boolean;
  /**
   * What the dialog showed as still refundable. A refund made meanwhile (a
   * double click, a colleague) changes it, and this one is then refused
   * instead of refunding again.
   */
  expectedRefundablePence?: number;
};

/**
 * Why nothing was refunded, or the refund row written.
 *  - CLAIMED: the row is committed (REQUESTED); Square is asked next.
 *  - NOT_FOUND: no such booking.
 *  - NOT_TAKEN: no deposit was taken (none, a hold, released, or still being taken).
 *  - NOTHING_LEFT: every penny is already refunded or on its way.
 *  - TOO_MUCH: more than is still refundable.
 *  - CHANGED: the deposit changed since the dialog showed it (or while this ran).
 *  - UNAVAILABLE: this deployment cannot reach the Square account the deposit was taken in.
 */
export type StaffRefundClaim =
  | { kind: 'CLAIMED'; refundId: string; amountPence: number; refundablePence: number }
  | { kind: 'NOT_FOUND' }
  | { kind: 'NOT_TAKEN' }
  | { kind: 'NOTHING_LEFT' }
  | { kind: 'TOO_MUCH'; refundablePence: number }
  | { kind: 'CHANGED'; refundablePence: number };

export type StaffRefundOutcome =
  | Exclude<StaffRefundClaim, { kind: 'CLAIMED' }>
  | { kind: 'UNAVAILABLE' }
  /** Sent (or tried): `status` is the row afterwards — PENDING/COMPLETED once Square accepted it (null: the database could not say). */
  | { kind: 'SENT'; refundId: string; amountPence: number; refundablePence: number; status: PaymentRefundStatus | null };

/** The deposit as the claim reads it. */
const claimAttemptSelect = {
  id: true, status: true, amountPence: true, updatedAt: true, refunds: { select: { status: true, amountPence: true } },
} satisfies Prisma.PaymentAttemptSelect;

/**
 * Inside a Serializable transaction: check the booking and its deposit again,
 * then write the refund row and its audit event (PAYMENT.REFUNDED_BY_STAFF).
 * Never calls Square.
 */
export async function claimStaffRefund(tx: StaffRefundDb, input: StaffRefundInput): Promise<StaffRefundClaim> {
  // Read inside the transaction so a booking erased meanwhile is refused; its
  // status is deliberately not checked (see the top of this file).
  const appointment = await tx.appointment.findUnique({ where: { id: input.appointmentId }, select: { id: true } });
  if (!appointment) return { kind: 'NOT_FOUND' };
  const attempt = await tx.paymentAttempt.findUnique({ where: { appointmentId: input.appointmentId }, select: claimAttemptSelect });
  if (!attempt || (attempt.status !== 'CAPTURED' && attempt.status !== 'KEPT') || attempt.amountPence <= 0) return { kind: 'NOT_TAKEN' };
  const refundablePence = refundableDepositPence(attempt);
  if (input.expectedRefundablePence !== undefined && input.expectedRefundablePence !== refundablePence) return { kind: 'CHANGED', refundablePence };
  if (refundablePence <= 0) return { kind: 'NOTHING_LEFT' };
  if (input.amountPence > refundablePence) return { kind: 'TOO_MUCH', refundablePence };
  // Conditional on the row as read: KEPT → CAPTURED (no longer kept), or a
  // CAPTURED touch. Either way a refund racing this one now conflicts here.
  const moved = await tx.paymentAttempt.updateMany({
    where: { id: attempt.id, status: attempt.status, updatedAt: attempt.updatedAt },
    data: { status: 'CAPTURED' },
  });
  if (moved.count !== 1) return { kind: 'CHANGED', refundablePence };
  const refund = await createRefundRequest(tx, attempt, input.amountPence, 'STAFF_REFUND', input.adminId, input.note);
  // Audit metadata holds controlled facts only: the note stays on the refund row.
  await appendAuditEvent({
    actorUserId: input.adminId, action: 'PAYMENT.REFUNDED_BY_STAFF', targetType: 'PaymentRefund', targetId: refund.id,
    metadata: {
      appointment: input.appointmentId, attempt: attempt.id, from: attempt.status, amountPence: refund.amountPence,
      depositPence: attempt.amountPence, partial: refund.amountPence < refundablePence, notifyCustomer: input.notifyCustomer,
    },
  }, tx as Prisma.TransactionClient);
  return { kind: 'CLAIMED', refundId: refund.id, amountPence: refund.amountPence, refundablePence };
}

/**
 * Refund a booking's taken deposit (all or part) and keep the booking: the
 * claim (`transaction`: a Serializable transaction in production), then
 * Square with the row's own key, outside every transaction. Square's answer is
 * recorded by submitRefund under the existing rules: refused on the first send
 * (a 4xx) → FAILED, nothing refunded, the deposit refundable again; no usable
 * answer → UNKNOWN, asked again with the same key by reconciliation. Without a
 * Square account this deployment may use for the deposit, nothing is written.
 */
export async function refundDepositAsStaff(
  input: StaffRefundInput,
  deps: {
    db: Pick<Prisma.TransactionClient, 'paymentAttempt' | 'paymentRefund'>;
    transaction: <T>(fn: (tx: StaffRefundDb) => Promise<T>) => Promise<T>;
    gatewayFor: (attempt: { environment: string; locationId: string }) => RefundGateway | null;
    now?: () => Date;
  },
): Promise<StaffRefundOutcome> {
  // Checked before anything is written: a refund this deployment can never
  // send would only sit unsent (a preview on a copy of production data, or
  // Square switched off here).
  const deposit = await deps.db.paymentAttempt.findUnique({
    where: { appointmentId: input.appointmentId }, select: { environment: true, locationId: true },
  });
  if (deposit && !deps.gatewayFor(deposit)) return { kind: 'UNAVAILABLE' };
  const claim = await deps.transaction((tx) => claimStaffRefund(tx, input));
  if (claim.kind !== 'CLAIMED') return claim;
  const status = await submitRefund(claim.refundId, { db: deps.db, gatewayFor: deps.gatewayFor, ...(deps.now ? { now: deps.now } : {}) });
  return { kind: 'SENT', refundId: claim.refundId, amountPence: claim.amountPence, refundablePence: claim.refundablePence, status };
}
