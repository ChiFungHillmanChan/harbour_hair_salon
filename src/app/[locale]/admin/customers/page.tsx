import { requireAdmin } from '@/app/lib/session';
import { pageNumber, searchText } from '@/app/lib/pagination';
import { customerFilterFrom } from '@/app/services/admin-customer-list';
import { AdminCustomerList } from '@/components/admin/AdminCustomerList';
import { getT } from '@/i18n/server';

/**
 * Admin → Customers (plan §4): every customer, newest first, searchable by
 * name, email or phone, 25 to a page, filtered by account kind or tier. The
 * tier select lives here (client, 2026-12-10; it was under Admin → Users).
 * Erased accounts never appear; a walk-in's placeholder address is never
 * shown. Each row opens the customer's record.
 */
export default async function AdminCustomersPage({ searchParams }: { searchParams: Promise<{ page?: string; q?: string; kind?: string }> }) {
  await requireAdmin();
  const [query, t] = await Promise.all([searchParams, getT('customerRecords')]);

  return (
    <div className="p-3 sm:p-6 lg:p-8">
      <div className="mb-4 sm:mb-8">
        <h1 className="text-2xl sm:text-3xl font-serif font-bold text-zinc-900">{t('list.title')}</h1>
        <p className="text-sm text-zinc-600 mt-1 sm:text-base sm:mt-2">{t('list.intro')}</p>
      </div>
      <AdminCustomerList q={searchText(query.q)} filter={customerFilterFrom(query.kind)} page={pageNumber(query.page)} pageQuery={{}} />
    </div>
  );
}
