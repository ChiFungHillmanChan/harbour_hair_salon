import { requireAdmin } from '@/app/lib/session';
import type { CustomerTier } from '@/app/lib/customer-tier';
import { getAdminTodayData, type OtherPlatformRow, type TodayBooking } from '@/app/services/admin-today';
import { SALON_PAYMENT_METHODS } from '@/app/services/appointment-bill';
import { formatGBP } from '@/app/services/pricing/money';
import { AdminResponsiveTable } from '@/components/admin/AdminResponsiveTable';
import { AdminStatsBoxes } from '@/components/admin/AdminStatsBoxes';
import { TodayPaymentControls } from '@/components/admin/TodayPaymentControls';
import { HTML_LANG } from '@/i18n/config';
import { formatCalendarDay, formatSalonClock } from '@/i18n/dates';
import Link from '@/i18n/link';
import { localizeHref } from '@/i18n/paths';
import { getLocale, getT } from '@/i18n/server';

// Admin → Today (plan §2, owner decisions 2026-12-10): a salon day's bookings,
// what each costs, what has been paid and what is left to pay, with money
// taken in the salon recorded and voided here. Every amount is computeBill's
// (services/appointment-bill.ts), worked out on the server.

const TH = 'px-3 py-2 text-left text-xs font-medium uppercase tracking-wider text-zinc-500';
const TD = 'px-3 py-3 align-top text-sm text-zinc-800';

