'use server';

import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import { describeFault } from '@/app/lib/fault';
import { verifySession } from '@/app/lib/session';
import { runSerializableWithRetry } from '@/app/services/booking-service';
import { bookingErrorText } from '@/app/services/booking-errors';
import { depositGatewayFor } from '@/app/services/deposit-lifecycle';
import { refundDepositAsStaff, STAFF_REFUND_NOTE_MAX, type StaffRefundOutcome } from '@/app/services/deposit-staff-refund';
import { dispatchAppointmentNotifications, enqueueAppointmentNotification } from '@/app/services/notification-outbox-service';
import { formatGBP } from '@/app/services/pricing/money';
import { scheduleGoogleCalendarPush } from '@/app/services/stylist-ical-cache';
import { HTML_LANG } from '@/i18n/config';
import { translator } from '@/i18n/messages';
import { getActionLocale } from '@/i18n/request';
import { revalidateAllLocales } from '@/i18n/revalidate';

export type DepositRefundResult =
  | { success: true; message: string; refunded: boolean }
  /** `refresh`: the deposit changed; the board reloads before staff try again. */
  | { success: false; error: string; refresh?: true };

const APPOINTMENT_ID = /^[A-Za-z0-9_-]{1,128}$/;
/** Control characters never reach the refund row. */
const CONTROL = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g;

/**
 * Admin → Schedule → booking → "Refund deposit" (plan §7b): refund all or
 * part of a booking's taken deposit WITHOUT changing the booking — the bug of
 * 2026-12-10, when the cancel dialog's refund box silently did nothing on
 * Save. Any booking status (2026-12-11): a cancelled booking's kept deposit
 * too, as goodwill after a late cancellation or no-show. Administrators only; the amount is checked
 * again on the server against what is still refundable; staff give a reason
 * (kept on the refund row). The money rules are services/deposit-staff-refund.ts
 * (row claimed before Square, never inside a transaction, the existing retry
 * rules). Once Square accepts the refund the booking shows "Refunded £X", and
 * the customer is emailed (DEPOSIT_REFUNDED, in their language, through the
 * outbox, which NOTIFICATIONS_ENABLED gates) unless staff unticked it.
 */
export async function refundDepositByAdmin(input: {
  appointmentId: string;
  amountPence: number;
  note: string;
  notifyCustomer: boolean;
  /** What the dialog showed as still refundable: a refund made meanwhile refuses this one (double click). */
  expectedRefundablePence?: number;
}): Promise<DepositRefundResult> {
  const locale = await getActionLocale();
  const session = await verifySession();
  if (session.role !== 'ADMIN') return { success: false, error: bookingErrorText(locale, 'NOT_AUTHORISED') };
  const t = translator(locale, 'depositRefund');
  const money = (pence: number) => formatGBP(pence, HTML_LANG[locale]);

  const appointmentId = input?.appointmentId;
  if (typeof appointmentId !== 'string' || !APPOINTMENT_ID.test(appointmentId)) return { success: false, error: t('result.notFound') };
  const amountPence = input.amountPence;
  if (typeof amountPence !== 'number' || !Number.isSafeInteger(amountPence) || amountPence <= 0) {
    return { success: false, error: t('result.amountInvalid') };
  }
  const note = typeof input.note === 'string' ? input.note.replace(CONTROL, ' ').trim() : '';
  if (!note || note.length > STAFF_REFUND_NOTE_MAX) return { success: false, error: t('result.noteRequired', { max: STAFF_REFUND_NOTE_MAX }) };
  const notifyCustomer = input.notifyCustomer !== false;
  const expected = input.expectedRefundablePence;
  const expectedRefundablePence = typeof expected === 'number' && Number.isSafeInteger(expected) && expected >= 0 ? expected : undefined;

  let outcome: StaffRefundOutcome;
  // Read per call: the module never opens the database at load.
  const { default: prisma } = await import('@/app/lib/prisma');
  try {
    outcome = await refundDepositAsStaff(
      { appointmentId, amountPence, note, adminId: session.userId, notifyCustomer, expectedRefundablePence },
      { db: prisma, transaction: (fn) => runSerializableWithRetry(fn), gatewayFor: depositGatewayFor },
    );
  } catch (error) {
    console.error('Refunding a deposit without cancelling failed', { appointmentId, ...describeFault(error) });
    return { success: false, error: t('result.error'), refresh: true };
  }

  switch (outcome.kind) {
    case 'NOT_FOUND': return { success: false, error: t('result.notFound'), refresh: true };
    case 'NOT_TAKEN': return { success: false, error: t('result.notTaken'), refresh: true };
    case 'NOTHING_LEFT': return { success: false, error: t('result.nothingLeft'), refresh: true };
    case 'TOO_MUCH': return { success: false, error: t('result.tooMuch', { amount: money(outcome.refundablePence) }), refresh: true };
    case 'CHANGED': return { success: false, error: t('result.changed'), refresh: true };
    case 'UNAVAILABLE': return { success: false, error: t('result.unavailable') };
    default: break;
  }

  // A refund row now exists: whatever Square answered, the board, My Bookings
  // and the booking's Google Calendar event follow.
  revalidateAllLocales(revalidatePath, '/admin');
  revalidateAllLocales(revalidatePath, '/appointments');
  scheduleGoogleCalendarPush([appointmentId]);
  const amount = money(outcome.amountPence);
  if (outcome.status === 'FAILED' || outcome.status === 'REJECTED') return { success: false, error: t('result.failed', { amount }), refresh: true };
  if (outcome.status !== 'PENDING' && outcome.status !== 'COMPLETED') return { success: true, refunded: false, message: t('result.unconfirmed', { amount }) };

  // Square accepted it: the customer is told (after the fact, never before).
  let emailed = false;
  if (notifyCustomer) emailed = await queueRefundEmail(prisma, appointmentId, outcome.refundId, outcome.amountPence);
  return {
    success: true,
    refunded: true,
    message: [t('result.refunded', { amount }), t('timing'), emailed ? t('result.emailed') : t('result.notEmailed')].join(' '),
  };
}

/**
 * Queue the DEPOSIT_REFUNDED email (one per refund row) and send it after the
 * answer. False when nothing was queued: a walk-in without an address, or the
 * write failed (the refund itself stands; logged).
 */
async function queueRefundEmail(
  prisma: (typeof import('@/app/lib/prisma'))['default'],
  appointmentId: string,
  refundId: string,
  refundedPence: number,
): Promise<boolean> {
  try {
    const appointment = await prisma.appointment.findUnique({
      where: { id: appointmentId },
      include: {
        user: { select: { email: true, name: true } },
        stylist: { select: { name: true } },
        service: { select: { id: true, name: true, duration: true } },
        paymentAttempt: { select: { status: true, amountPence: true } },
      },
    });
    if (!appointment) return false;
    const queued = await enqueueAppointmentNotification(prisma, 'DEPOSIT_REFUNDED', appointment, { refundId, refundedPence });
    if (!queued) return false;
    after(() => dispatchAppointmentNotifications(appointmentId));
    return true;
  } catch (error) {
    console.error('Queueing the deposit refund email failed', { appointmentId, ...describeFault(error) });
    return false;
  }
}
