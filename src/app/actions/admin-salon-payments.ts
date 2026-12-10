'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { appendAuditEvent } from '@/app/lib/audit';
import { describeFault } from '@/app/lib/fault';
import { verifySession } from '@/app/lib/session';
import { SALON_PAYMENT_METHODS } from '@/app/services/appointment-bill';
import { runSerializableWithRetry } from '@/app/services/booking-service';
import { getActionLocale } from '@/i18n/request';
import { translator } from '@/i18n/messages';
import { revalidateAllLocales } from '@/i18n/revalidate';

// Money taken in the salon (plan §2, owner decisions 2026-12-10): staff record
// cash, card-terminal, transfer or other payments against a booking on Admin →
// Today, and void a mistake with a reason. A payment is never deleted or
// edited: voiding keeps the row, who voided it and why. Nothing here touches
// Square; the website only learns about this money from staff.

/** £10,000: a sanity cap on one payment, so a mistyped amount is refused, not recorded. */
const SALON_PAYMENT_MAX_PENCE = 1_000_000;

type ErrorCode =
  | 'NOT_AUTHORISED' | 'INVALID_AMOUNT' | 'INVALID_METHOD' | 'INVALID_NOTE' | 'APPOINTMENT_NOT_FOUND'
  | 'APPOINTMENT_CANCELLED' | 'VOID_REASON_REQUIRED' | 'PAYMENT_NOT_FOUND' | 'ALREADY_VOIDED' | 'FAILED';

export type SalonPaymentResult = { success: true } | { success: false; error: string };

class SalonPaymentError extends Error {
  constructor(readonly code: ErrorCode) {
    super(code);
  }
}

const recordSchema = z.object({
  appointmentId: z.string().min(1).max(128),
  amountPence: z.number().int().positive().max(SALON_PAYMENT_MAX_PENCE),
  method: z.enum(SALON_PAYMENT_METHODS),
  note: z.string().trim().max(300).optional(),
});

const voidSchema = z.object({
  paymentId: z.string().min(1).max(128),
  reason: z.string().trim().min(1).max(300),
});

function fail(locale: Awaited<ReturnType<typeof getActionLocale>>, code: ErrorCode): SalonPaymentResult {
  return { success: false, error: translator(locale, 'billing')(`errors.${code}`) };
}

function firstCode(error: z.ZodError, field: Record<string, ErrorCode>, fallback: ErrorCode): ErrorCode {
  const path = error.issues[0]?.path[0];
  return typeof path === 'string' && field[path] ? field[path] : fallback;
}

/** Record money taken in the salon for a booking that is not cancelled. The amount is the browser's suggestion, checked here. */
export async function recordSalonPayment(input: {
  appointmentId: string;
  amountPence: number;
  method: string;
  note?: string;
}): Promise<SalonPaymentResult> {
  const locale = await getActionLocale();
  const session = await verifySession();
  if (session.role !== 'ADMIN') return fail(locale, 'NOT_AUTHORISED');
  const parsed = recordSchema.safeParse(input);
  if (!parsed.success) {
    return fail(locale, firstCode(parsed.error, { amountPence: 'INVALID_AMOUNT', method: 'INVALID_METHOD', note: 'INVALID_NOTE' }, 'APPOINTMENT_NOT_FOUND'));
  }
  const { appointmentId, amountPence, method } = parsed.data;
  const note = parsed.data.note || null;
  try {
    await runSerializableWithRetry(async (tx) => {
      // Read in the same transaction as the write: a booking cancelled a
      // moment ago takes no money.
      const appointment = await tx.appointment.findUnique({ where: { id: appointmentId }, select: { status: true } });
      if (!appointment) throw new SalonPaymentError('APPOINTMENT_NOT_FOUND');
      if (appointment.status === 'CANCELLED') throw new SalonPaymentError('APPOINTMENT_CANCELLED');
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
    if (error instanceof SalonPaymentError) return fail(locale, error.code);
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
