import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CUSTOMER_TIERS,
  TIER_DISCOUNT_PERCENT,
  isCustomerTier,
  tierDiscountPercentFor,
  tierWaivesDeposit,
} from './customer-tier';

test('the four tiers, in order, and nothing else is a tier', () => {
  assert.deepEqual([...CUSTOMER_TIERS], ['NONE', 'VIP1', 'VIP2', 'CLOSE']);
  for (const tier of CUSTOMER_TIERS) assert.equal(isCustomerTier(tier), true);
  for (const value of ['vip1', 'VIP3', '', null, undefined, 10, {}]) assert.equal(isCustomerTier(value), false);
});

test('VIP1 takes 10% and VIP2 20%; NONE and CLOSE take nothing off (owner decision 2026-12-10)', () => {
  assert.deepEqual(TIER_DISCOUNT_PERCENT, { NONE: 0, VIP1: 10, VIP2: 20, CLOSE: 0 });
  assert.equal(tierDiscountPercentFor('VIP1', 'STANDARD'), 10);
  assert.equal(tierDiscountPercentFor('VIP2', 'STANDARD'), 20);
  assert.equal(tierDiscountPercentFor('NONE', 'STANDARD'), 0);
  assert.equal(tierDiscountPercentFor('CLOSE', 'STANDARD'), 0);
});

test('VIP never stacks with the NHS/student price', () => {
  for (const tier of CUSTOMER_TIERS) assert.equal(tierDiscountPercentFor(tier, 'NHS'), 0);
  // An unknown or missing price type is not NHS: the tier applies.
  assert.equal(tierDiscountPercentFor('VIP2', null), 20);
  assert.equal(tierDiscountPercentFor('VIP1', undefined), 10);
});

test('only CLOSE waives payment (no deposit, no consultation fee)', () => {
  assert.equal(tierWaivesDeposit('CLOSE'), true);
  for (const tier of ['NONE', 'VIP1', 'VIP2'] as const) assert.equal(tierWaivesDeposit(tier), false);
});
