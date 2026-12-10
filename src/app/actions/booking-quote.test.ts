import test from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';

function serviceRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'cut', price: '50.00', duration: 60, offeringId: null, hairLength: null, priceType: 'STANDARD', priceVersion: 2,
    vatDisplay: 'UNSPECIFIED', priceNature: 'LISTED', durationConfirmed: true, surchargeBaseServiceId: null, surchargeAmount: null,
    priceSource: null, isPublic: true, isBookable: true, depositOverridePence: null, ...overrides,
  };
}

/** A quote with no tier (signed out, or tier NONE): the price after discount is the list price. */
const quoted = (amountPence: number, depositPence: number, remainderPence: number, tier: Record<string, unknown> = {}) =>
  ({ ok: true, amountPence, tier: 'NONE', tierDiscountPence: 0, payablePence: amountPence, depositPence, remainderPence, ...tier });

type Options = {
  open?: boolean;
  allowed?: boolean;
  forwardedFor?: string | null;
  settings?: Record<string, unknown> | null;
  services?: Record<string, ReturnType<typeof serviceRow>>;
  databaseDown?: boolean;
  /** The session cookie's account (none: signed out). */
  userId?: string;
  /** Whether that account is a beta tester (lib/booking-maintenance.ts). */
  betaTester?: boolean;
  /** The cookie's token was revoked by sign-out (lib/session.ts isSessionCurrent). */
  revoked?: boolean;
  /** The signed-in account's customerTier column. */
  customerTier?: string;
};

function fixture(options: Options = {}) {
  const calls = { gate: 0, limiter: [] as string[], reads: [] as string[], errors: 0, beta: [] as (string | null | undefined)[], sessions: 0, current: [] as string[] };
  const services = options.services ?? { cut: serviceRow() };
  const unreachable = () => { throw new Error("Can't reach database server"); };
  const db = {
    siteSettings: {
      findUnique: async () => {
        calls.reads.push('settings');
        if (options.databaseDown) unreachable();
        return options.settings === undefined ? { depositsEnabled: true, depositPercent: 20, depositMinimumServicePence: 0 } : options.settings;
      },
    },
    user: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        calls.reads.push(`user:${where.id}`);
        return { customerTier: options.customerTier ?? 'NONE' };
      },
    },
    service: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        calls.reads.push(`service:${where.id}`);
        if (options.databaseDown) unreachable();
        return services[where.id] ?? null;
      },
    },
  };
  const actions = loadServerModule<typeof import('./booking-quote')>('src/app/actions/booking-quote.ts', {
    'next/headers': {
      headers: async () => new Headers(options.forwardedFor === null ? {} : { 'x-forwarded-for': options.forwardedFor ?? '203.0.113.7, 10.0.0.1' }),
    },
    '@/app/lib/prisma': db,
    '@/app/lib/booking-maintenance': {
      isBookingEnabled: async () => { calls.gate++; return options.open ?? true; },
      // The beta check reads the database; here it only records whom it was asked about.
      isBetaBookingOpenFor: async (userId: string | null | undefined) => { calls.beta.push(userId); return options.betaTester ?? false; },
    },
    '@/app/lib/session': {
      getSession: async () => { calls.sessions++; return options.userId ? { userId: options.userId } : null; },
      isSessionCurrent: async (session: { userId: string }) => { calls.current.push(session.userId); return !options.revoked; },
    },
    // The same limiter object the public availability actions use (by name).
    '@/app/lib/rate-limit': { availabilityLimiter: { check: async (key: string) => { calls.limiter.push(key); return options.allowed ?? true; } } },
  });
  return { actions, calls };
}

async function quietly<T>(calls: { errors: number }, run: () => Promise<T>): Promise<T> {
  const errors = console.error;
  console.error = () => { calls.errors++; };
  try {
    return await run();
  } finally {
    console.error = errors;
  }
}

