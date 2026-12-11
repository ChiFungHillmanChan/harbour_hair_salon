import test from 'node:test';
import assert from 'node:assert/strict';
import { billSelect, bookedLineMinutes, hasBillItems, loadBill, loadBillInput, type BillSource } from './appointment-bill-loader';

const REMOVED = new Date('2026-12-10T10:00:00Z');

function row(overrides: Partial<BillSource> = {}): BillSource {
  return {
    priceAtBooking: '45.00',
    quoteJson: null,
    tierDiscountPercent: null,
    tierDiscountPence: null,
    consultationCreditPence: null,
    service: { name: 'Haircut' },
    items: [],
    payments: [],
    paymentAttempt: null,
    ...overrides,
  };
}

test('billSelect reads the columns computeBill needs, removed lines and voided payments included', () => {
  assert.equal(billSelect.priceAtBooking, true);
  assert.equal(billSelect.tierDiscountPercent, true);
  assert.equal(billSelect.tierDiscountPence, true);
  assert.equal(billSelect.quoteJson, true);
  assert.equal(billSelect.consultationCreditPence, true);
  assert.deepEqual(Object.keys(billSelect.items.select).sort(), ['durationMin', 'id', 'kind', 'label', 'labelZh', 'pricePence', 'removedAt']);
  assert.deepEqual(billSelect.payments.select, { amountPence: true, voidedAt: true });
  assert.deepEqual(billSelect.paymentAttempt.select, { status: true, amountPence: true, refunds: { select: { status: true, amountPence: true } } });
});

test('a plain booking maps priceAtBooking (a Decimal string) to pence and names the booked line', () => {
  const input = loadBillInput(row());
  assert.equal(input.priceAtBookingPence, 4500);
  assert.equal(input.bookedLabel, 'Haircut');
  assert.equal(input.depositCapturedPence, 0);
  assert.equal(input.depositRefundedPence, 0);
  assert.deepEqual(input.salonPayments, []);
  assert.equal(loadBill(row()).leftToPayPence, 4500);
});

test('an unknown booked price stays unknown', () => {
  assert.equal(loadBillInput(row({ priceAtBooking: null })).priceAtBookingPence, null);
  assert.equal(loadBill(row({ priceAtBooking: null })).known, false);
});

test('only a taken deposit counts: CAPTURED or KEPT, never a hold', () => {
  for (const status of ['CAPTURED', 'KEPT']) {
    assert.equal(loadBillInput(row({ paymentAttempt: { status, amountPence: 1500, refunds: [] } })).depositCapturedPence, 1500, status);
  }
  for (const status of ['AUTHORIZED', 'VOIDED', 'FAILED', 'CAPTURING', 'EXPIRED']) {
    assert.equal(loadBillInput(row({ paymentAttempt: { status, amountPence: 1500, refunds: [] } })).depositCapturedPence, 0, status);
  }
});

test('refunds count once Square accepted them or staff settled them; failed ones do not', () => {
  const input = loadBillInput(row({
    paymentAttempt: {
      status: 'CAPTURED',
      amountPence: 2000,
      refunds: [
        { status: 'PENDING', amountPence: 500 },
        { status: 'COMPLETED', amountPence: 300 },
        { status: 'SETTLED_EXTERNALLY', amountPence: 200 },
        { status: 'FAILED', amountPence: 1000 },
        { status: 'REQUESTED', amountPence: 1000 },
      ],
    },
  }));
  assert.equal(input.depositRefundedPence, 1000);
  assert.equal(loadBill(row({ paymentAttempt: { status: 'CAPTURED', amountPence: 2000, refunds: [{ status: 'COMPLETED', amountPence: 2000 }] } })).depositNetPence, 0);
});

test('lines, tier discount, credit and salon payments flow through to the bill', () => {
  const bill = loadBill(row({
    tierDiscountPercent: 10,
    consultationCreditPence: 1000,
    items: [
      { id: 'b', kind: 'BOOKED', label: 'Haircut', labelZh: '剪髮', pricePence: 5000, durationMin: 45, removedAt: null },
      { id: 'c', kind: 'CUSTOM', label: 'Colour', labelZh: '加染', pricePence: 4500, durationMin: 60, removedAt: null },
      { id: 'x', kind: 'ADDED', label: 'Gone', labelZh: null, pricePence: 9999, durationMin: 0, removedAt: REMOVED },
    ],
    payments: [{ amountPence: 2000, voidedAt: null }, { amountPence: 5000, voidedAt: REMOVED }],
    paymentAttempt: { status: 'CAPTURED', amountPence: 1500 },
  }));
  assert.deepEqual(bill.lines.map((line) => line.id), ['b', 'c']);
  assert.equal(bill.itemsTotalPence, 9500);
  assert.equal(bill.tierDiscountPence, 950);
  assert.equal(bill.creditPence, 1000);
  assert.equal(bill.dueTotalPence, 7550);
  assert.equal(bill.paidTotalPence, 3500);
  assert.equal(bill.leftToPayPence, 4050);
});

test('an NHS/student-priced booking bills its booked line at the frozen discount; a standard one at the percent', () => {
  const quote = (priceType: string) => JSON.stringify({ schema: 1, amountPence: 3600, priceType, vatDisplay: 'EXCLUDED' });
  const nhs = row({ priceAtBooking: '36.00', quoteJson: quote('NHS'), tierDiscountPercent: 20, tierDiscountPence: 400 });
  assert.equal(loadBillInput(nhs).bookedLineTierDiscountPence, 400);
  assert.equal(loadBill(nhs).dueTotalPence, 3200);
  // Booked before 2026-12-11 (NHS froze 0%, 0p): unchanged, nothing off.
  assert.equal(loadBill(row({ priceAtBooking: '36.00', quoteJson: quote('NHS'), tierDiscountPercent: 0, tierDiscountPence: 0 })).dueTotalPence, 3600);
  // A standard quote, an unreadable one, or none: the percent, as before.
  for (const quoteJson of [quote('STANDARD'), 'not json', null]) {
    const standard = row({ priceAtBooking: '36.00', quoteJson, tierDiscountPercent: 20, tierDiscountPence: 720 });
    assert.equal(loadBillInput(standard).bookedLineTierDiscountPence, null, String(quoteJson));
    assert.equal(loadBill(standard).dueTotalPence, 2880);
  }
});

test('payments may be left out by a caller that never shows them', () => {
  const withoutPayments: BillSource = row();
  delete withoutPayments.payments;
  assert.deepEqual(loadBillInput(withoutPayments).salonPayments, []);
});

test('hasBillItems: only a live line counts as an edited bill', () => {
  assert.equal(hasBillItems({ items: [] }), false);
  assert.equal(hasBillItems({ items: [{ id: 'x', kind: 'ADDED', label: 'x', labelZh: null, pricePence: 1, durationMin: 0, removedAt: REMOVED }] }), false);
  assert.equal(hasBillItems({ items: [{ id: 'x', kind: 'ADDED', label: 'x', labelZh: null, pricePence: 1, durationMin: 0, removedAt: null }] }), true);
});

test('bookedLineMinutes: the booking\'s length less the other live lines, never below 0', () => {
  const item = (kind: string, durationMin: number, removedAt: Date | null = null) => ({ kind, durationMin, removedAt });
  assert.equal(bookedLineMinutes(75, []), 75);
  assert.equal(bookedLineMinutes(75, [item('CUSTOM', 30), item('ADDED', 60, REMOVED), item('BOOKED', 45)]), 45);
  assert.equal(bookedLineMinutes(30, [item('ADDED', 60)]), 0);
});
