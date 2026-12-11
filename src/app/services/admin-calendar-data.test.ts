import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadServerModule } from '../../test/load-server-module';

test('year calendar returns twelve aggregates without loading appointment details or busy rows', async () => {
  let detailReads = 0;
  let busyReads = 0;
  const db = {
    appointment: {
      count: async () => 0,
      groupBy: async () => [],
      findMany: async ({ where, take }: { where: { status?: string }; take?: number }) => {
        if ('rescheduleRequestedDate' in where) return [];
        if (where.status !== 'PENDING') detailReads++;
        assert.ok(take && take <= 26, 'pending page must be bounded');
        return [];
      },
    },
    stylist: { findMany: async () => [] },
    externalBusyBlock: { findMany: async () => { busyReads++; return []; } },
    $queryRaw: async () => [Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`month${i}`, i === 0 ? BigInt(3) : BigInt(0)]))],
  };
  const { getAdminCalendarData } = loadServerModule<typeof import('./admin-calendar-data')>('src/app/services/admin-calendar-data.ts', {
    '@/app/lib/prisma': { __esModule: true, default: db, getDatabaseProvider: () => 'postgresql' },
    '@/app/lib/session': { requireAdmin: async () => ({ userId: 'admin', role: 'ADMIN' }) },
    './integration-readiness': { getTreatwellSyncCoverage: async () => ({ warning: null }) },
  });
  const result = await getAdminCalendarData({ date: '2026-09-16', view: 'year' });
  assert.equal(detailReads, 0);
  assert.equal(busyReads, 0);
  assert.deepEqual(result.monthCounts, [3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  assert.deepEqual(result.appointments, []);
});

test('day view loads the Google diary for the range; Google busy blocks are no longer loaded separately', async () => {
  const busyWhere: Record<string, unknown>[] = [];
  const diaryQueries: Record<string, unknown>[] = [];
  const db = {
    appointment: { count: async () => 0, groupBy: async () => [], findMany: async () => [] },
    stylist: { findMany: async () => [] },
    service: { findMany: async () => [] },
    externalBusyBlock: { findMany: async ({ where }: { where: Record<string, unknown> }) => { busyWhere.push(where); return []; } },
    googleDiaryEntry: {
      findMany: async (query: Record<string, unknown>) => {
        diaryQueries.push(query);
        return [{ id: 'd1', kind: 'LEAVE', stylistIdsJson: '["lox","funky"]', title: '遲返 (L)(F)', colorId: '8', start: new Date('2026-09-16T09:00:00Z'), end: new Date('2026-09-16T10:00:00Z'), allDay: false, htmlLink: null }];
      },
    },
    $queryRaw: async () => [{}],
  };
  const { getAdminCalendarData } = loadServerModule<typeof import('./admin-calendar-data')>('src/app/services/admin-calendar-data.ts', {
    '@/app/lib/prisma': { __esModule: true, default: db, getDatabaseProvider: () => 'postgresql' },
    '@/app/lib/session': { requireAdmin: async () => ({ userId: 'admin', role: 'ADMIN' }) },
    './integration-readiness': { getTreatwellSyncCoverage: async () => ({ warning: null }) },
  });
  const result = await getAdminCalendarData({ date: '2026-09-16', view: 'day' });
  assert.deepEqual(result.diaryEntries, [{
    id: 'd1', kind: 'LEAVE', stylistIds: ['lox', 'funky'], title: '遲返 (L)(F)', colorId: '8',
    start: '2026-09-16T09:00:00.000Z', end: '2026-09-16T10:00:00.000Z', allDay: false, htmlLink: null,
  }]);
  assert.equal(diaryQueries.length, 1);
  assert.deepEqual((busyWhere[0] as { source?: unknown }).source, { not: 'GOOGLE' });
});

test('calendar refuses unauthorized reads before accessing the database', async () => {
  const { getAdminCalendarData } = loadServerModule<typeof import('./admin-calendar-data')>('src/app/services/admin-calendar-data.ts', {
    '@/app/lib/prisma': { appointment: { findMany: () => { throw new Error('Database touched before authorization'); } } },
    '@/app/lib/session': { requireAdmin: async () => { throw new Error('Unauthorized'); } },
    './integration-readiness': {},
  });
  await assert.rejects(getAdminCalendarData({ view: 'year' }), /Unauthorized/);
});

