import test from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';
import type { StaffRefundInput, StaffRefundOutcome } from '../services/deposit-staff-refund';
import type { Locale } from '../../i18n/config';

// Admin → Schedule → booking → "Refund deposit" (plan §7b): administrators
// only, the input checked before anything is read, Square's answer told to
// staff, and the customer emailed only once Square has accepted the refund.
// The money rules themselves: services/deposit-staff-refund.test.ts.

const SENT = (status: string | null, amountPence = 2000): StaffRefundOutcome => ({ kind: 'SENT', refundId: 'refund-1', amountPence, refundablePence: 2000, status: status as never });

function load(options: { role?: string; locale?: Locale; outcome?: StaffRefundOutcome | Error; queued?: boolean; enqueueFails?: boolean } = {}) {
  const asked: StaffRefundInput[] = [];
  const enqueued: { kind: string; options: Record<string, unknown> }[] = [];
  const dispatched: string[] = [];
  const revalidated: string[] = [];
  const googlePushes: (string[] | undefined)[] = [];
  const appointment = { id: 'appt-1', user: { email: 'mei@example.com', name: 'Mei' }, paymentAttempt: { status: 'CAPTURED', amountPence: 2000 } };
  const action = loadServerModule<typeof import('./admin-deposit-refund')>('src/app/actions/admin-deposit-refund.ts', {
    '@/app/lib/session': { verifySession: async () => ({ userId: 'admin-1', role: options.role ?? 'ADMIN' }) },
    '@/i18n/request': { getActionLocale: async () => options.locale ?? 'en-GB' },
    '@/app/lib/prisma': { __esModule: true, default: { appointment: { findUnique: async () => appointment } } },
    '@/app/services/booking-service': { runSerializableWithRetry: async () => { throw new Error('the service runs the transaction'); } },
    '@/app/services/deposit-lifecycle': { depositGatewayFor: () => null },
    '@/app/services/deposit-staff-refund': {
      STAFF_REFUND_NOTE_MAX: 300,
      refundDepositAsStaff: async (input: StaffRefundInput) => {
        asked.push(input);
        if (options.outcome instanceof Error) throw options.outcome;
        return options.outcome ?? SENT('PENDING');
      },
    },
    '@/app/services/notification-outbox-service': {
      enqueueAppointmentNotification: async (_db: unknown, kind: string, _appointment: unknown, queued: Record<string, unknown>) => {
        if (options.enqueueFails) throw new Error('database unavailable');
        enqueued.push({ kind, options: queued });
        return options.queued === false ? null : { id: 'delivery-1' };
      },
      dispatchAppointmentNotifications: async (id: string) => { dispatched.push(id); },
    },
    '@/app/services/stylist-ical-cache': { scheduleGoogleCalendarPush: (ids?: string[]) => { googlePushes.push(ids); } },
    'next/cache': { revalidatePath: (path: string) => { revalidated.push(path); } },
    'next/server': { after: (callback: () => Promise<void>) => { void callback(); } },
  });
  const refund = (input: Partial<Parameters<typeof action.refundDepositByAdmin>[0]> = {}) => action.refundDepositByAdmin({
    appointmentId: 'appt-1', amountPence: 2000, note: '  deposit taken by mistake  ', notifyCustomer: true, expectedRefundablePence: 2000, ...input,
  });
  return { refund, asked, enqueued, dispatched, revalidated, googlePushes };
}

test('only an administrator can refund a deposit; nothing is read or asked otherwise', async () => {
  const f = load({ role: 'USER' });
  assert.deepEqual(await f.refund(), { success: false, error: 'Not authorised' });
  assert.deepEqual([f.asked, f.enqueued, f.googlePushes], [[], [], []]);
});

test('the amount and the reason are checked before anything happens', async () => {
  const f = load();
  for (const amountPence of [0, -100, 12.5, Number.NaN, '2000' as unknown as number]) {
    assert.deepEqual(await f.refund({ amountPence }), { success: false, error: 'Enter an amount in pounds and pence, at least £0.01.' }, String(amountPence));
  }
  for (const note of ['', '   ', 'x'.repeat(301), undefined as unknown as string]) {
    assert.deepEqual(await f.refund({ note }), { success: false, error: 'Give a reason for the refund (at most 300 characters).' });
  }
  for (const appointmentId of ['', 'a b', 'x'.repeat(129)]) assert.equal((await f.refund({ appointmentId })).success, false);
  assert.deepEqual(f.asked, []);
});

