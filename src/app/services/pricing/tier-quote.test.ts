import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildQuote, quoteMatches, type QuotableService } from './quote';
import { priceForTier, quoteForCustomer, readCustomerTier, standardPairPence, tierSnapshot, withTier } from './tier-quote';
import { CUSTOMER_TIERS, type CustomerTier } from '@/app/lib/customer-tier';
import { computeBill } from '../appointment-bill';
import { depositForQuote } from '../deposit-quote';

// Customer tiers on a new booking's quote (owner decisions 2026-12-10, plan §1):
// VIP1 −10%, VIP2 −20%, never on top of the NHS/student price; CLOSE pays no
// deposit and every service at its normal price — consultations and patch tests
// included (owner 2026-12-11: "it is not free, it is just no booking fee").

const row = (overrides: Partial<QuotableService> = {}): QuotableService => ({
  id: 'cut', price: '45.00', duration: 60, offeringId: null, hairLength: null, priceType: 'STANDARD', priceVersion: 4,
  vatDisplay: 'EXCLUDED', priceNature: 'LISTED', durationConfirmed: true, surchargeBaseServiceId: null, surchargeAmount: null,
  priceSource: null, requiresConsultation: false, ...overrides,
});
const SERVICE_ROW = { isPublic: true, isBookable: true, requiresPatchTest: false, isConsultation: false, isPatchTest: false, treatwellExternalId: null, depositOverridePence: null };

test('VIP1/VIP2 take 10%/20% of a standard price; NONE and CLOSE nothing, a consultation or patch test included', () => {
  const expected: Record<CustomerTier, number> = { NONE: 0, VIP1: 10, VIP2: 20, CLOSE: 0 };
  for (const tier of CUSTOMER_TIERS) {
    for (const price of ['45.00', '20.00']) {
      const priced = priceForTier(buildQuote(row({ price })), tier);
      assert.equal(priced.percent, expected[tier], `${tier} ${price}`);
      assert.equal(priced.discountPence, Math.floor((Number(price) * 100 * expected[tier] + 50) / 100), `${tier} ${price}`);
    }
  }
});

test('the discount in pence is computeBill\'s (half a penny up), and the deposit is worked out from the price after it', () => {
  const quote = buildQuote(row({ price: '45.05' }));
  const vip1 = priceForTier(quote, 'VIP1');
  // 10% of 4505p = 450.5p → 451p, exactly as the bill rounds it.
  assert.deepEqual(vip1, { tier: 'VIP1', percent: 10, discountPence: 451, payablePence: 4054, waivesDeposit: false });
  const bill = computeBill({
    priceAtBookingPence: 4505, bookedLabel: 'Cut', items: [], tierDiscountPercent: 10, consultationCreditPence: null,
    depositCapturedPence: 0, depositRefundedPence: 0, salonPayments: [],
  });
  assert.equal(bill.tierDiscountPence, vip1.discountPence);
  assert.equal(bill.dueTotalPence, vip1.payablePence);

  const vip2 = priceForTier(buildQuote(row({ price: '80.00' })), 'VIP2');
  assert.deepEqual(vip2, { tier: 'VIP2', percent: 20, discountPence: 1600, payablePence: 6400, waivesDeposit: false });
  // 50% deposit of the discounted price, not of the list price.
  const deposit = depositForQuote({ quoteAmountPence: vip2.payablePence, settings: { depositsEnabled: true, depositPercent: 50, depositMinimumServicePence: 0 }, overridePence: null });
  assert.deepEqual([deposit.depositPence, deposit.remainderPence], [3200, 3200]);
});

test('NHS/student: a tier customer pays the cheaper of the NHS price (no tier discount) and the standard price less the tier discount (owner 2026-12-10/11)', () => {
  const nhs = (price: string) => buildQuote(row({ id: 'cut-nhs', price, priceType: 'NHS', offeringId: 'cut' }));
  // VIP2 on £40 standard is £32: cheaper than the £36 NHS price, so £32 — £4 off the NHS line.
  assert.deepEqual(priceForTier(nhs('36.00'), 'VIP2', 4000), { tier: 'VIP2', percent: 20, discountPence: 400, payablePence: 3200, waivesDeposit: false, standardPence: 4000 });
  // VIP1 on £40 is £36: the same as the NHS price, so nothing off (never stacked).
  assert.deepEqual(priceForTier(nhs('36.00'), 'VIP1', 4000), { tier: 'VIP1', percent: 10, discountPence: 0, payablePence: 3600, waivesDeposit: false, standardPence: 4000 });
  // The NHS price is lower than VIP2 on standard (£30 < £32): the NHS price, nothing off.
  assert.deepEqual(priceForTier(nhs('30.00'), 'VIP2', 4000), { tier: 'VIP2', percent: 20, discountPence: 0, payablePence: 3000, waivesDeposit: false, standardPence: 4000 });
  // An NHS price at or above the standard price (a staff typo): the tier still wins on the standard price.
  assert.deepEqual(priceForTier(nhs('45.00'), 'VIP2', 4000), { tier: 'VIP2', percent: 20, discountPence: 1300, payablePence: 3200, waivesDeposit: false, standardPence: 4000 });
  // No standard option to compare with: the NHS price, nothing off.
  assert.deepEqual(priceForTier(nhs('36.00'), 'VIP2'), { tier: 'VIP2', percent: 20, discountPence: 0, payablePence: 3600, waivesDeposit: false });
  // NONE and CLOSE take no tier discount, so the NHS price stands.
  assert.deepEqual(priceForTier(nhs('36.00'), 'NONE', 4000), { tier: 'NONE', percent: 0, discountPence: 0, payablePence: 3600, waivesDeposit: false });
  assert.deepEqual(priceForTier(nhs('36.00'), 'CLOSE', 4000), { tier: 'CLOSE', percent: 0, discountPence: 0, payablePence: 3600, waivesDeposit: true });
  // A standard price ignores any standardPence it is handed.
  assert.deepEqual(priceForTier(buildQuote(row()), 'NONE', 9999), { tier: 'NONE', percent: 0, discountPence: 0, payablePence: 4500, waivesDeposit: false });
});

