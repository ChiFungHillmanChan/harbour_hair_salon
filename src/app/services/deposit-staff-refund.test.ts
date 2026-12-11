import test from 'node:test';
import assert from 'node:assert/strict';
import { attempt, fakeSquare, minutes, NOW, paymentsDb, refund, type AppointmentRow, type AttemptRow, type RefundRow } from '../../test/payments-fixture';
import { refundDepositAsStaff, type StaffRefundInput } from './deposit-staff-refund';
import { SquareGatewayError } from './square-gateway';
import { adminDepositView, depositView } from '../lib/deposit-display';
import { collectPaymentAttention, pageWindows } from './payment-attention';
import { createPaymentReconciliation } from './payment-reconciliation';

// Plan §7b (2026-12-10): staff refund all or part of a taken deposit WITHOUT
// cancelling the booking — the real service over the in-memory payment tables
// and a fake Square that behaves like Square.

const booking = (id: string, status: string): AppointmentRow => ({ id, status, date: minutes(-30) });

function harness(seed: { appointments?: AppointmentRow[]; attempts?: AttemptRow[]; refunds?: RefundRow[] } = {}, options: { noGateway?: boolean } = {}) {
  const store = paymentsDb({ appointments: [booking('appt', 'CONFIRMED')], attempts: [attempt({ id: 'dep', appointmentId: 'appt', status: 'CAPTURED' })], ...seed });
  const square = fakeSquare();
  const run = (input: Partial<StaffRefundInput> = {}) => refundDepositAsStaff(
    { appointmentId: 'appt', amountPence: 2000, note: 'deposit taken by mistake', adminId: 'admin-1', notifyCustomer: true, ...input },
    {
      db: store.db as never,
      transaction: (fn) => store.db.$transaction(fn as never),
      gatewayFor: () => (options.noGateway ? null : square.gateway as never),
      now: () => NOW,
    },
  );
  return { ...store, square, run };
}

test('a full refund on a confirmed booking: the row is claimed before Square is asked, the booking stays as it is', async () => {
  const h = harness();
  const seenBySquare: string[] = [];
  h.square.script.refund = async (real) => {
    seenBySquare.push(...h.refunds('dep').map((row) => row.status));
    return real();
  };
  const outcome = await h.run();
  assert.equal(outcome.kind, 'SENT');
  assert.deepEqual(outcome.kind === 'SENT' && [outcome.amountPence, outcome.status], [2000, 'PENDING']);
  assert.deepEqual(seenBySquare, ['SUBMITTING'], 'claimed (SUBMITTING) before Square was called');
  const [row] = h.refunds('dep');
  assert.deepEqual({ reason: row.reason, status: row.status, amountPence: row.amountPence, requestedById: row.requestedById, note: (row as { note?: string }).note },
    { reason: 'STAFF_REFUND', status: 'PENDING', amountPence: 2000, requestedById: 'admin-1', note: 'deposit taken by mistake' });
  // Square gets the payment, the amount and the row's own key — nothing else.
  assert.deepEqual(h.square.calls.refund, [{ paymentId: 'pay-dep', amountPence: 2000, idempotencyKey: row.idempotencyKey }]);
  assert.equal(h.tables.appointment[0].status, 'CONFIRMED', 'never cancelled');
  assert.equal(h.attempt('dep').status, 'CAPTURED');
  assert.deepEqual(h.tables.audit.map((event) => [event.action, event.actorUserId, event.targetId, event.metadata]), [[
    'PAYMENT.REFUNDED_BY_STAFF', 'admin-1', row.id,
    { appointment: 'appt', attempt: 'dep', from: 'CAPTURED', amountPence: 2000, depositPence: 2000, partial: false, notifyCustomer: true },
  ]]);
  assert.ok(!JSON.stringify(h.tables.audit).includes('mistake'), 'the note stays on the refund row, out of the audit log');
  // Shown refunded at once; nothing left to refund; nothing for staff to look at.
  assert.deepEqual(adminDepositView({ ...h.attempt('dep'), refunds: h.refunds('dep') }), { state: 'REFUNDED', amountPence: 2000, inTransit: true });
  const attention = await collectPaymentAttention(h.db as never, minutes(3 * 60), pageWindows(minutes(3 * 60)));
  assert.deepEqual([attention.attempts, attention.refunds], [[], []]);
});

