import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REFUND_STATUSES_COUNTED_AS_RETURNED,
  computeBill,
  isRefundCountedAsReturned,
  type BillInput,
  type BillItemInput,
} from './appointment-bill';

const REMOVED = new Date('2026-12-10T10:00:00Z');

function bill(overrides: Partial<BillInput> = {}) {
  return computeBill({
    priceAtBookingPence: 4500,
    bookedLabel: 'Haircut',
    items: [],
    tierDiscountPercent: null,
    consultationCreditPence: null,
    depositCapturedPence: 0,
    depositRefundedPence: 0,
    salonPayments: [],
    ...overrides,
  });
}

function item(overrides: Partial<BillItemInput> & Pick<BillItemInput, 'id' | 'kind' | 'pricePence'>): BillItemInput {
  return { label: overrides.kind, labelZh: null, durationMin: 0, removedAt: null, ...overrides };
}

test('no items: the booked service is one virtual line priced from priceAtBooking', () => {
  const result = bill();
  assert.deepEqual(result.lines, [
    { id: null, kind: 'BOOKED', label: 'Haircut', labelZh: null, pricePence: 4500, durationMin: 0 },
  ]);
  assert.equal(result.known, true);
  assert.equal(result.itemsTotalPence, 4500);
  assert.equal(result.dueTotalPence, 4500);
  assert.equal(result.paidTotalPence, 0);
  assert.equal(result.leftToPayPence, 4500);
});

test('a live BOOKED item replaces the virtual line; added lines follow it', () => {
  const result = bill({
    items: [
      item({ id: 'b', kind: 'BOOKED', label: 'Haircut', labelZh: '剪髮', pricePence: 5000, durationMin: 45 }),
      item({ id: 'a', kind: 'ADDED', label: 'Toner', pricePence: 2000, durationMin: 20 }),
    ],
  });
  assert.deepEqual(result.lines.map((line) => [line.id, line.kind, line.pricePence]), [
    ['b', 'BOOKED', 5000],
    ['a', 'ADDED', 2000],
  ]);
  assert.equal(result.itemsTotalPence, 7000);
  assert.equal(result.leftToPayPence, 7000);
});

test('added items without a BOOKED item still bill the booked service virtually, first', () => {
  const result = bill({ items: [item({ id: 'c', kind: 'CUSTOM', label: 'Extra colour', pricePence: 4500 })] });
  assert.deepEqual(result.lines.map((line) => line.id), [null, 'c']);
  assert.equal(result.itemsTotalPence, 9000);
});

test('removed lines leave the bill; a removed BOOKED item brings the virtual line back', () => {
  const result = bill({
    items: [
      item({ id: 'b', kind: 'BOOKED', pricePence: 9999, removedAt: REMOVED }),
      item({ id: 'a', kind: 'ADDED', pricePence: 2000, removedAt: REMOVED }),
      item({ id: 'k', kind: 'ADDED', pricePence: 1500 }),
    ],
  });
  assert.deepEqual(result.lines.map((line) => line.id), [null, 'k']);
  assert.equal(result.itemsTotalPence, 6000);
});

test('a negative adjustment lowers the total and is never discounted again', () => {
  const result = bill({
    items: [
      item({ id: 'b', kind: 'BOOKED', pricePence: 5000 }),
      item({ id: 'j', kind: 'ADJUSTMENT', label: 'Regular −£5', pricePence: -500 }),
    ],
    tierDiscountPercent: 10,
  });
  assert.equal(result.itemsTotalPence, 4500);
  assert.equal(result.tierDiscountPence, 500); // 10% of the £50 service only
  assert.equal(result.dueTotalPence, 4000);
});

