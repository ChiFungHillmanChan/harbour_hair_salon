import { afterEach, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';
import { placeholderEmailFor } from '../lib/walk-in-customer';

let previousNotificationsEnabled: string | undefined;
beforeEach(() => {
  previousNotificationsEnabled = process.env.NOTIFICATIONS_ENABLED;
  process.env.NOTIFICATIONS_ENABLED = 'true';
});
afterEach(() => {
  if (previousNotificationsEnabled === undefined) delete process.env.NOTIFICATIONS_ENABLED;
  else process.env.NOTIFICATIONS_ENABLED = previousNotificationsEnabled;
});

function fixture({ obsolete = false, fail = false, changeDuringPreparation = false, unprepared = false, betaEmails = '' } = {}) {
  const now = new Date('2026-09-11T12:00:00Z');
  const row = { id: 'job-1', eventKey: 'appointment/a/0/CONFIRMATION', kind: 'CONFIRMATION', appointmentId: 'a', status: 'PENDING', attempts: 0, firstAttemptAt: null as Date | null, nextAttemptAt: now, createdAt: now, lockedAt: null as Date | null, lockToken: null as string | null, payloadJson: JSON.stringify({ version: 0, date: '2026-09-12T12:00:00.000Z', email: { from: 'Salon <booking@example.com>', to: 'customer@example.com', subject: 'Confirmed', html: '<p>Confirmed</p>' } }) };
  let sends = 0;
  let reads = 0;
  let renders = 0;
  let settingsReads = 0;
  const keys: string[] = [];
  let changed = obsolete;
  if (changeDuringPreparation || unprepared) row.payloadJson = JSON.stringify({ version: 0, date: '2026-09-12T12:00:00.000Z', appointment: { id: 'a', date: '2026-09-12T12:00:00.000Z', user: { name: 'Customer', email: 'customer@example.com' }, stylist: { name: 'Stylist' }, service: { name: 'Cut', price: 80, duration: 60 } } });
  const db = {
    notificationDelivery: {
      findMany: async () => { reads++; return [row]; },
      findUnique: async () => ({ ...row }),
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (where.lockToken && where.lockToken !== row.lockToken) return { count: 0 };
        if (where.OR && row.status !== 'PENDING') return { count: 0 };
        const increment = data.attempts as { increment?: number } | undefined;
        Object.assign(row, data, { attempts: row.attempts + (increment?.increment ?? 0) });
        return { count: 1 };
      },
    },
    appointment: {
      // `user`: the customer the beta check looks up (tests may replace this read without it).
      findUnique: async (): Promise<{ id: string; status: string; date: Date; notificationVersion: number; review: null; user?: { email: string } }> =>
        ({ id: 'a', status: changed ? 'CANCELLED' : 'CONFIRMED', date: new Date('2026-09-12T12:00:00Z'), notificationVersion: changed ? 1 : 0, review: null, user: { email: 'Customer@Example.com' } }),
      updateMany: async () => ({ count: 1 }),
    },
    // The beta list in Admin → Settings (lib/booking-beta.ts).
    siteSettings: { findUnique: async () => { settingsReads++; return { bookingBetaEmails: betaEmails }; } },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
    '@/app/lib/prisma': db,
    './email-service': {
      prepareAppointmentEmail: async () => { renders++; if (changeDuringPreparation) changed = true; return { from: 'Salon <booking@example.com>', to: 'customer@example.com', subject: 'Confirmed', html: '<p>Confirmed</p>' }; },
      sendPreparedEmail: async (_email: unknown, key: string) => { sends++; keys.push(key); if (fail) throw new Error('Provider refused customer@example.com'); },
    },
  });
  return { service, db, row, keys, sends: () => sends, sideEffects: () => ({ reads, renders, sends }), settingsReads: () => settingsReads, now };
}

for (const flag of [undefined, 'false']) {
  test(`disabled notifications (${flag ?? 'unset'}) leave immediate and scheduled delivery untouched`, async () => {
    const f = fixture({ unprepared: true });
    const originalRow = structuredClone(f.row);
    if (flag === undefined) delete process.env.NOTIFICATIONS_ENABLED;
    else process.env.NOTIFICATIONS_ENABLED = flag;

    const scheduled = await f.service.dispatchPendingNotifications({ db: f.db as never, now: f.now });
    const immediate = await f.service.dispatchAppointmentNotifications('a');

    assert.deepEqual(scheduled, { sent: 0, failed: 0, skipped: 0, deferred: 0 });
    assert.deepEqual(immediate, { sent: 0, failed: 0, skipped: 0, deferred: 0 });
    assert.deepEqual(f.sideEffects(), { reads: 0, renders: 0, sends: 0 });
    assert.deepEqual(f.row, originalRow, 'disabled delivery must preserve the queued payload and retry state');
  });
}

// Beta booking (owner decision 2026-10-18): with delivery switched off, only a
// beta tester's own appointment is delivered, and only through the call
// scoped to that appointment; the crons stay off without touching the database.
test('disabled notifications: an unscoped (cron) dispatch returns before any database access, testers or not', async () => {
  process.env.NOTIFICATIONS_ENABLED = 'false';
  const f = fixture({ unprepared: true, betaEmails: 'customer@example.com' });
  const originalRow = structuredClone(f.row);
  assert.deepEqual(await f.service.dispatchPendingNotifications({ db: f.db as never, now: f.now }), { sent: 0, failed: 0, skipped: 0, deferred: 0 });
  assert.equal(f.settingsReads(), 0, 'the beta list is never read without an appointment');
  assert.deepEqual(f.sideEffects(), { reads: 0, renders: 0, sends: 0 });
  assert.deepEqual(f.row, originalRow);
});

test('disabled notifications: a beta tester\'s appointment is still delivered, matched case-insensitively', async (t) => {
  process.env.NOTIFICATIONS_ENABLED = 'false';
  const f = fixture({ unprepared: true, betaEmails: 'someone@example.com, CUSTOMER@example.com' });
  t.mock.timers.enable({ apis: ['Date'], now: f.now });
  const result = await f.service.dispatchAppointmentNotifications('a');
  assert.deepEqual(result, { sent: 1, failed: 0, skipped: 0, deferred: 0 });
  assert.deepEqual(f.sideEffects(), { reads: 1, renders: 1, sends: 1 });
  assert.equal(f.row.status, 'SENT');
  assert.deepEqual(f.keys, [f.row.eventKey]);
});

test('disabled notifications: any other customer\'s appointment sends nothing and keeps its queued mail', async () => {
  process.env.NOTIFICATIONS_ENABLED = 'false';
  for (const betaEmails of ['', 'someone@example.com']) {
    const f = fixture({ unprepared: true, betaEmails });
    const originalRow = structuredClone(f.row);
    assert.deepEqual(await f.service.dispatchAppointmentNotifications('a'), { sent: 0, failed: 0, skipped: 0, deferred: 0 }, betaEmails);
    assert.equal(f.settingsReads(), 1, 'one read of the list');
    assert.deepEqual(f.sideEffects(), { reads: 0, renders: 0, sends: 0 }, betaEmails);
    assert.deepEqual(f.row, originalRow, 'the queued payload and retry state are preserved');
  }
});

