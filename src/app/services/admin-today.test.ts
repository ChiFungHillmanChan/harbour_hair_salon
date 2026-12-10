import test from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';

// Admin → Today (plan §2): which bookings a salon day holds (London's day,
// BST and GMT alike), their bills, the day's totals, and the other platforms'
// bookings as grey rows.

type Row = Record<string, unknown>;

function load(db: Row = {}, role = 'ADMIN') {
  return loadServerModule<typeof import('./admin-today')>('src/app/services/admin-today.ts', {
    '@/app/lib/prisma': db,
    '@/app/lib/session': {
      requireAdmin: async () => {
        if (role !== 'ADMIN') throw new Error('NEXT_REDIRECT');
        return { userId: 'admin-1', role };
      },
    },
  });
}

test('the day asked for, bounded by London midnights: 24 hours in GMT and BST, 23 and 25 on the clock changes', () => {
  const { todayRange } = load();
  const hours = (range: { gte: Date; lt: Date }) => (range.lt.getTime() - range.gte.getTime()) / 3_600_000;

  const winter = todayRange('2026-12-10');
  assert.deepEqual(winter.range, { gte: new Date('2026-12-10T00:00:00Z'), lt: new Date('2026-12-11T00:00:00Z') });
  assert.equal(winter.previous, '2026-12-09');
  assert.equal(winter.next, '2026-12-11');

  const summer = todayRange('2026-07-15');
  assert.deepEqual(summer.range, { gte: new Date('2026-07-14T23:00:00Z'), lt: new Date('2026-07-15T23:00:00Z') });

  const forward = todayRange('2026-03-29');
  assert.deepEqual(forward.range, { gte: new Date('2026-03-29T00:00:00Z'), lt: new Date('2026-03-29T23:00:00Z') });
  assert.equal(hours(forward.range), 23);

  const back = todayRange('2026-10-25');
  assert.deepEqual(back.range, { gte: new Date('2026-10-24T23:00:00Z'), lt: new Date('2026-10-26T00:00:00Z') });
  assert.equal(hours(back.range), 25);

  // Month and year edges.
  assert.equal(todayRange('2026-03-01').previous, '2026-02-28');
  assert.equal(todayRange('2026-12-31').next, '2027-01-01');

  // Nothing or nonsense: today in London (23:30 UTC in July is already tomorrow there).
  const now = new Date('2026-07-31T23:30:00Z');
  for (const date of [undefined, '', 'yesterday', '2026-02-30', ['2026-12-10']]) {
    assert.equal(todayRange(date, now).dateStr, '2026-08-01', String(date));
  }
});

type Bill = import('./appointment-bill').Bill;
const bill = (overrides: Partial<Bill>): Bill => ({
  lines: [], known: true, itemsTotalPence: 0, tierDiscountPence: 0, creditPence: 0, dueTotalPence: 0,
  depositNetPence: 0, paidInSalonPence: 0, paidTotalPence: 0, leftToPayPence: 0, ...overrides,
});
const payment = (amountPence: number, method: string, voided = false) => ({
  id: `${method}-${amountPence}`, amountPence, method, note: null, createdAt: '2026-12-10T12:00:00.000Z',
  voidedAt: voided ? '2026-12-10T13:00:00.000Z' : null, voidReason: voided ? 'typo' : null,
});

test('day totals: expected, taken and outstanding, and the salon payments by method', () => {
  const { todayTotals } = load();
  const totals = todayTotals([
    // Owes 2500 after a 2000 deposit and 1000 in cash.
    { bill: bill({ dueTotalPence: 5500, depositNetPence: 2000, paidInSalonPence: 1000, paidTotalPence: 3000, leftToPayPence: 2500 }), payments: [payment(1000, 'CASH'), payment(9999, 'CASH', true)] },
    // Overpaid by 500: never offsets the debt above.
    { bill: bill({ dueTotalPence: 3000, paidInSalonPence: 3500, paidTotalPence: 3500, leftToPayPence: -500 }), payments: [payment(3500, 'CARD_TERMINAL')] },
    // Price unknown: its money is taken, but it is in neither expected nor outstanding.
    { bill: bill({ known: false, paidInSalonPence: 700, paidTotalPence: 700 }), payments: [payment(700, 'BANK_TRANSFER'), payment(1, 'SOMETHING_ELSE')] },
  ]);
  assert.deepEqual(totals, {
    expectedPence: 8500,
    takenPence: 7200,
    outstandingPence: 2500,
    depositsPence: 2000,
    byMethod: { CASH: 1000, CARD_TERMINAL: 3500, BANK_TRANSFER: 700, OTHER: 1 },
    unknownCount: 1,
  });
  assert.deepEqual(todayTotals([]).byMethod, { CASH: 0, CARD_TERMINAL: 0, BANK_TRANSFER: 0, OTHER: 0 });
});

