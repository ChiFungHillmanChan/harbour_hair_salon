import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { bookingFixture as fixture } from '../../test/booking-fixture';
import { ANY_STYLIST_ID } from '../lib/booking-constants';
import { parseQuote } from '../services/pricing/quote';

/**
 * Customer tiers on an online booking request (owner decisions 2026-12-10,
 * plan §1): the tier is read from the customer's row on the server, the
 * deposit is a share of the price after the tier discount, a close customer
 * owes no deposit (no attempt, no Square call, still a request staff approve),
 * and the booking freezes the tier it was priced at. Driven through the real
 * action and booking service over the stateful fake database.
 */

before(() => mock.timers.enable({ apis: ['Date'], now: new Date('2026-10-01T09:00:00Z') }));
after(() => mock.timers.reset());

const TUESDAY = '2026-10-06';
const KEY = '3b241101-e2bb-4255-8caf-4136c566a962';
const DEPOSITS = { depositsEnabled: true, depositPercent: 20, depositMinimumServicePence: 0 };

/** A request for the £100.00 fixture service as the page sends it, quoted at `tier`. */
type BookingRequest = Parameters<ReturnType<typeof fixture>['actions']['submitBooking']>[0];
const request = (tier: string | undefined, overrides: Record<string, unknown> = {}) => ({
  stylistId: 'funky', serviceId: 'service-1', date: TUESDAY, time: '11:00',
  expectedQuote: { serviceId: 'service-1', priceVersion: 1, amountPence: 10000, ...(tier ? { tier } : {}) },
  ...overrides,
}) as BookingRequest;
const withCard = (deposit: number) => ({ expectedDepositPence: deposit, paymentToken: 'cnon:card-nonce-ok', attemptKey: KEY });

for (const [tier, percent, discount, deposit] of [['VIP1', 10, 1000, 1800], ['VIP2', 20, 2000, 1600]] as const) {
  test(`${tier}: the deposit is held on the price after ${percent}% off, and the booking freezes the tier`, async () => {
    const f = fixture({ deposits: DEPOSITS, customerTier: tier });
    assert.deepEqual(await f.actions.submitBooking(request(tier, withCard(deposit))), { success: true, depositHeldPence: deposit });
    assert.deepEqual(f.squareCalls.authorize.map((call) => call.amountPence), [deposit]);
    const [attempt] = f.attempts;
    assert.equal(attempt.amountPence, deposit);
    assert.equal(attempt.quoteAmountPence, 10000 - discount, 'the price the deposit was worked out from');
    const [row] = f.rows;
    assert.equal(row.status, 'PENDING');
    assert.equal(row.priceAtBooking, '100.00', 'priceAtBooking stays the list price');
    assert.deepEqual([row.tierAtBooking, row.tierDiscountPercent, row.tierDiscountPence], [tier, percent, discount]);
    assert.deepEqual(parseQuote(row.quoteJson)?.tier, { tier, percent, discountPence: discount, payablePence: 10000 - discount, waivesDeposit: false });
  });
}

for (const stylistId of ['funky', ANY_STYLIST_ID]) {
  test(`CLOSE: no deposit, no payment attempt and no Square call — still a request staff approve (${stylistId === ANY_STYLIST_ID ? 'Anyone' : 'named stylist'})`, async () => {
    // Deposits on, and even no usable Square configuration: a close customer still books.
    for (const squareEnv of [undefined, {}]) {
      const f = fixture({ deposits: DEPOSITS, customerTier: 'CLOSE', ...(squareEnv ? { squareEnv } : {}) });
      assert.deepEqual(await f.actions.submitBooking(request('CLOSE', { stylistId })), { success: true });
      assert.deepEqual(f.attempts, []);
      assert.deepEqual(f.squareCalls.authorize, []);
      assert.deepEqual(f.squareCalls.configs, [], 'no Square gateway is even built');
      const [row] = f.rows;
      assert.equal(row.status, 'PENDING', 'staff still approve it (Q1.3)');
      assert.equal(row.priceAtBooking, '100.00');
      // A treatment: no automatic discount (Q1.2).
      assert.deepEqual([row.tierAtBooking, row.tierDiscountPercent, row.tierDiscountPence], ['CLOSE', 0, 0]);
      assert.deepEqual(f.queuedDeposits.map((notice) => notice.paymentAttempt), [null, null]);
    }
  });
}

test('CLOSE: a consultation or patch test keeps its normal price (owner 2026-12-11: not free, just no booking fee)', async () => {
  for (const flag of ['isConsultation', 'isPatchTest'] as const) {
    const f = fixture({ deposits: DEPOSITS, customerTier: 'CLOSE' });
    f.liveService[flag] = true;
    assert.deepEqual(await f.actions.submitBooking(request('CLOSE')), { success: true });
    const [row] = f.rows;
    assert.deepEqual([row.priceAtBooking, row.tierAtBooking, row.tierDiscountPercent, row.tierDiscountPence], ['100.00', 'CLOSE', 0, 0]);
    assert.deepEqual(f.attempts, [], 'still no deposit and no Square call');
    assert.equal(row.status, 'PENDING', 'still waits for staff');
  }
});

