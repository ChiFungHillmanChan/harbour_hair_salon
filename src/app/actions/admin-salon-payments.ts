'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { appendAuditEvent } from '@/app/lib/audit';
import { describeFault } from '@/app/lib/fault';
import { verifySession } from '@/app/lib/session';
import { SALON_PAYMENT_METHODS } from '@/app/services/appointment-bill';
import { billSelect, loadBill } from '@/app/services/appointment-bill-loader';
import { formatGBP } from '@/app/services/pricing/money';
import { HTML_LANG } from '@/i18n/config';
import { runSerializableWithRetry } from '@/app/services/booking-service';
import { getActionLocale } from '@/i18n/request';
import { translator } from '@/i18n/messages';
import { revalidateAllLocales } from '@/i18n/revalidate';

// Money taken in the salon (plan §2, owner decisions 2026-12-10): staff record
// cash, card-terminal, transfer or other payments against a booking on Admin →
// Today, and void a mistake with a reason. A payment is never deleted or
// edited: voiding keeps the row, who voided it and why. Nothing here touches
// Square; the website only learns about this money from staff.
//
// Never more than is left to pay (review 2026-12-11): two staff each recorded
// the same £45 and the booking showed overpaid. What is left is computeBill's,
// read in the Serializable transaction that inserts, so of two payments racing
// for the same bill PostgreSQL lets one commit and the retry of the other sees
// it. There is no tip or overpayment to record: Admin → Today offers neither,
// and a bill made smaller after payment shows "overpaid" for staff to settle.

/** £10,000: a sanity cap on one payment, so a mistyped amount is refused, not recorded. */
const SALON_PAYMENT_MAX_PENCE = 1_000_000;

type ErrorCode =
  | 'NOT_AUTHORISED' | 'INVALID_AMOUNT' | 'INVALID_METHOD' | 'INVALID_NOTE' | 'APPOINTMENT_NOT_FOUND'
  | 'APPOINTMENT_CANCELLED' | 'VOID_REASON_REQUIRED' | 'PAYMENT_NOT_FOUND' | 'ALREADY_VOIDED' | 'FAILED'
  | 'NOTHING_LEFT_TO_PAY' | 'OVER_LEFT_TO_PAY' | 'LEFT_TO_PAY_CHANGED';

export type SalonPaymentResult = { success: true } | { success: false; error: string };

class SalonPaymentError extends Error {
  constructor(readonly code: ErrorCode, readonly leftToPayPence?: number) {
    super(code);
  }
}

const recordSchema = z.object({
  appointmentId: z.string().min(1).max(128),
  amountPence: z.number().int().positive().max(SALON_PAYMENT_MAX_PENCE),
  method: z.enum(SALON_PAYMENT_METHODS),
  note: z.string().trim().max(300).optional(),
  // What the tab showed as left to pay (null: unknown). Omitted: not checked;
  // the amount is still held to what is left.
  expectedLeftToPayPence: z.number().int().nullable().optional(),
});

const voidSchema = z.object({
  paymentId: z.string().min(1).max(128),
  reason: z.string().trim().min(1).max(300),
});

function fail(locale: Awaited<ReturnType<typeof getActionLocale>>, code: ErrorCode, leftToPayPence = 0): SalonPaymentResult {
  const t = translator(locale, 'billing');
  if (code === 'OVER_LEFT_TO_PAY') return { success: false, error: t('errors.OVER_LEFT_TO_PAY', { amount: formatGBP(leftToPayPence, HTML_LANG[locale]) }) };
  return { success: false, error: t(`errors.${code}`) };
}

function firstCode(error: z.ZodError, field: Record<string, ErrorCode>, fallback: ErrorCode): ErrorCode {
  const path = error.issues[0]?.path[0];
  return typeof path === 'string' && field[path] ? field[path] : fallback;
}

/**
 * Record money taken in the salon for a booking that is not cancelled. The
 * amount is the browser's suggestion, checked here: at most what is left to
 * pay (computeBill), and refused when the tab showed a different amount left
 * (`expectedLeftToPayPence`), as a stale "Refund deposit" is. A booking whose
 * price was never recorded has nothing to check against and takes any amount
 * within the cap.
 */