test('enabled notifications deliver without consulting the beta list', async (t) => {
  const f = fixture();
  t.mock.timers.enable({ apis: ['Date'], now: f.now });
  await f.service.dispatchAppointmentNotifications('a');
  assert.equal(f.sends(), 1);
  assert.equal(f.settingsReads(), 0);
});

test('enabling notifications resumes a valid queued email through immediate delivery', async (t) => {
  const f = fixture({ unprepared: true });
  t.mock.timers.enable({ apis: ['Date'], now: f.now });
  process.env.NOTIFICATIONS_ENABLED = 'false';
  await f.service.dispatchAppointmentNotifications('a');
  assert.equal(f.row.status, 'PENDING');
  assert.equal(f.row.attempts, 0);

  process.env.NOTIFICATIONS_ENABLED = 'true';
  const result = await f.service.dispatchAppointmentNotifications('a');
  assert.deepEqual(result, { sent: 1, failed: 0, skipped: 0, deferred: 0 });
  assert.deepEqual(f.sideEffects(), { reads: 1, renders: 1, sends: 1 });
  assert.equal(f.row.status, 'SENT');
  assert.equal(f.row.attempts, 1);
  assert.deepEqual(f.keys, [f.row.eventKey]);
});

test('concurrent workers claim one notification and deliver using its stable event key', async () => {
  const f = fixture();
  await Promise.all([f.service.dispatchPendingNotifications({ db: f.db as never, now: f.now }), f.service.dispatchPendingNotifications({ db: f.db as never, now: f.now })]);
  assert.equal(f.sends(), 1);
  assert.equal(f.row.status, 'SENT');
  assert.deepEqual(f.keys, [f.row.eventKey]);
});

test('a cancelled or changed appointment suppresses an obsolete confirmation', async () => {
  const f = fixture({ obsolete: true });
  await f.service.dispatchPendingNotifications({ db: f.db as never, now: f.now });
  assert.equal(f.sends(), 0);
  assert.equal(f.row.status, 'SKIPPED');
});

test('a cancellation committed during email preparation suppresses the stale confirmation before HTTP', async () => {
  const f = fixture({ changeDuringPreparation: true });
  await f.service.dispatchPendingNotifications({ db: f.db as never, now: f.now });
  assert.equal(f.sends(), 0);
  assert.equal(f.row.status, 'SKIPPED');
  assert.equal(f.row.payloadJson, '{}');
});

test('provider failure persists a retry without recording customer data in its error', async () => {
  const f = fixture({ fail: true });
  const result = await f.service.dispatchPendingNotifications({ db: f.db as never, now: f.now });
  assert.equal(result.failed, 1);
  assert.equal(f.row.status, 'PENDING');
  assert.ok(f.row.nextAttemptAt > f.now);
  assert.ok(!JSON.stringify(f.row).includes('Provider refused customer'));
});

test('an old ambiguous attempt is not retried beyond the provider deduplication window', async () => {
  const f = fixture();
  f.row.attempts = 1;
  f.row.firstAttemptAt = new Date(f.now.getTime() - 24 * 60 * 60 * 1000);
  await f.service.dispatchPendingNotifications({ db: f.db as never, now: f.now });
  assert.equal(f.sends(), 0);
  assert.equal(f.row.status, 'FAILED');
});

test('disabled delivery still enqueues notification fields and frozen values without provider calls', async () => {
  process.env.NOTIFICATIONS_ENABLED = 'false';
  let payload = '';
  let rendered = false;
  const db = {
    notificationDelivery: {
      findUnique: async () => null,
      upsert: async ({ create }: { create: { payloadJson: string } }) => { payload = create.payloadJson; return { id: 'queued' }; },
    },
  };
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
    '@/app/lib/prisma': db,
    './email-service': { prepareAppointmentEmail: async () => { rendered = true; throw new Error('Provider unavailable'); } },
  });
  const appointment = {
    id: 'a', date: new Date('2026-09-12T12:00:00Z'), notificationVersion: 2, priceAtBooking: 80, durationAtBooking: 60, notes: null,
    user: { name: 'Customer', email: 'customer@example.com', password: 'secret-hash-never-queue', sessionVersion: 4 },
    stylist: { name: 'Stylist', icalToken: 'secret-calendar-token' },
    service: { name: 'Cut', price: 100, duration: 30 },
  };
  await service.enqueueAppointmentNotification(db as never, 'CONFIRMATION', appointment as never);
  assert.equal(rendered, false);
  assert.ok(!payload.includes('secret-'));
  const saved = JSON.parse(payload);
  // Schema 2: the frozen booking amount (never the live service price) with
  // no NHS/VAT claim the booking itself did not record.
  assert.deepEqual(saved.appointment.price, { known: true, amountPence: 8000, priceType: null, vatDisplay: null, priceNature: null });
  assert.equal(saved.appointment.service.duration, 60);
  assert.equal(saved.version, 2);
  assert.equal(saved.locale, 'en-GB', 'a booking with no recorded language is mailed in English');
});

test('a request\'s salon alert queued with a held deposit carries it in the snapshot (schema 3); without one it carries none', async () => {
  const payloads: string[] = [];
  const db = {
    notificationDelivery: {
      findUnique: async () => null,
      upsert: async ({ create }: { create: { payloadJson: string } }) => { payloads.push(create.payloadJson); return { id: `queued-${payloads.length}` }; },
    },
  };
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
    '@/app/lib/prisma': db, './email-service': {},
  });
  const appointment = {
    id: 'a', date: new Date('2099-09-12T12:00:00Z'), notificationVersion: 0, priceAtBooking: 100, durationAtBooking: 60, notes: null,
    user: { name: 'Customer', email: 'customer@example.com' }, stylist: { name: 'Stylist' }, service: { name: 'Cut', duration: 60 },
  };
  await service.enqueueAppointmentNotification(db as never, 'SALON_ALERT', {
    ...appointment, paymentAttempt: { status: 'AUTHORIZED', amountPence: 2000, squarePaymentId: 'square-secret-id' },
  } as never);
  await service.enqueueAppointmentNotification(db as never, 'SALON_ALERT', { ...appointment, id: 'b' } as never);
  const [held, none] = payloads.map((payload) => JSON.parse(payload));
  assert.equal(held.appointment.schema, 3);
  assert.deepEqual(held.appointment.deposit, { amountPence: 2000, status: 'AUTHORIZED' });
  assert.ok(!payloads[0].includes('square-secret-id'), 'no Square identifiers travel with the email');
  assert.equal(none.appointment.schema, 3);
  assert.equal(none.appointment.deposit, null);
});

test('the queued deposit reaches the email at send time without a database read', async () => {
  const f = fixture({ unprepared: true });
  f.row.kind = 'SALON_ALERT';
  f.row.eventKey = 'appointment/a/0/SALON_ALERT';
  f.db.appointment.findUnique = async () => ({ id: 'a', status: 'PENDING', date: new Date('2026-09-12T12:00:00Z'), notificationVersion: 0, review: null });
  const payload = JSON.parse(f.row.payloadJson);
  payload.appointment = {
    schema: 3, id: 'a', date: '2026-09-12T12:00:00.000Z', notes: null, user: { name: 'Customer', email: 'customer@example.com' },
    stylist: { name: 'Stylist' }, service: { name: 'Cut', duration: 60 }, price: { known: false }, deposit: { amountPence: 2000, status: 'AUTHORIZED' },
  };
  f.row.payloadJson = JSON.stringify(payload);
  const prepared: unknown[] = [];
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
    '@/app/lib/prisma': f.db,
    './email-service': {
      prepareAppointmentEmail: async (_kind: string, appointment: unknown) => { prepared.push(appointment); return { from: 'f', to: 'customer@example.com', subject: 's', html: 'h' }; },
      sendPreparedEmail: async () => undefined,
    },
  });
  await service.dispatchPendingNotifications({ db: f.db as never, now: f.now });
  assert.equal(f.row.status, 'SENT');
  assert.deepEqual((prepared[0] as { deposit: unknown }).deposit, { amountPence: 2000, status: 'AUTHORIZED' });
});