test('NHS/student: computeBill reads the booked line\'s frozen discount, and the VIP percent applies to lines staff add', () => {
  const quote = withTier(buildQuote(row({ id: 'cut-nhs', price: '36.00', priceType: 'NHS', offeringId: 'cut' })), 'VIP2', 4000);
  const snapshot = tierSnapshot(quote);
  assert.deepEqual(snapshot, { tierAtBooking: 'VIP2', tierDiscountPercent: 20, tierDiscountPence: 400 });
  const bill = (items: Parameters<typeof computeBill>[0]['items']) => computeBill({
    priceAtBookingPence: quote.amountPence, bookedLabel: 'Cut (NHS)', items, tierDiscountPercent: snapshot.tierDiscountPercent!,
    bookedLineTierDiscountPence: snapshot.tierDiscountPence!, consultationCreditPence: null, depositCapturedPence: 0, depositRefundedPence: 0, salonPayments: [],
  });
  // Alone: exactly what was quoted.
  assert.deepEqual([bill([]).tierDiscountPence, bill([]).dueTotalPence], [400, quote.tier!.payablePence]);
  // A £50 colour staff add takes the VIP 20% (owner decision 2026-12-10 round 3): £4 + £10.
  const added = bill([{ id: 'c', kind: 'ADDED', label: 'Colour', labelZh: null, pricePence: 5000, durationMin: 0, removedAt: null }]);
  assert.deepEqual([added.tierDiscountPence, added.dueTotalPence], [1400, 7200]);
  // The deposit follows the price after the tier, like any other.
  const deposit = depositForQuote({ quoteAmountPence: quote.tier!.payablePence, settings: { depositsEnabled: true, depositPercent: 50, depositMinimumServicePence: 0 }, overridePence: null });
  assert.equal(deposit.depositPence, 1600);
});

test('standardPairPence reads the standard option of the same menu item and hair length, only for a bookable NHS option with a tier discount', async () => {
  const asked: unknown[] = [];
  const db = (answer: { price: string } | null) => ({ service: { findFirst: async (args: unknown) => { asked.push(args); return answer; } } });
  const nhs = { id: 'cut-nhs', offeringId: 'cut', hairLength: 'LONG', priceType: 'NHS' };
  assert.equal(await standardPairPence(db({ price: '40.00' }) as never, nhs, 'VIP2'), 4000);
  assert.deepEqual(asked, [{
    where: { offeringId: 'cut', hairLength: 'LONG', priceType: 'STANDARD', isBookable: true },
    select: { price: true }, orderBy: { id: 'asc' },
  }]);
  assert.equal(await standardPairPence(db(null) as never, nhs, 'VIP2'), null);
  asked.length = 0;
  // Nothing to compare (no query): a standard option, no menu item, or a tier with no discount.
  assert.equal(await standardPairPence(db({ price: '40.00' }) as never, { ...nhs, priceType: 'STANDARD' }, 'VIP2'), null);
  assert.equal(await standardPairPence(db({ price: '40.00' }) as never, { ...nhs, offeringId: null }, 'VIP2'), null);
  for (const tier of ['NONE', 'CLOSE'] as const) assert.equal(await standardPairPence(db({ price: '40.00' }) as never, nhs, tier), null);
  assert.deepEqual(asked, []);
});

test('a close customer waives the deposit on everything and pays the normal price for everything, consultation and patch test included', () => {
  assert.deepEqual(priceForTier(buildQuote(row()), 'CLOSE'), { tier: 'CLOSE', percent: 0, discountPence: 0, payablePence: 4500, waivesDeposit: true });
  // Not free (owner 2026-12-11): paid in the salon, only the booking fee (deposit) is waived.
  assert.deepEqual(priceForTier(buildQuote(row({ price: '20.00' })), 'CLOSE'), { tier: 'CLOSE', percent: 0, discountPence: 0, payablePence: 2000, waivesDeposit: true });
  assert.deepEqual(priceForTier(buildQuote(row({ price: '10.00' })), 'CLOSE'), { tier: 'CLOSE', percent: 0, discountPence: 0, payablePence: 1000, waivesDeposit: true });
  // waived: the deposit is 0 whatever the policy says, even a fixed override.
  const waived = depositForQuote({ quoteAmountPence: 4500, settings: { depositsEnabled: true, depositPercent: 50, depositMinimumServicePence: 0 }, overridePence: 1500, waived: true });
  assert.deepEqual([waived.depositPence, waived.remainderPence], [0, 4500]);
});

