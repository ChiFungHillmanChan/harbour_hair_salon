import test from 'node:test';
import assert from 'node:assert/strict';
import { describePriceOverwrites, findPriceOverwrites, forcePricesRequested, priceOverwriteRefusal } from './price-overwrite-guard';

// Owner decision 2026-12-10: website prices are the salon's, set in Admin.
// The catalogue tool and the seed never change a stored price without
// --force-prices (docs/pricing/2026-12-10-website-prices-independent.md).

test('only an explicit --force-prices or FORCE_PRICES=1/true forces', () => {
  assert.equal(forcePricesRequested([], {}), false);
  assert.equal(forcePricesRequested(['--apply'], { FORCE_PRICES: '' }), false);
  assert.equal(forcePricesRequested(['--apply'], { FORCE_PRICES: '0' }), false);
  assert.equal(forcePricesRequested(['--apply'], { FORCE_PRICES: 'yes please' }), false);
  assert.equal(forcePricesRequested(['--force-price'], {}), false, 'a near miss is not the flag');
  assert.equal(forcePricesRequested(['--apply', '--force-prices'], {}), true);
  assert.equal(forcePricesRequested([], { FORCE_PRICES: '1' }), true);
  assert.equal(forcePricesRequested([], { FORCE_PRICES: ' TRUE ' }), true);
});

test('an empty database has nothing to overwrite, and the same prices again change nothing', () => {
  const planned = [{ key: 'cut', pence: 5000 }, { key: 'colour', pence: 15700 }];
  assert.deepEqual(findPriceOverwrites([], planned, { removals: true }), []);
  assert.deepEqual(findPriceOverwrites(planned, planned, { removals: true }), []);
});

test('a price the salon set in Admin is reported with what would replace it', () => {
  const overwrites = findPriceOverwrites(
    [{ key: 'id-1', label: 'Cut', pence: 4000 }, { key: 'id-2', label: 'Colour', pence: 15700 }],
    [{ key: 'id-1', pence: 5000 }, { key: 'id-2', pence: 15700 }, { key: 'id-new', pence: 9900 }],
  );
  assert.deepEqual(overwrites, [{ key: 'id-1', label: 'Cut', currentPence: 4000, newPence: 5000 }]);
  assert.deepEqual(describePriceOverwrites(overwrites), ['Cut: £40.00 → £50.00']);
});

test('rows sharing a key are paired by price first; deletions count only when asked', () => {
  const current = [{ key: 'Consultation', pence: 1500 }, { key: 'Consultation', pence: 1000 }, { key: 'Staff special', pence: 2000 }];
  const planned = [{ key: 'Consultation', pence: 1500 }, { key: 'Consultation', pence: 1500 }];
  assert.deepEqual(findPriceOverwrites(current, planned), [{ key: 'Consultation', label: 'Consultation', currentPence: 1000, newPence: 1500 }]);
  assert.deepEqual(findPriceOverwrites(current, planned, { removals: true }).map((row) => [row.key, row.newPence]), [['Consultation', 1500], ['Staff special', null]]);
  assert.deepEqual(describePriceOverwrites([{ key: 'x', label: 'Staff special', currentPence: 2000, newPence: null }]), ['Staff special: £20.00 → (deleted)']);
});

test('the refusal names every change and the way to force it', () => {
  const message = priceOverwriteRefusal([{ key: 'a', label: 'Cut', currentPence: 4000, newPence: 5000 }], 'The seed');
  assert.match(message, /The seed would change 1 price/);
  assert.match(message, /Cut: £40\.00 → £50\.00/);
  assert.match(message, /Nothing was changed/);
  assert.match(message, /--force-prices/);
});
