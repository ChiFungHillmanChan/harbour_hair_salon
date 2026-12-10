import { AdminResponsiveTable } from '@/components/admin/AdminResponsiveTable';
import { requireAdmin } from '@/app/lib/session';
import prisma from '@/app/lib/prisma';
import { AdminStatsBoxes } from '@/components/admin/AdminStatsBoxes';
import { AdminUserForm } from '@/components/admin/AdminUserForm';
import { CustomerErasureSection } from '@/components/admin/CustomerErasureSection';
import { deleteAdminUser } from '@/app/actions/admin';
import { pageNumber, searchText } from '@/app/lib/pagination';
import { Pagination } from '@/components/admin/Pagination';
import { ResetPasswordButton } from '@/components/admin/ResetPasswordButton';
import { RowActionButton } from '@/components/admin/RowActionButton';
import { formatSalonMediumDate } from '@/i18n/dates';
import { getLocale, getT } from '@/i18n/server';
import { AdminCustomerList } from '@/components/admin/AdminCustomerList';
import { customerFilterFrom } from '@/app/services/admin-customer-list';

export default async function AdminUsersPage({ searchParams }: { searchParams: Promise<{ page?: string; q?: string; admins?: string; erase?: string; kind?: string }> }) {
  const session = await requireAdmin();
  const [query, locale, t] = await Promise.all([searchParams, getLocale(), getT('adminOps')]);
  const page = pageNumber(query.page);
  const adminPage = pageNumber(query.admins);
  const q = searchText(query.q);
  // Every customer, not only Google accounts (owner decision 2026-12-10): AdminCustomerList.
  const kind = customerFilterFrom(query.kind);
  const adminRows = await prisma.user.findMany({
    where: { role: 'ADMIN' },
    select: {
      id: true,
      name: true,
      email: true,
      createdAt: true,
      oauthAccounts: { where: { provider: 'google' }, select: { id: true } },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 26, skip: (adminPage - 1) * 25,
  });
  const admins = adminRows.slice(0, 25);

  return (
    <div className="p-3 sm:p-6 lg:p-8">
      <div className="mb-4 sm:mb-8">
        <h1 className="text-2xl sm:text-3xl font-serif font-bold text-zinc-900">{t('users.title')}</h1>
        <p className="text-sm text-zinc-600 mt-1 sm:text-base sm:mt-2">{t('users.intro')}</p>
      </div>

      <AdminStatsBoxes />

      <AdminUserForm />

      <div className="bg-white rounded-lg shadow border border-zinc-200 overflow-x-auto">
        <AdminResponsiveTable className="min-w-full divide-y divide-zinc-200">
          <thead className="bg-zinc-50">
            <tr>
              <th className="px-6 py-3 text-left text-xs font-medium text-zinc-500 uppercase tracking-wider">{t('users.columns.name')}</th>
              <th className="px-6 py-3 text-left text-xs font-medium text-zinc-500 uppercase tracking-wider">{t('users.columns.email')}</th>
              <th className="px-6 py-3 text-left text-xs font-medium text-zinc-500 uppercase tracking-wider">{t('users.columns.createdAt')}</th>
              <th className="px-6 py-3 text-right text-xs font-medium text-zinc-500 uppercase tracking-wider">{t('users.columns.actions')}</th>
            </tr>
          </thead>
          <tbody className="bg-white divide-y divide-zinc-200">
            {admins.map((admin) => (
              <tr key={admin.id}>
                <td data-primary data-label={t('users.columns.name')} className="px-6 py-4 whitespace-nowrap text-sm font-medium text-zinc-900">{admin.name}</td>
                <td data-label={t('users.columns.email')} className="px-6 py-4 whitespace-nowrap text-sm text-zinc-500">
                  {admin.email}
                  {admin.oauthAccounts.length > 0 && (
                    <span className="ml-2 rounded-full bg-blue-50 px-2 py-0.5 text-xs font-medium text-blue-700">Google</span>
                  )}
                </td>
                <td data-label={t('users.columns.createdAt')} className="px-6 py-4 whitespace-nowrap text-sm text-zinc-500">
                  {formatSalonMediumDate(locale, admin.createdAt)}
                </td>
                <td data-actions data-label={t('users.columns.actions')} className="px-6 py-4 whitespace-nowrap text-right text-sm font-medium">
                  {admin.id !== session.userId && (
                    <div className="flex flex-wrap justify-end gap-2">
                      <ResetPasswordButton userId={admin.id} userName={admin.name || t('users.fallbackName')} />
                      <RowActionButton
                        action={deleteAdminUser.bind(null, admin.id)}
                        label={t('users.delete')}
                        pendingLabel={t('users.deleting')}
                        buttonClassName="text-red-600 hover:text-red-900"
                        confirmMessage={t('users.deleteConfirm', { name: admin.name || admin.email })}
                      />
                    </div>
                  )}
                  {admin.id === session.userId && (
                    <span className="text-zinc-400 italic">{t('users.currentUser')}</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </AdminResponsiveTable>
      </div>

      <Pagination path="/admin/users" page={adminPage} pageKey="admins" hasMore={adminRows.length > 25} query={{ q, page: String(page), ...(kind === 'ALL' ? {} : { kind }) }} />
      <AdminCustomerList q={q} filter={kind} page={page} pageQuery={{ admins: String(adminPage) }} />

      <CustomerErasureSection query={searchText(query.erase)} />
    </div>
  );
}
