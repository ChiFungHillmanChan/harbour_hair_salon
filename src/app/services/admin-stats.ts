import 'server-only';
import type { Prisma } from '@prisma/client';
import prisma from '@/app/lib/prisma';
import { requireAdmin } from '@/app/lib/session';
import { ERASED_EMAIL_DOMAIN, PLACEHOLDER_EMAIL_DOMAIN } from '@/app/lib/walk-in-customer';
import { REFUND_STATUSES_COUNTED_AS_RETURNED } from './appointment-bill';
import { resolveSalonDateTime, salonDateKey } from './salon-time';
import { DEPOSIT_TAKEN_STATUSES } from './today-bill-input';

// The number boxes at the top of Admin → Today and Admin → Users (plan §6,
// owner decision Q6.1 2026-12-10). Admin-only and read when the page opens:
// no cron, no cache, nothing public (neon-budget.md).
//
// "Collected" is money by the day it moved, not by the booking's day:
//   online deposits Square took (CAPTURED, or KEPT on a cancelled booking), on
//   the day they were captured
//   − refunds that count as money back (REFUND_STATUSES_COUNTED_AS_RETURNED), on
//     the day they were asked for
//   + money taken in the salon that was not voided, on the day it was recorded
//     (with or without a booking: erasure unlinks it, the money stays counted).
// A refund of an earlier month's deposit can therefore make a month negative:
// that is what happened to the till, and the box says so rather than hide it.

export type MoneyEvent = { amountPence: number; at: Date };

export type SalonPeriodBounds = { todayStart: Date; tomorrowStart: Date; monthStart: Date };

/** Where today and this month begin in the salon (Europe/London, BST and GMT alike). */
export function salonPeriodBounds(now: Date): SalonPeriodBounds {
  const today = salonDateKey(now);
  // Calendar arithmetic at UTC noon, resolved in London afterwards, so a
  // 23- or 25-hour day still ends at the next London midnight.
  const next = new Date(`${today}T12:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return {
    todayStart: resolveSalonDateTime(today, '00:00').utc,
    tomorrowStart: resolveSalonDateTime(next.toISOString().slice(0, 10), '00:00').utc,
    monthStart: resolveSalonDateTime(`${today.slice(0, 7)}-01`, '00:00').utc,
  };
}

/** A positive whole number of pence, else 0: a corrupt row never moves a total. */
function pence(value: number): number {
  return Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function sumSince(events: readonly MoneyEvent[], from: Date, to: Date): number {
  return events
    .filter((event) => event.at.getTime() >= from.getTime() && event.at.getTime() < to.getTime())
    .reduce((sum, event) => sum + pence(event.amountPence), 0);
}

export type CollectedEvents = { deposits: readonly MoneyEvent[]; refunds: readonly MoneyEvent[]; salon: readonly MoneyEvent[] };

/** Net money collected this month and today from the events since the month began. */
export function collectedInPeriods(events: CollectedEvents, bounds: SalonPeriodBounds): { monthPence: number; todayPence: number } {
  const net = (from: Date, to: Date) =>
    sumSince(events.deposits, from, to) - sumSince(events.refunds, from, to) + sumSince(events.salon, from, to);
  return {
    monthPence: net(bounds.monthStart, bounds.tomorrowStart),
    todayPence: net(bounds.todayStart, bounds.tomorrowStart),
  };
}

/** All-time net: deposits taken − refunds counted as returned + salon payments not voided. */
export function collectedAllTime(sums: { depositsPence: number; refundsPence: number; salonPence: number }): number {
  return pence(sums.depositsPence) - pence(sums.refundsPence) + pence(sums.salonPence);
}

export type AdminStats = {
  registeredCustomers: number;
  newCustomersThisMonth: number;
  collected: { allTimePence: number; monthPence: number; todayPence: number };
};

/**
 * Registered customers: role USER, without the walk-in placeholders staff
 * create for people with no email (lib/walk-in-customer.ts) and without
 * erased accounts, whose address moves to erased.invalid (lib/customer-erasure.ts).
 */
const registeredCustomerWhere = {
  role: 'USER',
  NOT: [
    { email: { endsWith: `@${PLACEHOLDER_EMAIL_DOMAIN}` } },
    { email: { endsWith: `@${ERASED_EMAIL_DOMAIN}` } },
  ],
} satisfies Prisma.UserWhereInput;

export async function getAdminStats(now: Date = new Date()): Promise<AdminStats> {
  await requireAdmin();
  const bounds = salonPeriodBounds(now);
  const taken = { in: [...DEPOSIT_TAKEN_STATUSES] };
  const returned = { in: [...REFUND_STATUSES_COUNTED_AS_RETURNED] };
  const sinceMonth = { gte: bounds.monthStart };
  const [registered, newThisMonth, depositsAll, refundsAll, salonAll, deposits, refunds, salon] = await Promise.all([
    prisma.user.count({ where: registeredCustomerWhere }),
    prisma.user.count({ where: { ...registeredCustomerWhere, createdAt: sinceMonth } }),
    prisma.paymentAttempt.aggregate({ where: { status: taken }, _sum: { amountPence: true } }),
    prisma.paymentRefund.aggregate({ where: { status: returned }, _sum: { amountPence: true } }),
    prisma.appointmentPayment.aggregate({ where: { voidedAt: null }, _sum: { amountPence: true } }),
    prisma.paymentAttempt.findMany({ where: { status: taken, capturedAt: sinceMonth }, select: { amountPence: true, capturedAt: true } }),
    prisma.paymentRefund.findMany({ where: { status: returned, createdAt: sinceMonth }, select: { amountPence: true, createdAt: true } }),
    prisma.appointmentPayment.findMany({ where: { voidedAt: null, createdAt: sinceMonth }, select: { amountPence: true, createdAt: true } }),
  ]);
  const periods = collectedInPeriods({
    deposits: deposits.flatMap((row) => (row.capturedAt ? [{ amountPence: row.amountPence, at: row.capturedAt }] : [])),
    refunds: refunds.map((row) => ({ amountPence: row.amountPence, at: row.createdAt })),
    salon: salon.map((row) => ({ amountPence: row.amountPence, at: row.createdAt })),
  }, bounds);
  return {
    registeredCustomers: registered,
    newCustomersThisMonth: newThisMonth,
    collected: {
      allTimePence: collectedAllTime({
        depositsPence: depositsAll._sum.amountPence ?? 0,
        refundsPence: refundsAll._sum.amountPence ?? 0,
        salonPence: salonAll._sum.amountPence ?? 0,
      }),
      ...periods,
    },
  };
}
