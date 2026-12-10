import { verifySession } from '@/app/lib/session';
import prisma from '@/app/lib/prisma';
import { redirect } from 'next/navigation';
import { AdminSidebar } from '@/components/admin/AdminSidebar';
import { ClientMessages } from '@/i18n/ClientMessages';
import { localizedPath } from '@/i18n/request';

export default async function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await verifySession();

  if (session.role !== 'ADMIN') {
    redirect(await localizedPath('/'));
  }

  // "Logged in as" shows the admin's email (else name), not the account id
  // (client, 2026-12-10: the shared salon login is info@). One indexed read per admin page; admin pages are
  // signed-in only, never crawled.
  const account = await prisma.user.findUnique({ where: { id: session.userId }, select: { name: true, email: true } });
  const displayName = account?.email || account?.name?.trim() || session.userId;

  return (
    // Admin pages are signed-in only (never public, never cached for
    // visitors), so every admin namespace ships once with the shell.
    <ClientMessages namespaces={['admin', 'adminSchedule', 'adminCatalog', 'adminContent', 'adminOps', 'adminStaff', 'pricing', 'errors', 'tiers', 'billing', 'customerRecords', 'depositRefund']}>
      <div className="min-h-screen bg-zinc-50 lg:flex">
        <AdminSidebar displayName={displayName} />
        <main className="min-w-0 flex-1 max-sm:[&_input:not([type=checkbox]):not([type=radio]):not([type=hidden])]:text-base max-sm:[&_select]:text-base max-sm:[&_textarea]:text-base">{children}</main>
      </div>
    </ClientMessages>
  );
}