test('other platforms: customer bookings only, clipped to the day, as grey rows', () => {
  const { otherPlatformRows } = load();
  const at = (iso: string) => new Date(iso);
  const rows = otherPlatformRows('2026-12-10', [
    { id: 'fresha-booking', source: 'FRESHA', summary: 'Fresha Appointment', start: at('2026-12-10T11:00:00Z'), end: at('2026-12-10T12:00:00Z'), stylist: { name: 'Ivan' } },
    { id: 'treatwell', source: 'TREATWELL', summary: null, start: at('2026-12-10T09:00:00Z'), end: at('2026-12-10T10:00:00Z'), stylist: { name: 'Lox' } },
    { id: 'lunch', source: 'FRESHA', summary: 'Fresha Blocked Time', start: at('2026-12-10T13:00:00Z'), end: at('2026-12-10T14:00:00Z'), stylist: { name: 'Ivan' } },
    { id: 'pause', source: 'FRESHA', summary: null, start: at('2026-12-10T00:00:00Z'), end: at('2026-12-11T00:00:00Z'), stylist: { name: 'Funky' } },
    { id: 'yesterday', source: 'FRESHA', summary: null, start: at('2026-12-09T11:00:00Z'), end: at('2026-12-09T12:00:00Z'), stylist: { name: 'Funky' } },
  ], [
    { id: 'tw-copy', kind: 'STYLIST', title: 'TW Mei', stylistIdsJson: '["s-funky","s-gone"]', start: at('2026-12-10T10:00:00Z'), end: at('2026-12-10T11:00:00Z'), allDay: false },
    { id: 'walk-in', kind: 'UNASSIGNED', title: 'Walk-in', stylistIdsJson: '[]', start: at('2026-12-10T15:00:00Z'), end: at('2026-12-10T15:30:00Z'), allDay: false },
    { id: 'leave', kind: 'LEAVE', title: 'Holiday', stylistIdsJson: '["s-funky"]', start: at('2026-12-10T09:00:00Z'), end: at('2026-12-10T17:00:00Z'), allDay: false },
    { id: 'note', kind: 'NOTE', title: 'Delivery', stylistIdsJson: '[]', start: at('2026-12-10T09:00:00Z'), end: at('2026-12-10T09:15:00Z'), allDay: false },
    { id: 'all-day', kind: 'STYLIST', title: 'Course', stylistIdsJson: '["s-funky"]', start: at('2026-12-10T00:00:00Z'), end: at('2026-12-11T00:00:00Z'), allDay: true },
  ], new Map([['s-funky', 'Funky']]));
  assert.deepEqual(rows.map((row) => [row.id, row.source, row.stylist, row.title]), [
    ['treatwell', 'TREATWELL', 'Lox', null],
    ['tw-copy', 'GOOGLE', 'Funky', 'TW Mei'],
    ['fresha-booking', 'FRESHA', 'Ivan', null],
    ['walk-in', 'GOOGLE', null, 'Walk-in'],
  ]);
});

test('getAdminTodayData: confirmed and completed with bills, pending apart, cancelled never; admin only', async () => {
  const calls: { model: string; args: Row }[] = [];
  const record = (model: string, answer: (args: Row) => unknown) => async (args: Row) => {
    calls.push({ model, args });
    return answer(args);
  };
  const booking = {
    id: 'appt-1', date: new Date('2026-12-10T10:00:00Z'), status: 'CONFIRMED', arrivedAt: new Date('2026-12-10T09:55:00Z'), durationAtBooking: null,
    priceAtBooking: '45.00', tierDiscountPercent: 10, consultationCreditPence: null,
    user: { id: 'user-1', name: 'Mei', phone: '07700 900000', customerTier: 'VIP1' },
    stylist: { name: 'Ivan' }, service: { name: 'Haircut', duration: 45 },
    items: [],
    paymentAttempt: { status: 'CAPTURED', amountPence: 2000, refunds: [] },
    payments: [{ id: 'pay-1', amountPence: 1000, method: 'CASH', note: null, createdAt: new Date('2026-12-10T10:50:00Z'), voidedAt: null, voidReason: null }],
  };
  const db = {
    appointment: {
      findMany: record('appointment', (args) => {
        const status = (args.where as Row).status;
        return status === 'PENDING'
          ? [{ id: 'req-1', date: new Date('2026-12-10T14:00:00Z'), user: { name: 'Ann', customerTier: 'bogus' }, stylist: { name: 'Lox' }, service: { name: 'Colour' } }]
          : [booking];
      }),
    },
    externalBusyBlock: { findMany: record('externalBusyBlock', () => []) },
    googleDiaryEntry: { findMany: record('googleDiaryEntry', () => []) },
    stylist: { findMany: record('stylist', () => []) },
  };
  const data = await load(db).getAdminTodayData('2026-12-10');
  const statuses = calls.filter((call) => call.model === 'appointment').map((call) => (call.args.where as Row).status);
  assert.deepEqual(statuses, [{ in: ['CONFIRMED', 'COMPLETED'] }, 'PENDING']);
  for (const call of calls.filter((entry) => entry.model === 'appointment')) {
    assert.deepEqual((call.args.where as Row).date, { gte: new Date('2026-12-10T00:00:00Z'), lt: new Date('2026-12-11T00:00:00Z') });
  }
  assert.equal(data.dateStr, '2026-12-10');
  assert.equal(data.bookings.length, 1);
  const [row] = data.bookings;
  assert.equal(row.customer.tier, 'VIP1');
  assert.equal(row.arrived, true);
  assert.equal(row.durationMin, 45);
  // 4500 − 10% (450) = 4050 due; 2000 deposit + 1000 cash paid; 1050 left.
  assert.equal(row.bill.dueTotalPence, 4050);
  assert.equal(row.bill.leftToPayPence, 1050);
  assert.equal(data.totals.outstandingPence, 1050);
  assert.equal(data.totals.byMethod.CASH, 1000);
  assert.deepEqual(data.pending, [{ id: 'req-1', start: '2026-12-10T14:00:00.000Z', customer: 'Ann', tier: 'NONE', stylist: 'Lox', service: 'Colour' }]);

  calls.length = 0;
  await assert.rejects(load(db, 'USER').getAdminTodayData('2026-12-10'), /NEXT_REDIRECT/);
  assert.equal(calls.length, 0, 'refused before any read');
});
