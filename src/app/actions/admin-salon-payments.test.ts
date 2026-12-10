import { test, before, after, mock } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';
import { translator } from '../../i18n/messages';

// Money taken in the salon (plan §2): staff record it against a booking on
// Admin → Today and void a mistake with a reason. Never deleted, audited, and
// every amount checked on the server.

const NOW = new Date('2026-12-10T15:00:00Z');
before(() => mock.timers.enable({ apis: ['Date'], now: NOW }));
after(() => mock.timers.reset());

type Row = Record<string, unknown>;

function fixture(options: { role?: string; status?: string | null; payment?: Row | null; afterRead?: (state: { payments: Row[] }) => void } = {}) {
  const state = {
    appointment: options.status === null ? null : { id: 'appt-1', status: options.status ?? 'CONFIRMED' },
    payments: (options.payment === null ? [] : [{
      id: 'pay-1', appointmentId: 'appt-1', amountPence: 2500, method: 'CASH', note: null,
      voidedAt: null, voidedById: null, voidReason: null, ...(options.payment ?? {}),
    }]) as Row[],
  };
  const audits: { action: string; actorUserId: string | null; targetId: string | null; metadata: Row; targetType?: string }[] = [];
  const counts = { reads: 0, writes: 0, revalidated: [] as string[] };
  let inTransaction = false;
  let snapshot: { payments: Row[] } | null = null;
  const tx = {
    appointment: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        counts.reads++;
        assert.equal(inTransaction, true, 'read inside the transaction');
        return state.appointment && state.appointment.id === where.id ? { status: state.appointment.status } : null;
      },
    },
    appointmentPayment: {
      create: async ({ data }: { data: Row }) => {
        counts.writes++;
        const row = { id: `pay-${state.payments.length + 1}`, voidedAt: null, voidedById: null, voidReason: null, ...data };
        state.payments.push(row);
        return { id: row.id };
      },
      findUnique: async ({ where }: { where: { id: string } }) => {
        counts.reads++;
        const row = state.payments.find((payment) => payment.id === where.id);
        const copy = row ? structuredClone(row) : null;
        // Another request commits between this read and the write: in the
        // live state and in what a rollback returns to.
        options.afterRead?.(state);
        if (snapshot) options.afterRead?.(snapshot);
        return copy;
      },
      updateMany: async ({ where, data }: { where: Row; data: Row }) => {
        counts.writes++;
        const row = state.payments.find((payment) => payment.id === where.id && payment.voidedAt === where.voidedAt);
        if (!row) return { count: 0 };
        Object.assign(row, data);
        return { count: 1 };
      },
    },
    auditEvent: {
      create: async ({ data }: { data: { action: string; actorUserId: string | null; targetType: string; targetId: string | null; metadataJson: string } }) => {
        audits.push({ action: data.action, actorUserId: data.actorUserId, targetId: data.targetId, metadata: JSON.parse(data.metadataJson), ...(data.targetType === 'Appointment' ? {} : { targetType: data.targetType }) });
        return { id: 'audit-1' };
      },
    },
  };
  const actions = loadServerModule<typeof import('./admin-salon-payments')>('src/app/actions/admin-salon-payments.ts', {
    '@/app/lib/session': { verifySession: async () => ({ userId: 'admin-1', role: options.role ?? 'ADMIN' }) },
    '@/app/services/booking-service': {
      runSerializableWithRetry: async (fn: (client: unknown) => unknown) => {
        const begun = structuredClone({ payments: state.payments, audits });
        snapshot = begun;
        inTransaction = true;
        try {
          return await fn(tx);
        } catch (error) {
          // All or nothing, as on PostgreSQL.
          state.payments = begun.payments;
          audits.splice(0, audits.length, ...begun.audits);
          throw error;
        } finally {
          inTransaction = false;
          snapshot = null;
        }
      },
    },
    'next/cache': { revalidatePath: (path: string) => { counts.revalidated.push(path); } },
  });
  return { actions, state, audits, counts };
}

const text = translator('en-GB', 'billing');
const error = (code: Parameters<typeof text>[0]) => ({ success: false, error: text(code) });
const VALID = { appointmentId: 'appt-1', amountPence: 2500, method: 'CASH', note: '  paid in notes  ' };

