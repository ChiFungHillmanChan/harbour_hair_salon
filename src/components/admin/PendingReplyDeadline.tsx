import { replyHoursLeft } from '@/app/lib/pending-reply';
import { formatSalonClock, formatSalonLongDate } from '@/i18n/dates';
import type { Translate } from '@/i18n/translator';
import type { Messages } from '@/i18n/messages/types-client';

/**
 * How long staff have left to answer an online booking request (owner
 * decision 2026-12-10; `replyBy` and `lapsesAt` from admin-calendar-data.ts,
 * null for a staff pencil-in, which never lapses early). Small grey text
 * under the request in "Awaiting confirmation". Past the deadline it still
 * says the request can be confirmed: it closes only at the next check. No
 * hooks: the board passes the `adminSchedule` translator it already holds.
 */
export function PendingReplyDeadline({ replyBy, lapsesAt, t, now = new Date() }: {
  replyBy: string | null;
  /** When it really lapses (requestLapsesAt): the end of the visit when its start comes before the deadline. */
  lapsesAt?: string | null;
  t: Translate<Messages['adminSchedule']>;
  now?: Date;
}) {
  if (!replyBy) return null;
  const deadline = new Date(replyBy);
  const left = replyHoursLeft(deadline, now);
  // The hover text names the real lapse time, in salon (London) time (review 2026-12-11).
  const lapses = new Date(lapsesAt ?? replyBy);
  const at = `${formatSalonLongDate(t.locale, lapses)} ${formatSalonClock(t.locale, lapses)}`;
  return (
    // The hours are counted when the page renders; the browser's clock may differ by a minute.
    <p className="mt-1 text-xs text-zinc-600" title={t('pending.replyBy', { at })} suppressHydrationWarning>
      {left > 0 ? t('pending.replyWithin', { count: left }) : t('pending.replyOverdue')}
    </p>
  );
}
