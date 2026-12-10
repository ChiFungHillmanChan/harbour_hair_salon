import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';
import { publicGateStub } from '../../test/booking-gate-stub';

/**
 * Guest browsing (plan §5 A0, owner decision 2026-12-10): a signed-out visitor
 * may look at times, within the per-address budget, but can never send a
 * request — submitBooking still needs a session (verifySession) and a
 * confirmed email.
 */
before(() => mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T09:00:00Z') }));
after(() => mock.timers.reset());

function fixture(options: { allowed?: boolean } = {}) {
  const reads: string[] = [];
  const limiterKeys: string[] = [];
  const db = new Proxy({}, {
    get: (_target, model) => {
      if (model === '__esModule' || model === 'then' || typeof model === 'symbol') return undefined;
      return new Proxy({}, { get: (_t, method) => async () => { reads.push(`${String(model)}.${String(method)}`); return method === 'findMany' ? [] : null; } });
    },
  });
  const actions = loadServerModule<typeof import('./booking')>('src/app/actions/booking.ts', {
    '@/app/lib/prisma': { __esModule: true, default: db },
    '@/app/services/booking-service': {
      getBookingDays: async (stylistId: string, dates: string[]) => { reads.push(`getBookingDays:${stylistId}`); return dates.map((date) => ({ date, status: 'UNAVAILABLE', hours: null, slots: [] })); },
    },
    '@/app/lib/booking-maintenance': publicGateStub({ isBookingEnabled: async () => true }),
    '@/app/services/notification-outbox-service': {},
    // Signed out: no cookie, and verifySession sends the caller to sign in.
    '@/app/lib/session': {
      getSession: async () => null,
      isSessionCurrent: async () => false,
      verifySession: async () => { throw new Error('NEXT_REDIRECT /auth/signin'); },
    },
    '@/app/lib/rate-limit': {
      availabilityLimiter: { check: async (key: string) => { limiterKeys.push(key); return options.allowed ?? true; } },
      bookingLimiter: { check: async () => true }, bookingDailyLimiter: { check: async () => true },
    },
    '@/app/services/stylist-ical-cache': { invalidateStylistIcalFeed: () => undefined },
    'next/cache': { revalidatePath: () => undefined },
    'next/headers': { headers: async () => new Headers({ 'x-forwarded-for': '198.51.100.4, 10.0.0.1' }) },
    'next/server': { after: (callback: () => unknown) => callback() },
  });
  return { actions, reads, limiterKeys };
}

test('a guest can read a stylist\'s fortnight, spending the per-address budget first', async () => {
  const f = fixture();
  const result = await f.actions.fetchBookingDays('lox', ['2026-10-06', '2026-10-07'], 60);
  assert.equal(result.ok, true);
  assert.deepEqual(f.limiterKeys, ['198.51.100.4']);
  assert.deepEqual(f.reads, ['getBookingDays:lox']);
});

test('a guest over the per-address budget gets nothing, and the database is not touched', async () => {
  const f = fixture({ allowed: false });
  assert.deepEqual(await f.actions.fetchBookingDays('lox', ['2026-10-06'], 60), { ok: false });
  assert.deepEqual(await f.actions.fetchSlots('lox', '2026-10-06', 60), { ok: false });
  assert.deepEqual(f.reads, []);
});

test('a guest can never send a booking request: refused before any read or hold', async () => {
  const f = fixture();
  await assert.rejects(f.actions.submitBooking({
    stylistId: 'lox', serviceId: 'cut', date: '2026-10-06', time: '11:00', phone: '07700 900123',
    paymentToken: 'cnon:card', attemptKey: '0b6f6b5e-8f3f-4f3a-9c8e-0a9f1d2c3b4a',
  }), /NEXT_REDIRECT \/auth\/signin/);
  assert.deepEqual(f.reads, [], 'no account, slot or deposit was read');
});