test('what became of a deposit is queued with the closing mail and reaches it at send time', async () => {
  const payloads: string[] = [];
  const db = {
    notificationDelivery: {
      findUnique: async () => null,
      upsert: async ({ create }: { create: { payloadJson: string } }) => { payloads.push(create.payloadJson); return { id: `queued-${payloads.length}` }; },
    },
  };
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
    '@/app/lib/prisma': db, './email-service': {},
  });
  const appointment = {
    id: 'a', date: new Date('2099-09-12T12:00:00Z'), notificationVersion: 1, priceAtBooking: 100, durationAtBooking: 60, notes: null,
    user: { name: 'Customer', email: 'customer@example.com' }, stylist: { name: 'Stylist' }, service: { name: 'Cut', duration: 60 },
    paymentAttempt: { status: 'CAPTURED', amountPence: 2000 },
  };
  await service.enqueueAppointmentNotification(db as never, 'CANCELLATION', appointment as never, { wasConfirmed: true, depositOutcome: 'REFUNDING' });
  await service.enqueueAppointmentNotification(db as never, 'REQUEST_LAPSED', { ...appointment, id: 'b', paymentAttempt: { status: 'AUTHORIZED', amountPence: 2000 } } as never, { depositOutcome: 'RELEASED', holdExpired: true });
  await service.enqueueAppointmentNotification(db as never, 'CANCELLATION', { ...appointment, id: 'c' } as never, { wasConfirmed: false });
  const [refunded, lapsed, plain] = payloads.map((payload) => JSON.parse(payload));
  assert.deepEqual(refunded.options, { wasConfirmed: true, depositOutcome: 'REFUNDING' });
  assert.deepEqual(refunded.appointment.deposit, { amountPence: 2000, status: 'CAPTURED' });
  assert.deepEqual(lapsed.options, { depositOutcome: 'RELEASED', holdExpired: true });
  assert.deepEqual(plain.options, { wasConfirmed: false }, 'nothing added without an outcome');

  // At send time the options travel from the payload alone.
  const f = fixture({ unprepared: true });
  f.row.kind = 'CANCELLATION';
  f.row.eventKey = 'appointment/a/0/CANCELLATION';
  f.db.appointment.findUnique = async () => ({ id: 'a', status: 'CANCELLED', date: new Date('2026-09-12T12:00:00Z'), notificationVersion: 0, review: null });
  const payload = JSON.parse(f.row.payloadJson);
  payload.options = { wasConfirmed: true, depositOutcome: 'KEPT' };
  payload.appointment = { ...refunded.appointment, date: '2026-09-12T12:00:00.000Z' };
  f.row.payloadJson = JSON.stringify(payload);
  const prepared: { options: Record<string, unknown> }[] = [];
  const sender = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
    '@/app/lib/prisma': f.db,
    './email-service': {
      prepareAppointmentEmail: async (_kind: string, _appointment: unknown, options: Record<string, unknown>) => { prepared.push({ options }); return { from: 'f', to: 'customer@example.com', subject: 's', html: 'h' }; },
      sendPreparedEmail: async () => undefined,
    },
  });
  await sender.dispatchPendingNotifications({ db: f.db as never, now: f.now });
  assert.equal(f.row.status, 'SENT');
  assert.equal(prepared[0].options.depositOutcome, 'KEPT');
  assert.equal(prepared[0].options.wasConfirmed, true);
});

test('customer mail keeps the booking language; the salon alert uses the salon setting', async () => {
  const payloads: Record<string, { locale: string; appointment: { service: { name: string }; price: unknown } }> = {};
  const db = {
    notificationDelivery: {
      findUnique: async () => null,
      upsert: async ({ create }: { create: { kind: string; payloadJson: string } }) => { payloads[create.kind] = JSON.parse(create.payloadJson); return { id: create.kind }; },
    },
    siteSettings: { findUnique: async () => ({ salonNotificationLocale: 'zh-HK' }) },
    contentTranslation: {
      findUnique: async ({ where }: { where: { entityType_entityId_locale: { locale: string } } }) =>
        where.entityType_entityId_locale.locale === 'zh-HK' ? { fieldsJson: JSON.stringify({ name: '長髮洗剪吹' }) } : null,
    },
  };
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
    '@/app/lib/prisma': db, './email-service': {},
  });
  const booked = {
    id: 'a', serviceId: 'svc', date: new Date('2099-09-12T12:00:00Z'), notificationVersion: 1, notes: null,
    priceAtBooking: null, durationAtBooking: 60, quoteJson: null,
    // Booked on /zh-hk. An English-speaking admin confirming it later changes nothing.
    notificationLocale: 'zh-HK',
    user: { name: '陳小姐', email: 'chan@example.com' }, stylist: { name: 'Ivan' }, service: { name: 'Long Hair - Wash, Haircut & Blow Dry', duration: 60 },
  };
  await service.enqueueAppointmentNotification(db as never, 'CONFIRMATION', booked as never);
  await service.enqueueAppointmentNotification(db as never, 'SALON_ALERT', { ...booked, notificationLocale: 'en-GB' } as never);
  assert.equal(payloads.CONFIRMATION.locale, 'zh-HK');
  assert.equal(payloads.CONFIRMATION.appointment.service.name, '長髮洗剪吹');
  // A booking made before prices were recorded is never mailed with an invented amount.
  assert.deepEqual(payloads.CONFIRMATION.appointment.price, { known: false });
  assert.equal(payloads.SALON_ALERT.locale, 'zh-HK', 'the salon alert follows the salon setting, not the customer');
});

test('an event queued before languages existed is prepared in English and its frozen body is reused on retry', async () => {
  process.env.NOTIFICATIONS_ENABLED = 'true';
  const locales: string[] = [];
  const row = {
    id: 'n1', eventKey: 'appointment/a/0/CONFIRMATION', kind: 'CONFIRMATION', appointmentId: 'a', status: 'PENDING', attempts: 0, firstAttemptAt: null, lockToken: null as string | null,
    payloadJson: JSON.stringify({ version: 0, date: '2099-09-12T12:00:00.000Z', appointment: { id: 'a', date: '2099-09-12T12:00:00.000Z', user: { email: 'c@example.com', name: 'C' }, stylist: { name: 'S' }, service: { name: 'Cut', price: 80, duration: 60 } } }),
  };
  const db = {
    notificationDelivery: {
      findMany: async () => [{ id: row.id, firstAttemptAt: null }],
      updateMany: async ({ data }: { data: Record<string, unknown> }) => { Object.assign(row, data); return { count: 1 }; },
      findUnique: async () => ({ ...row }),
    },
    appointment: { findUnique: async () => ({ date: new Date('2099-09-12T12:00:00.000Z'), status: 'CONFIRMED', notificationVersion: 0, review: null }), updateMany: async () => ({ count: 1 }) },
    $transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
    '@/app/lib/prisma': db,
    './email-service': {
      prepareAppointmentEmail: async (_kind: string, _appointment: unknown, _options: unknown, locale: string) => { locales.push(locale); return { from: 'f', to: 'c@example.com', subject: 's', html: 'h' }; },
      sendPreparedEmail: async () => { throw new Error('provider down'); },
    },
  });
  await service.dispatchPendingNotifications({ db: db as never, now: new Date('2099-09-01T00:00:00Z') });
  assert.deepEqual(locales, ['en-GB']);
  assert.ok(JSON.parse(row.payloadJson).email, 'the prepared request is frozen before sending');
  row.status = 'PENDING';
  await service.dispatchPendingNotifications({ db: db as never, now: new Date('2099-09-01T01:00:00Z') });
  assert.deepEqual(locales, ['en-GB'], 'a retry resends the frozen body; it is never re-rendered in a newer template');
  process.env.NOTIFICATIONS_ENABLED = 'false';
});

