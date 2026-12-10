import 'server-only';
import type { Prisma, PrismaClient } from '@prisma/client';
import { ERASED_EMAIL_DOMAIN, PLACEHOLDER_EMAIL_DOMAIN, isPlaceholderEmail } from '@/app/lib/walk-in-customer';
import { isErasedEmail } from '@/app/lib/customer-erasure';
import { isCustomerTier, type CustomerTier } from '@/app/lib/customer-tier';
import type { Bill } from './appointment-bill';
import { appointmentBillSelect, billFromAppointment } from './customer-bill-loader';

// Admin → Customers (plan §4): the list, a customer's record (contact, tier,
// visits, total spent, notes, consent and the timeline of visits with their
// treatment records and photos), and the one-line summary in the booking
// dialog. Staff only: every caller checks the admin session first. An erased
// account (actions/admin-erasure.ts) is never shown.

type Db = Pick<PrismaClient, 'user' | 'appointment' | 'treatmentRecord'>;
const database = async (db?: Db): Promise<Db> => db ?? (await import('@/app/lib/prisma')).default;

export const CUSTOMER_PAGE_SIZE = 25;

/** A visit: a COMPLETED booking, or a treatment record staff wrote without one (e.g. a Fresha customer). */
const VISIT_STATUS = 'COMPLETED';

/** Never an erased account; a walk-in's synthetic address is never what a search matches (as searchAdminCustomers). */
export function customerSearchWhere(q: string, provider: string): Prisma.UserWhereInput {
  const matches = provider === 'postgresql' ? { contains: q, mode: 'insensitive' as const } : { contains: q };
  return {
    role: 'USER',
    NOT: { email: { endsWith: `@${ERASED_EMAIL_DOMAIN}` } },
    ...(q ? {
      OR: [
        { name: matches },
        { phone: matches },
        { AND: [{ email: matches }, { NOT: { email: { endsWith: `@${PLACEHOLDER_EMAIL_DOMAIN}` } } }] },
      ],
    } : {}),
  };
}