test('pending cursor is bounded, deterministic and independent of selected calendar dates', async (t) => {
  const now = new Date('2026-09-16T12:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now });
  const calls: Record<string, unknown>[] = [];
  const counts: Record<string, unknown>[] = [];
  const pending = Array.from({ length: 26 }, (_, i) => ({ id: `pending-${i.toString().padStart(2, '0')}`, date: new Date('2027-01-01T10:00:00Z'), status: 'PENDING', user: { name: 'Customer' }, stylist: { name: 'Stylist' }, service: { name: 'Cut' } }));
  const { getAdminCalendarData } = loadServerModule<typeof import('./admin-calendar-data')>('src/app/services/admin-calendar-data.ts', {
    '@/app/lib/prisma': { __esModule: true, getDatabaseProvider: () => 'postgresql', default: { appointment: {
      findMany: async (query: Record<string, unknown>) => {
        if ((query.where as { status?: string }).status !== 'PENDING') return [];
        calls.push(query);
        return pending;
      },
      groupBy: async () => [], count: async (query: Record<string, unknown>) => { counts.push(query); return 26; },
    }, $queryRaw: async () => [{}] } },
    '@/app/lib/session': { requireAdmin: async () => ({ role: 'ADMIN' }) },
    './integration-readiness': { getTreatwellSyncCoverage: async () => ({ warning: null }) },
  });
  const first = await getAdminCalendarData({ date: '2020-01-01', view: 'year' });
  assert.equal(first.pendingAppointments.length, 25);
  assert.equal(first.pendingCount, 26);
  assert.ok(first.pendingNext);
  await getAdminCalendarData({ date: '2020-01-01', view: 'year', pending: first.pendingNext });
  assert.equal(calls[1].take, 26);
  assert.deepEqual(calls[1].orderBy, [{ date: 'asc' }, { id: 'asc' }]);
  // Only requests that can still be answered: a request whose time has come
  // can no longer be confirmed (it stays visible on the calendar itself).
  assert.deepEqual(calls[1].where, { status: 'PENDING', date: { gt: now }, OR: [{ date: { gt: pending[24].date } }, { date: pending[24].date, id: { gt: pending[24].id } }] });
  assert.deepEqual(counts[0], { where: { status: 'PENDING', date: { gt: now } } }, 'the "awaiting confirmation" count agrees with the list');
});

test('the board carries each booking\'s recorded price and only bookable options for new bookings', async () => {
  const quote = { schema: 1, serviceId: 'nhs-long', offeringId: 'o1', hairLength: 'LONG', priceType: 'NHS', currency: 'GBP', amountPence: 14200,
    breakdown: [{ kind: 'LISTED', amountPence: 14200 }], vatDisplay: 'EXCLUDED', priceNature: 'SUBJECT_TO_CONSULTATION', priceVersion: 2,
    durationMinutes: 120, durationSource: 'SERVICE', discountsApplied: false, priceSource: null };
  const base = { date: new Date('2026-10-23T10:00:00Z'), status: 'CONFIRMED', stylistId: 's1', serviceId: 'svc', updatedAt: new Date('2026-10-01T00:00:00Z'),
    durationAtBooking: 60, notes: null, user: { id: 'u1', name: 'Mei', email: 'mei@example.test' }, stylist: { name: 'Ivan', calendarColor: null },
    service: { name: 'Colour', duration: 60, calendarColor: null }, items: [] as Record<string, unknown>[] };
  const db = {
    appointment: {
      count: async () => 0,
      groupBy: async () => [],
      findMany: async ({ where }: { where: { status?: string } }) => where.status === 'PENDING' ? [] : [
        { ...base, id: 'legacy', priceAtBooking: null, quoteJson: null },
        { ...base, id: 'quoted', priceAtBooking: '142.00', quoteJson: JSON.stringify(quote) },
        // Staff added a £45 line to the bill (admin-appointment-items.ts).
        { ...base, id: 'billed', priceAtBooking: '142.00', quoteJson: JSON.stringify(quote), items: [
          { id: 'i1', kind: 'CUSTOM', label: 'Add colour', labelZh: null, pricePence: 4500, durationMin: 30, removedAt: null },
        ] },
        { ...base, id: 'unpriced', priceAtBooking: null, quoteJson: null, items: [
          { id: 'i2', kind: 'CUSTOM', label: 'Add colour', labelZh: null, pricePence: 4500, durationMin: 30, removedAt: null },
        ] },
      ],
    },
    stylist: { findMany: async () => [] },
    externalBusyBlock: { findMany: async () => [] },
    googleDiaryEntry: { findMany: async () => [] },
    service: { findMany: async ({ select }: { select: Record<string, unknown> }) => {
      assert.ok(select.isBookable && select.priceVersion && select.priceType, 'the dialog needs the quote fields');
      return [
        { id: 'open', name: 'Blow Dry', duration: 45, price: '40.00', category: 'Styling', requiresPatchTest: false, priceVersion: 3, priceType: 'STANDARD', hairLength: null, vatDisplay: 'EXCLUDED', priceNature: 'LISTED', isBookable: true, offeringId: null },
        { id: 'retired', name: 'Blow Dry (Student & NHS)', duration: 45, price: '35.00', category: 'Styling', requiresPatchTest: false, priceVersion: 1, priceType: 'NHS', hairLength: null, vatDisplay: 'UNSPECIFIED', priceNature: 'LISTED', isBookable: false, offeringId: null },
      ];
    } },
  };
  const { getAdminCalendarData } = loadServerModule<typeof import('./admin-calendar-data')>('src/app/services/admin-calendar-data.ts', {
    '@/app/lib/prisma': { __esModule: true, default: db, getDatabaseProvider: () => 'postgresql' },
    '@/app/lib/session': { requireAdmin: async () => ({ userId: 'admin', role: 'ADMIN' }) },
    './integration-readiness': { getTreatwellSyncCoverage: async () => ({ warning: null }) },
  });
  const result = await getAdminCalendarData({ date: '2026-10-23', view: 'day' });
  const byId = new Map(result.appointments.map((row) => [row.id, row]));
  assert.deepEqual(byId.get('legacy')?.price, { known: false }, 'no recorded price stays unknown — never the current service price or £0');
  assert.deepEqual(byId.get('quoted')?.price, { known: true, amountPence: 14200, priceType: 'NHS', vatDisplay: 'EXCLUDED', priceNature: 'SUBJECT_TO_CONSULTATION' });
  assert.ok(!('price' in (byId.get('legacy')?.service ?? {})), 'today\'s service price never reaches the board');
  assert.equal(byId.get('quoted')?.billPrice, null, 'no bill lines: the recorded price stands');
  assert.deepEqual(byId.get('billed')?.billPrice, { known: true, amountPence: 18700, priceType: 'NHS', vatDisplay: 'EXCLUDED', priceNature: 'SUBJECT_TO_CONSULTATION' }, 'booked £142 + added £45');
  assert.deepEqual(byId.get('billed')?.price, { known: true, amountPence: 14200, priceType: 'NHS', vatDisplay: 'EXCLUDED', priceNature: 'SUBJECT_TO_CONSULTATION' }, 'the recorded price is untouched');
  assert.deepEqual(byId.get('unpriced')?.billPrice, { known: false }, 'an unknown booked price keeps the bill unknown');
  assert.deepEqual(result.services.map((service) => [service.id, service.amountPence, service.isBookable]), [['open', 4000, true], ['retired', 3500, false]]);
});

// Review W-C: the booking dialog offers "Mark refund as settled outside the
// website" for a refund Square has not confirmed, so the board names it.
test('the board names a refund staff may mark settled outside the website, with its amount', async () => {
  const base = { date: new Date('2026-10-23T10:00:00Z'), status: 'CANCELLED', stylistId: 's1', serviceId: 'svc', updatedAt: new Date('2026-10-01T00:00:00Z'),
    durationAtBooking: 60, notes: null, priceAtBooking: null, quoteJson: null, user: { id: 'u1', name: 'Mei', email: 'mei@example.test' },
    stylist: { name: 'Ivan', calendarColor: null }, service: { name: 'Colour', duration: 60, calendarColor: null }, items: [] };
  let select: { paymentAttempt?: unknown } = {};
  const db = {
    appointment: {
      count: async () => 0,
      groupBy: async () => [],
      findMany: async (args: { where: { status?: string }; select: { paymentAttempt?: unknown } }) => {
        if (args.where.status === 'PENDING') return [];
        if (args.select?.paymentAttempt) select = args.select;
        return [
          { ...base, id: 'stuck', paymentAttempt: { status: 'CAPTURED', amountPence: 2000, refunds: [{ id: 'refund-1', status: 'UNRESOLVED', amountPence: 2000 }] } },
          { ...base, id: 'moving', paymentAttempt: { status: 'CAPTURED', amountPence: 2000, refunds: [{ id: 'refund-2', status: 'PENDING', amountPence: 2000 }] } },
        ];
      },
    },
    stylist: { findMany: async () => [] },
    externalBusyBlock: { findMany: async () => [] },
    googleDiaryEntry: { findMany: async () => [] },
    service: { findMany: async () => [] },
  };
  const { getAdminCalendarData } = loadServerModule<typeof import('./admin-calendar-data')>('src/app/services/admin-calendar-data.ts', {
    '@/app/lib/prisma': { __esModule: true, default: db, getDatabaseProvider: () => 'postgresql' },
    '@/app/lib/session': { requireAdmin: async () => ({ userId: 'admin', role: 'ADMIN' }) },
    './integration-readiness': { getTreatwellSyncCoverage: async () => ({ warning: null }) },
  });
  const result = await getAdminCalendarData({ date: '2026-10-23', view: 'day' });
  const byId = new Map(result.appointments.map((row) => [row.id, row]));
  assert.deepEqual(byId.get('stuck')?.deposit, { state: 'REFUND_PENDING', amountPence: 2000, refundToSettle: { id: 'refund-1', amountPence: 2000 } });
  // Square accepted it (plan §7b): refunded, with the working-day sentence while it is PENDING.
  assert.deepEqual(byId.get('moving')?.deposit, { state: 'REFUNDED', amountPence: 2000, inTransit: true }, 'Square accepted it');
  assert.doesNotMatch(JSON.stringify(select.paymentAttempt), /squarePaymentId|squareRefundId|idempotencyKey/, 'never Square ids or keys');
});

test('the board lists open reschedule requests by request age and counts only unexpired ones', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2099-09-01T12:00:00Z') });
  const requests = [
    { id: 'r2', date: new Date('2099-09-20T09:00:00Z'), rescheduleRequestedDate: new Date('2099-09-02T09:00:00Z'), rescheduleRequestedAt: new Date('2099-08-30T10:00:00Z'),
      user: { name: 'Amy', phone: null }, stylist: { name: 'Ivan' }, service: { name: 'Cut' } },
    { id: 'r1', date: new Date('2099-09-21T09:00:00Z'), rescheduleRequestedDate: new Date('2099-09-10T09:00:00Z'), rescheduleRequestedAt: new Date('2099-09-01T10:00:00Z'),
      user: { name: 'Ben', phone: '07000 000000' }, stylist: { name: 'Lox' }, service: { name: 'Colour' } },
  ];
  const queries: { where: Record<string, unknown>; orderBy: unknown; take: number }[] = [];
  const { getAdminCalendarData } = loadServerModule<typeof import('./admin-calendar-data')>('src/app/services/admin-calendar-data.ts', {
    '@/app/lib/prisma': { __esModule: true, getDatabaseProvider: () => 'postgresql', default: { appointment: {
      findMany: async (query: { where: Record<string, unknown>; orderBy: unknown; take: number }) => {
        if ('rescheduleRequestedDate' in query.where) { queries.push(query); return requests; }
        return [];
      },
      groupBy: async () => [], count: async () => 0,
    }, $queryRaw: async () => [{}] } },
    '@/app/lib/session': { requireAdmin: async () => ({ role: 'ADMIN' }) },
    './integration-readiness': { getTreatwellSyncCoverage: async () => ({ warning: null }) },
  });
  const data = await getAdminCalendarData({ date: '2099-09-01', view: 'year' });
  assert.deepEqual(queries[0].where, { status: 'CONFIRMED', rescheduleRequestedDate: { not: null } });
  assert.deepEqual(queries[0].orderBy, [{ rescheduleRequestedAt: 'asc' }, { id: 'asc' }]);
  assert.equal(queries[0].take, 50);
  assert.deepEqual(data.rescheduleRequests.map((row) => [row.id, row.expired]), [['r2', true], ['r1', false]]);
  assert.equal(data.rescheduleRequestCount, 1, 'an expired request is listed but not counted');
  assert.equal(data.rescheduleRequests[0].requestedDate, '2099-09-02T09:00:00.000Z');
  assert.equal(data.rescheduleRequests[1].user.phone, '07000 000000', 'the phone is carried so staff can call the customer');
  assert.equal(data.rescheduleRequests[1].requestedAt, '2099-09-01T10:00:00.000Z');
});

