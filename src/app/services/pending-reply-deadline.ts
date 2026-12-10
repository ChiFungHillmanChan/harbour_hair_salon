import 'server-only';
import type { Prisma } from '@prisma/client';
import prisma from '@/app/lib/prisma';
import { isValidPendingResponseHours, replyDeadline, replyReminderAt } from '@/app/lib/pending-reply';
import { enqueueAppointmentNotification } from './notification-outbox-service';
import { onlineRequestFilter } from './request-lapse-notice';

/** The staff reminder (one per request, halfway to its reply deadline). */
export const REPLY_REMINDER_KIND = 'SALON_REPLY_REMINDER';

/**
 * The reply deadline the salon set in Admin → Settings (owner decision
 * 2026-12-10), read from the live row — the crons must never act on a
 * day-old cached copy. Null when the row cannot be read or holds a value
 * outside the range: the caller then skips the deadline for this run rather
 * than guess (lapsing at a default the salon did not choose cannot be undone).
 */
export async function readPendingResponseHours(db: Pick<Prisma.TransactionClient, 'siteSettings'> = prisma): Promise<number | null> {
  try {
    const settings = await db.siteSettings.findUnique({ where: { id: 'singleton' }, select: { pendingResponseHours: true } });
    if (!settings) return null;
    return isValidPendingResponseHours(settings.pendingResponseHours) ? settings.pendingResponseHours : null;
  } catch (error) {
    console.error('Reading the booking-request reply deadline failed:', error instanceof Error ? error.name : 'unknown');
    return null;
  }
}

/** The most requests one run looks at; online requests are few (three in November 2026). */
const REMINDER_BATCH = 50;

/**
 * One email to the salon per online request still unanswered halfway to its
 * reply deadline ("a request is waiting for your reply; it lapses at HH:MM"),
 * in the salon's notification language. Runs in the notifications cron only
 * (behind its NOTIFICATIONS_ENABLED kill-switch), after the lapse step, so a
 * request that has just lapsed is not reminded. A midpoint that falls at
 * night is reminded at the first run from 08:00 UTC, while the deadline is
 * still ahead. Once per request: the query skips any request that already
 * has a reminder row (whatever its version), and the outbox's event key makes
 * a racing second run a no-op. Staff pencil-ins never lapse, so they are
 * never reminded. Never throws for one row: a failed enqueue is counted and
 * retried next run.
 */
export async function remindPendingRequestsAwaitingReply(now: Date, hours: number): Promise<{ reminded: number; failed: number }> {
  const result = { reminded: 0, failed: 0 };
  const rows = await prisma.appointment.findMany({
    where: {
      status: 'PENDING',
      date: { gt: now },
      notifications: { ...onlineRequestFilter, none: { kind: REPLY_REMINDER_KIND } },
    },
    include: {
      user: { select: { email: true, name: true, phone: true } },
      stylist: { select: { name: true } },
      service: { select: { id: true, name: true, price: true, duration: true } },
      paymentAttempt: { select: { status: true, amountPence: true } },
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    take: REMINDER_BATCH,
  });
  for (const row of rows) {
    const deadline = replyDeadline(row, hours);
    if (replyReminderAt(row, hours).getTime() > now.getTime() || deadline.getTime() <= now.getTime()) continue;
    try {
      if (await enqueueAppointmentNotification(prisma, REPLY_REMINDER_KIND, row, { replyBy: deadline })) result.reminded++;
    } catch (error) {
      console.error('Queueing a booking-request reply reminder failed:', { appointmentId: row.id, error: error instanceof Error ? error.name : 'unknown' });
      result.failed++;
    }
  }
  return result;
}
