import type { Prisma } from '@prisma/client';
import { ERASED_EMAIL_DOMAIN, PLACEHOLDER_EMAIL_DOMAIN } from '@/app/lib/walk-in-customer';
import { isCustomerTier, type CustomerTier } from '@/app/lib/customer-tier';

// Admin → Customers' list (owner decision 2026-12-10; moved from Admin → Users the same day): EVERY customer —
// Google, email sign-up and walk-ins staff entered — so any of them can be
// given a tier, not only Google accounts as before. Erased accounts are never
// listed (actions/admin-erasure.ts moves their address to ERASED_EMAIL_DOMAIN).
// Pure apart from loadAdminCustomers, which takes its client.

// One filter per tier (client, 2026-12-10), in place of a single "Has a tier".
export const CUSTOMER_FILTERS = ['ALL', 'GOOGLE', 'EMAIL', 'WALK_IN', 'VIP1', 'VIP2', 'CLOSE'] as const;
export type CustomerFilter = (typeof CUSTOMER_FILTERS)[number];
export type CustomerKind = 'GOOGLE' | 'EMAIL' | 'WALK_IN';

/** The `?kind=` search parameter, ALL for anything else. */
export function customerFilterFrom(value: string | string[] | undefined): CustomerFilter {
  const text = Array.isArray(value) ? value[0] : value;
  return (CUSTOMER_FILTERS as readonly string[]).includes(text ?? '') ? (text as CustomerFilter) : 'ALL';
}

/** Google-linked, a walk-in staff entered with no address (placeholder), or an email account. */
export function customerKind(row: { email: string; googleLinked: boolean }): CustomerKind {
  if (row.googleLinked) return 'GOOGLE';
  return row.email.toLowerCase().endsWith(`@${PLACEHOLDER_EMAIL_DOMAIN}`) ? 'WALK_IN' : 'EMAIL';
}

const GOOGLE = { provider: 'google' } as const;

/**
 * Customers only (role USER), never an erased account, narrowed by the filter
 * and a search over name, address and phone. `mode` is Postgres-only; SQLite's
 * LIKE already ignores ASCII case. Addresses are stored lower-case.
 */
export function customerListWhere(filter: CustomerFilter, q: string, provider: string): Prisma.UserWhereInput {
  const and: Prisma.UserWhereInput[] = [
    { role: 'USER' },
    { NOT: { email: { endsWith: `@${ERASED_EMAIL_DOMAIN}` } } },
  ];
  if (q) {
    const name = provider === 'postgresql' ? { contains: q, mode: 'insensitive' as const } : { contains: q };
    and.push({ OR: [{ name }, { email: { contains: q.toLowerCase() } }, { phone: { contains: q } }] });
  }
  if (filter === 'GOOGLE') and.push({ oauthAccounts: { some: GOOGLE } });
  if (filter === 'EMAIL') and.push({ oauthAccounts: { none: GOOGLE } }, { NOT: { email: { endsWith: `@${PLACEHOLDER_EMAIL_DOMAIN}` } } });
  if (filter === 'WALK_IN') and.push({ oauthAccounts: { none: GOOGLE } }, { email: { endsWith: `@${PLACEHOLDER_EMAIL_DOMAIN}` } });
  if (filter === 'VIP1' || filter === 'VIP2' || filter === 'CLOSE') and.push({ customerTier: filter });
  return { AND: and };
}

export const CUSTOMER_PAGE_SIZE = 25;

export type AdminCustomerRow = {
  id: string;
  name: string | null;
  email: string;
  phone: string | null;
  kind: CustomerKind;
  tier: CustomerTier;
};

/** One page of customers, newest first; `hasMore` when another page follows. */
export async function loadAdminCustomers(
  db: Pick<Prisma.TransactionClient, 'user'>,
  input: { filter: CustomerFilter; q: string; page: number; provider: string },
): Promise<{ rows: AdminCustomerRow[]; hasMore: boolean }> {
  const found = await db.user.findMany({
    where: customerListWhere(input.filter, input.q, input.provider),
    select: { id: true, name: true, email: true, phone: true, customerTier: true, oauthAccounts: { where: GOOGLE, select: { id: true } } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: CUSTOMER_PAGE_SIZE + 1,
    skip: (input.page - 1) * CUSTOMER_PAGE_SIZE,
  });
  return {
    rows: found.slice(0, CUSTOMER_PAGE_SIZE).map((row) => ({
      id: row.id,
      name: row.name,
      email: row.email,
      phone: row.phone,
      kind: customerKind({ email: row.email, googleLinked: row.oauthAccounts.length > 0 }),
      tier: isCustomerTier(row.customerTier) ? row.customerTier : 'NONE',
    })),
    hasMore: found.length > CUSTOMER_PAGE_SIZE,
  };
}