test('a request on a booking whose original time has passed is listed as expired and not counted', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2099-09-01T12:00:00Z') });
  const requests = [
    // The visit was yesterday; the requested time is still days away.
    { id: 'past', date: new Date('2099-08-31T09:00:00Z'), rescheduleRequestedDate: new Date('2099-09-10T09:00:00Z'), rescheduleRequestedAt: new Date('2099-08-29T10:00:00Z'),
      user: { name: 'Amy', phone: null }, stylist: { name: 'Ivan' }, service: { name: 'Cut' } },
    { id: 'open', date: new Date('2099-09-21T09:00:00Z'), rescheduleRequestedDate: new Date('2099-09-10T09:00:00Z'), rescheduleRequestedAt: new Date('2099-09-01T10:00:00Z'),
      user: { name: 'Ben', phone: null }, stylist: { name: 'Lox' }, service: { name: 'Colour' } },
  ];
  const { getAdminCalendarData } = loadServerModule<typeof import('./admin-calendar-data')>('src/app/services/admin-calendar-data.ts', {
    '@/app/lib/prisma': { __esModule: true, getDatabaseProvider: () => 'postgresql', default: { appointment: {
      findMany: async (query: { where: Record<string, unknown> }) => ('rescheduleRequestedDate' in query.where ? requests : []),
      groupBy: async () => [], count: async () => 0,
    }, $queryRaw: async () => [{}] } },
    '@/app/lib/session': { requireAdmin: async () => ({ role: 'ADMIN' }) },
    './integration-readiness': { getTreatwellSyncCoverage: async () => ({ warning: null }) },
  });
  const data = await getAdminCalendarData({ date: '2099-09-01', view: 'year' });
  assert.deepEqual(data.rescheduleRequests.map((row) => [row.id, row.expired]), [['past', true], ['open', false]]);
  assert.equal(data.rescheduleRequestCount, 1, 'a request on a visit that already happened needs no answer');
});