test('a part refund, then the rest; never more than what is left', async () => {
  const h = harness({ appointments: [booking('appt', 'COMPLETED')] });
  const first = await h.run({ amountPence: 500, expectedRefundablePence: 2000 });
  assert.deepEqual(first.kind === 'SENT' && [first.amountPence, first.status], [500, 'PENDING']);
  assert.equal(h.tables.audit[0].metadata.partial, true);
  assert.deepEqual(adminDepositView({ ...h.attempt('dep'), refunds: h.refunds('dep') }), { state: 'REFUNDED', amountPence: 500, inTransit: true, refundablePence: 1500 });
  assert.deepEqual(await h.run({ amountPence: 1501 }), { kind: 'TOO_MUCH', refundablePence: 1500 });
  const rest = await h.run({ amountPence: 1500, expectedRefundablePence: 1500 });
  assert.equal(rest.kind, 'SENT');
  assert.deepEqual(await h.run({ amountPence: 1 }), { kind: 'NOTHING_LEFT' });
  assert.deepEqual(h.refunds('dep').map((row) => row.amountPence), [500, 1500]);
  assert.equal(h.square.calls.refund.length, 2);
  assert.equal(h.tables.appointment[0].status, 'COMPLETED');
});

test('a double click refunds once: the second sees the deposit changed', async () => {
  const h = harness();
  const [one, two] = [await h.run({ expectedRefundablePence: 2000 }), await h.run({ expectedRefundablePence: 2000 })];
  assert.equal(one.kind, 'SENT');
  assert.deepEqual(two, { kind: 'CHANGED', refundablePence: 0 });
  assert.equal(h.square.calls.refund.length, 1);
  assert.equal(h.refunds('dep').length, 1);
  // Even without the dialog's figure, the second asks for more than is left.
  assert.deepEqual(await h.run(), { kind: 'NOTHING_LEFT' });
});

test('whatever the booking status, only a deposit actually taken can be refunded; nothing is written otherwise', async () => {
  // CLAUDE.md §7 "works whatever the status" (2026-12-11): a request whose
  // deposit was taken, a confirmed, completed or cancelled booking alike.
  for (const status of ['PENDING', 'CONFIRMED', 'COMPLETED', 'CANCELLED']) {
    const h = harness({ appointments: [booking('appt', status)] });
    const outcome = await h.run({ amountPence: 500 });
    assert.deepEqual(outcome.kind === 'SENT' && [outcome.amountPence, outcome.status], [500, 'PENDING'], status);
    assert.equal(h.tables.appointment.find((row) => row.id === 'appt')!.status, status, 'the booking itself never changes');
  }
  for (const status of ['AUTHORIZED', 'CAPTURING', 'CAPTURE_UNKNOWN', 'VOIDED', 'EXPIRED']) {
    const h = harness({ attempts: [attempt({ id: 'dep', appointmentId: 'appt', status })] });
    assert.deepEqual(await h.run(), { kind: 'NOT_TAKEN' }, status);
    assert.equal(h.attempt('dep').status, status);
  }
  assert.deepEqual(await harness({ attempts: [] }).run(), { kind: 'NOT_TAKEN' });
  assert.deepEqual(await harness({ appointments: [] }).run(), { kind: 'NOT_FOUND' });
  // A refund Square has not answered yet may still have refunded everything.
  const unknown = harness({ refunds: [refund({ id: 'r0', attemptId: 'dep', status: 'UNKNOWN' })] });
  assert.deepEqual(await unknown.run({ amountPence: 1 }), { kind: 'NOTHING_LEFT' });
});

test('without a Square account this deployment may use for the deposit, nothing is written', async () => {
  const h = harness({}, { noGateway: true });
  assert.deepEqual(await h.run(), { kind: 'UNAVAILABLE' });
  assert.deepEqual([h.refunds('dep'), h.tables.audit, h.attempt('dep').status], [[], [], 'CAPTURED']);
});

test('a kept deposit given back is no longer kept: reconciliation and the attention list read it as refunded', async () => {
  const h = harness({ attempts: [attempt({ id: 'dep', appointmentId: 'appt', status: 'KEPT' })] });
  const outcome = await h.run();
  assert.equal(outcome.kind, 'SENT');
  assert.equal(h.attempt('dep').status, 'CAPTURED');
  assert.equal(h.tables.audit[0].metadata.from, 'KEPT');
  assert.deepEqual(depositView({ ...h.attempt('dep'), refunds: h.refunds('dep') }), { state: 'REFUNDED', amountPence: 2000, inTransit: true });
  const attention = await collectPaymentAttention(h.db as never, minutes(3 * 60), pageWindows(minutes(3 * 60)));
  assert.deepEqual([attention.attempts, attention.refunds], [[], []]);
});

