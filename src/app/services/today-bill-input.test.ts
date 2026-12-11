import test from 'node:test';
import assert from 'node:assert/strict';
import { computeBill } from './appointment-bill';
import { todayBillInput, type TodayBillRow } from './today-bill-input';

// Admin → Today maps each loaded booking onto computeBill's input (plan §2):
// Decimal price to pence, a taken deposit less the refunds that count as money
// back, and the salon payments with their void state.

function row(overrides: Partial<TodayBillRow> = {}): TodayBillRow {
  return {
    priceAtBooking: '45.00' as unknown as TodayBillRow['priceAtBooking'],
    quoteJson: null,
    tierDiscountPercent: null,
    tierDiscountPence: null,
    consultationCreditPence: null,
    service: { name: 'Haircut' },
    items: [],
    paymentAttempt: null,
    payments: [],
    ...overrides,
  };
}

const VOIDED = new Date('2026-12-10T12:00:00Z');

test('the booked price in pence, its service name, and no money paid', () => {
  assert.deepEqual(todayBillInput(row()), {
    priceAtBookingPence: 4500,
    bookedLabel: 'Haircut',
    items: [],
    tierDiscountPercent: null,
    bookedLineTierDiscountPence: null,
    consultationCreditPence: null,
    depositCapturedPence: 0,
    depositRefundedPence: 0,
    salonPayments: [],
  });
  assert.equal(todayBillInput(row({ priceAtBooking: null })).priceAtBookingPence, null);
  // Never through a float: £44.99 stays 4499p.
  assert.equal(todayBillInput(row({ priceAtBooking: '44.99' as unknown as TodayBillRow['priceAtBooking'] })).priceAtBookingPence, 4499);
});

test('a deposit counts once Square has taken it (CAPTURED or KEPT), less refunds that count as money back', () => {
  const refunds = [
    { amountPence: 500, status: 'COMPLETED' },
    { amountPence: 300, status: 'PENDING' },
    { amountPence: 200, status: 'SETTLED_EXTERNALLY' },
    { amountPence: 1000, status: 'FAILED' },
    { amountPence: 1000, status: 'REQUESTED' },
  ];
  for (const status of ['CAPTURED', 'KEPT']) {
    const input = todayBillInput(row({ paymentAttempt: { status, amountPence: 2250, refunds } }));
    assert.equal(input.depositCapturedPence, 2250, status);
    assert.equal(input.depositRefundedPence, 1000, status);
  }
  // A hold, a capture in flight, a release: nothing paid.
  for (const status of ['AUTHORIZED', 'CAPTURING', 'CAPTURE_UNKNOWN', 'VOIDED', 'EXPIRED', 'FAILED']) {
    const input = todayBillInput(row({ paymentAttempt: { status, amountPence: 2250, refunds: [] } }));
    assert.equal(input.depositCapturedPence, 0, status);
    assert.equal(input.depositRefundedPence, 0, status);
  }
});

test('salon payments and bill lines pass through; computeBill does the sums', () => {
  const input = todayBillInput(row({
    tierDiscountPercent: 10,
    consultationCreditPence: 1000,
    items: [{ id: 'i1', kind: 'ADDED', label: 'Toner', labelZh: '調色', pricePence: 2000, durationMin: 20, removedAt: null }],
    paymentAttempt: { status: 'CAPTURED', amountPence: 2000, refunds: [] },
    payments: [{ amountPence: 1000, voidedAt: null }, { amountPence: 5000, voidedAt: VOIDED }],
  }));
  const bill = computeBill(input);
  // 4500 + 2000 = 6500; 10% off = 650; credit 1000 → due 4850; paid 2000 + 1000.
  assert.equal(bill.itemsTotalPence, 6500);
  assert.equal(bill.tierDiscountPence, 650);
  assert.equal(bill.creditPence, 1000);
  assert.equal(bill.dueTotalPence, 4850);
  assert.equal(bill.paidTotalPence, 3000);
  assert.equal(bill.leftToPayPence, 1850);
});