export default async function AdminTodayPage({ searchParams }: { searchParams: Promise<{ date?: string | string[] }> }) {
  await requireAdmin();
  const [query, locale, t, tiers] = await Promise.all([searchParams, getLocale(), getT('billing'), getT('tiers')]);
  const data = await getAdminTodayData(query.date);
  const lang = HTML_LANG[locale];
  const money = (pence: number) => formatGBP(pence, lang);
  const minus = (pence: number) => (pence > 0 ? `−${money(pence)}` : '—');
  const clock = (iso: string) => formatSalonClock(locale, new Date(iso));
  const badge = (tier: CustomerTier) => tier === 'NONE' ? null : (
    <span className="ml-1.5 inline-block rounded border border-zinc-400 px-1 py-px text-[10px] font-semibold uppercase tracking-wide text-zinc-700">
      {tiers(`badge.${tier}`)}
    </span>
  );
  const href = (date: string) => `/admin/today?date=${date}`;

  const rows: ({ kind: 'booking'; start: string; booking: TodayBooking } | { kind: 'other'; start: string; other: OtherPlatformRow })[] = [
    ...data.bookings.map((booking) => ({ kind: 'booking' as const, start: booking.start, booking })),
    ...data.otherPlatforms.map((other) => ({ kind: 'other' as const, start: other.start, other })),
  ].sort((a, b) => a.start.localeCompare(b.start));

  const leftToPay = (booking: TodayBooking) => {
    const { bill } = booking;
    if (!bill.known) return t('unknown');
    if (bill.leftToPayPence < 0) return t('overpaid', { amount: money(-bill.leftToPayPence) });
    if (bill.leftToPayPence === 0) return t('today.paidInFull');
    return money(bill.leftToPayPence);
  };

  return (
    <div className="p-3 sm:p-6 lg:p-8">
      <div className="mb-4 sm:mb-8">
        <h1 className="text-2xl font-serif font-bold text-zinc-900 sm:text-3xl">{t('today.title')}</h1>
        <p className="mt-1 text-sm text-zinc-600 sm:mt-2 sm:text-base">{t('today.subtitle')}</p>
      </div>

      <AdminStatsBoxes />

      <nav aria-label={t('today.date')} className="mb-4 flex flex-wrap items-end gap-2">
        <Link href={href(data.previous)} className="rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm text-zinc-800 hover:bg-zinc-50">← {t('today.previous')}</Link>
        <form method="get" action={localizeHref(locale, '/admin/today')} className="flex items-end gap-2">
          <label className="grid gap-1 text-xs text-zinc-600">
            {t('today.date')}
            <input type="date" name="date" defaultValue={data.dateStr} className="rounded border border-zinc-300 bg-white px-2 py-1.5 text-sm text-zinc-900" />
          </label>
          <button type="submit" className="rounded bg-zinc-900 px-3 py-1.5 text-sm font-medium text-white hover:bg-zinc-700">{t('today.show')}</button>
        </form>
        <Link href={href(data.next)} className="rounded border border-zinc-300 bg-white px-3 py-1.5 text-sm text-zinc-800 hover:bg-zinc-50">{t('today.next')} →</Link>
        <Link href="/admin/today" className="rounded px-3 py-1.5 text-sm text-zinc-700 underline">{t('today.backToToday')}</Link>
      </nav>

      <section aria-labelledby="today-bookings" className="mb-6">
        <h2 id="today-bookings" className="mb-2 text-lg font-semibold text-zinc-900">
          {t('today.bookingsTitle')} · {formatCalendarDay(locale, data.dateStr, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
        </h2>
        {rows.length === 0 ? (
          <p className="rounded-lg border border-zinc-200 bg-white p-4 text-sm text-zinc-600">{t('today.empty')}</p>
        ) : (
          <div className="overflow-x-auto rounded-lg border border-zinc-200 bg-white shadow">
            <AdminResponsiveTable className="min-w-full divide-y divide-zinc-200">
              <thead className="bg-zinc-50">
                <tr>
                  <th className={TH}>{t('today.columns.time')}</th>
                  <th className={TH}>{t('today.columns.customer')}</th>
                  <th className={TH}>{t('today.columns.stylist')}</th>
                  <th className={TH}>{t('today.columns.items')}</th>
                  <th className={TH}>{t('today.columns.total')}</th>
                  <th className={TH}>{t('today.columns.tierDiscount')}</th>
                  <th className={TH}>{t('today.columns.credit')}</th>
                  <th className={TH}>{t('today.columns.deposit')}</th>
                  <th className={TH}>{t('today.columns.paidInSalon')}</th>
                  <th className={TH}>{t('today.columns.leftToPay')}</th>
                  <th className={TH}>{t('today.columns.status')}</th>
                  <th className={TH}>{t('today.columns.actions')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200 bg-white">
                {rows.map((row) => {
                  if (row.kind === 'other') {
                    const { other } = row;
                    const source = other.source === 'FRESHA' ? 'Fresha' : other.source === 'TREATWELL' ? 'Treatwell' : other.source === 'GOOGLE' ? t('today.diary') : other.source;
                    return (
                      <tr key={`other-${other.id}`} className="bg-zinc-50 text-zinc-500" data-other-platform>
                        <td data-primary data-label={t('today.columns.time')} className={`${TD} text-zinc-500`}>{clock(other.start)}–{clock(other.end)}</td>
                        <td data-label={t('today.columns.customer')} className={`${TD} text-zinc-500`}>{t('today.otherPlatform')}</td>
                        <td data-label={t('today.columns.stylist')} className={`${TD} text-zinc-500`}>{other.stylist ?? '—'}</td>
                        <td colSpan={9} className={`${TD} text-zinc-500`}>{other.title ? `${other.title} · ` : ''}{t('today.otherPlatformHelp', { source })}</td>
                      </tr>
                    );
                  }
                  const { booking } = row;
                  const { bill } = booking;
                  return (
                    <tr key={booking.id} data-booking={booking.id}>
                      <td data-primary data-label={t('today.columns.time')} className={`${TD} whitespace-nowrap font-medium text-zinc-900`}>{clock(booking.start)}</td>
                      <td data-label={t('today.columns.customer')} className={TD}>
                        {booking.customer.name ?? '—'}{badge(booking.customer.tier)}
                        {booking.customer.phone && <span className="block text-xs text-zinc-500">{booking.customer.phone}</span>}
                      </td>
                      <td data-label={t('today.columns.stylist')} className={TD}>{booking.stylist}</td>
                      <td data-label={t('today.columns.items')} className={TD}>
                        <ul className="space-y-0.5">
                          {bill.lines.map((line, index) => (
                            <li key={line.id ?? `booked-${index}`}>
                              {(locale === 'zh-HK' && line.labelZh) || line.label} <span className="text-zinc-500">{money(line.pricePence)}</span>
                            </li>
                          ))}
                          {bill.lines.length === 0 && <li>{booking.service}</li>}
                        </ul>
                      </td>
                      <td data-label={t('today.columns.total')} className={`${TD} whitespace-nowrap`}>{bill.known ? money(bill.itemsTotalPence) : t('unknown')}</td>
                      <td data-label={t('today.columns.tierDiscount')} className={`${TD} whitespace-nowrap`}>{minus(bill.tierDiscountPence)}</td>
                      <td data-label={t('today.columns.credit')} className={`${TD} whitespace-nowrap`}>{minus(bill.creditPence)}</td>
                      <td data-label={t('today.columns.deposit')} className={`${TD} whitespace-nowrap`}>{bill.depositNetPence > 0 ? money(bill.depositNetPence) : '—'}</td>
                      <td data-label={t('today.columns.paidInSalon')} className={`${TD} whitespace-nowrap`}>{bill.paidInSalonPence > 0 ? money(bill.paidInSalonPence) : '—'}</td>
                      <td data-label={t('today.columns.leftToPay')} className={`${TD} whitespace-nowrap font-semibold text-zinc-900`}>{leftToPay(booking)}</td>
                      <td data-label={t('today.columns.status')} className={`${TD} whitespace-nowrap`}>
                        {booking.status === 'CONFIRMED' || booking.status === 'COMPLETED' ? t(`today.status.${booking.status}`) : booking.status}
                        {booking.arrived && booking.status === 'CONFIRMED' && <span className="block text-xs text-zinc-500">{t('today.status.arrived')}</span>}
                      </td>
                      <td data-actions data-label={t('today.columns.actions')} className={`${TD} min-w-56`}>
                        <TodayPaymentControls
                          appointmentId={booking.id}
                          status={booking.status}
                          leftToPayPence={bill.known ? bill.leftToPayPence : null}
                          payments={booking.payments}
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </AdminResponsiveTable>
          </div>
        )}
      </section>

      <section aria-labelledby="today-totals" className="mb-6 rounded-lg border border-zinc-200 bg-white p-4">
        <h2 id="today-totals" className="mb-3 text-lg font-semibold text-zinc-900">{t('today.totals.title')}</h2>
        <dl className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div><dt className="text-xs text-zinc-600">{t('today.totals.expected')}</dt><dd className="text-xl font-bold tabular-nums text-zinc-900">{money(data.totals.expectedPence)}</dd></div>
          <div><dt className="text-xs text-zinc-600">{t('today.totals.taken')}</dt><dd className="text-xl font-bold tabular-nums text-zinc-900">{money(data.totals.takenPence)}</dd></div>
          <div><dt className="text-xs text-zinc-600">{t('today.totals.outstanding')}</dt><dd className="text-xl font-bold tabular-nums text-zinc-900">{money(data.totals.outstandingPence)}</dd></div>
        </dl>
        <h3 className="mt-4 text-sm font-semibold text-zinc-800">{t('today.totals.byMethod')}</h3>
        <ul className="mt-1 grid grid-cols-2 gap-x-4 gap-y-1 text-sm text-zinc-700 sm:grid-cols-5">
          <li>{t('today.totals.deposits')}: <span className="tabular-nums">{money(data.totals.depositsPence)}</span></li>
          {SALON_PAYMENT_METHODS.map((method) => (
            <li key={method}>{t(`method.${method}`)}: <span className="tabular-nums">{money(data.totals.byMethod[method])}</span></li>
          ))}
        </ul>
        {data.totals.unknownCount > 0 && <p className="mt-3 text-xs text-zinc-600">{t('today.totals.unknown', { count: data.totals.unknownCount })}</p>}
      </section>

      {data.pending.length > 0 && (
        <section aria-labelledby="today-pending" className="rounded-lg border border-zinc-200 bg-white p-4">
          <h2 id="today-pending" className="text-lg font-semibold text-zinc-900">{t('today.pendingTitle')}</h2>
          <p className="mb-2 text-xs text-zinc-600">{t('today.pendingHelp')}</p>
          <ul className="divide-y divide-zinc-100 text-sm">
            {data.pending.map((request) => (
              <li key={request.id} className="flex flex-wrap gap-x-3 py-1.5 text-zinc-700">
                <span className="font-medium text-zinc-900">{clock(request.start)}</span>
                <span>{request.customer ?? '—'}{badge(request.tier)}</span>
                <span>{request.stylist}</span>
                <span className="text-zinc-500">{request.service}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
