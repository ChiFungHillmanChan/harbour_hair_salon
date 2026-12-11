import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CUSTOMER_TIERS,
  TIER_DISCOUNT_PERCENT,
  isCustomerTier,
  tierWaivesDeposit,
} from './customer-tier';

test('the four tiers, in order, and nothing else is a tier', () => {
  assert.deepEqual([...CUSTOMER_TIERS], ['NONE', 'VIP1', 'VIP2', 'CLOSE']);
  for (const tier of CUSTOMER_TIERS) assert.equal(isCustomerTier(tier), true);
  for (const value of ['vip1', 'VIP3', '', null, undefined, 10, {}]) assert.equal(isCustomerTier(value), false);
});

test('VIP1 takes 10% and VIP2 20%; NONE and CLOSE take nothing off (owner decision 2026-12-10)', () => {
  assert.deepEqual(TIER_DISCOUNT_PERCENT, { NONE: 0, VIP1: 10, VIP2: 20, CLOSE: 0 });
  // How it meets an NHS/student price (never stacked; the cheaper of the two)
  // is pricing/tier-quote.ts priceForTier, tested there.
});

test('only CLOSE waives the deposit, and nothing else (owner 2026-12-11)', () => {
  assert.equal(tierWaivesDeposit('CLOSE'), true);
  for (const tier of ['NONE', 'VIP1', 'VIP2'] as const) assert.equal(tierWaivesDeposit(tier), false);
});