test('walk-in customer notifications are not queued, while the salon alert is preserved', async () => {
  const queued: string[] = [];
  const db = { notificationDelivery: {
    findUnique: async () => null,
    upsert: async ({ create }: { create: { kind: string } }) => { queued.push(create.kind); return { id: 'queued' }; },
  } };
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
    '@/app/lib/prisma': db, './email-service': {},
  });
  const appointment = {
    id: 'a', date: new Date('2026-09-12T12:00:00Z'), notificationVersion: 0, notes: null,
    priceAtBooking: 80, durationAtBooking: 60,
    user: { name: 'Walk-in', email: placeholderEmailFor('phone-booking') },
    stylist: { name: 'Stylist' }, service: { name: 'Cut', price: 80, duration: 60 },
  };
  for (const kind of ['CONFIRMATION', 'CANCELLATION', 'RESCHEDULE', 'REMINDER', 'REVIEW_REQUEST', 'REQUEST_RECEIVED', 'SALON_ALERT'] as const) {
    await service.enqueueAppointmentNotification(db as never, kind, appointment as never);
  }
  assert.deepEqual(queued, ['SALON_ALERT']);
});

for (const prepared of [false, true]) {
  test(`existing ${prepared ? 'prepared' : 'unprepared'} walk-in mail is skipped without sending or retrying`, async () => {
    const f = fixture({ unprepared: !prepared });
    const payload = JSON.parse(f.row.payloadJson);
    if (prepared) payload.email.to = placeholderEmailFor('old-booking');
    else payload.appointment.user.email = placeholderEmailFor('old-booking');
    f.row.payloadJson = JSON.stringify(payload);
    const result = await f.service.dispatchPendingNotifications({ db: f.db as never, now: f.now });
    assert.deepEqual(result, { sent: 0, failed: 0, skipped: 1, deferred: 0 });
    assert.equal(f.row.status, 'SKIPPED');
    assert.equal(f.row.payloadJson, '{}');
    assert.equal(f.sideEffects().renders, 0);
    assert.equal(f.sends(), 0);
  });
}

test('a queued salon alert for a walk-in still reaches the salon', async () => {
  const f = fixture({ unprepared: true });
  f.row.kind = 'SALON_ALERT';
  f.db.appointment.findUnique = async () => ({ id: 'a', status: 'PENDING', date: new Date('2026-09-12T12:00:00Z'), notificationVersion: 0, review: null });
  const payload = JSON.parse(f.row.payloadJson);
  payload.appointment.user.email = placeholderEmailFor('walk-in');
  f.row.payloadJson = JSON.stringify(payload);
  const result = await f.service.dispatchPendingNotifications({ db: f.db as never, now: f.now });
  assert.equal(result.sent, 1);
  assert.equal(f.row.status, 'SENT');
});

function requestFixture(kind: string, state: { status: string; requestedAt: string | null; date?: string }) {
  const now = new Date('2099-09-01T12:00:00Z');
  const requestedAt = '2099-09-01T11:00:00.000Z';
  // The queued payload and the booking agree on the date, so only the request rules decide.
  const date = new Date(state.date ?? '2099-09-14T12:00:00Z').toISOString();
  const row = {
    id: 'job-r', eventKey: `appointment/a/0/${kind}/${requestedAt}`, kind, appointmentId: 'a', status: 'PENDING', attempts: 0,
    firstAttemptAt: null as Date | null, nextAttemptAt: now, createdAt: now, lockedAt: null as Date | null, lockToken: null as string | null,
    payloadJson: JSON.stringify({
      version: 0, date, locale: 'en-GB',
      appointment: { schema: 2, id: 'a', date, notes: null, user: { name: 'Amy', email: 'amy@example.test' }, stylist: { name: 'Ivan' }, service: { name: 'Cut', duration: 60 }, price: { known: false } },
      options: { requestedDate: '2099-09-15T09:00:00.000Z', requestedAt },
    }),
  };
  let sends = 0;
  const prepared: unknown[] = [];
  const db = {
    notificationDelivery: {
      findMany: async () => [row],
      findUnique: async () => ({ ...row }),
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
        if (where.lockToken && where.lockToken !== row.lockToken) return { count: 0 };
        const increment = data.attempts as { increment?: number } | undefined;
        Object.assign(row, data, { attempts: row.attempts + (increment?.increment ?? 0) });
        return { count: 1 };
      },
    },
    appointment: {
      findUnique: async () => ({ id: 'a', status: state.status, date: new Date(date), notificationVersion: 0, review: null, rescheduleRequestedAt: state.requestedAt ? new Date(state.requestedAt) : null }),
      updateMany: async () => ({ count: 1 }),
    },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
    '@/app/lib/prisma': db,
    './email-service': {
      prepareAppointmentEmail: async (_kind: string, _appointment: unknown, options: unknown) => { prepared.push(options); return { from: 'Salon <b@example.com>', to: 'amy@example.test', subject: 'S', html: '<p>S</p>' }; },
      sendPreparedEmail: async () => { sends++; },
    },
  });
  return { service, db, row, now, sends: () => sends, prepared };
}

const OPEN = '2099-09-01T11:00:00.000Z';
const OTHER = '2099-09-01T11:30:00.000Z';
for (const [kind, state, expected] of [
  // Retired customer email (2026-10-18): one queued before is skipped even while its request is open.
  ['RESCHEDULE_REQUEST_RECEIVED', { status: 'CONFIRMED', requestedAt: OPEN }, 'SKIPPED'],
  ['RESCHEDULE_REQUEST_RECEIVED', { status: 'CONFIRMED', requestedAt: OTHER }, 'SKIPPED'],
  ['RESCHEDULE_REQUEST_RECEIVED', { status: 'CONFIRMED', requestedAt: null }, 'SKIPPED'],
  ['SALON_RESCHEDULE_ALERT', { status: 'CONFIRMED', requestedAt: OPEN }, 'SENT'],
  ['SALON_RESCHEDULE_ALERT', { status: 'CANCELLED', requestedAt: OPEN }, 'SKIPPED'],
  ['RESCHEDULE_DECLINED', { status: 'CONFIRMED', requestedAt: null }, 'SENT'],
  ['RESCHEDULE_DECLINED', { status: 'CONFIRMED', requestedAt: OTHER }, 'SENT'],
  ['RESCHEDULE_DECLINED', { status: 'CONFIRMED', requestedAt: OPEN }, 'SKIPPED'],
  ['RESCHEDULE_DECLINED', { status: 'CANCELLED', requestedAt: null }, 'SKIPPED'],
  ['RESCHEDULE_LAPSED', { status: 'CONFIRMED', requestedAt: null }, 'SENT'],
  ['RESCHEDULE_LAPSED', { status: 'CONFIRMED', requestedAt: null, date: '2099-08-31T12:00:00Z' }, 'SKIPPED'],
] as const) {
  test(`${kind} with request ${state.requestedAt ?? 'cleared'} on a ${state.status} booking is ${expected}`, async () => {
    const f = requestFixture(kind, state);
    await f.service.dispatchPendingNotifications({ db: f.db as never, now: f.now });
    assert.equal(f.row.status, expected);
    assert.equal(f.sends(), expected === 'SENT' ? 1 : 0);
  });
}