test('non-admins are refused before anything is read or written', async () => {
  const f = fixture({ role: 'USER' });
  assert.deepEqual(await f.actions.recordSalonPayment(VALID), error('errors.NOT_AUTHORISED'));
  assert.deepEqual(await f.actions.voidSalonPayment({ paymentId: 'pay-1', reason: 'typo' }), error('errors.NOT_AUTHORISED'));
  assert.equal(f.counts.reads, 0);
  assert.equal(f.counts.writes, 0);
  assert.deepEqual(f.audits, []);
  assert.equal(f.state.payments[0].voidedAt, null);
});

test('records a payment against any booking not cancelled, audited without the note', async () => {
  for (const status of ['CONFIRMED', 'COMPLETED', 'PENDING']) {
    const f = fixture({ status, payment: null });
    assert.deepEqual(await f.actions.recordSalonPayment(VALID), { success: true });
    assert.deepEqual(f.state.payments, [{
      id: 'pay-1', appointmentId: 'appt-1', amountPence: 2500, method: 'CASH', note: 'paid in notes', takenById: 'admin-1',
      voidedAt: null, voidedById: null, voidReason: null,
    }]);
    assert.deepEqual(f.audits, [{
      action: 'PAYMENT.SALON_RECORDED', actorUserId: 'admin-1', targetId: 'appt-1',
      metadata: { paymentId: 'pay-1', amountPence: 2500, method: 'CASH' },
    }]);
    assert.ok(f.counts.revalidated.includes('/en-gb/admin/today'));
    assert.ok(f.counts.revalidated.includes('/zh-hk/admin/today'));
  }
  // Every method; a blank note is stored as none.
  for (const method of ['CASH', 'CARD_TERMINAL', 'BANK_TRANSFER', 'OTHER']) {
    const f = fixture({ payment: null });
    assert.deepEqual(await f.actions.recordSalonPayment({ appointmentId: 'appt-1', amountPence: 1, method, note: '   ' }), { success: true });
    assert.equal(f.state.payments[0].method, method);
    assert.equal(f.state.payments[0].note, null);
  }
});

test('amounts, methods and notes are checked on the server', async () => {
  const cases: [Row, Parameters<typeof text>[0]][] = [
    [{ amountPence: 0 }, 'errors.INVALID_AMOUNT'],
    [{ amountPence: -100 }, 'errors.INVALID_AMOUNT'],
    [{ amountPence: 12.5 }, 'errors.INVALID_AMOUNT'],
    [{ amountPence: Number.NaN }, 'errors.INVALID_AMOUNT'],
    [{ amountPence: '2500' }, 'errors.INVALID_AMOUNT'],
    [{ amountPence: 1_000_001 }, 'errors.INVALID_AMOUNT'],
    [{ method: 'SQUARE' }, 'errors.INVALID_METHOD'],
    [{ method: 'cash' }, 'errors.INVALID_METHOD'],
    [{ note: 'x'.repeat(301) }, 'errors.INVALID_NOTE'],
    [{ appointmentId: '' }, 'errors.APPOINTMENT_NOT_FOUND'],
  ];
  for (const [change, code] of cases) {
    const f = fixture({ payment: null });
    assert.deepEqual(await f.actions.recordSalonPayment({ ...VALID, ...change } as typeof VALID), error(code), JSON.stringify(change));
    assert.equal(f.counts.reads, 0, 'refused before any read');
    assert.deepEqual(f.state.payments, []);
  }
  // The £10,000 cap itself is allowed.
  const f = fixture({ payment: null });
  assert.deepEqual(await f.actions.recordSalonPayment({ ...VALID, amountPence: 1_000_000 }), { success: true });
});

test('a cancelled or missing booking takes no money', async () => {
  const cancelled = fixture({ status: 'CANCELLED', payment: null });
  assert.deepEqual(await cancelled.actions.recordSalonPayment(VALID), error('errors.APPOINTMENT_CANCELLED'));
  assert.deepEqual(cancelled.state.payments, []);
  assert.deepEqual(cancelled.audits, []);
  assert.deepEqual(cancelled.counts.revalidated, []);
  const missing = fixture({ status: null, payment: null });
  assert.deepEqual(await missing.actions.recordSalonPayment(VALID), error('errors.APPOINTMENT_NOT_FOUND'));
  assert.deepEqual(missing.state.payments, []);
});