test('VIP 1 takes 10% and VIP 2 20% of the positive lines, half a penny rounded up', () => {
  assert.equal(bill({ tierDiscountPercent: 10 }).tierDiscountPence, 450);
  assert.equal(bill({ tierDiscountPercent: 10 }).dueTotalPence, 4050);
  assert.equal(bill({ tierDiscountPercent: 20 }).tierDiscountPence, 900);
  assert.equal(bill({ tierDiscountPercent: 20 }).dueTotalPence, 3600);
  assert.equal(bill({ priceAtBookingPence: 4505, tierDiscountPercent: 10 }).tierDiscountPence, 451); // 450.5p
  assert.equal(bill({ priceAtBookingPence: 4504, tierDiscountPercent: 10 }).tierDiscountPence, 450); // 450.4p
  assert.equal(bill({ priceAtBookingPence: 4999, tierDiscountPercent: 20 }).tierDiscountPence, 1000); // 999.8p
  const withAdded = bill({
    tierDiscountPercent: 20,
    items: [item({ id: 'a', kind: 'ADDED', pricePence: 2500 })],
  });
  assert.equal(withAdded.tierDiscountPence, 1400); // 20% of £45 + £25
  assert.equal(bill({ tierDiscountPercent: 0 }).tierDiscountPence, 0);
});

test('a legacy close-customer 100% applies only to the booked line, never to lines staff add (owner 2026-12-11)', () => {
  // Bookings made 2026-12-10/11 froze 100 on a close customer's consultation.
  // The customer was told that line was free; a £120 colour staff add later
  // is charged in full, not swallowed by the stored 100.
  const consultation = bill({
    priceAtBookingPence: 2000,
    tierDiscountPercent: 100,
    items: [item({ id: 'c', kind: 'ADDED', label: 'Full colour', pricePence: 12000 })],
  });
  assert.equal(consultation.itemsTotalPence, 14000);
  assert.equal(consultation.tierDiscountPence, 2000, 'only the £20 consultation');
  assert.equal(consultation.dueTotalPence, 12000);
  // A real BOOKED row (staff edited the bill) is the booked line too; custom lines are charged.
  const edited = bill({
    priceAtBookingPence: 2000,
    tierDiscountPercent: 100,
    items: [
      item({ id: 'b', kind: 'BOOKED', pricePence: 2000 }),
      item({ id: 'x', kind: 'CUSTOM', label: 'Toner', pricePence: 1500 }),
    ],
  });
  assert.equal(edited.tierDiscountPence, 2000);
  assert.equal(edited.dueTotalPence, 1500);
  // Alone, it stays what the customer was told: nothing to pay.
  assert.equal(bill({ priceAtBookingPence: 2000, tierDiscountPercent: 100 }).dueTotalPence, 0);
  // Anything above 100 is read as 100 on the booked line, never as more.
  assert.equal(bill({ priceAtBookingPence: 2000, tierDiscountPercent: 150 }).tierDiscountPence, 2000);
});

test('a close customer\'s booking (0%) is charged in full, staff lines included', () => {
  const result = bill({
    priceAtBookingPence: 2000,
    tierDiscountPercent: 0,
    items: [item({ id: 'c', kind: 'ADDED', pricePence: 12000 })],
  });
  assert.equal(result.tierDiscountPence, 0);
  assert.equal(result.dueTotalPence, 14000);
});

test('an NHS/student booking: the booked line takes its frozen discount, lines staff add take the VIP percent', () => {
  // VIP2 chose the £36 NHS option; VIP2 on the £40 standard is £32, so £4 was
  // frozen off the booked line (owner rule 2026-12-10/11: the cheaper of the two).
  const nhs = { priceAtBookingPence: 3600, tierDiscountPercent: 20, bookedLineTierDiscountPence: 400 };
  assert.deepEqual([bill(nhs).tierDiscountPence, bill(nhs).dueTotalPence], [400, 3200]);
  const added = bill({ ...nhs, items: [item({ id: 'c', kind: 'ADDED', label: 'Colour', pricePence: 5000 })] });
  assert.equal(added.tierDiscountPence, 400 + 1000);
  assert.equal(added.dueTotalPence, 3600 + 5000 - 1400);
  // An adjustment is never discounted; a frozen discount never exceeds the booked line staff repriced.
  const repriced = bill({ ...nhs, items: [item({ id: 'b', kind: 'BOOKED', pricePence: 300 }), item({ id: 'j', kind: 'ADJUSTMENT', pricePence: -100 })] });
  assert.equal(repriced.tierDiscountPence, 300);
  assert.equal(repriced.dueTotalPence, 0);
  // The NHS price was the cheaper one: nothing off it, the VIP percent still on what staff add.
  const nhsWins = bill({ priceAtBookingPence: 3000, tierDiscountPercent: 20, bookedLineTierDiscountPence: 0, items: [item({ id: 'c', kind: 'ADDED', pricePence: 1000 })] });
  assert.equal(nhsWins.tierDiscountPence, 200);
  // Absent (a standard booking): the percent covers the booked line too, as before.
  assert.equal(bill({ tierDiscountPercent: 20, bookedLineTierDiscountPence: null }).tierDiscountPence, 900);
});