test('a request email is prepared with its requested date', async () => {
  const f = requestFixture('SALON_RESCHEDULE_ALERT', { status: 'CONFIRMED', requestedAt: OPEN });
  await f.service.dispatchPendingNotifications({ db: f.db as never, now: f.now });
  assert.equal((f.prepared[0] as { requestedDate: Date }).requestedDate.toISOString(), '2099-09-15T09:00:00.000Z');
});

test('request emails are keyed by the request, so a replacement queues new events', async () => {
  const upserts: { eventKey: string }[] = [];
  const db = {
    notificationDelivery: { findUnique: async () => null, upsert: async ({ create }: { create: { eventKey: string } }) => { upserts.push(create); return { id: create.eventKey }; } },
    appointment: {},
  };
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', { '@/app/lib/prisma': db, './email-service': {} });
  const appointment = { id: 'a', date: new Date('2099-09-14T12:00:00Z'), priceAtBooking: null, durationAtBooking: 60, notificationVersion: 3, notes: null, user: { email: 'amy@example.test', name: 'Amy' }, stylist: { name: 'Ivan' }, service: { name: 'Cut', duration: 60 } };
  const requestedDate = new Date('2099-09-15T09:00:00Z');
  await service.enqueueAppointmentNotification(db as never, 'SALON_RESCHEDULE_ALERT', appointment, { requestedDate, requestedAt: new Date('2099-09-01T11:00:00Z') });
  await service.enqueueAppointmentNotification(db as never, 'SALON_RESCHEDULE_ALERT', appointment, { requestedDate, requestedAt: new Date('2099-09-01T11:30:00Z') });
  assert.deepEqual(upserts.map((event) => event.eventKey), [
    'appointment/a/3/SALON_RESCHEDULE_ALERT/2099-09-01T11:00:00.000Z',
    'appointment/a/3/SALON_RESCHEDULE_ALERT/2099-09-01T11:30:00.000Z',
  ]);
  await assert.rejects(service.enqueueAppointmentNotification(db as never, 'RESCHEDULE_DECLINED', appointment, { requestedDate }), /requestedAt/);
});

test('LATE_CANCELLED is held until notBefore, kept only while the late cancellation stands and is not stale', async () => {
  const appointmentDate = new Date('2026-09-12T12:00:00Z');
  const queued: { eventKey: string; kind: string; nextAttemptAt?: Date; payloadJson: string }[] = [];
  const enqueueDb = {
    notificationDelivery: {
      findUnique: async () => null,
      upsert: async ({ create }: { create: (typeof queued)[number] }) => { queued.push(create); return { id: 'queued' }; },
    },
  };
  const appointment = {
    id: 'a', date: appointmentDate, notificationVersion: 1, priceAtBooking: 100, durationAtBooking: 60, notes: null,
    user: { name: 'Customer', email: 'customer@example.com' }, stylist: { name: 'Stylist' }, service: { name: 'Cut', duration: 60 },
    paymentAttempt: { status: 'CAPTURED', amountPence: 2000 },
  };
  const notBefore = new Date('2026-09-12T12:45:00Z');
  const enqueueService = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', { '@/app/lib/prisma': enqueueDb, './email-service': {} });
  await enqueueService.enqueueAppointmentNotification(enqueueDb as never, 'LATE_CANCELLED', appointment as never, { salonPhone: '07831 830898', depositOutcome: 'KEPT', notBefore });
  await enqueueService.enqueueAppointmentNotification(enqueueDb as never, 'CANCELLATION', { ...appointment, id: 'b' } as never, { wasConfirmed: true });
  assert.equal(queued[0].kind, 'LATE_CANCELLED');
  assert.equal(queued[0].nextAttemptAt?.toISOString(), notBefore.toISOString(), 'created with the delayed attempt time');
  assert.deepEqual({ ...JSON.parse(queued[0].payloadJson).options }, { salonPhone: '07831 830898', depositOutcome: 'KEPT' });
  assert.equal('nextAttemptAt' in queued[1], false, 'other mail keeps the default (immediate) attempt time');

  // Dispatch 31 minutes after the cancellation was queued, per the current state of the booking.
  const dispatchAt = async (current: { status: string; lateCancelledAt: Date | null; notificationVersion: number }, now: Date) => {
    const row = { id: 'job', eventKey: 'appointment/a/1/LATE_CANCELLED', kind: 'LATE_CANCELLED', appointmentId: 'a', status: 'PENDING', attempts: 0, firstAttemptAt: null as Date | null, nextAttemptAt: notBefore, createdAt: appointmentDate, lockedAt: null as Date | null, lockToken: null as string | null, payloadJson: queued[0].payloadJson };
    let sends = 0;
    const db = {
      notificationDelivery: {
        findMany: async ({ where }: { where: { OR: { status: string; nextAttemptAt?: { lte: Date } }[] } }) => (where.OR[0].nextAttemptAt!.lte >= row.nextAttemptAt && row.status === 'PENDING' ? [row] : []),
        findUnique: async () => ({ ...row }),
        updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          if (where.lockToken && where.lockToken !== row.lockToken) return { count: 0 };
          const increment = data.attempts as { increment?: number } | undefined;
          Object.assign(row, data, { attempts: row.attempts + (increment?.increment ?? 0) });
          return { count: 1 };
        },
      },
      appointment: { findUnique: async () => ({ id: 'a', date: appointmentDate, review: null, rescheduleRequestedAt: null, ...current }), updateMany: async () => ({ count: 1 }) },
      $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
    };
    const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
      '@/app/lib/prisma': db,
      './email-service': {
        prepareAppointmentEmail: async () => ({ from: 'Salon <booking@example.com>', to: 'customer@example.com', subject: 'Cancelled', html: '<p>Cancelled</p>' }),
        sendPreparedEmail: async () => { sends++; },
      },
    });
    const result = await service.dispatchPendingNotifications({ db: db as never, now });
    return { result, sends, row };
  };
  const afterDelay = new Date(notBefore.getTime() + 60_000);
  const cancelled = { status: 'CANCELLED', lateCancelledAt: new Date('2026-09-12T12:15:00Z'), notificationVersion: 1 };

  const early = await dispatchAt(cancelled, new Date(notBefore.getTime() - 60_000));
  assert.deepEqual(early.result, { sent: 0, failed: 0, skipped: 0, deferred: 0 }, 'not due before notBefore');

  const sent = await dispatchAt(cancelled, afterDelay);
  assert.equal(sent.result.sent, 1);
  assert.equal(sent.sends, 1);

  const restored = await dispatchAt({ status: 'CONFIRMED', lateCancelledAt: null, notificationVersion: 2 }, afterDelay);
  assert.equal(restored.result.skipped, 1, 'a restored booking sends nothing');
  assert.equal(restored.sends, 0);

  const cancelledByOther = await dispatchAt({ ...cancelled, lateCancelledAt: null }, afterDelay);
  assert.equal(cancelledByOther.result.skipped, 1, 'a cancellation that is not the late rule\'s sends nothing');

  const stale = await dispatchAt(cancelled, new Date(appointmentDate.getTime() + 24 * 3_600_000 + 60_000));
  assert.equal(stale.result.skipped, 1, 'held-back mail a day after the appointment is dropped');
  assert.equal(stale.sends, 0);
});