test('dialog services load offering names and published translations without changing option IDs or prices', async () => {
  const translationQueries: Record<string, unknown>[] = [];
  const db = {
    appointment: { count: async () => 0, groupBy: async () => [], findMany: async () => [] },
    stylist: { findMany: async () => [] }, externalBusyBlock: { findMany: async () => [] }, googleDiaryEntry: { findMany: async () => [] },
    service: { findMany: async ({ select }: { select: Record<string, unknown> }) => {
      assert.deepEqual(select.offering, { select: { name: true } }, 'offering names use the existing service read');
      return [
        { id: 'option-one', name: 'Full Colour long NHS', price: '80.00', offeringId: 'offering-one', offering: { name: 'Full Colour' }, hairLength: 'LONG', priceType: 'NHS', isBookable: true },
        { id: 'standalone', name: 'Consultation', price: '15.00', offeringId: null, offering: null, hairLength: null, priceType: 'STANDARD', isBookable: true },
      ];
    } },
    contentTranslation: { findMany: async ({ where }: { where: Record<string, unknown> }) => {
      translationQueries.push(where);
      return where.entityType === 'SERVICE'
        ? [{ entityId: 'option-one', fieldsJson: JSON.stringify({ name: '全頭染髮長髮 NHS' }) }]
        : [{ entityId: 'offering-one', fieldsJson: JSON.stringify({ name: '全頭染髮' }) }];
    } },
  };
  const { getAdminCalendarData } = loadServerModule<typeof import('./admin-calendar-data')>('src/app/services/admin-calendar-data.ts', {
    '@/app/lib/prisma': { __esModule: true, default: db, getDatabaseProvider: () => 'postgresql' },
    '@/app/lib/session': { requireAdmin: async () => ({ userId: 'admin', role: 'ADMIN' }) },
    './integration-readiness': { getTreatwellSyncCoverage: async () => ({ warning: null }) },
  });
  const result = await getAdminCalendarData({ date: '2026-10-23', view: 'day' }, 'zh-HK');
  assert.equal(result.services[0].id, 'option-one');
  assert.equal(result.services[0].name, '全頭染髮長髮 NHS');
  assert.equal(result.services[0].offeringId, 'offering-one');
  assert.equal(result.services[0].offering?.name, '全頭染髮');
  assert.equal(result.services[0].offering?.searchText, 'Full Colour 全頭染髮');
  assert.equal(result.services[0].amountPence, 8000);
  assert.equal(result.services[0].hairLength, 'LONG');
  assert.equal(result.services[0].priceType, 'NHS');
  assert.equal(result.services[1].offering, null);
  assert.deepEqual(translationQueries.map((query) => query.entityType), ['SERVICE', 'SERVICE_OFFERING']);
});