export async function recordSalonPayment(input: {
  appointmentId: string;
  amountPence: number;
  method: string;
  note?: string;
  expectedLeftToPayPence?: number | null;
}): Promise<SalonPaymentResult> {
  const locale = await getActionLocale();
  const session = await verifySession();
  if (session.role !== 'ADMIN') return fail(locale, 'NOT_AUTHORISED');
  const parsed = recordSchema.safeParse(input);
  if (!parsed.success) {
    return fail(locale, firstCode(parsed.error, {
      amountPence: 'INVALID_AMOUNT', method: 'INVALID_METHOD', note: 'INVALID_NOTE', expectedLeftToPayPence: 'LEFT_TO_PAY_CHANGED',
    }, 'APPOINTMENT_NOT_FOUND'));
  }
  const { appointmentId, amountPence, method, expectedLeftToPayPence } = parsed.data;
  const note = parsed.data.note || null;
  try {
    await runSerializableWithRetry(async (tx) => {
      // Read in the same transaction as the write: a booking cancelled a
      // moment ago takes no money, and a payment a colleague just recorded
      // counts (Serializable: of two racing, the second is retried and sees it).
      const appointment = await tx.appointment.findUnique({ where: { id: appointmentId }, select: { status: true, ...billSelect } });
      if (!appointment) throw new SalonPaymentError('APPOINTMENT_NOT_FOUND');
      if (appointment.status === 'CANCELLED') throw new SalonPaymentError('APPOINTMENT_CANCELLED');
      const bill = loadBill(appointment);
      const leftToPayPence = bill.known ? bill.leftToPayPence : null;
      if (expectedLeftToPayPence !== undefined && expectedLeftToPayPence !== leftToPayPence) throw new SalonPaymentError('LEFT_TO_PAY_CHANGED');
      if (leftToPayPence !== null && leftToPayPence <= 0) throw new SalonPaymentError('NOTHING_LEFT_TO_PAY');
      if (leftToPayPence !== null && amountPence > leftToPayPence) throw new SalonPaymentError('OVER_LEFT_TO_PAY', leftToPayPence);
      const payment = await tx.appointmentPayment.create({
        data: { appointmentId, amountPence, method, note, takenById: session.userId },
        select: { id: true },
      });
      // The note is free text: it stays on the row, never in the audit log.
      await appendAuditEvent({
        actorUserId: session.userId, action: 'PAYMENT.SALON_RECORDED', targetType: 'Appointment', targetId: appointmentId,
        metadata: { paymentId: payment.id, amountPence, method },
      }, tx);
    });
  } catch (error) {
    if (error instanceof SalonPaymentError) return fail(locale, error.code, error.leftToPayPence);
    console.error('Recording a salon payment failed:', { appointmentId, ...describeFault(error) });
    return fail(locale, 'FAILED');
  }
  revalidateAllLocales(revalidatePath, '/admin/today');
  revalidateAllLocales(revalidatePath, '/admin/users');
  return { success: true };
}

/** Void a salon payment recorded by mistake. The row stays, with who voided it, when and why. */
export async function voidSalonPayment(input: { paymentId: string; reason: string }): Promise<SalonPaymentResult> {
  const locale = await getActionLocale();
  const session = await verifySession();
  if (session.role !== 'ADMIN') return fail(locale, 'NOT_AUTHORISED');
  const parsed = voidSchema.safeParse(input);
  if (!parsed.success) return fail(locale, firstCode(parsed.error, { reason: 'VOID_REASON_REQUIRED' }, 'PAYMENT_NOT_FOUND'));
  const { paymentId, reason } = parsed.data;
  try {
    await runSerializableWithRetry(async (tx) => {
      const payment = await tx.appointmentPayment.findUnique({
        where: { id: paymentId },
        select: { appointmentId: true, amountPence: true, method: true, voidedAt: true },
      });
      if (!payment) throw new SalonPaymentError('PAYMENT_NOT_FOUND');
      if (payment.voidedAt) throw new SalonPaymentError('ALREADY_VOIDED');
      // Conditional: a colleague voiding it at the same moment wins once.
      const voided = await tx.appointmentPayment.updateMany({
        where: { id: paymentId, voidedAt: null },
        data: { voidedAt: new Date(), voidedById: session.userId, voidReason: reason },
      });
      if (voided.count !== 1) throw new SalonPaymentError('ALREADY_VOIDED');
      // A payment outlives its booking (appointmentId SetNull on erasure):
      // without one, the payment itself is the audit target.
      await appendAuditEvent({
        actorUserId: session.userId, action: 'PAYMENT.SALON_VOIDED',
        targetType: payment.appointmentId ? 'Appointment' : 'AppointmentPayment', targetId: payment.appointmentId ?? paymentId,
        metadata: { paymentId, amountPence: payment.amountPence, method: payment.method },
      }, tx);
    });
  } catch (error) {
    if (error instanceof SalonPaymentError) return fail(locale, error.code);
    console.error('Voiding a salon payment failed:', { paymentId, ...describeFault(error) });
    return fail(locale, 'FAILED');
  }
  revalidateAllLocales(revalidatePath, '/admin/today');
  revalidateAllLocales(revalidatePath, '/admin/users');
  return { success: true };
}
