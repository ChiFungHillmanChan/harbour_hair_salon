'use server';

import { revalidatePath } from 'next/cache';
import prisma from '@/app/lib/prisma';
import { verifySession } from '@/app/lib/session';
import { appendAuditEvent } from '@/app/lib/audit';
import { isErasedEmail } from '@/app/lib/customer-erasure';
import { isCustomerTier, type CustomerTier } from '@/app/lib/customer-tier';
import { revalidateAllLocales } from '@/i18n/revalidate';
import { getActionT } from '@/i18n/request';

export type SetCustomerTierResult = { success: true; tier: CustomerTier } | { success: false; error: string };

type Refusal = 'NOT_FOUND' | 'NOT_CUSTOMER' | 'ERASED' | 'STALE';

/** The same bound the admin actions put on ids sent by the browser (cuid / uuid). */
const USER_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * Set a customer's tier from Admin → Users (owner decisions 2026-12-10,
 * lib/customer-tier.ts). Administrators only; the customer can never change
 * their own (no customer action writes customerTier). Every customer can have
 * one — Google, email sign-up or a walk-in staff entered — but never an
 * administrator or an erased account. Stamped with who and when, audited
 * `USER.TIER_CHANGED` with the old and new tier. Existing bookings keep the
 * tier they were made at (Appointment.tierAtBooking): only new quotes see it.
 */
export async function setCustomerTier(userId: string, tier: string): Promise<SetCustomerTierResult> {
  const t = await getActionT('tiers');
  const refuse = (code: Refusal | 'UNAUTHORIZED' | 'INVALID' | 'FAILED'): SetCustomerTierResult =>
    ({ success: false, error: t.dynamic(`errors.${code}`, undefined, t('errors.FAILED')) });
  const session = await verifySession();
  if (session.role !== 'ADMIN') return refuse('UNAUTHORIZED');
  if (typeof userId !== 'string' || !USER_ID.test(userId) || !isCustomerTier(tier)) return refuse('INVALID');

  let outcome: Refusal | 'CHANGED' | 'UNCHANGED';
  try {
    outcome = await prisma.$transaction(async (tx) => {
      const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, role: true, email: true, customerTier: true } });
      if (!user) return 'NOT_FOUND';
      if (user.role !== 'USER') return 'NOT_CUSTOMER';
      if (isErasedEmail(user.email)) return 'ERASED';
      if (user.customerTier === tier) return 'UNCHANGED';
      // Only from the tier this admin saw: two admins changing it at once
      // cannot silently overwrite each other (or the audit's "from").
      const changed = await tx.user.updateMany({
        where: { id: userId, role: 'USER', customerTier: user.customerTier },
        data: { customerTier: tier, customerTierSetAt: new Date(), customerTierSetById: session.userId },
      });
      if (changed.count !== 1) return 'STALE';
      await appendAuditEvent({
        actorUserId: session.userId, action: 'USER.TIER_CHANGED', targetType: 'User', targetId: userId,
        metadata: { from: user.customerTier, to: tier },
      }, tx);
      return 'CHANGED';
    });
  } catch (error) {
    console.error('setCustomerTier failed', { userId }, error);
    return refuse('FAILED');
  }
  if (outcome !== 'CHANGED' && outcome !== 'UNCHANGED') return refuse(outcome);
  if (outcome === 'CHANGED') {
    revalidateAllLocales(revalidatePath, '/admin/customers');
    // The schedule's tier badges.
    revalidateAllLocales(revalidatePath, '/admin');
  }
  return { success: true, tier };
}
