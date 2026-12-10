'use client';

import { PENDING_RESPONSE_HOURS_MAX, PENDING_RESPONSE_HOURS_MIN } from '@/app/lib/pending-reply';
import { useT } from '@/i18n/client';

/**
 * Admin → Settings → Online booking: the hours staff have to answer an online
 * booking request before it lapses (SiteSettings.pendingResponseHours, owner
 * decision 2026-12-10). Saved by updateSiteSettings with the rest of the form.
 */
export function PendingResponseHoursField({ defaultValue }: { defaultValue: number }) {
  const t = useT('adminContent');
  return (
    <div>
      <label htmlFor="settings-pending-response-hours" className="block text-xs font-medium uppercase tracking-wider text-zinc-600 mb-2">
        {t('settings.fields.pendingResponseHours')}
      </label>
      <input
        id="settings-pending-response-hours"
        type="number"
        name="pendingResponseHours"
        required
        min={PENDING_RESPONSE_HOURS_MIN}
        max={PENDING_RESPONSE_HOURS_MAX}
        step={1}
        inputMode="numeric"
        defaultValue={defaultValue}
        aria-describedby="settings-pending-response-hours-help"
        className="min-h-11 min-w-0 w-full max-w-40 border border-zinc-300 rounded px-3 py-3 text-base sm:text-sm font-mono focus:outline-none focus:ring-2 focus:ring-zinc-900 focus:border-transparent"
      />
      <p id="settings-pending-response-hours-help" className="text-xs text-zinc-500 mt-1">
        {t('settings.booking.replyHoursHelp', { min: PENDING_RESPONSE_HOURS_MIN, max: PENDING_RESPONSE_HOURS_MAX })}
      </p>
    </div>
  );
}
