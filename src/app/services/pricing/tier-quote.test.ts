import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildQuote, quoteMatches, type QuotableService } from './quote';
import { priceForTier, quoteForCustomer, readCustomerTier, tierPercentForService, tierSnapshot, withTier } from './tier-quote';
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
const TREATMENT = { isConsultation: false, isPatchTest: false };
const CONSULTATION = { isConsultation: true, isPatchTest: false };
const PATCH_TEST = { isConsultation: false, isPatchTest: true };

test('the percent per tier × NHS × consultation / patch test', () => {
  const expected: Record<CustomerTier, Record<string, number>> = {
    NONE: { standard: 0, nhs: 0, consultation: 0, patchTest: 0 },
    VIP1: { standard: 10, nhs: 0, consultation: 10, patchTest: 10 },
    VIP2: { standard: 20, nhs: 0, consultation: 20, patchTest: 20 },
    // Close customers: no automatic discount on anything, consultations and
    // patch tests included (owner 2026-12-11): only the deposit is waived.
    CLOSE: { standard: 0, nhs: 0, consultation: 0, patchTest: 0 },
  };
  for (const tier of CUSTOMER_TIERS) {
    assert.equal(tierPercentForService(tier, TREATMENT, 'STANDARD'), expected[tier].standard, `${tier} standard`);
    assert.equal(tierPercentForService(tier, TREATMENT, 'NHS'), expected[tier].nhs, `${tier} NHS`);
    assert.equal(tierPercentForService(tier, CONSULTATION, 'STANDARD'), expected[tier].consultation, `${tier} consultation`);
    assert.equal(tierPercentForService(tier, PATCH_TEST, 'STANDARD'), expected[tier].patchTest, `${tier} patch test`);
  }
  assert.equal(tierPercentForService('CLOSE', CONSULTATION, 'NHS'), 0);
});

test('the discount in pence is computeBill\'s (half a penny up), and the deposit is worked out from the price after it', () => {
  const quote = buildQuote(row({ price: '45.05' }));
  const vip1 = priceForTier(quote, 'VIP1', TREATMENT);
  // 10% of 4505p = 450.5p → 451p, exactly as the bill rounds it.
  assert.deepEqual(vip1, { tier: 'VIP1', percent: 10, discountPence: 451, payablePence: 4054, waivesDeposit: false });
  const bill = computeBill({
    priceAtBookingPence: 4505, bookedLabel: 'Cut', items: [], tierDiscountPercent: 10, consultationCreditPence: null,
    depositCapturedPence: 0, depositRefundedPence: 0, salonPayments: [],
  });
  assert.equal(bill.tierDiscountPence, vip1.discountPence);
  assert.equal(bill.dueTotalPence, vip1.payablePence);

  const vip2 = priceForTier(buildQuote(row({ price: '80.00' })), 'VIP2', TREATMENT);
  assert.deepEqual(vip2, { tier: 'VIP2', percent: 20, discountPence: 1600, payablePence: 6400, waivesDeposit: false });
  // 50% deposit of the discounted price, not of the list price.
  const deposit = depositForQuote({ quoteAmountPence: vip2.payablePence, settings: { depositsEnabled: true, depositPercent: 50, depositMinimumServicePence: 0 }, overridePence: null });
  assert.deepEqual([deposit.depositPence, deposit.remainderPence], [3200, 3200]);
});

test('NHS-priced options take no tier discount; NONE is an explicit zero', () => {
  const nhs = buildQuote(row({ price: '30.00', priceType: 'NHS' }));
  assert.deepEqual(priceForTier(nhs, 'VIP2', TREATMENT), { tier: 'VIP2', percent: 0, discountPence: 0, payablePence: 3000, waivesDeposit: false });
  assert.deepEqual(priceForTier(buildQuote(row()), 'NONE', TREATMENT), { tier: 'NONE', percent: 0, discountPence: 0, payablePence: 4500, waivesDeposit: false });
});

test('a close customer waives the deposit on everything and pays the normal price for everything, consultation and patch test included', () => {
  assert.deepEqual(priceForTier(buildQuote(row()), 'CLOSE', TREATMENT), { tier: 'CLOSE', percent: 0, discountPence: 0, payablePence: 4500, waivesDeposit: true });
  // Not free (owner 2026-12-11): paid in the salon, only the booking fee (deposit) is waived.
  assert.deepEqual(priceForTier(buildQuote(row({ price: '20.00' })), 'CLOSE', CONSULTATION), { tier: 'CLOSE', percent: 0, discountPence: 0, payablePence: 2000, waivesDeposit: true });
  assert.deepEqual(priceForTier(buildQuote(row({ price: '10.00' })), 'CLOSE', PATCH_TEST), { tier: 'CLOSE', percent: 0, discountPence: 0, payablePence: 1000, waivesDeposit: true });
  // waived: the deposit is 0 whatever the policy says, even a fixed override.
  const waived = depositForQuote({ quoteAmountPence: 4500, settings: { depositsEnabled: true, depositPercent: 50, depositMinimumServicePence: 0 }, overridePence: 1500, waived: true });
  assert.deepEqual([waived.depositPence, waived.remainderPence], [0, 4500]);
});

test('withTier keeps the list price as amountPence and adds the tier block; tierSnapshot is the Appointment columns', () => {
  const quote = withTier(buildQuote(row()), 'VIP1', TREATMENT);
  assert.equal(quote.amountPence, 4500, 'priceAtBooking stays the list price');
  assert.deepEqual(quote.tier, { tier: 'VIP1', percent: 10, discountPence: 450, payablePence: 4050, waivesDeposit: false });
  assert.deepEqual(tierSnapshot(quote), { tierAtBooking: 'VIP1', tierDiscountPercent: 10, tierDiscountPence: 450 });
  // A quote built before tiers (no block) writes nothing.
  assert.deepEqual(tierSnapshot(buildQuote(row())), {});
});

test('the expectation must carry the same tier: a tier change while the page is open is a price change', () => {
  const quote = withTier(buildQuote(row()), 'VIP1', TREATMENT);
  const seen = { serviceId: 'cut', priceVersion: 4, amountPence: 4500 };
  assert.equal(quoteMatches(quote, { ...seen, tier: 'VIP1' }), true);
  assert.equal(quoteMatches(quote, { ...seen, tier: 'VIP2' }), false);
  assert.equal(quoteMatches(quote, seen), false, 'no tier sent counts as NONE');
  assert.equal(quoteMatches(quote, { ...seen, tier: 'NONE' }), false);
  // NONE either way, and a quote without a tier block (admin, before tiers), still match as before.
  assert.equal(quoteMatches(withTier(buildQuote(row()), 'NONE', TREATMENT), seen), true);
  assert.equal(quoteMatches(buildQuote(row()), seen), true);
  // CLOSE → NONE changes no percent on a treatment but does change the deposit: still caught.
  assert.equal(quoteMatches(withTier(buildQuote(row()), 'NONE', TREATMENT), { ...seen, tier: 'CLOSE' }), false);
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
  const service = { ...row(), name: 'Consultation', isPublic: true, isBookable: true, ...CONSULTATION, requiresPatchTest: false, treatwellExternalId: null, depositOverridePence: null };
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
