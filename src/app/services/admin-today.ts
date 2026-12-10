import 'server-only';
import type { Prisma } from '@prisma/client';
import prisma from '@/app/lib/prisma';
import { requireAdmin } from '@/app/lib/session';
import { calendarBusyForDay } from '@/app/lib/calendar-busy-display';
import { parseDiaryStylistIds } from '@/app/lib/calendar-diary-display';
import { isCustomerTier, type CustomerTier } from '@/app/lib/customer-tier';
import { computeBill, SALON_PAYMENT_METHODS, type Bill, type SalonPaymentMethod } from './appointment-bill';
import { resolveAdminCalendarRange } from './admin-calendar-range';
import { busyKindOf } from './calendar-busy-kind';
import { todayBillInput, todayBillSelect } from './today-bill-input';

// Admin → Today (plan §2, owner decisions 2026-12-10): one salon day's
// bookings with what each costs, what has been paid and what is left to pay,
// and the money taken in the salon. Admin-only, read when the page opens: no
// cron, no polling, no cache (neon-budget.md). Every amount comes from
// computeBill (appointment-bill.ts); nothing here adds a bill up itself.

/** The statuses the day's list shows with money; PENDING requests are listed apart; CANCELLED never. */
export const TODAY_BILLED_STATUSES = ['CONFIRMED', 'COMPLETED'] as const;

