// Pure and client-safe: the request-lapse step, the staff reminder, the admin
// board and the customer-facing wording all read the reply deadline from here.
import { appointmentEndsAt } from './appointment-timing';

/**
 * Owner decision 2026-12-10: an online booking request staff have not
 * answered within this many hours lapses and its card hold is released. The
 * salon sets the number in Admin → Settings (`SiteSettings.pendingResponseHours`,
 * whose column default is this); wording that cannot read the setting uses it.
 * Real hours, not opening hours: a request sent on Saturday at 20:00 lapses on
 * Sunday at 20:00.
 */
export const PENDING_RESPONSE_HOURS_DEFAULT = 24;
/** The range Admin → Settings accepts: at least the online notice, at most a week (a card hold lasts up to 7 days). */
export const PENDING_RESPONSE_HOURS_MIN = 2;
export const PENDING_RESPONSE_HOURS_MAX = 168;

const HOUR_MS = 3_600_000;

/** A setting value the deadline can use: a whole number of hours inside the range. */
export function isValidPendingResponseHours(hours: unknown): hours is number {
  return typeof hours === 'number' && Number.isInteger(hours) && hours >= PENDING_RESPONSE_HOURS_MIN && hours <= PENDING_RESPONSE_HOURS_MAX;
}

/**
 * When staff must have answered an online request by: `hours` after it was
 * made, or its start if that comes sooner (from its start a request can no
 * longer be confirmed, updateAppointmentStatus refuses).
 */
export function replyDeadline(request: { createdAt: Date | string; date: Date | string }, hours: number): Date {
  const byHours = new Date(request.createdAt).getTime() + hours * HOUR_MS;
  return new Date(Math.min(byHours, new Date(request.date).getTime()));
}

/**
 * When the reply window closes an online request early: `hours` after it was
 * made, if that comes before its start. Null when the start comes first (or at
 * the same instant): the request is then left to the end-of-visit rule.
 */
export function replyWindowClosesAt(request: { createdAt: Date | string; date: Date | string }, hours: number): Date | null {
  const byHours = new Date(request.createdAt).getTime() + hours * HOUR_MS;
  return byHours < new Date(request.date).getTime() ? new Date(byHours) : null;
}

/**
 * Whether the request has run past its `hours` after it was made while its
 * time is still ahead: the lapse step then closes it at once. A request whose
 * start came first is left to the end-of-visit rule (pending-request-lapse.ts):
 * its customer may be in the chair, so it is never closed mid-visit.
 */
export function isReplyWindowOver(request: { createdAt: Date | string; date: Date | string }, hours: number, now: Date): boolean {
  if (new Date(request.date).getTime() <= now.getTime()) return false;
  const closes = replyWindowClosesAt(request, hours);
  return closes !== null && closes.getTime() <= now.getTime();
}

/**
 * How long after its appointment ended a request whose deposit was taken (or
 * may have been) is left for staff to mark completed (keeping the deposit) or
 * decline (refunding it) before the daily run refunds it by itself
 * (pending-request-lapse.ts). The notifications cron runs every half hour
 * during the day: without this, the first run after a visit refunded a
 * customer who had just been served.
 */
export const TAKEN_DEPOSIT_LAPSE_GRACE_MS = 12 * 60 * 60_000;

/** Deposit states where money moved or may have: being taken, a capture nobody saw finish, or taken (PaymentAttempt.status). */
export const DEPOSIT_MONEY_IN_FLIGHT = ['CAPTURING', 'CAPTURE_UNKNOWN', 'CAPTURED'] as const;

/**
 * When an unanswered online request actually lapses, from the same rules the
 * lapse step applies (review 2026-12-11; owner decision: never at its start):
 * its reply deadline while that comes before its start, otherwise the end of
 * the visit (start + `durationMinutes`); a deposit taken or being taken
 * (`depositTaken`) only TAKEN_DEPOSIT_LAPSE_GRACE_MS after the visit ended.
 * The earliest instant: the crons close it at their next run from then on.
 */
export function requestLapsesAt(
  request: { createdAt: Date | string; date: Date | string; durationMinutes: number; depositTaken?: boolean },
  hours: number,
): Date {
  const end = appointmentEndsAt(request.date, request.durationMinutes);
  if (request.depositTaken) return new Date(end.getTime() + TAKEN_DEPOSIT_LAPSE_GRACE_MS);
  return replyWindowClosesAt(request, hours) ?? end;
}

/** Halfway between the request being made and its reply deadline: when staff get one reminder. */
export function replyReminderAt(request: { createdAt: Date | string; date: Date | string }, hours: number): Date {
  const made = new Date(request.createdAt).getTime();
  return new Date(made + (replyDeadline(request, hours).getTime() - made) / 2);
}

/** Whole hours left until `deadline`, rounded up (0 once it has passed). */
export function replyHoursLeft(deadline: Date | string, now: Date): number {
  return Math.max(0, Math.ceil((new Date(deadline).getTime() - now.getTime()) / HOUR_MS));
}