test('accepted by Square: refunded, the timing said, the customer emailed in the outbox, every page refreshed', async () => {
  const f = load();
  const result = await f.refund();
  assert.deepEqual(result, {
    success: true, refunded: true,
    message: 'Refunded £20.00. The booking is unchanged. Customers usually see the refund within 2–3 working days; depending on their bank it can take up to 7–10 working days. The customer has been emailed.',
  });
  assert.deepEqual(f.asked, [{ appointmentId: 'appt-1', amountPence: 2000, note: 'deposit taken by mistake', adminId: 'admin-1', notifyCustomer: true, expectedRefundablePence: 2000 }]);
  assert.deepEqual(f.enqueued, [{ kind: 'DEPOSIT_REFUNDED', options: { refundId: 'refund-1', refundedPence: 2000 } }]);
  assert.deepEqual(f.dispatched, ['appt-1']);
  assert.ok(f.revalidated.includes('/en-gb/admin') && f.revalidated.includes('/zh-hk/appointments'), 'the board and My Bookings follow');
  assert.deepEqual(f.googlePushes, [['appt-1']], 'and the deposit line of its Google Calendar event');

  const zh = await load({ locale: 'zh-HK', outcome: SENT('COMPLETED', 500) }).refund({ amountPence: 500 });
  assert.deepEqual(zh, { success: true, refunded: true, message: '已退還 £5.00。預約維持不變。 客人一般會在 2–3 個工作天內看到退款；視乎銀行，最長可能需要 7–10 個工作天。 已電郵通知客人。' });
});

test('staff may leave the customer un-emailed; a walk-in with no address, or a failed write, is said plainly', async (t) => {
  t.mock.method(console, 'error', () => {});
  const quiet = load();
  const kept = await quiet.refund({ notifyCustomer: false });
  assert.ok(kept.success && kept.message.endsWith('The customer was not emailed.'));
  assert.deepEqual(quiet.enqueued, []);
  assert.equal(quiet.asked[0].notifyCustomer, false);
  for (const f of [load({ queued: false }), load({ enqueueFails: true })]) {
    const result = await f.refund();
    assert.ok(result.success && result.message.endsWith('The customer was not emailed.'));
    assert.deepEqual(f.dispatched, []);
  }
});

test('Square refusing the refund, or not answering, is told as it is; the customer hears nothing until Square accepts', async () => {
  for (const status of ['FAILED', 'REJECTED']) {
    const f = load({ outcome: SENT(status) });
    assert.deepEqual(await f.refund(), { success: false, refresh: true, error: 'Square refused the £20.00 refund, so nothing was refunded. Check the Square Dashboard, or refund the customer another way.' });
    assert.deepEqual(f.enqueued, []);
  }
  for (const status of ['UNKNOWN', 'REQUESTED', 'SUBMITTING', null]) {
    const f = load({ outcome: SENT(status) });
    const result = await f.refund();
    assert.ok(result.success && !result.refunded && /has not confirmed it yet/.test(result.message), String(status));
    assert.deepEqual(f.enqueued, []);
    assert.deepEqual(f.googlePushes, [['appt-1']], 'the board still follows: a refund row exists');
  }
});

test('every refusal says why, refreshes the board where the deposit may have moved, and sends nothing', async (t) => {
  t.mock.method(console, 'error', () => {});
  const cases: [StaffRefundOutcome | Error, string, boolean][] = [
    [{ kind: 'NOT_FOUND' }, 'This booking no longer exists. Close it and refresh the board.', true],
    [{ kind: 'WRONG_STATUS', status: 'CANCELLED' }, 'Only a confirmed or completed booking’s deposit can be refunded here. To cancel a booking, use Cancel booking, which has its own refund choice.', true],
    [{ kind: 'NOT_TAKEN' }, 'This booking has no deposit taken to refund.', true],
    [{ kind: 'NOTHING_LEFT' }, 'This deposit has already been refunded in full.', true],
    [{ kind: 'TOO_MUCH', refundablePence: 1500 }, 'At most £15.00 can still be refunded.', true],
    [{ kind: 'CHANGED', refundablePence: 0 }, 'This deposit changed while the dialog was open (perhaps it was just refunded). The board has been refreshed: check it before trying again.', true],
    [{ kind: 'UNAVAILABLE' }, 'Square payments are switched off here, or this deposit was taken with other Square credentials, so it cannot be refunded from this site. Refund it in the Square Dashboard.', false],
    [new Error('database unavailable'), 'The refund could not be started. Nothing was refunded; try again.', true],
  ];
  for (const [outcome, error, refresh] of cases) {
    const f = load({ outcome });
    assert.deepEqual(await f.refund(), { success: false, error, ...(refresh ? { refresh: true } : {}) });
    assert.deepEqual([f.enqueued, f.googlePushes], [[], []]);
  }
});