test('withTier keeps the list price as amountPence and adds the tier block; tierSnapshot is the Appointment columns', () => {
  const quote = withTier(buildQuote(row()), 'VIP1');
  assert.equal(quote.amountPence, 4500, 'priceAtBooking stays the list price');
  assert.deepEqual(quote.tier, { tier: 'VIP1', percent: 10, discountPence: 450, payablePence: 4050, waivesDeposit: false });
  assert.deepEqual(tierSnapshot(quote), { tierAtBooking: 'VIP1', tierDiscountPercent: 10, tierDiscountPence: 450 });
  // A quote built before tiers (no block) writes nothing.
  assert.deepEqual(tierSnapshot(buildQuote(row())), {});
});

test('the expectation must carry the same tier: a tier change while the page is open is a price change', () => {
  const quote = withTier(buildQuote(row()), 'VIP1');
  const seen = { serviceId: 'cut', priceVersion: 4, amountPence: 4500 };
  assert.equal(quoteMatches(quote, { ...seen, tier: 'VIP1' }), true);
  assert.equal(quoteMatches(quote, { ...seen, tier: 'VIP2' }), false);
  assert.equal(quoteMatches(quote, seen), false, 'no tier sent counts as NONE');
  assert.equal(quoteMatches(quote, { ...seen, tier: 'NONE' }), false);
  // NONE either way, and a quote without a tier block (admin, before tiers), still match as before.
  assert.equal(quoteMatches(withTier(buildQuote(row()), 'NONE'), seen), true);
  assert.equal(quoteMatches(buildQuote(row()), seen), true);
  // CLOSE → NONE changes no percent on a treatment but does change the deposit: still caught.
  assert.equal(quoteMatches(withTier(buildQuote(row()), 'NONE'), { ...seen, tier: 'CLOSE' }), false);
});

test('the tier is read from the customer row; anything unrecognised or missing is NONE', async () => {
  const db = (value: unknown) => ({ user: { findUnique: async ({ where, select }: { where: { id: string }; select: Record<string, boolean> }) => {
    assert.deepEqual(select, { customerTier: true });
    return value === undefined ? null : { id: where.id, customerTier: value };
  } } });
  assert.equal(await readCustomerTier(db('VIP2') as never, 'user-1'), 'VIP2');
  assert.equal(await readCustomerTier(db('CLOSE') as never, 'user-1'), 'CLOSE');
  assert.equal(await readCustomerTier(db('vip2') as never, 'user-1'), 'NONE');
  assert.equal(await readCustomerTier(db(undefined) as never, 'user-1'), 'NONE');
});

test('quoteForCustomer prices the service and applies the customer\'s own tier from the database', async () => {
  const service = { ...row(), name: 'Consultation', ...SERVICE_ROW, isConsultation: true };
  const reads: string[] = [];
  const db = {
    service: { findUnique: async () => { reads.push('service'); return service; } },
    user: { findUnique: async ({ where }: { where: { id: string } }) => { reads.push(`user:${where.id}`); return { customerTier: 'CLOSE' }; } },
  };
  const { quote } = await quoteForCustomer(db as never, 'cut', 'user-7');
  assert.deepEqual(reads, ['service', 'user:user-7']);
  assert.equal(quote.amountPence, 4500);
  // A close customer's consultation keeps its price; only the deposit is waived.
  assert.deepEqual(quote.tier, { tier: 'CLOSE', percent: 0, discountPence: 0, payablePence: 4500, waivesDeposit: true });
});

test('quoteForCustomer compares a VIP\'s NHS option with its standard pair, read in the same client', async () => {
  const nhs = { ...row({ id: 'cut-nhs', price: '36.00', priceType: 'NHS', offeringId: 'cut' }), name: 'Cut (NHS)', ...SERVICE_ROW };
  const reads: string[] = [];
  const db = {
    service: {
      findUnique: async () => { reads.push('service'); return nhs; },
      findFirst: async () => { reads.push('standard pair'); return { price: '40.00' }; },
    },
    user: { findUnique: async () => { reads.push('user'); return { customerTier: 'VIP2' }; } },
  };
  const { quote } = await quoteForCustomer(db as never, 'cut-nhs', 'user-7');
  assert.deepEqual(reads, ['service', 'user', 'standard pair']);
  assert.equal(quote.amountPence, 3600, 'priceAtBooking stays the NHS list price');
  assert.deepEqual(quote.tier, { tier: 'VIP2', percent: 20, discountPence: 400, payablePence: 3200, waivesDeposit: false, standardPence: 4000 });
});
