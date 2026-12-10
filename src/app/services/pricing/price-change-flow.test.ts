import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../../test/load-server-module';
import { publicGateStub } from '../../../test/booking-gate-stub';
import { applyServicePrice } from './service-price';
import { quoteMatches, serializeQuote, buildQuote, type QuoteExpectation } from './quote';
import { quoteDepositForNewBooking } from '../deposit-quote';
import { toPence } from './money';

// Owner decision 2026-12-10 (plan §5 A1): website prices are set LOWER than
// Fresha / Treatwell and changed by the salon in Admin. This walks one price
// change end to end through the real code the admin publish and the booking
// use, against one in-memory price list:
//   publish (applyServicePrice, as publishContentAction calls it) → priceVersion
//   +1, composites re-priced → a page still showing the old price is refused
//   with the new quote (precheckBookingRequest, the same quoteInTx the booking
//   transaction runs) → the new quote's deposit is 50% of the new price → a
//   booking made before the change keeps its own frozen price and deposit.

before(() => mock.timers.enable({ apis: ['Date'], now: new Date('2099-09-01T12:00:00Z') }));
after(() => mock.timers.reset());

type ServiceRow = {
  id: string; name: string; price: string; duration: number; offeringId: string | null; hairLength: string | null; priceType: string;
  priceVersion: number; vatDisplay: string; priceNature: string; durationConfirmed: boolean; surchargeBaseServiceId: string | null;
  surchargeAmount: string | null; priceSource: string | null; isPublic: boolean; isBookable: boolean; requiresPatchTest: boolean;
  requiresConsultation: boolean; isConsultation: boolean; isPatchTest: boolean; treatwellExternalId: string | null; depositOverridePence: number | null;
};

function serviceRow(overrides: Partial<ServiceRow>): ServiceRow {
  return {
    id: 'cut', name: 'Cut', price: '50.00', duration: 60, offeringId: null, hairLength: null, priceType: 'STANDARD', priceVersion: 4,
    vatDisplay: 'UNSPECIFIED', priceNature: 'LISTED', durationConfirmed: true, surchargeBaseServiceId: null, surchargeAmount: null,
    priceSource: 'treatwell:2026-12-03', isPublic: true, isBookable: true, requiresPatchTest: false, requiresConsultation: false,
    isConsultation: false, isPatchTest: false, treatwellExternalId: null, depositOverridePence: null, ...overrides,
  };
}

/** The salon's policy since launch (LAUNCH.md §3.8): 50% of the quoted price, every service. */
const SALON_POLICY = { depositsEnabled: true, depositPercent: 50, depositMinimumServicePence: 0 };

function priceList() {
  const services: ServiceRow[] = [
    serviceRow({ id: 'cut', price: '50.00', priceVersion: 4 }),
    serviceRow({ id: 'colour-long', name: 'Colour (long)', price: '157.00', priceVersion: 2, hairLength: 'LONG' }),
    serviceRow({ id: 'colour-extra-long', name: 'Colour (extra long)', price: '194.00', priceVersion: 2, hairLength: 'EXTRA_LONG', surchargeBaseServiceId: 'colour-long', surchargeAmount: '37.00' }),
  ];
  const oldCut = buildQuote(services[0]);
  // A request made BEFORE the change: its own frozen price, quote and held deposit.
  const appointments = [{ id: 'booked-earlier', serviceId: 'cut', userId: 'user-2', status: 'PENDING', priceAtBooking: '50.00', quoteJson: serializeQuote(oldCut) }];
  const paymentAttempts = [{ id: 'attempt-1', appointmentId: 'booked-earlier', status: 'AUTHORIZED', amountPence: 2500 }];
  const find = (id: string) => services.find((row) => row.id === id) ?? null;
  const db = {
    service: {
      findUnique: async ({ where }: { where: { id: string } }) => structuredClone(find(where.id)),
      findMany: async ({ where }: { where: { surchargeBaseServiceId: string } }) =>
        services.filter((row) => row.surchargeBaseServiceId === where.surchargeBaseServiceId).map((row) => ({ id: row.id, surchargeAmount: row.surchargeAmount })),
      update: async ({ where, data }: { where: { id: string }; data: { price?: string; priceVersion?: { increment: number } } }) => {
        const row = find(where.id)!;
        if (data.price !== undefined) row.price = data.price;
        if (data.priceVersion) row.priceVersion += data.priceVersion.increment;
        return row;
      },
    },
    siteSettings: { findUnique: async () => ({ ...SALON_POLICY }) },
    // The customer's tier (pricing/tier-quote.ts): none, so the listed price stands.
    user: { findUnique: async () => null },
    appointment: {
      // assertActiveBookingLimit: this customer has nothing else upcoming.
      count: async () => 0,
    },
  };
  const bookingService = loadServerModule<typeof import('../booking-service')>('src/app/services/booking-service.ts', {
    '@/app/lib/prisma': db,
    '@/app/lib/booking-maintenance': publicGateStub({ assertOnlineBookingReady: async () => undefined }),
    './notification-outbox-service': {},
  });
  return { db, services, appointments, paymentAttempts, find, oldCut, bookingService };
}

