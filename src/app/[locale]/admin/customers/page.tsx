import Link from '@/i18n/link';
import { requireAdmin } from '@/app/lib/session';
import { getDatabaseProvider } from '@/app/lib/prisma';
import { pageNumber, searchText } from '@/app/lib/pagination';
import { loadCustomerList } from '@/app/services/customer-record';
import { AdminResponsiveTable } from '@/components/admin/AdminResponsiveTable';
import { Pagination } from '@/components/admin/Pagination';
import { formatSalonMediumDate } from '@/i18n/dates';
import { localizeHref } from '@/i18n/paths';
import { getLocale, getT } from '@/i18n/server';

/**
 * Admin → Customers (plan §4): every customer, newest first, searchable by
 * name, email or phone, 25 to a page. Erased accounts never appear; a walk-in's
 * placeholder address is never shown. Each row opens the customer's record.
 */
export default async function AdminCustomersPage({ searchParams }: { searchParams: Promise<{ page?: string; q?: string }> }) {
  await requireAdmin();
  const [query, locale, t, tt] = await Promise.all([searchParams, getLocale(), getT('customerRecords'), getT('tiers')]);
  const page = pageNumber(query.page);
  const q = searchText(query.q);
  const { rows, hasMore } = await loadCustomerList({ q, page, provider: getDatabaseProvider() });

  return (
    <div className="p-3 sm:p-6 lg:p-8">
      <div className="mb-4 sm:mb-8">
        <h1 className="text-2xl sm:text-3xl font-serif font-bold text-zinc-900">{t('list.title')}</h1>
        <p className="text-sm text-zinc-600 mt-1 sm:text-base sm:mt-2">{t('list.intro')}</p>
      </div>

      <form action={localizeHref(locale, '/admin/customers')} className="mb-4 flex flex-wrap gap-2">
        <input name="q" defaultValue={q} maxLength={100} aria-label={t('list.searchLabel')} placeholder={t('list.searchPlaceholder')} className="min-h-11 min-w-0 w-full rounded border border-zinc-300 bg-white px-3 py-2 text-base sm:flex-1" />
        <button type="submit" className="min-h-11 rounded border border-zinc-300 bg-white px-4 py-2 text-sm font-medium hover:bg-zinc-100">{t('list.search')}</button>
      </form>

      <div className="bg-white rounded-lg shadow border border-zinc-200 overflow-x-auto">
        {rows.length === 0 ? (
          <p className="p-6 text-sm text-zinc-500">{t('list.empty')}</p>
        ) : (
          <AdminResponsiveTable className="min-w-full divide-y divide-zinc-200">
            <thead className="bg-zinc-50">
              <tr>
                <th className="px-6 py-3 text-left text-xs font-medium text-zinc-500 uppercase tracking-wider">{t('list.columns.name')}</th>
                <th className="px-6 py-3 text-left text-xs font-medium text-zinc-500 uppercase tracking-wider">{t('list.columns.contact')}</th>
                <th className="px-6 py-3 text-left text-xs font-medium text-zinc-500 uppercase tracking-wider">{t('list.columns.tier')}</th>
                <th className="px-6 py-3 text-left text-xs font-medium text-zinc-500 uppercase tracking-wider">{t('list.columns.joined')}</th>
                <th className="px-6 py-3 text-right text-xs font-medium text-zinc-500 uppercase tracking-wider">{t('list.columns.action')}</th>
              </tr>
            </thead>
            <tbody className="bg-white divide-y divide-zinc-200">
              {rows.map((row) => (
                <tr key={row.id}>
                  <td data-primary data-label={t('list.columns.name')} className="px-6 py-4 text-sm font-medium text-zinc-900">{row.name || t('list.fallbackName')}</td>
                  <td data-label={t('list.columns.contact')} className="px-6 py-4 text-sm text-zinc-500 break-all">{[row.phone, row.email].filter(Boolean).join(' · ') || '—'}</td>
                  <td data-label={t('list.columns.tier')} className="px-6 py-4 text-sm text-zinc-700">{row.tier === 'NONE' ? '—' : tt.dynamic(`label.${row.tier}`, undefined, row.tier)}</td>
                  <td data-label={t('list.columns.joined')} className="px-6 py-4 whitespace-nowrap text-sm text-zinc-500">{formatSalonMediumDate(locale, row.createdAt)}</td>
                  <td data-actions data-label={t('list.columns.action')} className="px-6 py-4 text-right text-sm">
                    <Link href={`/admin/customers/${row.id}`} className="inline-flex min-h-11 items-center rounded border border-zinc-300 px-3 py-2 font-medium text-zinc-900 hover:bg-zinc-100">{t('list.open')}</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </AdminResponsiveTable>
        )}
      </div>
      <Pagination path="/admin/customers" page={page} hasMore={hasMore} query={q ? { q } : {}} />
    </div>
  );
}