export async function loadCustomerList(input: { q: string; page: number; provider: string }, db?: Db) {
  const rows = await (await database(db)).user.findMany({
    where: customerSearchWhere(input.q, input.provider),
    select: { id: true, name: true, email: true, phone: true, customerTier: true, createdAt: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: CUSTOMER_PAGE_SIZE + 1,
    skip: (input.page - 1) * CUSTOMER_PAGE_SIZE,
  });
  return {
    rows: rows.slice(0, CUSTOMER_PAGE_SIZE).map((row) => ({ ...row, email: isPlaceholderEmail(row.email) ? null : row.email, tier: tierOf(row.customerTier) })),
    hasMore: rows.length > CUSTOMER_PAGE_SIZE,
  };
}

function tierOf(value: string): CustomerTier {
  return isCustomerTier(value) ? value : 'NONE';
}

export type VisitStats = {
  firstVisit: Date | null;
  lastVisit: Date | null;
  visits: number;
  /** computeBill's dueTotal over COMPLETED bookings whose price is known. */
  totalSpentPence: number;
  /** COMPLETED bookings left out of the total because their price was never recorded. */
  unpricedVisits: number;
};

export function visitStats(appointments: { date: Date; status: string; bill: Bill }[], unlinkedRecordDates: Date[]): VisitStats {
  const completed = appointments.filter((row) => row.status === VISIT_STATUS);
  const dates = [...completed.map((row) => row.date), ...unlinkedRecordDates].sort((a, b) => a.getTime() - b.getTime());
  return {
    firstVisit: dates[0] ?? null,
    lastVisit: dates.at(-1) ?? null,
    visits: dates.length,
    totalSpentPence: completed.filter((row) => row.bill.known).reduce((sum, row) => sum + row.bill.dueTotalPence, 0),
    unpricedVisits: completed.filter((row) => !row.bill.known).length,
  };
}

const recordSelect = {
  id: true, appointmentId: true, stylistId: true, date: true, summary: true, formula: true, notes: true, createdAt: true,
  stylist: { select: { name: true } },
  media: {
    where: { deletedAt: null, status: 'READY' },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: { id: true, kind: true, mimeType: true, storageKey: true, bytes: true, durationSec: true },
  },
} satisfies Prisma.TreatmentRecordSelect;

export type TreatmentRecordView = Prisma.TreatmentRecordGetPayload<{ select: typeof recordSelect }>;

export type AppointmentView = {
  id: string;
  date: Date;
  status: string;
  stylistName: string;
  serviceName: string;
  bill: Bill;
};

export type TimelineEntry =
  | { kind: 'appointment'; date: Date; appointment: AppointmentView; records: TreatmentRecordView[] }
  | { kind: 'record'; date: Date; record: TreatmentRecordView };

export async function loadCustomerProfile(userId: string, db?: Db) {
  const client = await database(db);
  const user = await client.user.findUnique({
    where: { id: userId },
    select: { id: true, name: true, email: true, phone: true, role: true, customerTier: true, mediaConsentAt: true, customerNotes: true, createdAt: true },
  });
  if (!user || user.role !== 'USER' || isErasedEmail(user.email)) return null;

  const [appointmentRows, records] = await Promise.all([
    client.appointment.findMany({
      where: { userId },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
      select: { id: true, date: true, status: true, stylist: { select: { name: true } }, ...appointmentBillSelect },
    }),
    client.treatmentRecord.findMany({ where: { userId }, orderBy: [{ date: 'desc' }, { id: 'desc' }], select: recordSelect }),
  ]);
  const appointments: AppointmentView[] = appointmentRows.map((row) => ({
    id: row.id, date: row.date, status: row.status, stylistName: row.stylist.name, serviceName: row.service.name, bill: billFromAppointment(row),
  }));
  const byAppointment = new Map<string, TreatmentRecordView[]>();
  const unlinked: TreatmentRecordView[] = [];
  const known = new Set(appointments.map((row) => row.id));
  for (const record of records) {
    if (record.appointmentId && known.has(record.appointmentId)) byAppointment.set(record.appointmentId, [...(byAppointment.get(record.appointmentId) ?? []), record]);
    else unlinked.push(record);
  }
  const timeline: TimelineEntry[] = [
    ...appointments.map((appointment) => ({ kind: 'appointment' as const, date: appointment.date, appointment, records: byAppointment.get(appointment.id) ?? [] })),
    ...unlinked.map((record) => ({ kind: 'record' as const, date: record.date, record })),
  ].sort((a, b) => b.date.getTime() - a.date.getTime());

  return {
    customer: {
      id: user.id, name: user.name, phone: user.phone, createdAt: user.createdAt,
      email: isPlaceholderEmail(user.email) ? null : user.email,
      tier: tierOf(user.customerTier), mediaConsentAt: user.mediaConsentAt, notes: user.customerNotes ?? '',
    },
    stats: visitStats(appointments, unlinked.map((record) => record.date)),
    timeline,
    /** The bookings a new treatment record can be linked to, newest first. */
    appointmentOptions: appointments.filter((row) => row.status !== 'CANCELLED').slice(0, 50).map(({ id, date, serviceName, stylistName }) => ({ id, date, serviceName, stylistName })),
  };
}

export type CustomerProfile = NonNullable<Awaited<ReturnType<typeof loadCustomerProfile>>>;

const photoCountSelect = { media: { where: { deletedAt: null, status: 'READY', kind: 'PHOTO' }, select: { id: true } } } satisfies Prisma.TreatmentRecordSelect;

export type AppointmentRecordSummary = {
  customerId: string;
  last: { date: Date; stylistName: string | null; serviceName: string | null; photos: number } | null;
};

/**
 * The booking dialog's line: "Last visit: <date> <stylist> <service> · N photos".
 * The last visit before this booking's own start: a COMPLETED booking or a
 * treatment record without one, whichever is later. Null for a booking whose
 * customer is erased (or an administrator).
 */
export async function loadAppointmentRecordSummary(appointmentId: string, db?: Db): Promise<AppointmentRecordSummary | null> {
  const client = await database(db);
  const appointment = await client.appointment.findUnique({
    where: { id: appointmentId },
    select: { date: true, userId: true, user: { select: { role: true, email: true } } },
  });
  if (!appointment || appointment.user.role !== 'USER' || isErasedEmail(appointment.user.email)) return null;
  const before = { lt: appointment.date };
  const [visit, record] = await Promise.all([
    client.appointment.findFirst({
      where: { userId: appointment.userId, status: VISIT_STATUS, date: before, NOT: { id: appointmentId } },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
      select: { date: true, stylist: { select: { name: true } }, service: { select: { name: true } }, treatmentRecords: { select: photoCountSelect } },
    }),
    client.treatmentRecord.findFirst({
      where: { userId: appointment.userId, appointmentId: null, date: before },
      orderBy: [{ date: 'desc' }, { id: 'desc' }],
      select: { date: true, summary: true, stylist: { select: { name: true } }, ...photoCountSelect },
    }),
  ]);
  const photos = (records: { media: unknown[] }[]) => records.reduce((sum, row) => sum + row.media.length, 0);
  if (record && (!visit || record.date > visit.date)) {
    return { customerId: appointment.userId, last: { date: record.date, stylistName: record.stylist?.name ?? null, serviceName: record.summary, photos: photos([record]) } };
  }
  if (visit) {
    return { customerId: appointment.userId, last: { date: visit.date, stylistName: visit.stylist.name, serviceName: visit.service.name, photos: photos(visit.treatmentRecords) } };
  }
  return { customerId: appointment.userId, last: null };
}