test('a cancelled booking whose deposit was kept (late cancel, no-show): staff may give some or all of it back as goodwill', async () => {
  for (const amountPence of [800, 2000]) {
    const h = harness({
      appointments: [booking('appt', 'CANCELLED')],
      attempts: [attempt({ id: 'dep', appointmentId: 'appt', status: 'KEPT' })],
    });
    const seenBySquare: string[] = [];
    h.square.script.refund = async (real) => {
      // Claimed before Square is asked, outside the transaction that claimed it.
      seenBySquare.push(...h.refunds('dep').map((row) => row.status));
      return real();
    };
    const outcome = await h.run({ amountPence, expectedRefundablePence: 2000, note: 'goodwill after a late cancel' });
    assert.deepEqual(outcome.kind === 'SENT' && [outcome.amountPence, outcome.status], [amountPence, 'PENDING'], String(amountPence));
    assert.deepEqual(seenBySquare, ['SUBMITTING']);
    assert.equal(h.tables.appointment.find((row) => row.id === 'appt')!.status, 'CANCELLED', 'the booking stays cancelled');
    assert.equal(h.attempt('dep').status, 'CAPTURED', 'a refunded keep is no longer a keep');
    assert.equal(h.refunds('dep')[0].reason, 'STAFF_REFUND');
    // The pages: refunded, and what is left may still be refunded.
    const view = adminDepositView({ ...h.attempt('dep'), refunds: h.refunds('dep') });
    assert.deepEqual([view?.state, view?.amountPence, view?.refundablePence], ['REFUNDED', amountPence, amountPence < 2000 ? 2000 - amountPence : undefined]);
    // Neither the attention list nor the daily run reads it as money taken on
    // a cancelled booking: nobody is alerted, nothing more is refunded.
    const attention = await collectPaymentAttention(h.db as never, minutes(3 * 60), pageWindows(minutes(3 * 60)));
    assert.deepEqual([attention.attempts, attention.refunds], [[], []]);
    const square = h.square;
    await createPaymentReconciliation({ db: h.db as never, config: { environment: 'sandbox', locationId: 'fixture-location' }, gatewayFor: () => square.gateway as never, now: () => NOW }).reconcileAll();
    assert.equal(h.refunds('dep').length, 1, 'the kept rest is never refunded by itself');
    assert.equal(h.square.calls.refund.length, 1);
  }
  // A colleague refunding the rest meanwhile: the stale dialog is refused.
  const raced = harness({ appointments: [booking('appt', 'CANCELLED')], attempts: [attempt({ id: 'dep', appointmentId: 'appt', status: 'KEPT' })] });
  await raced.run({ amountPence: 2000 });
  assert.deepEqual(await raced.run({ amountPence: 2000, expectedRefundablePence: 2000 }), { kind: 'CHANGED', refundablePence: 0 });
});

test('Square refusing the first send (a 4xx) refunds nothing and leaves the deposit refundable; no answer stays unconfirmed and counted', async (t) => {
  t.mock.method(console, 'error', () => {});
  const refused = harness();
  refused.square.script.refund = async () => { throw new SquareGatewayError('provider_error', 400); };
  const first = await refused.run();
  assert.deepEqual(first.kind === 'SENT' && first.status, 'FAILED');
  assert.deepEqual(adminDepositView({ ...refused.attempt('dep'), refunds: refused.refunds('dep') }), { state: 'REFUND_FAILED', amountPence: 2000, refundablePence: 2000 });
  refused.square.script.refund = undefined;
  const again = await refused.run();
  assert.deepEqual(again.kind === 'SENT' && again.status, 'PENDING', 'staff may try again');

  const silent = harness();
  silent.square.script.refund = async () => { throw new SquareGatewayError('unknown_outcome'); };
  const unanswered = await silent.run();
  assert.deepEqual(unanswered.kind === 'SENT' && unanswered.status, 'UNKNOWN');
  assert.deepEqual(adminDepositView({ ...silent.attempt('dep'), refunds: silent.refunds('dep') })?.state, 'REFUND_PENDING');
  assert.deepEqual(await silent.run({ amountPence: 1 }), { kind: 'NOTHING_LEFT' }, 'never refunded twice while Square may have done it');
  // The daily run asks again with the same key, which returns the one refund.
  silent.square.script.refund = undefined;
  const key = silent.refunds('dep')[0].idempotencyKey;
  silent.refunds('dep')[0].updatedAt = minutes(-60);
  const square = silent.square;
  await createPaymentReconciliation({ db: silent.db as never, config: { environment: 'sandbox', locationId: 'fixture-location' }, gatewayFor: () => square.gateway as never, now: () => NOW }).reconcileAll();
  assert.deepEqual(silent.square.calls.refund.map((call) => call.idempotencyKey), [key, key]);
  assert.equal(silent.refunds('dep')[0].status, 'PENDING');
});
