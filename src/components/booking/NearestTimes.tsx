'use client';

import { useT } from '@/i18n/client';
import type { FreeTime } from './nearest-times';

/**
 * The time a returning customer had chosen went while they were away
 * (signing in, confirming their email): the nearest free times for the same
 * stylist, one tap from the confirm step again (plan §5 A0 point 5).
 */
export function NearestTimes({ options, dayLabel, onChoose }: {
  options: readonly FreeTime[];
  dayLabel: (day: string) => string;
  onChoose: (choice: FreeTime) => void;
}) {
  const t = useT('bookingAccess');
  if (options.length === 0) return null;
  return (
    <div className="mt-3">
      <p className="font-medium text-zinc-900">{t('nearest.title')}</p>
      <ul className="mt-2 flex flex-wrap gap-2">
        {options.map((option) => (
          <li key={`${option.date} ${option.time}`}>
            <button
              type="button"
              onClick={() => onChoose(option)}
              aria-label={t('nearest.choose', { date: dayLabel(option.date), time: option.time })}
              className="min-h-11 rounded-md border border-zinc-900 bg-white px-3 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-900 hover:text-white transition-colors"
            >
              {dayLabel(option.date)} · {option.time}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
