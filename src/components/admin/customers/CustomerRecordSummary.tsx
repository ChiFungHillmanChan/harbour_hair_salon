'use client';

import { useEffect, useState } from 'react';
import Link from '@/i18n/link';
import { getAppointmentRecordSummary, type CustomerRecordSummaryResult } from '@/app/actions/admin-treatment-records';
import { useLocale, useT } from '@/i18n/client';
import { formatSalonMediumDate } from '@/i18n/dates';

/**
 * In the booking dialog (plan §4): a "Customer record" link and one line about
 * the customer's last visit ("Last visit: 16 Nov 2026 Ivan Haircut · 3 photos").
 * Asked for when the dialog opens; shows nothing for an erased customer or
 * when the lookup fails, so it can never get in the way of the booking.
 */
export function CustomerRecordSummary({ appointmentId }: { appointmentId: string }) {
  const t = useT('customerRecords');
  const locale = useLocale();
  const [summary, setSummary] = useState<CustomerRecordSummaryResult | null>(null);

  useEffect(() => {
    let live = true;
    getAppointmentRecordSummary(appointmentId).then((result) => { if (live) setSummary(result); }).catch(() => undefined);
    return () => { live = false; };
  }, [appointmentId]);

  if (!summary?.found) return null;
  const last = summary.last;
  return (
    <p className="mt-1 flex flex-wrap items-baseline gap-x-2 text-zinc-700">
      <Link href={`/admin/customers/${summary.customerId}`} className="font-medium underline">{t('summary.link')}</Link>
      <span className="text-zinc-500">
        {last
          ? [
            t('summary.last', { date: formatSalonMediumDate(locale, new Date(last.date)), stylist: last.stylistName ?? '', service: last.serviceName ?? '' }).replace(/\s+/g, ' ').trim(),
            last.photos > 0 ? t('summary.photos', { count: last.photos }) : null,
          ].filter(Boolean).join(' · ')
          : t('summary.none')}
      </span>
    </p>
  );
}