test('quotes the price, the deposit now and the rest payable in the salon', async () => {
  const f = fixture();
  assert.deepEqual(await f.actions.previewBookingQuote('cut'), quoted(5000, 1000, 4000));
  assert.deepEqual(f.calls.limiter, ['203.0.113.7'], 'one hit on the per-address availability budget, keyed by the client address');
  assert.deepEqual(f.calls.reads, ['service:cut', 'settings']);
});

test('deposits switched off, an override of 0 or a free service quote no deposit', async () => {
  const off = fixture({ settings: { depositsEnabled: false, depositPercent: 20, depositMinimumServicePence: 0 } });
  assert.deepEqual(await off.actions.previewBookingQuote('cut'), quoted(5000, 0, 5000));
  const never = fixture({ services: { cut: serviceRow({ depositOverridePence: 0 }) } });
  assert.deepEqual(await never.actions.previewBookingQuote('cut'), quoted(5000, 0, 5000));
  const unsaved = fixture({ settings: null });
  assert.deepEqual(await unsaved.actions.previewBookingQuote('cut'), quoted(5000, 0, 5000));
  const free = fixture({ services: { consult: serviceRow({ id: 'consult', price: '0.00' }) } });
  assert.deepEqual(await free.actions.previewBookingQuote('consult'), quoted(0, 0, 0));
});

test('a fixed service deposit is quoted, never more than the price', async () => {
  const fixed = fixture({ services: { cut: serviceRow({ depositOverridePence: 1500 }) } });
  assert.deepEqual(await fixed.actions.previewBookingQuote('cut'), quoted(5000, 1500, 3500));
  const capped = fixture({ services: { cut: serviceRow({ depositOverridePence: 9000 }) } });
  assert.deepEqual(await capped.actions.previewBookingQuote('cut'), quoted(5000, 5000, 0));
});

test('junk ids are refused before the booking gate, the limiter or the database', async () => {
  const f = fixture();
  for (const id of ['', '   ', 'x'.repeat(65), 42, null, undefined, { id: 'cut' }, ['cut']]) {
    assert.deepEqual(await f.actions.previewBookingQuote(id as string), { ok: false }, JSON.stringify(id));
  }
  assert.deepEqual(f.calls, { gate: 0, limiter: [], reads: [], errors: 0, beta: [], sessions: 0, current: [] });
});

test('while booking is closed nothing is quoted, the budget is not spent and the database is not woken', async () => {
  const f = fixture({ open: false });
  assert.deepEqual(await f.actions.previewBookingQuote('cut'), { ok: false });
  assert.equal(f.calls.gate, 1);
  assert.deepEqual(f.calls.limiter, []);
  assert.deepEqual(f.calls.reads, []);
  assert.deepEqual(f.calls.beta, [], 'a signed-out visitor never reaches the beta check');
});

test('while booking is open, a signed-in customer is quoted their own tier, read after the budget; the beta list is never read', async () => {
  const f = fixture({ userId: 'user-1', customerTier: 'VIP1' });
  // 20% policy on £50: VIP1 pays £45, deposit £9.
  assert.deepEqual(await f.actions.previewBookingQuote('cut'), quoted(5000, 900, 3600, { tier: 'VIP1', tierDiscountPence: 500, payablePence: 4500 }));
  assert.deepEqual(f.calls.beta, []);
  assert.deepEqual(f.calls.current, ['user-1'], 'a revoked token gets no tier');
  assert.deepEqual(f.calls.reads, ['service:cut', 'user:user-1', 'settings']);
  // A close customer: no deposit at all.
  const close = fixture({ userId: 'user-2', customerTier: 'CLOSE' });
  assert.deepEqual(await close.actions.previewBookingQuote('cut'), quoted(5000, 0, 5000, { tier: 'CLOSE' }));
  // A revoked token is quoted the list price, its tier never read.
  const revoked = fixture({ userId: 'user-3', customerTier: 'VIP2', revoked: true });
  assert.deepEqual(await revoked.actions.previewBookingQuote('cut'), quoted(5000, 1000, 4000));
  assert.equal(revoked.calls.reads.includes('user:user-3'), false);
  // Over budget: no session check at all.
  const throttled = fixture({ userId: 'user-1', allowed: false });
  assert.deepEqual(await throttled.actions.previewBookingQuote('cut'), { ok: false });
  assert.deepEqual(throttled.calls.current, []);
});

