import test from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';

// The number boxes on Admin → Today and Admin → Users (plan §6): registered
// customers and money collected, with London's day and month boundaries.

type Row = Record<string, unknown>;

function load(options: { role?: string; db?: Row } = {}) {
  const calls: { model: string; method: string; args: Row }[] = [];
  const model = (name: string, answers: Record<string, unknown>) => Object.fromEntries(
    Object.entries(answers).map(([method, answer]) => [method, async (args: Row) => {
      calls.push({ model: name, method, args });
      return typeof answer === 'function' ? (answer as (args: Row) => unknown)(args) : answer;
    }]),
  );
  const db = options.db ?? {
    user: model('user', { count: (args: Row) => ((args.where as Row).createdAt ? 2 : 17) }),
    paymentAttempt: model('paymentAttempt', {
      aggregate: { _sum: { amountPence: 9000 } },
      findMany: [
        { amountPence: 2000, capturedAt: new Date('2026-12-10T09:00:00Z') },
        { amountPence: 1500, capturedAt: new Date('2026-12-02T09:00:00Z') },
        { amountPence: 999, capturedAt: null },
      ],
    }),
    paymentRefund: model('paymentRefund', {
      aggregate: { _sum: { amountPence: 1000 } },
      findMany: [{ amountPence: 500, createdAt: new Date('2026-12-10T08:00:00Z') }],
    }),
    appointmentPayment: model('appointmentPayment', {
      aggregate: { _sum: { amountPence: 4000 } },
      findMany: [
        { amountPence: 3000, createdAt: new Date('2026-12-10T15:00:00Z') },
        { amountPence: 1000, createdAt: new Date('2026-12-09T15:00:00Z') },
      ],
    }),
  };
  const stats = loadServerModule<typeof import('./admin-stats')>('src/app/services/admin-stats.ts', {
    '@/app/lib/prisma': db,
    '@/app/lib/session': {
      requireAdmin: async () => {
        if ((options.role ?? 'ADMIN') !== 'ADMIN') throw new Error('NEXT_REDIRECT');
        return { userId: 'admin-1', role: 'ADMIN' };
      },
    },
  });
  return { stats, calls };
}

test('today and this month begin at London midnight, in GMT and in BST', () => {
  const { stats } = load();
  // Winter (GMT): London midnight is UTC midnight.
  assert.deepEqual(stats.salonPeriodBounds(new Date('2026-12-10T12:00:00Z')), {
    todayStart: new Date('2026-12-10T00:00:00Z'),
    tomorrowStart: new Date('2026-12-11T00:00:00Z'),
    monthStart: new Date('2026-12-01T00:00:00Z'),
  });
  // Summer (BST): London midnight is 23:00 UTC the evening before.
  assert.deepEqual(stats.salonPeriodBounds(new Date('2026-07-15T12:00:00Z')), {
    todayStart: new Date('2026-07-14T23:00:00Z'),
    tomorrowStart: new Date('2026-07-15T23:00:00Z'),
    monthStart: new Date('2026-06-30T23:00:00Z'),
  });
  // 23:30 UTC on 31 July is already 1 August in London: a new day and a new month.
  assert.deepEqual(stats.salonPeriodBounds(new Date('2026-07-31T23:30:00Z')), {
    todayStart: new Date('2026-07-31T23:00:00Z'),
    tomorrowStart: new Date('2026-08-01T23:00:00Z'),
    monthStart: new Date('2026-07-31T23:00:00Z'),
  });
  // The clocks go back (25 October 2026): a 25-hour day, and October began in BST.
  assert.deepEqual(stats.salonPeriodBounds(new Date('2026-10-25T12:00:00Z')), {
    todayStart: new Date('2026-10-24T23:00:00Z'),
    tomorrowStart: new Date('2026-10-26T00:00:00Z'),
    monthStart: new Date('2026-09-30T23:00:00Z'),
  });
  // The clocks go forward (29 March 2026): a 23-hour day; March began in GMT.
  assert.deepEqual(stats.salonPeriodBounds(new Date('2026-03-29T12:00:00Z')), {
    todayStart: new Date('2026-03-29T00:00:00Z'),
    tomorrowStart: new Date('2026-03-29T23:00:00Z'),
    monthStart: new Date('2026-03-01T00:00:00Z'),
  });
});