// Reply deadline (owner decision 2026-12-10): each online request in the
// "awaiting confirmation" list carries when staff must answer it by; a staff
// pencil-in (no version-0 salon alert) never lapses early, so it carries none.
test('pending requests carry their reply deadline from the live setting; pencil-ins and an unreadable setting carry none', async (t) => {
  t.mock.method(console, 'error', () => {});
  const made = new Date('2026-12-14T09:00:00Z');
  const pending = [
    { id: 'online-far', date: new Date('2026-12-20T10:00:00Z'), createdAt: made, notifications: [{ id: 'n1' }], status: 'PENDING', durationAtBooking: null, user: { name: 'A' }, stylist: { name: 'S' }, service: { name: 'Cut', duration: 45 } },
    { id: 'online-soon', date: new Date('2026-12-14T15:00:00Z'), createdAt: made, notifications: [{ id: 'n2' }], status: 'PENDING', durationAtBooking: 90, user: { name: 'B' }, stylist: { name: 'S' }, service: { name: 'Cut', duration: 45 } },
    { id: 'pencil', date: new Date('2026-12-20T10:00:00Z'), createdAt: made, notifications: [], status: 'PENDING', durationAtBooking: null, user: { name: 'C' }, stylist: { name: 'S' }, service: { name: 'Cut', duration: 45 } },
    // A deposit taken while the request is still pending: only the daily run lapses it, 12 hours after the visit.
    { id: 'online-taken', date: new Date('2026-12-20T10:00:00Z'), createdAt: made, notifications: [{ id: 'n3' }], status: 'PENDING', durationAtBooking: null, user: { name: 'D' }, stylist: { name: 'S' }, service: { name: 'Cut', duration: 45 },
      paymentAttempt: { status: 'CAPTURED', amountPence: 2000, refunds: [] } },
  ];
  const selects: Record<string, unknown>[] = [];
  const load = (settings: () => Promise<unknown>) => loadServerModule<typeof import('./admin-calendar-data')>('src/app/services/admin-calendar-data.ts', {
    '@/app/lib/prisma': { __esModule: true, getDatabaseProvider: () => 'postgresql', default: {
      appointment: {
        findMany: async (query: { where: { status?: string }; select: Record<string, unknown> }) => {
          if (query.where.status !== 'PENDING') return [];
          selects.push(query.select);
          return pending;
        },
        groupBy: async () => [], count: async () => 3,
      },
      siteSettings: { findUnique: settings },
      $queryRaw: async () => [{}],
    } },
    '@/app/lib/session': { requireAdmin: async () => ({ role: 'ADMIN' }) },
    './integration-readiness': { getTreatwellSyncCoverage: async () => ({ warning: null }) },
  });
  const result = await load(async () => ({ pendingResponseHours: 24 })).getAdminCalendarData({ date: '2026-12-14', view: 'year' });
  assert.deepEqual(result.pendingAppointments.map((row) => [row.id, row.replyBy]), [
    ['online-far', '2026-12-15T09:00:00.000Z'],
    ['online-soon', '2026-12-14T15:00:00.000Z'],
    ['pencil', null],
    ['online-taken', '2026-12-20T10:00:00.000Z'],
  ]);
  // Review 2026-12-11 #7: when it really lapses (pending-request-lapse.ts) — the
  // reply deadline, or the END of a visit whose start comes first (never the start).
  assert.deepEqual(result.pendingAppointments.map((row) => [row.id, row.lapsesAt]), [
    ['online-far', '2026-12-15T09:00:00.000Z'],
    ['online-soon', '2026-12-14T16:30:00.000Z'],
    ['pencil', null],
    ['online-taken', '2026-12-20T22:45:00.000Z'],
  ]);
  assert.equal('notifications' in result.pendingAppointments[0], false, 'nothing but the deadline reaches the board');
  assert.deepEqual(selects[0].notifications, { where: { eventKey: { endsWith: '/0/SALON_ALERT' } }, select: { id: true }, take: 1 });
  const unreadable = await load(async () => { throw new Error('cold start'); }).getAdminCalendarData({ date: '2026-12-14', view: 'year' });
  assert.deepEqual(unreadable.pendingAppointments.map((row) => row.replyBy), [null, null, null, null]);
  assert.deepEqual(unreadable.pendingAppointments.map((row) => row.lapsesAt), [null, null, null, null]);
});

