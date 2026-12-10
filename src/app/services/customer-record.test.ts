import test from 'node:test';
import assert from 'node:assert/strict';
import { erasedEmailFor } from '../lib/customer-erasure';
import { placeholderEmailFor } from '../lib/walk-in-customer';
import { matchesWhere } from '../../test/prisma-where';
import { customerSearchWhere, loadAppointmentRecordSummary, loadCustomerProfile } from './customer-record';

// The customer record's loaders (services/customer-record.ts): visits, total
// spent through computeBill, the timeline, the dialog's one-line summary.

type Row = Record<string, unknown> & { id: string };

const appointment = (id: string, date: string, status: string, extra: Partial<Row> = {}): Row => ({
  id, userId: 'amy', date: new Date(date), status, priceAtBooking: '40.00', tierDiscountPercent: null, consultationCreditPence: null,
  stylist: { name: 'Ivan' }, service: { name: 'Haircut' }, items: [], payments: [], paymentAttempt: null, treatmentRecords: [], ...extra,
});

function fixture() {
  const users: Row[] = [
    { id: 'amy', role: 'USER', email: 'amy@example.test', name: 'Amy', phone: '07700', customerTier: 'VIP1', mediaConsentAt: null, customerNotes: null, createdAt: new Date('2025-01-01') },
    { id: 'walk', role: 'USER', email: placeholderEmailFor('walk'), name: 'Walk In', phone: null, customerTier: 'NONE', mediaConsentAt: null, customerNotes: null, createdAt: new Date('2025-01-01') },
    { id: 'gone', role: 'USER', email: erasedEmailFor('gone'), name: 'Erased', phone: null, customerTier: 'NONE', mediaConsentAt: null, customerNotes: null, createdAt: new Date('2025-01-01') },
    { id: 'owner', role: 'ADMIN', email: 'owner@example.test' },
  ];
  const appointments: Row[] = [
    appointment('a1', '2026-01-10T10:00:00Z', 'COMPLETED'),
    // £60 booked, £10 staff adjustment, VIP 10% on £60 = £6 → £64 due.
    appointment('a2', '2026-06-10T10:00:00Z', 'COMPLETED', {
      priceAtBooking: '60.00', tierDiscountPercent: 10,
      items: [{ id: 'i1', kind: 'ADJUSTMENT', label: 'Long hair', labelZh: null, pricePence: 1000, durationMin: 0, removedAt: null }],
      paymentAttempt: { status: 'CAPTURED', amountPence: 2000, refunds: [] },
      payments: [{ amountPence: 4400, voidedAt: null }],
      treatmentRecords: [{ media: [{ id: 'p1' }, { id: 'p2' }] }],
    }),
    appointment('a3', '2026-08-10T10:00:00Z', 'COMPLETED', { priceAtBooking: null }),
    appointment('a4', '2026-09-10T10:00:00Z', 'CANCELLED'),
    appointment('a5', '2027-01-10T10:00:00Z', 'CONFIRMED'),
  ];
  const records: Row[] = [
    { id: 'r1', userId: 'amy', appointmentId: 'a2', stylistId: null, stylist: null, date: new Date('2026-06-10T12:00:00Z'), summary: 'Colour', formula: '6.1', notes: null, createdAt: new Date(), media: [] },
    { id: 'r2', userId: 'amy', appointmentId: null, stylistId: null, stylist: { name: 'Lox' }, date: new Date('2026-11-01T12:00:00Z'), summary: 'Fresha visit', formula: null, notes: null, createdAt: new Date(), media: [{ id: 'p3' }] },
  ];
  const byDateDesc = (a: Row, b: Row) => (b.date as Date).getTime() - (a.date as Date).getTime();
  const where = (rows: Row[], filter: Record<string, unknown>) => rows.filter((row) => matchesWhere(row, filter));
  const db = {
    user: { findUnique: async ({ where: w }: { where: { id: string } }) => users.find((row) => row.id === w.id) ?? null },
    appointment: {
      findMany: async ({ where: w }: { where: Record<string, unknown> }) => where(appointments, w).sort(byDateDesc),
      findUnique: async ({ where: w }: { where: { id: string } }) => {
        const row = appointments.find((item) => item.id === w.id);
        return row ? { ...row, user: users.find((user) => user.id === row.userId) } : null;
      },
      findFirst: async ({ where: w }: { where: Record<string, unknown> }) => where(appointments, w).sort(byDateDesc)[0] ?? null,
    },
    treatmentRecord: {
      findMany: async ({ where: w }: { where: Record<string, unknown> }) => where(records, w).sort(byDateDesc),
      findFirst: async ({ where: w }: { where: Record<string, unknown> }) => where(records, w).sort(byDateDesc)[0] ?? null,
    },
  };
  return { db: db as never, users, appointments, records };
}