test('the consultation credit is capped so the total never goes below 0', () => {
  assert.equal(bill({ consultationCreditPence: 1000 }).creditPence, 1000);
  assert.equal(bill({ consultationCreditPence: 1000 }).dueTotalPence, 3500);
  const capped = bill({ priceAtBookingPence: 2000, tierDiscountPercent: 20, consultationCreditPence: 5000 });
  assert.equal(capped.tierDiscountPence, 400);
  assert.equal(capped.creditPence, 1600);
  assert.equal(capped.dueTotalPence, 0);
  assert.equal(capped.leftToPayPence, 0);
});

test('a refunded deposit no longer counts as paid, so left to pay goes back up', () => {
  const held = bill({ depositCapturedPence: 2250 });
  assert.equal(held.depositNetPence, 2250);
  assert.equal(held.leftToPayPence, 2250);
  const refunded = bill({ depositCapturedPence: 2250, depositRefundedPence: 2250 });
  assert.equal(refunded.depositNetPence, 0);
  assert.equal(refunded.leftToPayPence, 4500);
  const partly = bill({ depositCapturedPence: 2250, depositRefundedPence: 1000 });
  assert.equal(partly.depositNetPence, 1250);
  // Never below 0, whatever the refund rows say.
  assert.equal(bill({ depositCapturedPence: 1000, depositRefundedPence: 1500 }).depositNetPence, 0);
});

test('salon payments add up, voided ones do not, and overpaying shows as negative', () => {
  const result = bill({
    depositCapturedPence: 2250,
    salonPayments: [
      { amountPence: 2000, voidedAt: null },
      { amountPence: 9999, voidedAt: REMOVED },
      { amountPence: 1000, voidedAt: null },
    ],
  });
  assert.equal(result.paidInSalonPence, 3000);
  assert.equal(result.paidTotalPence, 5250);
  assert.equal(result.leftToPayPence, -750); // overpaid by £7.50, not clamped
});

test('unknown price: no items and no priceAtBooking is not known, and its totals are 0', () => {
  const result = bill({ priceAtBookingPence: null, depositCapturedPence: 1000, salonPayments: [{ amountPence: 500, voidedAt: null }] });
  assert.equal(result.known, false);
  assert.deepEqual(result.lines, []);
  assert.equal(result.itemsTotalPence, 0);
  assert.equal(result.dueTotalPence, 0);
  assert.equal(result.leftToPayPence, 0);
  // Money actually taken is still reported.
  assert.equal(result.depositNetPence, 1000);
  assert.equal(result.paidInSalonPence, 500);
  assert.equal(result.paidTotalPence, 1500);
});

test('unknown booked price with other lines is still not known; a BOOKED item makes it known', () => {
  const added = bill({ priceAtBookingPence: null, items: [item({ id: 'a', kind: 'ADDED', pricePence: 2000 })] });
  assert.equal(added.known, false);
  assert.deepEqual(added.lines.map((line) => line.id), ['a']);
  assert.equal(added.dueTotalPence, 0);
  const booked = bill({ priceAtBookingPence: null, items: [item({ id: 'b', kind: 'BOOKED', pricePence: 3000 })] });
  assert.equal(booked.known, true);
  assert.equal(booked.dueTotalPence, 3000);
});

test('refunds counted as money back: PENDING, COMPLETED and SETTLED_EXTERNALLY only', () => {
  assert.deepEqual([...REFUND_STATUSES_COUNTED_AS_RETURNED], ['PENDING', 'COMPLETED', 'SETTLED_EXTERNALLY']);
  for (const status of REFUND_STATUSES_COUNTED_AS_RETURNED) assert.equal(isRefundCountedAsReturned(status), true);
  for (const status of ['REQUESTED', 'SUBMITTING', 'FAILED', 'REJECTED', 'UNKNOWN', 'UNRESOLVED']) {
    assert.equal(isRefundCountedAsReturned(status), false, status);
  }
});