// Plan §7b: one email per refund row, sent while that refund still counts as
// returned — whatever happened to the booking since — and never once it failed.
test('DEPOSIT_REFUNDED is keyed by its refund, needs the amount, and is sent only while the refund counts as returned', async () => {
  const queued: { eventKey: string; kind: string; payloadJson: string }[] = [];
  const enqueueDb = {
    notificationDelivery: {
      findUnique: async ({ where }: { where: { eventKey: string } }) => (queued.some((row) => row.eventKey === where.eventKey) ? { id: 'existing' } : null),
      upsert: async ({ create }: { create: (typeof queued)[number] }) => { queued.push(create); return { id: 'queued' }; },
    },
  };
  const appointment = {
    id: 'a', date: new Date('2026-09-12T12:00:00Z'), notificationVersion: 4, priceAtBooking: 100, durationAtBooking: 60, notes: null,
    user: { name: 'Customer', email: 'customer@example.com' }, stylist: { name: 'Stylist' }, service: { name: 'Cut', duration: 60 },
    paymentAttempt: { status: 'CAPTURED', amountPence: 2000 },
  };
  const enqueueService = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', { '@/app/lib/prisma': enqueueDb, './email-service': {} });
  await enqueueService.enqueueAppointmentNotification(enqueueDb as never, 'DEPOSIT_REFUNDED', appointment as never, { refundId: 'refund-1', refundedPence: 500 });
  await enqueueService.enqueueAppointmentNotification(enqueueDb as never, 'DEPOSIT_REFUNDED', appointment as never, { refundId: 'refund-1', refundedPence: 500 });
  await enqueueService.enqueueAppointmentNotification(enqueueDb as never, 'DEPOSIT_REFUNDED', appointment as never, { refundId: 'refund-2', refundedPence: 1500 });
  assert.deepEqual(queued.map((row) => row.eventKey), ['appointment/a/4/DEPOSIT_REFUNDED/refund-1', 'appointment/a/4/DEPOSIT_REFUNDED/refund-2'], 'one per refund, never twice');
  assert.deepEqual(JSON.parse(queued[0].payloadJson).options, { refundedPence: 500, refundId: 'refund-1' });
  await assert.rejects(enqueueService.enqueueAppointmentNotification(enqueueDb as never, 'DEPOSIT_REFUNDED', appointment as never, { refundedPence: 500 }), /requires refundId/);
  await assert.rejects(enqueueService.enqueueAppointmentNotification(enqueueDb as never, 'DEPOSIT_REFUNDED', appointment as never, { refundId: 'refund-3' }), /requires refundId/);

  const dispatch = async (refund: { status: string; attempt: { appointmentId: string } } | null, booking: Record<string, unknown> = {}) => {
    const row = { id: 'job', eventKey: queued[0].eventKey, kind: 'DEPOSIT_REFUNDED', appointmentId: 'a', status: 'PENDING', attempts: 0, firstAttemptAt: null as Date | null, nextAttemptAt: new Date('2026-09-11T12:00:00Z'), createdAt: new Date('2026-09-11T12:00:00Z'), lockedAt: null as Date | null, lockToken: null as string | null, payloadJson: queued[0].payloadJson };
    let sends = 0;
    const db = {
      notificationDelivery: {
        findMany: async () => (row.status === 'PENDING' ? [row] : []),
        findUnique: async () => ({ ...row }),
        updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
          if (where.lockToken && where.lockToken !== row.lockToken) return { count: 0 };
          const increment = data.attempts as { increment?: number } | undefined;
          Object.assign(row, data, { attempts: row.attempts + (increment?.increment ?? 0) });
          return { count: 1 };
        },
      },
      appointment: {
        findUnique: async () => ({ id: 'a', date: new Date('2026-09-12T12:00:00Z'), status: 'CONFIRMED', notificationVersion: 4, review: null, rescheduleRequestedAt: null, lateCancelledAt: null, user: { email: 'customer@example.com' }, ...booking }),
        updateMany: async () => ({ count: 1 }),
      },
      paymentRefund: { findUnique: async () => refund },
      $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
    };
    const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
      '@/app/lib/prisma': db,
      './email-service': {
        prepareAppointmentEmail: async () => ({ from: 'Salon <booking@example.com>', to: 'customer@example.com', subject: 'Refunded', html: '<p>Refunded</p>' }),
        sendPreparedEmail: async () => { sends++; },
      },
    });
    const result = await service.dispatchPendingNotifications({ db: db as never, now: new Date('2026-09-11T12:01:00Z') });
    return { result, sends };
  };
  const ours = { appointmentId: 'a' };
  for (const status of ['PENDING', 'COMPLETED', 'SETTLED_EXTERNALLY']) assert.equal((await dispatch({ status, attempt: ours })).sends, 1, status);
  // Moved or cancelled since: the money still went back, so the customer still hears.
  assert.equal((await dispatch({ status: 'COMPLETED', attempt: ours }, { status: 'CANCELLED', notificationVersion: 5, date: new Date('2026-09-20T12:00:00Z') })).sends, 1);
  for (const status of ['FAILED', 'REJECTED', 'UNKNOWN']) assert.equal((await dispatch({ status, attempt: ours })).sends, 0, status);
  assert.equal((await dispatch(null)).sends, 0, 'no such refund');
  assert.equal((await dispatch({ status: 'COMPLETED', attempt: { appointmentId: 'other' } })).sends, 0, 'another booking\'s refund');

  // Switched off: nothing is sent, the row stays queued.
  process.env.NOTIFICATIONS_ENABLED = 'false';
  assert.deepEqual((await dispatch({ status: 'COMPLETED', attempt: ours })), { result: { sent: 0, failed: 0, skipped: 0, deferred: 0 }, sends: 0 });
});

