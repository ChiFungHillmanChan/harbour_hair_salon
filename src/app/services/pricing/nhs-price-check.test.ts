import test from 'node:test';
import assert from 'node:assert/strict';
import { nhsPricesNotBelowStandard, nhsPriceProblemsFor, type PairableOption } from './nhs-price-check';

// Admin → Services & Pricing warns (never blocks: staff edit prices
// themselves, owner 2026-12-11) when an NHS/student option costs as much as or
// more than the standard option it pairs with.

const option = (overrides: Partial<PairableOption> & Pick<PairableOption, 'id'>): PairableOption => ({
  offeringId: 'cut', hairLength: null, priceType: 'STANDARD', pricePence: 4000, isBookable: true, ...overrides,
});

test('an NHS/student option at or above its standard pair is listed; one below it is not', () => {
  const rows = [
    option({ id: 'cut' }),
    option({ id: 'cut-nhs', priceType: 'NHS', pricePence: 4000 }),
    option({ id: 'colour', offeringId: 'colour', pricePence: 6000 }),
    option({ id: 'colour-nhs', offeringId: 'colour', priceType: 'NHS', pricePence: 6500 }),
    option({ id: 'trim', offeringId: 'trim', pricePence: 2000 }),
    option({ id: 'trim-nhs', offeringId: 'trim', priceType: 'NHS', pricePence: 1800 }),
  ];
  assert.deepEqual(nhsPricesNotBelowStandard(rows), [
    { nhsId: 'cut-nhs', standardId: 'cut', nhsPence: 4000, standardPence: 4000 },
    { nhsId: 'colour-nhs', standardId: 'colour', nhsPence: 6500, standardPence: 6000 },
  ]);
});

test('pairs are the same menu item and hair length, both open for new bookings, like the quote compares them', () => {
  const rows = [
    option({ id: 'long', hairLength: 'LONG', pricePence: 5000 }),
    option({ id: 'short', hairLength: 'SHORT', pricePence: 3000 }),
    option({ id: 'long-nhs', hairLength: 'LONG', priceType: 'NHS', pricePence: 4500 }),
    option({ id: 'short-nhs', hairLength: 'SHORT', priceType: 'NHS', pricePence: 3500 }),
    // A standalone service, a retired standard option, a retired NHS option: nothing to compare.
    option({ id: 'solo-nhs', offeringId: null, priceType: 'NHS', pricePence: 9999 }),
    option({ id: 'perm', offeringId: 'perm', pricePence: 100, isBookable: false }),
    option({ id: 'perm-nhs', offeringId: 'perm', priceType: 'NHS', pricePence: 9999 }),
    option({ id: 'wave', offeringId: 'wave', pricePence: 100 }),
    option({ id: 'wave-nhs', offeringId: 'wave', priceType: 'NHS', pricePence: 9999, isBookable: false }),
  ];
  assert.deepEqual(nhsPricesNotBelowStandard(rows).map((problem) => problem.nhsId), ['short-nhs']);
});

test('nhsPriceProblemsFor: the problems that involve this service, from either side of the pair', () => {
  const problems = [{ nhsId: 'cut-nhs', standardId: 'cut', nhsPence: 4000, standardPence: 4000 }];
  assert.deepEqual(nhsPriceProblemsFor('cut', problems), problems);
  assert.deepEqual(nhsPriceProblemsFor('cut-nhs', problems), problems);
  assert.deepEqual(nhsPriceProblemsFor('colour', problems), []);
});
