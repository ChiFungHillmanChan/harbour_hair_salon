import type { BookingDay } from '@/app/services/booking-days';

export type FreeTime = { date: string; time: string };

const minutes = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/**
 * The free times to offer when the time a customer came back to has gone
 * (plan §5 A0 point 5): first the closest ones on the same day, then, if that
 * day has too few, the closest to the same time of day on each following day
 * of the strip. Equal distances prefer the earlier time. Chronological order.
 *
 * Built from the wizard's own fortnight lookup (fetchBookingDays →
 * getBookingDays, already rate-limited and gated), so it costs no request.
 */
export function nearestFreeTimes(days: readonly BookingDay[], date: string, time: string, count = 3): FreeTime[] {
  const target = minutes(time);
  const byCloseness = (day: BookingDay) => day.slots
    .filter((slot) => slot.available)
    .map((slot) => ({ date: day.date, time: slot.time, distance: Math.abs(minutes(slot.time) - target) }))
    .sort((a, b) => a.distance - b.distance || minutes(a.time) - minutes(b.time));

  const picked: FreeTime[] = [];
  const sameDay = days.find((day) => day.date === date);
  if (sameDay) picked.push(...byCloseness(sameDay).slice(0, count));
  const later = days.filter((day) => day.date > date).sort((a, b) => a.date.localeCompare(b.date));
  for (const day of later) {
    if (picked.length >= count) break;
    picked.push(...byCloseness(day).slice(0, count - picked.length));
  }
  return picked
    .map(({ date: day, time: clock }) => ({ date: day, time: clock }))
    .sort((a, b) => a.date.localeCompare(b.date) || minutes(a.time) - minutes(b.time));
}