test('an erased account, an administrator or an unknown id has no record', async () => {
  const { db } = fixture();
  for (const id of ['gone', 'owner', 'nobody']) assert.equal(await loadCustomerProfile(id, db), null, id);
});

test('visits, first/last visit and total spent come from COMPLETED bookings (computeBill) and unlinked records', async () => {
  const { db } = fixture();
  const profile = (await loadCustomerProfile('amy', db))!;
  assert.equal(profile.customer.tier, 'VIP1');
  assert.equal(profile.stats.visits, 4, 'three completed bookings and one record without a booking');
  assert.deepEqual(profile.stats.firstVisit, new Date('2026-01-10T10:00:00Z'));
  assert.deepEqual(profile.stats.lastVisit, new Date('2026-11-01T12:00:00Z'));
  assert.equal(profile.stats.totalSpentPence, 4000 + 6400, 'a1 £40 + a2 £64; the cancelled and the upcoming bookings do not count');
  assert.equal(profile.stats.unpricedVisits, 1, 'a3 has no recorded price');
});

test('the timeline: newest first, records under their booking, unlinked records on their own', async () => {
  const { db } = fixture();
  const profile = (await loadCustomerProfile('amy', db))!;
  assert.deepEqual(profile.timeline.map((entry) => (entry.kind === 'appointment' ? entry.appointment.id : entry.record.id)), ['a5', 'r2', 'a4', 'a3', 'a2', 'a1']);
  const a2 = profile.timeline.find((entry) => entry.kind === 'appointment' && entry.appointment.id === 'a2');
  assert.ok(a2 && a2.kind === 'appointment');
  assert.deepEqual(a2.records.map((record) => record.id), ['r1']);
  assert.equal(a2.appointment.bill.dueTotalPence, 6400);
  assert.equal(a2.appointment.bill.paidTotalPence, 6400, '£20 deposit + £44 in the salon');
  assert.deepEqual(profile.appointmentOptions.map((row) => row.id), ['a5', 'a3', 'a2', 'a1'], 'a cancelled booking is not offered for a new record');
});

test('a walk-in’s placeholder address is never shown', async () => {
  const { db } = fixture();
  assert.equal((await loadCustomerProfile('walk', db))!.customer.email, null);
});

test('the dialog summary: the last visit before this booking, by booking or unlinked record, with its photo count', async () => {
  const { db, records } = fixture();
  assert.deepEqual(await loadAppointmentRecordSummary('a5', db), {
    customerId: 'amy', last: { date: new Date('2026-11-01T12:00:00Z'), stylistName: 'Lox', serviceName: 'Fresha visit', photos: 1 },
  }, 'the unlinked record is later than the last completed booking');
  records.splice(records.findIndex((row) => row.id === 'r2'), 1);
  assert.deepEqual(await loadAppointmentRecordSummary('a5', db), {
    customerId: 'amy', last: { date: new Date('2026-08-10T10:00:00Z'), stylistName: 'Ivan', serviceName: 'Haircut', photos: 0 },
  });
  assert.deepEqual(await loadAppointmentRecordSummary('a3', db), {
    customerId: 'amy', last: { date: new Date('2026-06-10T10:00:00Z'), stylistName: 'Ivan', serviceName: 'Haircut', photos: 2 },
  }, 'before a3: a2, with its two photos');
  assert.deepEqual(await loadAppointmentRecordSummary('a1', db), { customerId: 'amy', last: null });
  assert.equal(await loadAppointmentRecordSummary('missing', db), null);
});

test('search: never an erased account; a placeholder address is not a match, names and phones are', () => {
  const rows = [
    { role: 'USER', name: 'Ada', email: placeholderEmailFor('ada'), phone: '07700900123' },
    { role: 'USER', name: 'Erased', email: erasedEmailFor('x'), phone: null },
    { role: 'ADMIN', name: 'Ada Admin', email: 'a@example.test', phone: null },
  ];
  const match = (q: string) => rows.filter((row) => matchesWhere(row, customerSearchWhere(q, 'postgresql') as Record<string, unknown>)).map((row) => row.name);
  assert.deepEqual(match('ADA'), ['Ada']);
  assert.deepEqual(match('walk-in'), []);
  assert.deepEqual(match('0900123'), ['Ada']);
  assert.deepEqual(match(''), ['Ada'], 'no search: every customer except erased ones');
});