const todayAppointmentSelect = {
  ...todayBillSelect,
  id: true, date: true, status: true, arrivedAt: true, durationAtBooking: true,
  user: { select: { id: true, name: true, phone: true, customerTier: true } },
  stylist: { select: { name: true } },
  service: { select: { name: true, duration: true } },
  payments: {
    select: { id: true, amountPence: true, method: true, note: true, createdAt: true, voidedAt: true, voidReason: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  },
} satisfies Prisma.AppointmentSelect;

export type TodayAppointmentRow = Prisma.AppointmentGetPayload<{ select: typeof todayAppointmentSelect }>;

/** The salon day asked for (YYYY-MM-DD, else today in London) and its UTC bounds, DST included. */
export function todayRange(date: string | string[] | undefined, now: Date = new Date()) {
  const { dateStr, range } = resolveAdminCalendarRange({ date, view: 'day' }, now);
  const step = (days: number) => {
    const day = new Date(`${dateStr}T12:00:00Z`);
    day.setUTCDate(day.getUTCDate() + days);
    return day.toISOString().slice(0, 10);
  };
  return { dateStr, range, previous: step(-1), next: step(1) };
}

export type TodayPayment = {
  id: string;
  amountPence: number;
  method: string;
  note: string | null;
  createdAt: string;
  voidedAt: string | null;
  voidReason: string | null;
};

export type TodayBooking = {
  id: string;
  start: string;
  durationMin: number;
  status: string;
  arrived: boolean;
  customer: { id: string; name: string | null; phone: string | null; tier: CustomerTier };
  stylist: string;
  service: string;
  bill: Bill;
  payments: TodayPayment[];
};

export function serializeTodayBooking(row: TodayAppointmentRow): TodayBooking {
  return {
    id: row.id,
    start: row.date.toISOString(),
    durationMin: row.durationAtBooking ?? row.service.duration,
    status: row.status,
    arrived: row.arrivedAt !== null,
    customer: {
      id: row.user.id, name: row.user.name, phone: row.user.phone,
      tier: isCustomerTier(row.user.customerTier) ? row.user.customerTier : 'NONE',
    },
    stylist: row.stylist.name,
    service: row.service.name,
    bill: computeBill(todayBillInput(row)),
    payments: row.payments.map((payment) => ({
      id: payment.id,
      amountPence: payment.amountPence,
      method: payment.method,
      note: payment.note,
      createdAt: payment.createdAt.toISOString(),
      voidedAt: payment.voidedAt?.toISOString() ?? null,
      voidReason: payment.voidReason,
    })),
  };
}

export type TodayTotals = {
  /** Sum of the known bills' due totals. */
  expectedPence: number;
  /** Online deposits (net of refunds) + salon payments not voided. */
  takenPence: number;
  /** Sum of what each booking still owes; an overpaid booking never offsets another's debt. */
  outstandingPence: number;
  depositsPence: number;
  byMethod: Record<SalonPaymentMethod, number>;
  /** Bookings whose price is not known: not in expected or outstanding. */
  unknownCount: number;
};

/** The day's totals over its CONFIRMED and COMPLETED bookings (by the booking's day, not the payment's). */
export function todayTotals(bookings: readonly Pick<TodayBooking, 'bill' | 'payments'>[]): TodayTotals {
  const byMethod = Object.fromEntries(SALON_PAYMENT_METHODS.map((method) => [method, 0])) as Record<SalonPaymentMethod, number>;
  const totals: TodayTotals = { expectedPence: 0, takenPence: 0, outstandingPence: 0, depositsPence: 0, byMethod, unknownCount: 0 };
  for (const { bill, payments } of bookings) {
    totals.takenPence += bill.paidTotalPence;
    totals.depositsPence += bill.depositNetPence;
    for (const payment of payments) {
      if (payment.voidedAt !== null) continue;
      const method = (SALON_PAYMENT_METHODS as readonly string[]).includes(payment.method) ? payment.method as SalonPaymentMethod : 'OTHER';
      byMethod[method] += payment.amountPence;
    }
    if (!bill.known) {
      totals.unknownCount += 1;
      continue;
    }
    totals.expectedPence += bill.dueTotalPence;
    totals.outstandingPence += Math.max(0, bill.leftToPayPence);
  }
  return totals;
}

export type OtherPlatformRow = {
  id: string;
  start: string;
  end: string;
  stylist: string | null;
  /** FRESHA / TREATWELL / another feed, or GOOGLE for an entry staff typed into the salon diary. */
  source: string;
  /** Only a diary entry's own title; a synced block's title is never stored (calendar-busy-kind.ts). */
  title: string | null;
};

type BusyRow = { id: string; source: string; summary: string | null; start: Date; end: Date; stylist: { name: string } };
type DiaryRow = { id: string; kind: string; title: string; stylistIdsJson: string; start: Date; end: Date; allDay: boolean };

/**
 * Bookings made on other platforms that day: grey rows without money. A
 * stylist's blocked time (lunch, holiday) and a block covering the whole
 * calendar day (a Fresha "Pause") are not customers, so they are left out;
 * so are the diary's leave and note entries and its all-day events.
 */
export function otherPlatformRows(dayKey: string, busy: readonly BusyRow[], diary: readonly DiaryRow[], stylistNames: ReadonlyMap<string, string>): OtherPlatformRow[] {
  const blocks = calendarBusyForDay(busy.map((row) => ({ ...row, start: row.start.toISOString(), end: row.end.toISOString() })), dayKey)
    .filter((row) => busyKindOf(row.summary) !== 'blocked' && !(row.startMin <= 0 && row.endMin >= 1440))
    .map((row) => ({ id: row.id, start: row.start, end: row.end, stylist: row.stylist.name, source: row.source, title: null }));
  const entries = diary
    .filter((row) => (row.kind === 'STYLIST' || row.kind === 'UNASSIGNED') && !row.allDay)
    .map((row) => ({
      id: row.id, start: row.start.toISOString(), end: row.end.toISOString(),
      stylist: parseDiaryStylistIds(row.stylistIdsJson).map((id) => stylistNames.get(id)).filter(Boolean).join(', ') || null,
      source: 'GOOGLE', title: row.title,
    }));
  return [...blocks, ...entries].sort((a, b) => a.start.localeCompare(b.start) || a.id.localeCompare(b.id));
}

export async function getAdminTodayData(date: string | string[] | undefined, now: Date = new Date()) {
  await requireAdmin();
  const { dateStr, range, previous, next } = todayRange(date, now);
  const [rows, pendingRows, busy, diary, stylists] = await Promise.all([
    prisma.appointment.findMany({
      where: { date: range, status: { in: [...TODAY_BILLED_STATUSES] } },
      select: todayAppointmentSelect,
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    }),
    prisma.appointment.findMany({
      where: { date: range, status: 'PENDING' },
      select: {
        id: true, date: true,
        user: { select: { name: true, customerTier: true } },
        stylist: { select: { name: true } },
        service: { select: { name: true } },
      },
      orderBy: [{ date: 'asc' }, { id: 'asc' }],
    }),
    // Google's own busy time arrives as the diary entries below (as on the schedule).
    prisma.externalBusyBlock.findMany({
      where: { source: { not: 'GOOGLE' }, start: { lt: range.lt }, end: { gt: range.gte } },
      select: { id: true, source: true, summary: true, start: true, end: true, stylist: { select: { name: true } } },
    }),
    prisma.googleDiaryEntry.findMany({
      where: { start: { lt: range.lt }, end: { gt: range.gte } },
      select: { id: true, kind: true, title: true, stylistIdsJson: true, start: true, end: true, allDay: true },
    }),
    prisma.stylist.findMany({ select: { id: true, name: true } }),
  ]);
  const bookings = rows.map(serializeTodayBooking);
  return {
    dateStr, previous, next,
    bookings,
    totals: todayTotals(bookings),
    pending: pendingRows.map((row) => ({
      id: row.id, start: row.date.toISOString(),
      customer: row.user.name,
      tier: isCustomerTier(row.user.customerTier) ? row.user.customerTier : 'NONE' as CustomerTier,
      stylist: row.stylist.name, service: row.service.name,
    })),
    otherPlatforms: otherPlatformRows(dateStr, busy, diary, new Map(stylists.map((row) => [row.id, row.name]))),
  };
}

export type AdminTodayData = Awaited<ReturnType<typeof getAdminTodayData>>;