test('VIP never stacks with the NHS price, and never pays more for choosing it: the cheaper of the two (owner 2026-12-10/11)', async () => {
  // The £100 NHS option of a menu item whose standard option is £110: VIP2
  // on standard is £88, so the customer pays £88 — £12 off the NHS line —
  // and the 20% deposit is worked out from £88.
  const vipWins = fixture({ deposits: DEPOSITS, customerTier: 'VIP2', standardPairPrice: '110.00' });
  Object.assign(vipWins.liveService, { priceType: 'NHS', offeringId: 'cut' });
  assert.deepEqual(await vipWins.actions.submitBooking(request('VIP2', withCard(1760))), { success: true, depositHeldPence: 1760 });
  assert.equal(vipWins.attempts[0].quoteAmountPence, 8800);
  assert.equal(vipWins.rows[0].priceAtBooking, '100.00', 'priceAtBooking stays the NHS list price');
  assert.deepEqual([vipWins.rows[0].tierAtBooking, vipWins.rows[0].tierDiscountPercent, vipWins.rows[0].tierDiscountPence], ['VIP2', 20, 1200]);
  assert.deepEqual(parseQuote(vipWins.rows[0].quoteJson)?.tier, { tier: 'VIP2', percent: 20, discountPence: 1200, payablePence: 8800, waivesDeposit: false, standardPence: 11000 });

  // Standard £130: VIP2 there is £104, dearer than the £100 NHS price, which stands.
  const nhsWins = fixture({ deposits: DEPOSITS, customerTier: 'VIP2', standardPairPrice: '130.00' });
  Object.assign(nhsWins.liveService, { priceType: 'NHS', offeringId: 'cut' });
  assert.deepEqual(await nhsWins.actions.submitBooking(request('VIP2', withCard(2000))), { success: true, depositHeldPence: 2000 });
  assert.deepEqual([nhsWins.rows[0].tierAtBooking, nhsWins.rows[0].tierDiscountPercent, nhsWins.rows[0].tierDiscountPence], ['VIP2', 20, 0]);

  // No standard option to compare with: the NHS price, nothing off.
  const alone = fixture({ deposits: DEPOSITS, customerTier: 'VIP2' });
  alone.liveService.priceType = 'NHS';
  assert.deepEqual(await alone.actions.submitBooking(request('VIP2', withCard(2000))), { success: true, depositHeldPence: 2000 });
  assert.deepEqual([alone.rows[0].tierDiscountPercent, alone.rows[0].tierDiscountPence], [20, 0]);
});

test('no tier: NONE is recorded, and the booking is exactly as before', async () => {
  const f = fixture();
  assert.deepEqual(await f.actions.submitBooking(request(undefined)), { success: true });
  assert.deepEqual([f.rows[0].tierAtBooking, f.rows[0].tierDiscountPercent, f.rows[0].tierDiscountPence], ['NONE', 0, 0]);
});

test('a tier the page did not price with is a price change: nothing is held or booked, and the new quote carries the tier', async () => {
  // Staff made the customer VIP 1 while the page (quoted at NONE) was open.
  const f = fixture({ deposits: DEPOSITS, customerTier: 'VIP1' });
  const answer = await f.actions.submitBooking(request(undefined, withCard(2000)));
  assert.equal(!answer.success && answer.code, 'PRICE_CHANGED');
  assert.deepEqual(!answer.success && answer.quote?.tier, { tier: 'VIP1', percent: 10, discountPence: 1000, payablePence: 9000, waivesDeposit: false });
  assert.deepEqual(f.squareCalls.authorize, []);
  assert.deepEqual(f.attempts, []);
  assert.deepEqual(f.rows, []);

  // A close customer made NONE while the page offered "no deposit needed": refused before booking without a deposit.
  const demoted = fixture({ deposits: DEPOSITS, customerTier: 'NONE' });
  const refused = await demoted.actions.submitBooking(request('CLOSE'));
  assert.equal(!refused.success && refused.code, 'PRICE_CHANGED');
  assert.deepEqual(demoted.rows, []);

  // The other way: made CLOSE while the page asked for a card. Nothing is charged.
  const promoted = fixture({ deposits: DEPOSITS, customerTier: 'CLOSE' });
  const again = await promoted.actions.submitBooking(request('NONE', withCard(2000)));
  assert.equal(!again.success && again.code, 'PRICE_CHANGED');
  assert.deepEqual(promoted.squareCalls.authorize, []);
  assert.deepEqual(promoted.rows, []);
});

test('a tier changed after the deposit was held is caught inside the booking transaction, and the hold is released', async () => {
  const f = fixture({ deposits: DEPOSITS, customerTier: 'VIP1', onTransaction: () => f.setCustomerTier('NONE') });
  const answer = await f.actions.submitBooking(request('VIP1', withCard(1800)));
  assert.equal(!answer.success && answer.code, 'PRICE_CHANGED');
  assert.deepEqual(f.rows, []);
  assert.equal(f.squareCalls.authorize.length, 1);
  assert.equal(f.squareCalls.cancel.length, 1, 'the hold is released');
});

test('a close customer demoted between the quote and the booking transaction books nothing without a deposit', async () => {
  const f = fixture({ deposits: DEPOSITS, customerTier: 'CLOSE', onTransaction: () => f.setCustomerTier('NONE') });
  const answer = await f.actions.submitBooking(request('CLOSE'));
  assert.equal(!answer.success && answer.code, 'PRICE_CHANGED');
  assert.deepEqual(f.rows, []);
  assert.deepEqual(f.squareCalls.authorize, []);
});

test('the tier is never taken from the browser: a page claiming VIP2 for a NONE customer is refused', async () => {
  const f = fixture({ deposits: DEPOSITS });
  const answer = await f.actions.submitBooking(request('VIP2', withCard(1600)));
  assert.equal(!answer.success && answer.code, 'PRICE_CHANGED');
  assert.deepEqual(f.squareCalls.authorize, []);
  assert.deepEqual(f.rows, []);
  // An unknown tier is invalid input, before any lookup.
  const junk = await f.actions.submitBooking(request('VIP9'));
  assert.equal(!junk.success && junk.code, 'INVALID_BOOKING');
  assert.equal(f.tierReads.count, 1, 'the junk request read nothing');
});