test('the recorded consultation credit and the consultation flag travel in the snapshot; an old payload without them still renders as before', async () => {
  const payloads: string[] = [];
  const db = {
    notificationDelivery: {
      findUnique: async () => null,
      upsert: async ({ create }: { create: { payloadJson: string } }) => { payloads.push(create.payloadJson); return { id: `queued-${payloads.length}` }; },
    },
  };
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
    '@/app/lib/prisma': db, './email-service': {},
  });
  const appointment = {
    id: 'a', date: new Date('2099-09-12T12:00:00Z'), notificationVersion: 0, priceAtBooking: 100, durationAtBooking: 60, notes: null,
    user: { name: 'Customer', email: 'customer@example.com' }, stylist: { name: 'Stylist' }, service: { name: 'Cut', duration: 60 },
  };
  await service.enqueueAppointmentNotification(db as never, 'CONFIRMATION', { ...appointment, consultationCreditPence: 1500 } as never);
  await service.enqueueAppointmentNotification(db as never, 'CONFIRMATION', { ...appointment, id: 'b', service: { ...appointment.service, isConsultation: true } } as never);
  await service.enqueueAppointmentNotification(db as never, 'CONFIRMATION', { ...appointment, id: 'c', service: { ...appointment.service, isPatchTest: true }, consultationCreditPence: 0 } as never);
  await service.enqueueAppointmentNotification(db as never, 'CONFIRMATION', { ...appointment, id: 'd' } as never);
  const [credited, consultation, patchTest, plain] = payloads.map((payload) => JSON.parse(payload).appointment);
  assert.equal(credited.consultationCreditPence, 1500);
  assert.equal(credited.isConsultation, false);
  assert.equal(consultation.isConsultation, true);
  assert.equal(consultation.consultationCreditPence, null);
  assert.equal(patchTest.isConsultation, true, 'a patch test is a consultation here too');
  assert.equal(patchTest.consultationCreditPence, null, 'a zero credit is no credit');
  assert.equal(plain.consultationCreditPence, null);
  assert.equal(plain.isConsultation, false);
});

test('a snapshot queued before credit existed is prepared with neither field', async () => {
  const f = fixture({ unprepared: true });
  const payload = JSON.parse(f.row.payloadJson);
  payload.appointment = {
    schema: 3, id: 'a', date: '2026-09-12T12:00:00.000Z', notes: null, user: { name: 'Customer', email: 'customer@example.com' },
    stylist: { name: 'Stylist' }, service: { name: 'Cut', duration: 60 }, price: { known: false }, deposit: null,
  };
  f.row.payloadJson = JSON.stringify(payload);
  const prepared: Record<string, unknown>[] = [];
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
    '@/app/lib/prisma': f.db,
    './email-service': {
      prepareAppointmentEmail: async (_kind: string, appointment: Record<string, unknown>) => { prepared.push(appointment); return { from: 'f', to: 'customer@example.com', subject: 's', html: 'h' }; },
      sendPreparedEmail: async () => undefined,
    },
  });
  await service.dispatchPendingNotifications({ db: f.db as never, now: f.now });
  assert.equal(f.row.status, 'SENT');
  assert.ok(!('consultationCreditPence' in prepared[0]) && !('isConsultation' in prepared[0]));
});

// --- The "short version" of the customer emails (owner decision 2026-10-18) --

test('the retired customer emails are the request and reschedule acknowledgements and the review invitation', async () => {
  const { RETIRED_CUSTOMER_EMAIL_KINDS, isRetiredCustomerEmailKind } = await import('./email-content');
  assert.deepEqual([...RETIRED_CUSTOMER_EMAIL_KINDS].sort(), ['REQUEST_RECEIVED', 'RESCHEDULE_REQUEST_RECEIVED', 'REVIEW_REQUEST']);
  for (const kind of ['CONFIRMATION', 'CANCELLATION', 'RESCHEDULE', 'RESCHEDULE_DECLINED', 'RESCHEDULE_LAPSED', 'REQUEST_LAPSED', 'LATE_CANCELLED', 'REMINDER', 'SALON_ALERT', 'SALON_RESCHEDULE_ALERT']) {
    assert.equal(isRetiredCustomerEmailKind(kind), false, `${kind} is still sent`);
  }
});

test('a retired customer email is never queued: no row, no read, for any customer', async () => {
  const calls = [] as string[];
  const db = { notificationDelivery: {
    findUnique: async () => { calls.push('findUnique'); return null; },
    upsert: async ({ create }: { create: { kind: string } }) => { calls.push(`upsert ${create.kind}`); return { id: 'queued' }; },
  } };
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', { '@/app/lib/prisma': db, './email-service': {} });
  const appointment = {
    id: 'a', date: new Date('2099-09-12T12:00:00Z'), notificationVersion: 0, notes: null, priceAtBooking: 80, durationAtBooking: 60,
    user: { name: 'Customer', email: 'customer@example.com' }, stylist: { name: 'Stylist' }, service: { name: 'Cut', duration: 60 },
    paymentAttempt: { status: 'AUTHORIZED', amountPence: 2000 },
  };
  const request = { requestedDate: new Date('2099-09-15T09:00:00Z'), requestedAt: new Date('2099-09-01T11:00:00Z'), salonPhone: '07831 830898' };
  for (const kind of ['REQUEST_RECEIVED', 'RESCHEDULE_REQUEST_RECEIVED', 'REVIEW_REQUEST'] as const) {
    assert.equal(await service.enqueueAppointmentNotification(db as never, kind, appointment as never, request), null, kind);
  }
  assert.equal(calls.length, 0);
  // The salon's alerts are unchanged.
  await service.enqueueAppointmentNotification(db as never, 'SALON_ALERT', appointment as never);
  await service.enqueueAppointmentNotification(db as never, 'SALON_RESCHEDULE_ALERT', appointment as never, request);
  assert.deepEqual(calls.filter((call) => call.startsWith('upsert')), ['upsert SALON_ALERT', 'upsert SALON_RESCHEDULE_ALERT']);
});

for (const kind of ['REQUEST_RECEIVED', 'RESCHEDULE_REQUEST_RECEIVED', 'REVIEW_REQUEST'] as const) {
  for (const prepared of [false, true]) {
    test(`a ${prepared ? 'prepared' : 'unprepared'} ${kind} queued before it was retired is skipped at dispatch, payload cleared, never sent`, async () => {
      const f = fixture({ unprepared: !prepared });
      f.row.kind = kind;
      f.row.eventKey = `appointment/a/0/${kind}`;
      let appointmentReads = 0;
      f.db.appointment.findUnique = async () => { appointmentReads++; return { id: 'a', status: 'PENDING', date: new Date('2026-09-12T12:00:00Z'), notificationVersion: 0, review: null }; };
      const result = await f.service.dispatchPendingNotifications({ db: f.db as never, now: f.now });
      assert.deepEqual(result, { sent: 0, failed: 0, skipped: 1, deferred: 0 });
      assert.equal(f.row.status, 'SKIPPED');
      assert.equal(f.row.payloadJson, '{}', 'the personal copy is cleared like any stale row');
      assert.equal(f.sideEffects().renders, 0);
      assert.equal(f.sends(), 0);
      assert.equal(appointmentReads, 0, 'decided from the kind alone');
    });
  }
}