test('voiding keeps the row, with who voided it, when and why, audited without the reason', async () => {
  const f = fixture();
  assert.deepEqual(await f.actions.voidSalonPayment({ paymentId: 'pay-1', reason: '  typed £25 instead of £2.50 ' }), { success: true });
  assert.equal(f.state.payments.length, 1, 'never deleted');
  assert.deepEqual(f.state.payments[0].voidedAt, NOW);
  assert.equal(f.state.payments[0].voidedById, 'admin-1');
  assert.equal(f.state.payments[0].voidReason, 'typed £25 instead of £2.50');
  assert.equal(f.state.payments[0].amountPence, 2500, 'the amount is kept');
  assert.deepEqual(f.audits, [{
    action: 'PAYMENT.SALON_VOIDED', actorUserId: 'admin-1', targetId: 'appt-1',
    metadata: { paymentId: 'pay-1', amountPence: 2500, method: 'CASH' },
  }]);
  assert.ok(f.counts.revalidated.includes('/en-gb/admin/today'));
});

test('void rules: a reason is required, a payment is voided once, and must exist', async () => {
  for (const reason of ['', '   ', 'x'.repeat(301)]) {
    const f = fixture();
    assert.deepEqual(await f.actions.voidSalonPayment({ paymentId: 'pay-1', reason }), error('errors.VOID_REASON_REQUIRED'));
    assert.equal(f.state.payments[0].voidedAt, null);
    assert.equal(f.counts.reads, 0);
  }
  const earlier = new Date('2026-12-10T11:00:00Z');
  const already = fixture({ payment: { voidedAt: earlier, voidedById: 'admin-2', voidReason: 'first' } });
  assert.deepEqual(await already.actions.voidSalonPayment({ paymentId: 'pay-1', reason: 'again' }), error('errors.ALREADY_VOIDED'));
  assert.deepEqual(already.state.payments[0].voidedAt, earlier, 'the first void stands');
  assert.equal(already.state.payments[0].voidReason, 'first');
  assert.deepEqual(already.audits, []);

  // A colleague voids it between the read and the write: refused, nothing changes twice.
  const raced = fixture({ afterRead: (state) => Object.assign(state.payments[0], { voidedAt: earlier, voidedById: 'admin-2', voidReason: 'colleague' }) });
  assert.deepEqual(await raced.actions.voidSalonPayment({ paymentId: 'pay-1', reason: 'mine' }), error('errors.ALREADY_VOIDED'));
  assert.equal(raced.state.payments[0].voidReason, 'colleague');
  assert.deepEqual(raced.audits, []);

  const missing = fixture({ payment: null });
  assert.deepEqual(await missing.actions.voidSalonPayment({ paymentId: 'pay-9', reason: 'typo' }), error('errors.PAYMENT_NOT_FOUND'));
});

test('a payment whose booking is gone (erased) can still be voided; the payment is the audit target', async () => {
  const f = fixture({ status: null, payment: { appointmentId: null } });
  assert.deepEqual(await f.actions.voidSalonPayment({ paymentId: 'pay-1', reason: 'entered twice' }), { success: true });
  assert.deepEqual(f.state.payments[0].voidedAt, NOW);
  assert.equal(f.state.payments[0].voidReason, 'entered twice');
  assert.deepEqual(f.audits.map(({ action, targetType, targetId }) => [action, targetType, targetId]), [['PAYMENT.SALON_VOIDED', 'AppointmentPayment', 'pay-1']]);
});

test('an unexpected database failure is reported plainly and writes nothing', async () => {
  const f = fixture({ payment: null });
  const actions = loadServerModule<typeof import('./admin-salon-payments')>('src/app/actions/admin-salon-payments.ts', {
    '@/app/lib/session': { verifySession: async () => ({ userId: 'admin-1', role: 'ADMIN' }) },
    '@/app/services/booking-service': { runSerializableWithRetry: async () => { throw new Error('connection reset'); } },
    'next/cache': { revalidatePath: () => undefined },
  });
  const logged = mock.method(console, 'error', () => undefined);
  try {
    assert.deepEqual(await actions.recordSalonPayment(VALID), error('errors.FAILED'));
    assert.deepEqual(await actions.voidSalonPayment({ paymentId: 'pay-1', reason: 'typo' }), error('errors.FAILED'));
    assert.equal(logged.mock.callCount(), 2);
  } finally {
    logged.mock.restore();
  }
  assert.deepEqual(f.state.payments, []);
});