test('beta: while booking is closed a beta tester is quoted, checked only after the address budget', async () => {
  const f = fixture({ open: false, userId: 'user-1', betaTester: true });
  assert.deepEqual(await f.actions.previewBookingQuote('cut'), quoted(5000, 1000, 4000));
  assert.deepEqual(f.calls.beta, ['user-1']);
  assert.deepEqual(f.calls.limiter, ['203.0.113.7']);
});

test('beta: a signed-in account that is not a tester gets nothing; over budget, the beta check is never run', async () => {
  const stranger = fixture({ open: false, userId: 'user-2', betaTester: false });
  assert.deepEqual(await stranger.actions.previewBookingQuote('cut'), { ok: false });
  assert.deepEqual(stranger.calls.beta, ['user-2']);
  assert.deepEqual(stranger.calls.reads, []);
  const throttled = fixture({ open: false, userId: 'user-2', allowed: false });
  assert.deepEqual(await throttled.actions.previewBookingQuote('cut'), { ok: false });
  assert.deepEqual(throttled.calls.beta, [], 'the beta check reads the database, so the budget comes first');
});

test('beta: a tester\'s token revoked by sign-out gets nothing, checked only after the address budget', async () => {
  const revoked = fixture({ open: false, userId: 'user-1', betaTester: true, revoked: true });
  assert.deepEqual(await revoked.actions.previewBookingQuote('cut'), { ok: false });
  assert.deepEqual(revoked.calls.current, ['user-1']);
  assert.deepEqual(revoked.calls.beta, [], 'the beta list is not even read for a revoked token');
  assert.deepEqual(revoked.calls.reads, []);
  const throttled = fixture({ open: false, userId: 'user-1', betaTester: true, allowed: false });
  assert.deepEqual(await throttled.actions.previewBookingQuote('cut'), { ok: false });
  assert.deepEqual(throttled.calls.current, [], 'the version check reads the database, so the budget comes first');
});

test('an address over the availability budget is refused before any database read', async () => {
  const f = fixture({ allowed: false });
  assert.deepEqual(await f.actions.previewBookingQuote('cut'), { ok: false });
  assert.deepEqual(f.calls.reads, []);
  const anonymous = fixture({ allowed: false, forwardedFor: null });
  await anonymous.actions.previewBookingQuote('cut');
  assert.deepEqual(anonymous.calls.limiter, ['unknown']);
});

test('unknown, retired and unlisted services get no quote, as ordinary refusals', async () => {
  const f = fixture({ services: { retired: serviceRow({ id: 'retired', isBookable: false }), staff: serviceRow({ id: 'staff', isPublic: false }) } });
  await quietly(f.calls, async () => {
    for (const id of ['missing', 'retired', 'staff']) assert.deepEqual(await f.actions.previewBookingQuote(id), { ok: false }, id);
  });
  assert.equal(f.calls.errors, 0, 'a refusal is not logged as a fault');
  assert.equal(f.calls.reads.includes('settings'), false);
});

test('a database failure or an impossible stored policy is logged and refused, never guessed', async () => {
  const down = fixture({ databaseDown: true });
  assert.deepEqual(await quietly(down.calls, () => down.actions.previewBookingQuote('cut')), { ok: false });
  assert.equal(down.calls.errors, 1);
  const broken = fixture({ settings: { depositsEnabled: true, depositPercent: 150, depositMinimumServicePence: 0 } });
  assert.deepEqual(await quietly(broken.calls, () => broken.actions.previewBookingQuote('cut')), { ok: false });
  assert.equal(broken.calls.errors, 1);
});