const expectation = (quote: { serviceId: string; priceVersion: number; amountPence: number }): QuoteExpectation =>
  ({ serviceId: quote.serviceId, priceVersion: quote.priceVersion, amountPence: quote.amountPence });

test('a published price cut reaches the quote, refuses the old page, sets the deposit and leaves earlier bookings alone', async () => {
  const f = priceList();
  const before = await quoteDepositForNewBooking(f.db as never, 'cut');
  assert.equal(before.quote.amountPence, 5000);
  assert.equal(before.deposit.depositPence, 2500);
  const shownBefore = expectation(before.quote);

  // Admin → Services → bilingual editor → Publish (publishContentAction's applyShared).
  await applyServicePrice(f.db as never, 'cut', '40.00');
  assert.equal(f.find('cut')!.price, '40.00');
  assert.equal(f.find('cut')!.priceVersion, 5, 'the price version moves on, so every open page is re-asked');

  // The new quote and its deposit: 50% of the NEW price, computed by the server.
  const after = await quoteDepositForNewBooking(f.db as never, 'cut');
  assert.equal(after.quote.amountPence, 4000);
  assert.equal(after.quote.priceVersion, 5);
  assert.equal(after.deposit.depositPence, 2000);
  assert.equal(after.deposit.remainderPence, 2000);

  // A customer whose page still shows £50 is refused, and told the new price.
  const request = { stylistId: 'stylist-1', serviceId: 'cut', date: new Date('2099-09-10T10:00:00Z'), userId: 'user-1' };
  await assert.rejects(
    f.bookingService.precheckBookingRequest({ ...request, expectedQuote: shownBefore }),
    (error: Error & { code?: string; quote?: { amountPence: number; priceVersion: number } }) => {
      assert.equal(error.name, 'PriceChangedError');
      assert.equal(error.code, 'PRICE_CHANGED');
      assert.deepEqual({ amountPence: error.quote?.amountPence, priceVersion: error.quote?.priceVersion }, { amountPence: 4000, priceVersion: 5 });
      return true;
    },
  );
  assert.equal(quoteMatches(after.quote, shownBefore), false);
  // Same amount, old version (a price changed and changed back): still re-asked.
  assert.equal(quoteMatches(after.quote, { ...shownBefore, amountPence: 4000 }), false);
  assert.equal(quoteMatches(after.quote, expectation(after.quote)), true, 'confirming the new price is accepted');

  // The request made before the change keeps what it was booked at.
  const earlier = f.appointments[0];
  assert.equal(earlier.priceAtBooking, '50.00');
  assert.equal(JSON.parse(earlier.quoteJson).amountPence, 5000);
  assert.equal(JSON.parse(earlier.quoteJson).priceVersion, 4);
  assert.equal(f.paymentAttempts[0].amountPence, 2500);
});

test('re-pricing a base option re-prices its extra-long composite: version +1 on both, deposit from base + surcharge', async () => {
  const f = priceList();
  const oldComposite = (await quoteDepositForNewBooking(f.db as never, 'colour-extra-long')).quote;
  await applyServicePrice(f.db as never, 'colour-long', '140.00');
  assert.deepEqual([f.find('colour-long')!.price, f.find('colour-long')!.priceVersion], ['140.00', 3]);
  assert.deepEqual([f.find('colour-extra-long')!.price, f.find('colour-extra-long')!.priceVersion], ['177.00', 3], '£140 + the £37 surcharge, never lost or added twice');

  const composite = await quoteDepositForNewBooking(f.db as never, 'colour-extra-long');
  assert.equal(composite.quote.amountPence, 17700);
  assert.equal(composite.deposit.depositPence, 8850);
  assert.equal(quoteMatches(composite.quote, expectation(oldComposite)), false);
  // Other services are untouched.
  assert.deepEqual([f.find('cut')!.price, f.find('cut')!.priceVersion], ['50.00', 4]);
});

test('publishing the same price again changes nothing; a composite cannot be priced on its own', async () => {
  const f = priceList();
  await applyServicePrice(f.db as never, 'cut', '50');
  assert.equal(f.find('cut')!.priceVersion, 4, 'no version bump, so no open page is re-asked for nothing');
  await assert.rejects(applyServicePrice(f.db as never, 'colour-extra-long', '150.00'), { name: 'ServicePriceError', message: 'PRICE_COMPOSITE' });
  assert.equal(toPence(f.find('colour-extra-long')!.price), 19400);
  await assert.rejects(applyServicePrice(f.db as never, 'cut', '-1'), { message: 'PRICE_INVALID' });
});
