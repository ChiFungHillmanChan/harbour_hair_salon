// Pure and client-safe: the request-lapse step, the staff reminder, the admin
// board and the customer-facing wording all read the reply deadline from here.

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
 * Whether the request has run past its `hours` after it was made while its
 * time is still ahead: the lapse step then closes it at once. A request whose
 * start came first is left to the end-of-visit rule (pending-request-lapse.ts):
 * its customer may be in the chair, so it is never closed mid-visit.
 */
export function isReplyWindowOver(request: { createdAt: Date | string; date: Date | string }, hours: number, now: Date): boolean {
  if (new Date(request.date).getTime() <= now.getTime()) return false;
  return new Date(request.createdAt).getTime() + hours * HOUR_MS <= now.getTime();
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