// Customer tiers (owner decisions 2026-12-10): the board shows the customer's
// tier today (TierBadge) and the discount frozen on the booking.
test('a board appointment carries the customer\'s tier and the booking\'s frozen tier discount', () => {
  const { serializeCalendarAppointment, calendarAppointmentSelect } = loadServerModule<typeof import('./admin-calendar-data')>('src/app/services/admin-calendar-data.ts', {
    '@/app/lib/prisma': { __esModule: true, default: {}, getDatabaseProvider: () => 'postgresql' },
    '@/app/lib/session': { requireAdmin: async () => ({ userId: 'admin', role: 'ADMIN' }) },
    './integration-readiness': { getTreatwellSyncCoverage: async () => ({ warning: null }) },
  });
  assert.equal(calendarAppointmentSelect.tierAtBooking, true);
  assert.equal(calendarAppointmentSelect.tierDiscountPence, true);
  assert.equal(calendarAppointmentSelect.user.select.customerTier, true);
  const row = {
    id: 'a', date: new Date('2026-12-12T10:00:00Z'), status: 'CONFIRMED', stylistId: 's', serviceId: 'v', updatedAt: new Date('2026-12-10T10:00:00Z'),
    durationAtBooking: 60, priceAtBooking: 50, quoteJson: null, notes: null, rescheduleRequestedDate: null, rescheduleRequestedAt: null, arrivedAt: null, depositLockedAt: null,
    user: { id: 'u', name: 'Ada', email: 'ada@example.com', phone: null, customerTier: 'VIP1' },
    stylist: { name: 'Lox', calendarColor: null, googleColorId: null }, service: { name: 'Cut', duration: 60, calendarColor: null },
    paymentAttempt: null, consultationCreditPence: null, consultationCreditFrom: null,
    tierAtBooking: 'VIP2', tierDiscountPercent: 20, tierDiscountPence: 1000, items: [],
  };
  const serialized = serializeCalendarAppointment(row as never);
  assert.equal(serialized.user.tier, 'VIP1');
  assert.deepEqual(serialized.tierDiscount, { tier: 'VIP2', pence: 1000 });
  assert.equal(serializeCalendarAppointment({ ...row, tierAtBooking: null, tierDiscountPence: null } as never).tierDiscount, null);
});

