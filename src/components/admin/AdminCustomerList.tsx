import { AdminResponsiveTable } from '@/components/admin/AdminResponsiveTable';
import { CustomerTierSelect } from '@/components/admin/CustomerTierSelect';
import { Pagination } from '@/components/admin/Pagination';
import { TierBadge } from '@/components/admin/TierBadge';
import { promoteGoogleUserToAdmin } from '@/app/actions/admin';
import prisma, { getDatabaseProvider } from '@/app/lib/prisma';
import { displayableEmail } from '@/app/lib/walk-in-customer';
import { CUSTOMER_FILTERS, loadAdminCustomers, type CustomerFilter } from '@/app/services/admin-customer-list';
import Link from '@/i18n/link';
import { localizeHref } from '@/i18n/paths';
import { getLocale, getT } from '@/i18n/server';

/**
 * Admin → Customers (owner decision 2026-12-10; moved from Admin → Users the
 * same day at the client's request): every customer, not only Google
 * accounts, each with the tier select and a link to their record. Filters:
 * All / Google / Email / Walk-in / VIP 1 / VIP 2 / Close customers, plus the
 * name / email / phone search. Promoting to admin stays a Google-only button.
 * `pageQuery`: the page's other parameters, kept on every link here.
 */
const LIST_PATH = '/admin/customers';

export async function AdminCustomerList({ q, filter, page, pageQuery }: {
  q: string;
  filter: CustomerFilter;
  page: number;
  pageQuery: Record<string, string>;
}) {
  const [locale, t, tOps, tRecords, { rows, hasMore }] = await Promise.all([
    getLocale(),
    getT('tiers'),
    getT('adminOps'),
    getT('customerRecords'),
    loadAdminCustomers(prisma, { filter, q, page, provider: getDatabaseProvider() }),
  ]);
  const filterHref = (next: CustomerFilter) => `${LIST_PATH}?${new URLSearchParams({ ...pageQuery, ...(q ? { q } : {}), ...(next === 'ALL' ? {} : { kind: next }) })}`;

  return (
    <>
      <div className="rounded-lg border border-zinc-200 bg-white shadow">
        <p className="border-b border-zinc-200 p-3 text-sm text-zinc-600 sm:p-6">{t('users.intro')}</p>
        <nav aria-label={t('users.filterLabel')} className="flex flex-wrap gap-2 px-3 pt-3 sm:px-6 sm:pt-6">
          {CUSTOMER_FILTERS.map((option) => (
            <Link
              key={option}
              href={filterHref(option)}
              aria-current={option === filter ? 'page' : undefined}
              className={`inline-flex min-h-11 items-center rounded-full border px-4 py-2 text-sm font-medium ${option === filter ? 'border-zinc-900 bg-zinc-900 text-white' : 'border-zinc-300 text-zinc-700 hover:bg-zinc-100'}`}
            >
              {t(`users.filters.${option}`)}
            </Link>
          ))}
        </nav>
        <form action={localizeHref(locale, LIST_PATH)} className="flex flex-wrap gap-2 p-3 sm:p-6">
          {Object.entries(pageQuery).map(([key, value]) => <input key={key} type="hidden" name={key} value={value} />)}
          {filter !== 'ALL' && <input type="hidden" name="kind" value={filter} />}
          <input name="q" defaultValue={q} maxLength={100} aria-label={t('users.searchLabel')} placeholder={t('users.searchPlaceholder')} className="min-h-11 min-w-0 w-full rounded border px-3 py-2 text-base sm:flex-1" />
          <button type="submit" className="min-h-11 rounded border border-zinc-300 px-4 py-2 text-sm font-medium">{t('users.search')}</button>
        </form>
        {rows.length === 0 ? (
          <p className="p-6 text-sm text-zinc-500">{t('users.empty')}</p>
        ) : (
          <div className="overflow-x-auto">
            <AdminResponsiveTable className="min-w-full divide-y divide-zinc-200">
              <thead className="bg-zinc-50">
                <tr>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">{t('users.columns.name')}</th>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">{t('users.columns.contact')}</th>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">{t('users.columns.kind')}</th>
                  <th className="px-6 py-3 text-left text-xs font-medium uppercase tracking-wider text-zinc-500">{t('users.columns.tier')}</th>
                  <th className="px-6 py-3 text-right text-xs font-medium uppercase tracking-wider text-zinc-500">{t('users.columns.action')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-200">
                {rows.map((row) => {
                  const name = row.name || tOps('users.google.fallbackName');
                  const email = displayableEmail(row.email);
                  return (
                    <tr key={row.id}>
                      <td data-primary data-label={t('users.columns.name')} className="px-6 py-4 text-sm font-medium text-zinc-900">
                        {name}
                        <TierBadge tier={row.tier} t={t} className="ml-2" />
                      </td>
                      <td data-label={t('users.columns.contact')} className="px-6 py-4 text-sm text-zinc-500">
                        <span className="block">{email || t('users.noEmail')}</span>
                        {row.phone && <span className="block">{row.phone}</span>}
                      </td>
                      <td data-label={t('users.columns.kind')} className="px-6 py-4 text-sm">
                        <span className="rounded-full border border-zinc-300 px-2 py-0.5 text-xs font-medium text-zinc-700">{t(`users.kinds.${row.kind}`)}</span>
                      </td>
                      <td data-label={t('users.columns.tier')} className="px-6 py-4 text-sm">
                        <CustomerTierSelect userId={row.id} name={name} tier={row.tier} />
                      </td>
                      <td data-actions data-label={t('users.columns.action')} className="px-6 py-4 text-right">
                        <div className="flex flex-wrap justify-end gap-2">
                        <Link href={`/admin/customers/${row.id}`} className="inline-flex min-h-11 items-center rounded-md border border-zinc-300 px-4 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-100">{tRecords('list.open')}</Link>
                        {row.kind === 'GOOGLE' && (
                          <form action={promoteGoogleUserToAdmin.bind(null, row.id)}>
                            <button className="min-h-11 rounded-md bg-zinc-900 px-4 py-2 text-sm font-semibold text-white transition-colors hover:bg-zinc-700">
                              {tOps('users.google.makeAdmin')}
                            </button>
                          </form>
                        )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </AdminResponsiveTable>
          </div>
        )}
      </div>
      <Pagination path={LIST_PATH} page={page} hasMore={hasMore} query={{ ...pageQuery, ...(q ? { q } : {}), ...(filter === 'ALL' ? {} : { kind: filter }) }} />
    </>
  );
}
