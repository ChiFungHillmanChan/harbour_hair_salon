import { getAdminStats } from '@/app/services/admin-stats';
import { formatGBP } from '@/app/services/pricing/money';
import { HTML_LANG } from '@/i18n/config';
import { getLocale, getT } from '@/i18n/server';

/**
 * The number boxes at the top of Admin → Today and Admin → Users (plan §6,
 * owner decision Q6.1 2026-12-10): registered customers and money collected.
 * Numbers only, read when the page opens (services/admin-stats.ts).
 */
export async function AdminStatsBoxes() {
  const [stats, t, locale] = await Promise.all([getAdminStats(), getT('billing'), getLocale()]);
  const money = (pence: number) => formatGBP(pence, HTML_LANG[locale]);
  const boxes = [
    { label: t('stats.registered'), value: String(stats.registeredCustomers), detail: t('stats.newThisMonth', { count: stats.newCustomersThisMonth }) },
    { label: t('stats.collectedAllTime'), value: money(stats.collected.allTimePence) },
    { label: t('stats.collectedMonth'), value: money(stats.collected.monthPence) },
    { label: t('stats.collectedToday'), value: money(stats.collected.todayPence) },
  ];
  return (
    <section aria-labelledby="admin-stats" className="mb-4 sm:mb-8">
      <h2 id="admin-stats" className="sr-only">{t('stats.title')}</h2>
      <div className="grid grid-cols-2 gap-2 sm:gap-4 lg:grid-cols-4">
        {boxes.map((box) => (
          <div key={box.label} className="min-w-0 rounded-lg border border-zinc-200 bg-white p-3 sm:p-5">
            <p className="text-xs font-medium text-zinc-600 sm:text-sm">{box.label}</p>
            <p className="mt-1 text-xl font-bold tabular-nums text-zinc-900 sm:text-3xl">{box.value}</p>
            {box.detail && <p className="mt-1 text-xs text-zinc-500">{box.detail}</p>}
          </div>
        ))}
      </div>
      <p className="mt-2 text-xs text-zinc-500">{t('stats.registeredHelp')} {t('stats.collectedHelp')}</p>
    </section>
  );
}