// Review 2026-12-11 #4: once staff add lines the discount is computeBill's on
// the larger total, not the one frozen on the booked price. The board and the
// dialog read it from computeBill, so they never show £10 off a £95 bill.
test('the booking\'s tier discount on the board is computeBill\'s, also after staff added lines', () => {
  const { serializeCalendarAppointment, calendarAppointmentSelect } = loadServerModule<typeof import('./admin-calendar-data')>('src/app/services/admin-calendar-data.ts', {
    '@/app/lib/prisma': { __esModule: true, default: {}, getDatabaseProvider: () => 'postgresql' },
    '@/app/lib/session': { requireAdmin: async () => ({ userId: 'admin', role: 'ADMIN' }) },
    './integration-readiness': { getTreatwellSyncCoverage: async () => ({ warning: null }) },
  });
  assert.equal(calendarAppointmentSelect.tierDiscountPercent, true, 'computeBill needs the percent');
  const row = {
    id: 'a', date: new Date('2026-12-12T10:00:00Z'), status: 'CONFIRMED', stylistId: 's', serviceId: 'v', updatedAt: new Date('2026-12-10T10:00:00Z'),
    durationAtBooking: 90, priceAtBooking: 50, quoteJson: null, notes: null, rescheduleRequestedDate: null, rescheduleRequestedAt: null, arrivedAt: null, depositLockedAt: null,
    user: { id: 'u', name: 'Ada', email: 'ada@example.com', phone: null, customerTier: 'VIP2' },
    stylist: { name: 'Lox', calendarColor: null, googleColorId: null }, service: { name: 'Cut', duration: 60, calendarColor: null },
    paymentAttempt: null, consultationCreditPence: null, consultationCreditFrom: null,
    // Frozen at booking: 20% of £50.
    tierAtBooking: 'VIP2', tierDiscountPercent: 20, tierDiscountPence: 1000,
    items: [{ id: 'i1', kind: 'CUSTOM', label: 'Add colour', labelZh: null, pricePence: 4500, durationMin: 30, removedAt: null }],
  };
  const billed = serializeCalendarAppointment(row as never);
  assert.deepEqual(billed.billPrice, { known: true, amountPence: 9500, priceType: null, vatDisplay: null, priceNature: null });
  // 20% of £95, as the bill section (getAppointmentBillForAdmin) and Admin → Today say.
  assert.deepEqual(billed.tierDiscount, { tier: 'VIP2', pence: 1900 });
  assert.deepEqual(serializeCalendarAppointment({ ...row, items: [] } as never).tierDiscount, { tier: 'VIP2', pence: 1000 }, 'no lines: the booked price\'s discount');
  assert.equal(serializeCalendarAppointment({ ...row, priceAtBooking: null, items: [] } as never).tierDiscount, null, 'an unknown price has no discount to show');
  assert.equal(serializeCalendarAppointment({ ...row, tierAtBooking: 'NONE', tierDiscountPercent: 0 } as never).tierDiscount, null);
  // An NHS booking bills its own frozen discount (cheaper of NHS and standard less the tier), never the VIP percent of the NHS price.
  const nhsQuote = JSON.stringify({ schema: 1, amountPence: 3600, priceType: 'NHS', vatDisplay: 'EXCLUDED' });
  const nhs = { ...row, priceAtBooking: 36, quoteJson: nhsQuote, tierDiscountPence: 400, items: [] };
  assert.deepEqual(serializeCalendarAppointment(nhs as never).tierDiscount, { tier: 'VIP2', pence: 400 });
});