// A REMINDER only for a booking confirmed at least 24 hours before its start,
// re-checked at dispatch so a reminder queued earlier obeys the rule too.
for (const [label, confirmedHoursBefore, expected] of [
  ['confirmed 23 hours before its start', 23, 'SKIPPED'],
  ['confirmed 23h59m before its start', 23 + 59 / 60, 'SKIPPED'],
  ['confirmed exactly 24 hours before its start', 24, 'SENT'],
  ['confirmed 3 days before its start', 72, 'SENT'],
  ['with no confirmation notice', null, 'SENT'],
] as const) {
  test(`a queued reminder for a booking ${label} is ${expected}`, async (t) => {
    const f = fixture();
    t.mock.timers.enable({ apis: ['Date'], now: f.now });
    f.row.kind = 'REMINDER';
    f.row.eventKey = 'appointment/a/0/REMINDER';
    const start = new Date('2026-09-12T12:00:00Z');
    const lookups: Record<string, unknown>[] = [];
    (f.db.notificationDelivery as Record<string, unknown>).findFirst = async ({ where }: { where: Record<string, unknown> }) => {
      lookups.push(where);
      return confirmedHoursBefore === null ? null : { createdAt: new Date(start.getTime() - confirmedHoursBefore * 3_600_000) };
    };
    await f.service.dispatchPendingNotifications({ db: f.db as never, now: f.now });
    assert.equal(f.row.status, expected);
    assert.equal(f.sends(), expected === 'SENT' ? 1 : 0);
    assert.deepEqual(lookups[0], { appointmentId: 'a', kind: 'CONFIRMATION' }, 'the earliest CONFIRMATION notice dates the confirmation');
  });
}

// request-lapse-notice.ts knows an online request by the salon alert it queued
// at version 0: the key it looks up must be the one the outbox writes.
test('an online request\'s first salon alert is written under the key the lapse notice looks for', async () => {
  const keys: string[] = [];
  const db = { notificationDelivery: {
    findUnique: async () => null,
    upsert: async ({ create }: { create: { eventKey: string } }) => { keys.push(create.eventKey); return { id: create.eventKey }; },
  } };
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', { '@/app/lib/prisma': db, './email-service': {} });
  const { onlineRequestAlertKey } = loadServerModule<typeof import('./request-lapse-notice')>('src/app/services/request-lapse-notice.ts', {});
  const created = {
    id: 'cm-online', date: new Date('2099-09-12T12:00:00Z'), notificationVersion: 0, notes: null, priceAtBooking: 80, durationAtBooking: 60,
    user: { name: 'Customer', email: 'customer@example.com' }, stylist: { name: 'Stylist' }, service: { name: 'Cut', duration: 60 },
  };
  await service.enqueueAppointmentNotification(db as never, 'SALON_ALERT', created as never);
  // A staff move of a pencil-in queues its alert only after bumping the version.
  await service.enqueueAppointmentNotification(db as never, 'SALON_ALERT', { ...created, id: 'cm-pencil', notificationVersion: 1 } as never);
  assert.deepEqual(keys, [onlineRequestAlertKey('cm-online'), 'appointment/cm-pencil/1/SALON_ALERT']);
  assert.notEqual(keys[1], onlineRequestAlertKey('cm-pencil'));
});

// Reply deadline (owner decision 2026-12-10): the staff reminder carries its
// deadline to the email, and goes only while the request can still be answered.
test('a reply reminder reaches the email with its deadline, and is dropped once answered or past the deadline', async () => {
  for (const [label, status, replyBy, expected] of [
    ['still waiting', 'PENDING', '2026-09-11T20:00:00.000Z', 'SENT'],
    ['answered', 'CONFIRMED', '2026-09-11T20:00:00.000Z', 'SKIPPED'],
    ['deadline passed', 'PENDING', '2026-09-11T11:00:00.000Z', 'SKIPPED'],
  ] as const) {
    const f = fixture({ unprepared: true });
    f.row.kind = 'SALON_REPLY_REMINDER';
    f.row.eventKey = 'appointment/a/0/SALON_REPLY_REMINDER';
    f.db.appointment.findUnique = async () => ({ id: 'a', status, date: new Date('2026-09-12T12:00:00Z'), notificationVersion: 0, review: null });
    const payload = JSON.parse(f.row.payloadJson);
    payload.options = { replyBy };
    f.row.payloadJson = JSON.stringify(payload);
    const prepared: { kind: string; options: { replyBy?: unknown } }[] = [];
    const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
      '@/app/lib/prisma': f.db,
      './email-service': {
        prepareAppointmentEmail: async (kind: string, _appointment: unknown, options: { replyBy?: unknown }) => {
          prepared.push({ kind, options });
          return { from: 'f', to: 'salon@example.com', subject: 's', html: 'h' };
        },
        sendPreparedEmail: async () => undefined,
      },
    });
    await service.dispatchPendingNotifications({ db: f.db as never, now: f.now });
    assert.equal(f.row.status, expected, label);
    if (expected === 'SENT') {
      assert.equal(prepared[0].kind, 'SALON_REPLY_REMINDER');
      assert.ok(prepared[0].options.replyBy instanceof Date);
      assert.equal((prepared[0].options.replyBy as Date).toISOString(), replyBy);
    } else {
      assert.equal(prepared.length, 0, label);
    }
  }
});

test('a reply reminder is a salon email and is queued with its deadline', async () => {
  const payloads: string[] = [];
  const db = {
    notificationDelivery: {
      findUnique: async () => null,
      upsert: async ({ create }: { create: { payloadJson: string } }) => { payloads.push(create.payloadJson); return { id: 'n' }; },
    },
    appointment: {},
    siteSettings: { findUnique: async () => ({ salonNotificationLocale: 'zh-HK' }) },
  };
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', { '@/app/lib/prisma': db });
  await service.enqueueAppointmentNotification(db as never, 'SALON_REPLY_REMINDER', {
    id: 'a', date: new Date('2026-09-12T12:00:00Z'), priceAtBooking: null, durationAtBooking: 60, notificationVersion: 0, notes: null,
    // A walk-in placeholder address still alerts the salon; this is the salon's mail.
    user: { email: 'walk-in@walk-in.invalid', name: 'Amy' }, stylist: { name: 'Ivan' }, service: { name: 'Cut', duration: 60 },
  }, { replyBy: new Date('2026-09-11T20:00:00Z') });
  const payload = JSON.parse(payloads[0]);
  assert.equal(payload.locale, 'zh-HK', 'the salon’s notification language');
  assert.equal(payload.options.replyBy, '2026-09-11T20:00:00.000Z');
});

test('the booking\'s frozen tier discount travels in the snapshot; NONE, zero or a booking before tiers carry none', async () => {
  const payloads: string[] = [];
  const db = {
    notificationDelivery: {
      findUnique: async () => null,
      upsert: async ({ create }: { create: { payloadJson: string } }) => { payloads.push(create.payloadJson); return { id: `queued-${payloads.length}` }; },
    },
  };
  const service = loadServerModule<typeof import('./notification-outbox-service')>('src/app/services/notification-outbox-service.ts', {
    '@/app/lib/prisma': db, './email-service': {},
  });
  const appointment = {
    id: 'a', date: new Date('2099-09-12T12:00:00Z'), notificationVersion: 0, priceAtBooking: 100, durationAtBooking: 60, notes: null,
    user: { name: 'Customer', email: 'customer@example.com' }, stylist: { name: 'Stylist' }, service: { name: 'Cut', duration: 60 },
  };
  const cases = [
    { tierAtBooking: 'VIP2', tierDiscountPence: 2000 },
    { tierAtBooking: 'NONE', tierDiscountPence: 0 },
    { tierAtBooking: 'CLOSE', tierDiscountPence: 0 },
    {},
  ];
  for (const [index, tier] of cases.entries()) {
    await service.enqueueAppointmentNotification(db as never, 'CONFIRMATION', { ...appointment, id: `t${index}`, ...tier } as never);
  }
  assert.deepEqual(payloads.map((payload) => JSON.parse(payload).appointment.tierDiscount), [{ tier: 'VIP2', pence: 2000 }, null, null, null]);
});