test('collected = deposits − refunds + salon payments, each by the day the money moved', () => {
  const { stats } = load();
  const bounds = stats.salonPeriodBounds(new Date('2026-07-15T12:00:00Z'));
  const at = (iso: string) => new Date(iso);
  const result = stats.collectedInPeriods({
    deposits: [
      { amountPence: 2000, at: at('2026-07-15T08:00:00Z') }, // today
      { amountPence: 1500, at: at('2026-07-14T22:30:00Z') }, // 23:30 on the 14th in London: this month, not today
      { amountPence: 700, at: at('2026-06-30T22:59:00Z') }, // still June in London
      { amountPence: 300, at: at('2026-07-15T23:00:00Z') }, // already tomorrow in London
    ],
    refunds: [{ amountPence: 500, at: at('2026-07-15T10:00:00Z') }],
    salon: [
      { amountPence: 3000, at: at('2026-07-14T23:00:00Z') }, // London midnight: today
      { amountPence: -50, at: at('2026-07-15T10:00:00Z') }, // corrupt: ignored
    ],
  }, bounds);
  assert.deepEqual(result, { todayPence: 2000 - 500 + 3000, monthPence: 2000 + 1500 - 500 + 3000 });
  assert.equal(stats.collectedAllTime({ depositsPence: 9000, refundsPence: 1000, salonPence: 4000 }), 12000);
  // A refund of an earlier month's deposit can make a month negative: shown as it is.
  assert.deepEqual(stats.collectedInPeriods({ deposits: [], refunds: [{ amountPence: 800, at: at('2026-07-15T10:00:00Z') }], salon: [] }, bounds), { todayPence: -800, monthPence: -800 });
});

test('getAdminStats: customers without walk-ins or erased accounts; money taken, returned and not voided', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-10T18:00:00Z') });
  const { stats, calls } = load();
  const result = await stats.getAdminStats(new Date('2026-12-10T18:00:00Z'));
  assert.deepEqual(result, {
    registeredCustomers: 17,
    newCustomersThisMonth: 2,
    collected: {
      allTimePence: 9000 - 1000 + 4000,
      // A taken deposit with no capture time counts all-time only.
      monthPence: 2000 + 1500 - 500 + 3000 + 1000,
      todayPence: 2000 - 500 + 3000,
    },
  });
  const where = (name: string, method: string) => calls.filter((call) => call.model === name && call.method === method).map((call) => call.args.where as Row);
  const [all, month] = where('user', 'count');
  assert.deepEqual(all, {
    role: 'USER',
    NOT: [{ email: { endsWith: '@walk-in.harbourhair.invalid' } }, { email: { endsWith: '@erased.invalid' } }],
  });
  assert.deepEqual(month.createdAt, { gte: new Date('2026-12-01T00:00:00Z') });
  assert.deepEqual(where('paymentAttempt', 'aggregate')[0], { status: { in: ['CAPTURED', 'KEPT'] } });
  assert.deepEqual(where('paymentRefund', 'aggregate')[0], { status: { in: ['PENDING', 'COMPLETED', 'SETTLED_EXTERNALLY'] } });
  assert.deepEqual(where('appointmentPayment', 'aggregate')[0], { voidedAt: null });
  assert.deepEqual(where('paymentAttempt', 'findMany')[0], { status: { in: ['CAPTURED', 'KEPT'] }, capturedAt: { gte: new Date('2026-12-01T00:00:00Z') } });
  assert.deepEqual(where('appointmentPayment', 'findMany')[0], { voidedAt: null, createdAt: { gte: new Date('2026-12-01T00:00:00Z') } });
  // A salon payment whose booking was erased (appointmentId null) still counts: no appointment filter.
  for (const args of calls.filter((call) => call.model === 'appointmentPayment')) {
    assert.doesNotMatch(JSON.stringify(args.args.where), /appointment/);
  }
});

test('getAdminStats refuses a non-admin before any read', async () => {
  const { stats, calls } = load({ role: 'USER' });
  await assert.rejects(stats.getAdminStats(), /NEXT_REDIRECT/);
  assert.equal(calls.length, 0);
});
