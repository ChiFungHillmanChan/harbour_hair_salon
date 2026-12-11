import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';
import type { MoveClash } from '../services/admin-move-clashes';

// A haircut booked at 10:00 on 2099-09-15 (BST) for 45 minutes at £45.
const START = new Date('2099-09-15T09:00:00Z');
const UPDATED_AT = new Date('2099-09-01T00:00:00Z');
const EXPECTED = UPDATED_AT.toISOString();

type Row = Record<string, unknown>;
type Item = {
  id: string; appointmentId: string; kind: string; serviceId: string | null; label: string; labelZh: string | null;
  pricePence: number; durationMin: number; reason: string | null; addedById: string | null;
  removedAt: Date | null; removedById: string | null; createdAt: Date;
};

function itemMatches(item: Item, where: Row): boolean {
  return Object.entries(where).every(([key, value]) => {
    const actual = (item as unknown as Row)[key];
    if (value && typeof value === 'object' && 'not' in (value as Row)) return actual !== (value as Row).not;
    return actual === value;
  });
}

const OVERLAP: MoveClash = { kind: 'OVERLAP', appointmentId: 'next', customerName: 'Mei L.', start: new Date('2099-09-15T10:00:00Z'), end: new Date('2099-09-15T11:00:00Z') };

function fixture(options: {
  role?: string;
  status?: string;
  priceAtBooking?: string | null;
  clashes?: MoveClash[];
  items?: Partial<Item>[];
} = {}) {
  const state = {
    appointment: {
      id: 'appt-1', userId: 'user-1', stylistId: 'stylist-1', serviceId: 'service-1',
      status: options.status ?? 'CONFIRMED', date: START, durationAtBooking: 45 as number | null,
      priceAtBooking: options.priceAtBooking === undefined ? '45.00' : options.priceAtBooking,
      notificationVersion: 3, treatwellBookingId: null, treatwellSyncStatus: 'NOT_REQUIRED', updatedAt: UPDATED_AT,
      quoteJson: null as string | null, tierDiscountPercent: 10 as number | null, tierDiscountPence: null as number | null, consultationCreditPence: null as number | null,
      stylist: { treatwellExternalId: null },
      service: { name: 'Haircut', duration: 45, treatwellExternalId: null },
      payments: [] as Row[],
      paymentAttempt: { status: 'CAPTURED', amountPence: 1500, refunds: [] as Row[] },
    },
    items: (options.items ?? []).map((item, index) => ({
      id: `seed-${index}`, appointmentId: 'appt-1', kind: 'ADDED', serviceId: null, label: 'Seed', labelZh: null,
      pricePence: 0, durationMin: 0, reason: null, addedById: 'admin-0', removedAt: null, removedById: null,
      createdAt: new Date(Date.UTC(2099, 8, 2, 0, index)), ...item,
    })) as Item[],
  };
  const audits: Row[] = [];
  const clashCalls: Row[] = [];
  let feedInvalidations = 0;
  let nextId = 1;
  let inTransaction = false;

  const services: Record<string, Row> = {
    'service-colour': { id: 'service-colour', name: 'Full Colour', price: '60.00', isBookable: true, requiresPatchTest: true },
    'service-retired': { id: 'service-retired', name: 'Old Perm', price: '10.00', isBookable: false, requiresPatchTest: false },
  };

  // Any model not listed here (notificationDelivery above all) throws: no email is ever queued.
  const models = {
    appointment: {
      findUnique: async ({ where }: { where: { id: string } }) => where.id === state.appointment.id
        ? structuredClone({ ...state.appointment, items: state.items.filter((item) => item.appointmentId === where.id) })
        : null,
      updateMany: async ({ where, data }: { where: { id: string; updatedAt: Date }; data: Row }) => {
        if (where.id !== state.appointment.id || where.updatedAt.getTime() !== state.appointment.updatedAt.getTime()) return { count: 0 };
        Object.assign(state.appointment, data);
        return { count: 1 };
      },
    },
    appointmentItem: {
      findFirst: async ({ where }: { where: Row }) => structuredClone(state.items.find((item) => itemMatches(item, where)) ?? null),
      findMany: async ({ where }: { where: Row }) => structuredClone(state.items.filter((item) => itemMatches(item, where))),
      create: async ({ data }: { data: Row }) => {
        const item = { id: `item-${nextId++}`, serviceId: null, labelZh: null, reason: null, addedById: null, removedAt: null, removedById: null, createdAt: new Date(), ...data } as Item;
        state.items.push(item);
        return { id: item.id };
      },
      update: async ({ where, data }: { where: { id: string }; data: Row }) => {
        const item = state.items.find((row) => row.id === where.id);
        if (!item) throw new Error('no such item');
        Object.assign(item, data);
        return item;
      },
    },
    service: { findUnique: async ({ where }: { where: { id: string } }) => services[where.id] ?? null },
    contentTranslation: {
      findUnique: async ({ where }: { where: { entityType_entityId_locale: { entityId: string } } }) =>
        where.entityType_entityId_locale.entityId === 'service-1' ? { fieldsJson: JSON.stringify({ name: '剪髮' }) } : null,
    },
  };
  const tx = new Proxy(models, {
    get(target, key) {
      if (key in target) return target[key as keyof typeof target];
      throw new Error(`unexpected model ${String(key)}`);
    },
  });

  const db = {
    ...models,
    // Rolls back like a real transaction: a refused edit leaves nothing behind.
    $transaction: async (fn: (client: unknown) => Promise<unknown>) => {
      const snapshot = structuredClone({ appointment: state.appointment, items: state.items });
      const auditCount = audits.length;
      inTransaction = true;
      try {
        return await fn(tx);
      } catch (error) {
        state.appointment = snapshot.appointment;
        state.items = snapshot.items;
        audits.length = auditCount;
        throw error;
      } finally {
        inTransaction = false;
      }
    },
  };

  const actions = loadServerModule<typeof import('./admin-appointment-items')>('src/app/actions/admin-appointment-items.ts', {
    '@/app/lib/prisma': db,
    '@/app/lib/session': { verifySession: async () => ({ userId: 'admin-1', role: options.role ?? 'ADMIN' }) },
    '@/app/lib/audit': {
      appendAuditEvent: async (input: Row, client: unknown) => {
        assert.equal(client, tx, 'the audit event is written in the same transaction');
        audits.push(input);
        return { id: `audit-${audits.length}` };
      },
    },
    '@/app/services/booking-service': { runSerializableWithRetry: (fn: (client: unknown) => Promise<unknown>) => db.$transaction(fn) },
    '@/app/services/admin-move-clashes': {
      describeAdminMoveClashes: async (client: unknown, target: Row) => {
        assert.equal(client, tx, 'clashes are read in the write transaction');
        clashCalls.push(target);
        return options.clashes ?? [];
      },
    },
    '@/app/services/stylist-ical-cache': {
      invalidateStylistIcalFeed: () => {
        assert.equal(inTransaction, false, 'the feed drops after commit');
        feedInvalidations++;
      },
    },
    '@/app/services/treatwell-api': {
      getTreatwellApiConfiguration: () => ({ enabled: false, configured: false }),
      changedTreatwellSyncStatus: () => 'NOT_REQUIRED',
    },
    '@/app/services/notification-outbox-service': {
      enqueueAppointmentNotification: () => assert.fail('no customer email about bill lines'),
      dispatchAppointmentNotifications: () => assert.fail('no customer email about bill lines'),
    },
    '@/i18n/request': { getActionLocale: async () => 'en-GB' },
    '@/i18n/revalidate': { revalidateAllLocales: () => undefined },
    'next/cache': { revalidatePath: () => undefined },
  });

  return { state, audits, clashCalls, actions, feedInvalidations: () => feedInvalidations };
}

const custom = (overrides: Row = {}) => ({
  source: 'CUSTOM' as const, appointmentId: 'appt-1', expectedUpdatedAt: EXPECTED,
  label: 'Add colour', labelZh: '加染', pricePence: 4500, durationMin: 0, overrideClashes: false, ...overrides,
});

const liveItems = (state: ReturnType<typeof fixture>['state']) => state.items.filter((item) => item.removedAt === null);

test('only an admin may read or change a bill, refused before any read', async () => {
  const { actions, state, audits } = fixture({ role: 'USER' });
  for (const result of [
    await actions.addAppointmentItem(custom() as never),
    await actions.updateAppointmentItem({ appointmentId: 'appt-1', expectedUpdatedAt: EXPECTED, itemId: null, pricePence: 1, reason: 'x', overrideClashes: false }),
    await actions.removeAppointmentItem({ appointmentId: 'appt-1', expectedUpdatedAt: EXPECTED, itemId: 'x' }),
    await actions.getAppointmentBillForAdmin('appt-1'),
  ]) {
    assert.deepEqual(result, { success: false, error: 'Not authorised' });
  }
  assert.equal(state.items.length, 0);
  assert.equal(audits.length, 0);
});

test('adding a typed item makes the booked line once, from the booked price, and audits the addition', async () => {
  const { actions, state, audits } = fixture();
  assert.deepEqual(await actions.addAppointmentItem(custom() as never), { success: true });
  const [booked, added] = state.items;
  assert.equal(booked.kind, 'BOOKED');
  assert.equal(booked.pricePence, 4500);
  assert.equal(booked.durationMin, 45);
  assert.equal(booked.label, 'Haircut');
  assert.equal(booked.labelZh, '剪髮', 'the published Chinese name is snapshotted');
  assert.equal(booked.serviceId, 'service-1');
  assert.deepEqual([added.kind, added.label, added.labelZh, added.pricePence, added.addedById], ['CUSTOM', 'Add colour', '加染', 4500, 'admin-1']);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'APPOINTMENT.ITEM_ADDED');
  assert.equal(audits[0].targetId, 'appt-1');
  assert.equal((audits[0].metadata as Row).bookedLineCreated, true);
  // The recorded booking price is never rewritten.
  assert.equal(state.appointment.priceAtBooking, '45.00');

  const second = await actions.addAppointmentItem(custom({ label: 'Toner', labelZh: '', pricePence: 1000, expectedUpdatedAt: state.appointment.updatedAt.toISOString() }) as never);
  assert.deepEqual(second, { success: true });
  assert.equal(state.items.filter((item) => item.kind === 'BOOKED').length, 1, 'the booked line is made once');
  assert.equal(state.items[2].labelZh, null, 'a blank Chinese name is stored as none');
  assert.equal((audits[1].metadata as Row).bookedLineCreated, false);
});

test('every edit moves updatedAt: a second admin holding the old one is told to refresh', async () => {
  const { actions, state } = fixture();
  assert.deepEqual(await actions.addAppointmentItem(custom() as never), { success: true });
  assert.notEqual(state.appointment.updatedAt.getTime(), UPDATED_AT.getTime());
  const stale = await actions.addAppointmentItem(custom({ label: 'Toner' }) as never);
  assert.deepEqual(stale, { success: false, error: 'This appointment has changed. Please refresh and try again.' });
  assert.equal(state.items.length, 2, 'nothing written by the stale edit');
});

test('a stale first edit leaves no booked line behind', async () => {
  const { actions, state } = fixture();
  const result = await actions.addAppointmentItem(custom({ expectedUpdatedAt: '2099-08-01T00:00:00.000Z' }) as never);
  assert.equal(result.success, false);
  assert.equal(state.items.length, 0);
});

test('a service from the menu snapshots its name, takes the price staff typed, and extends the booking', async () => {
  const { actions, state, clashCalls, feedInvalidations, audits } = fixture();
  const result = await actions.addAppointmentItem({
    source: 'SERVICE', appointmentId: 'appt-1', expectedUpdatedAt: EXPECTED,
    serviceId: 'service-colour', pricePence: 6000, durationMin: 60, overrideClashes: false,
  });
  assert.deepEqual(result, { success: true });
  const added = state.items[1];
  assert.deepEqual([added.kind, added.serviceId, added.label, added.pricePence, added.durationMin], ['ADDED', 'service-colour', 'Full Colour', 6000, 60]);
  assert.equal(state.appointment.durationAtBooking, 105, '45 booked + 60 added');
  assert.equal(state.appointment.date.getTime(), START.getTime(), 'the start never moves');
  assert.deepEqual(clashCalls, [{ appointmentId: 'appt-1', stylistId: 'stylist-1', start: START, durationMin: 105, userId: 'user-1', requiresPatchTest: true }]);
  assert.equal(feedInvalidations(), 1, 'a longer booking drops the busy feed and pushes Google');
  assert.equal((audits[0].metadata as Row).bookingMinutes, 105);
  assert.equal(state.appointment.notificationVersion, 3, 'no customer notification version');
});

test('a menu service at any price but its listed one needs a reason', async () => {
  const { actions, state } = fixture();
  const input = { source: 'SERVICE' as const, appointmentId: 'appt-1', expectedUpdatedAt: EXPECTED, serviceId: 'service-colour', pricePence: 5500, durationMin: 60, overrideClashes: false };
  assert.deepEqual(await actions.addAppointmentItem(input), { success: false, error: 'Give a reason for the price change.' });
  assert.equal(state.items.length, 0);
  assert.deepEqual(await actions.addAppointmentItem({ ...input, reason: 'Short hair' }), { success: true });
  assert.deepEqual([state.items[1].pricePence, state.items[1].reason], [5500, 'Short hair']);
});

test('lines kept through a service change are never counted twice in the booked line\'s minutes', async () => {
  // Booked 45 + a 30-minute colour = 75; the BOOKED row went with the old service.
  const { actions, state } = fixture({ items: [
    { id: 'old-booked', kind: 'BOOKED', pricePence: 3000, durationMin: 45, removedAt: new Date('2099-09-02T00:00:00Z') },
    { id: 'colour', kind: 'CUSTOM', pricePence: 4500, durationMin: 30 },
  ] });
  state.appointment.durationAtBooking = 75;
  assert.deepEqual(await actions.addAppointmentItem(custom({ label: 'Toner', pricePence: 1000 }) as never), { success: true });
  const booked = state.items.find((item) => item.kind === 'BOOKED' && item.removedAt === null)!;
  assert.equal(booked.durationMin, 45);
  assert.equal(booked.pricePence, 4500, 'priced from the new priceAtBooking');
  assert.equal(state.appointment.durationAtBooking, 75);
});

test('a booking already over 12 hours may still shrink', async () => {
  const { actions, state } = fixture({ items: [{ id: 'long', kind: 'CUSTOM', pricePence: 100, durationMin: 30 }] });
  state.appointment.durationAtBooking = 750;
  assert.deepEqual(await actions.removeAppointmentItem({ appointmentId: 'appt-1', expectedUpdatedAt: EXPECTED, itemId: 'long' }), { success: true });
  assert.equal(state.appointment.durationAtBooking, 720);
});

test('a retired service cannot be added', async () => {
  const { actions, state } = fixture();
  const result = await actions.addAppointmentItem({
    source: 'SERVICE', appointmentId: 'appt-1', expectedUpdatedAt: EXPECTED,
    serviceId: 'service-retired', pricePence: 100, durationMin: 0, overrideClashes: false,
  });
  assert.deepEqual(result, { success: false, error: 'That service cannot be added. Choose another one.' });
  assert.equal(state.items.length, 0);
});

test('a clash only warns; saving again with overrideClashes writes it, and nobody is emailed', async () => {
  const { actions, state, audits, clashCalls } = fixture({ clashes: [OVERLAP] });
  const warned = await actions.addAppointmentItem(custom({ durationMin: 30 }) as never);
  assert.ok(!warned.success && 'clashes' in warned);
  assert.equal(warned.clashes.length, 1);
  assert.equal(warned.clashes[0].kind, 'OVERLAP');
  assert.equal(state.items.length, 0, 'the warning rolls back the booked line too');
  assert.equal(state.appointment.durationAtBooking, 45);
  assert.equal(audits.length, 0);

  assert.deepEqual(await actions.addAppointmentItem(custom({ durationMin: 30, overrideClashes: true }) as never), { success: true });
  assert.equal(state.appointment.durationAtBooking, 75);
  assert.equal(liveItems(state).length, 2);
  assert.equal((audits[0].metadata as Row).clashOverridden, true);
  assert.equal(clashCalls.length, 2);
  assert.equal(state.appointment.notificationVersion, 3);
});

test('an item that adds no time is never checked for clashes and leaves the feed alone', async () => {
  const { actions, clashCalls, feedInvalidations, state } = fixture({ clashes: [OVERLAP] });
  assert.deepEqual(await actions.addAppointmentItem(custom() as never), { success: true });
  assert.equal(clashCalls.length, 0);
  assert.equal(feedInvalidations(), 0);
  assert.equal(state.appointment.durationAtBooking, 45);
});

test('an adjustment may be negative, takes no time, and always says why', async () => {
  const { actions, state } = fixture();
  const base = { source: 'ADJUSTMENT' as const, appointmentId: 'appt-1', expectedUpdatedAt: EXPECTED, label: 'Regular customer', pricePence: -500 };
  assert.deepEqual(await actions.addAppointmentItem({ ...base, reason: '  ' }), { success: false, error: 'Give a reason for the price change.' });
  assert.deepEqual(await actions.addAppointmentItem({ ...base, reason: 'Regular' }), { success: true });
  const adjustment = state.items[1];
  assert.deepEqual([adjustment.kind, adjustment.pricePence, adjustment.durationMin, adjustment.reason], ['ADJUSTMENT', -500, 0, 'Regular']);
});

test('only an adjustment may be negative', async () => {
  const { actions, state } = fixture();
  assert.deepEqual(await actions.addAppointmentItem(custom({ pricePence: -100 }) as never), { success: false, error: 'Invalid request' });
  assert.deepEqual(await actions.addAppointmentItem(custom({ label: '   ' }) as never), { success: false, error: 'Give the item a name.' });
  assert.equal(state.items.length, 0);
});

test('repricing the booked line materialises it, needs a reason, and never touches priceAtBooking', async () => {
  const { actions, state, audits } = fixture();
  const base = { appointmentId: 'appt-1', expectedUpdatedAt: EXPECTED, itemId: null, pricePence: 5500, overrideClashes: false };
  assert.deepEqual(await actions.updateAppointmentItem(base), { success: false, error: 'Give a reason for the price change.' });
  assert.equal(state.items.length, 0);
  assert.deepEqual(await actions.updateAppointmentItem({ ...base, reason: 'Long hair' }), { success: true });
  assert.equal(state.items.length, 1);
  assert.deepEqual([state.items[0].kind, state.items[0].pricePence, state.items[0].reason], ['BOOKED', 5500, 'Long hair']);
  assert.equal(state.appointment.priceAtBooking, '45.00');
  assert.equal(audits[0].action, 'APPOINTMENT.ITEM_PRICE_CHANGED');
  assert.equal((audits[0].metadata as Row).previousPricePence, 4500);
  // A negative price is for adjustments only.
  const negative = await actions.updateAppointmentItem({ ...base, expectedUpdatedAt: state.appointment.updatedAt.toISOString(), itemId: state.items[0].id, pricePence: -1, reason: 'x' });
  assert.deepEqual(negative, { success: false, error: 'Invalid request' });
});

test('a booking whose price was never recorded gets its booked line from the first price staff give', async () => {
  const { actions, state } = fixture({ priceAtBooking: null });
  const added = await actions.addAppointmentItem(custom() as never);
  assert.deepEqual(added, { success: true });
  assert.deepEqual(state.items.map((item) => item.kind), ['CUSTOM'], 'no booked line without a price');
  const priced = await actions.updateAppointmentItem({
    appointmentId: 'appt-1', expectedUpdatedAt: state.appointment.updatedAt.toISOString(), itemId: null, pricePence: 3000, reason: 'Price agreed', overrideClashes: false,
  });
  assert.deepEqual(priced, { success: true });
  assert.deepEqual(state.items.map((item) => [item.kind, item.pricePence]), [['CUSTOM', 4500], ['BOOKED', 3000]]);
  const unpriced = fixture({ priceAtBooking: null });
  const refused = await unpriced.actions.updateAppointmentItem({ appointmentId: 'appt-1', expectedUpdatedAt: EXPECTED, itemId: null, durationMin: 60, overrideClashes: false });
  assert.deepEqual(refused, { success: false, error: 'The booked price was not recorded: give it a price first.' });
});

test('changing a line\'s minutes moves the end both ways; growing it is checked for clashes', async () => {
  const { actions, state, clashCalls } = fixture({ items: [
    { id: 'booked', kind: 'BOOKED', pricePence: 4500, durationMin: 45 },
    { id: 'colour', kind: 'CUSTOM', pricePence: 4500, durationMin: 30 },
  ] });
  state.appointment.durationAtBooking = 75;
  assert.deepEqual(await actions.updateAppointmentItem({ appointmentId: 'appt-1', expectedUpdatedAt: EXPECTED, itemId: 'colour', durationMin: 60, overrideClashes: false }), { success: true });
  assert.equal(state.appointment.durationAtBooking, 105);
  assert.equal(clashCalls.length, 1);
  assert.equal(state.items.find((item) => item.id === 'colour')!.durationMin, 60);
  assert.equal(state.items.filter((item) => item.kind === 'BOOKED').length, 1, 'an existing booked line is reused');
  assert.deepEqual(await actions.updateAppointmentItem({ appointmentId: 'appt-1', expectedUpdatedAt: state.appointment.updatedAt.toISOString(), itemId: 'colour', durationMin: 15, overrideClashes: false }), { success: true });
  assert.equal(state.appointment.durationAtBooking, 60);
  assert.equal(clashCalls.length, 1, 'a shorter booking is not checked');
});

test('a name-only change is audited as an update, without a reason', async () => {
  const { actions, state, audits } = fixture({ items: [{ id: 'colour', kind: 'CUSTOM', label: 'Colour', pricePence: 4500 }] });
  assert.deepEqual(await actions.updateAppointmentItem({ appointmentId: 'appt-1', expectedUpdatedAt: EXPECTED, itemId: 'colour', label: 'Add colour', overrideClashes: false }), { success: true });
  assert.equal(state.items[0].label, 'Add colour');
  assert.equal(audits[0].action, 'APPOINTMENT.ITEM_UPDATED');
});

test('removing a line is soft, shortens the booking, and the booked line cannot be removed', async () => {
  const { actions, state, audits, feedInvalidations } = fixture({ items: [
    { id: 'booked', kind: 'BOOKED', pricePence: 4500, durationMin: 45 },
    { id: 'colour', kind: 'CUSTOM', pricePence: 4500, durationMin: 30 },
  ] });
  state.appointment.durationAtBooking = 75;
  assert.deepEqual(await actions.removeAppointmentItem({ appointmentId: 'appt-1', expectedUpdatedAt: EXPECTED, itemId: 'colour' }), { success: true });
  const removed = state.items.find((item) => item.id === 'colour')!;
  assert.ok(removed.removedAt instanceof Date, 'kept, marked removed');
  assert.equal(removed.removedById, 'admin-1');
  assert.equal(state.items.length, 2, 'never deleted');
  assert.equal(state.appointment.durationAtBooking, 45);
  assert.equal(feedInvalidations(), 1);
  assert.equal(audits[0].action, 'APPOINTMENT.ITEM_REMOVED');

  const again = await actions.removeAppointmentItem({ appointmentId: 'appt-1', expectedUpdatedAt: state.appointment.updatedAt.toISOString(), itemId: 'colour' });
  assert.deepEqual(again, { success: false, error: 'That line is no longer on the bill. Close and open the booking again.' });
  const booked = await actions.removeAppointmentItem({ appointmentId: 'appt-1', expectedUpdatedAt: state.appointment.updatedAt.toISOString(), itemId: 'booked' });
  assert.deepEqual(booked, { success: false, error: 'The booked service cannot be removed. Change its price instead, or change the service.' });
});

test('a shortened booking never goes below the board\'s smallest block', async () => {
  const { actions, state } = fixture({ items: [{ id: 'long', kind: 'CUSTOM', pricePence: 100, durationMin: 120 }] });
  state.appointment.durationAtBooking = 45;
  assert.deepEqual(await actions.removeAppointmentItem({ appointmentId: 'appt-1', expectedUpdatedAt: EXPECTED, itemId: 'long' }), { success: true });
  assert.equal(state.appointment.durationAtBooking, 15);
});

test('a line never stretches a booking past 12 hours', async () => {
  const { actions, state } = fixture();
  const result = await actions.addAppointmentItem(custom({ durationMin: 700 }) as never);
  assert.deepEqual(result, { success: false, error: 'Enter whole minutes; a booking runs at most 12 hours.' });
  assert.equal(state.appointment.durationAtBooking, 45);
  assert.equal(state.items.length, 0);
});

test('a cancelled booking\'s bill cannot change', async () => {
  const { actions, state } = fixture({ status: 'CANCELLED' });
  assert.deepEqual(await actions.addAppointmentItem(custom() as never), { success: false, error: 'A cancelled booking’s bill cannot be changed.' });
  assert.equal(state.items.length, 0);
});

test('an NHS/student booking\'s bill: its frozen discount on the booked line, the VIP percent on added lines, no single percent shown', async () => {
  const { actions, state } = fixture({ priceAtBooking: '36.00', items: [{ id: 'colour', kind: 'CUSTOM', label: 'Add colour', pricePence: 5000 }] });
  Object.assign(state.appointment, {
    quoteJson: JSON.stringify({ schema: 1, amountPence: 3600, priceType: 'NHS', vatDisplay: 'EXCLUDED' }),
    tierDiscountPercent: 20, tierDiscountPence: 400,
  });
  const result = await actions.getAppointmentBillForAdmin('appt-1');
  assert.ok(result.success);
  assert.deepEqual([result.bill.tierDiscountPercent, result.bill.tierDiscountPence, result.bill.dueTotalPence], [null, 400 + 1000, 3600 + 5000 - 1400]);
});

test('an item on another booking is not found', async () => {
  const { actions } = fixture({ items: [{ id: 'elsewhere', appointmentId: 'appt-2', kind: 'CUSTOM' }] });
  const result = await actions.updateAppointmentItem({ appointmentId: 'appt-1', expectedUpdatedAt: EXPECTED, itemId: 'elsewhere', label: 'x', overrideClashes: false });
  assert.deepEqual(result, { success: false, error: 'That line is no longer on the bill. Close and open the booking again.' });
});

test('the dialog\'s bill comes from computeBill, with reasons and the booked line\'s Chinese name', async () => {
  const { actions } = fixture({ items: [
    { id: 'colour', kind: 'CUSTOM', label: 'Add colour', pricePence: 4500, durationMin: 30, reason: null },
    { id: 'gone', kind: 'CUSTOM', label: 'Gone', pricePence: 999, removedAt: new Date('2099-09-03T00:00:00Z') },
    { id: 'regular', kind: 'ADJUSTMENT', label: 'Regular', pricePence: -500, reason: 'Regular customer' },
  ] });
  const result = await actions.getAppointmentBillForAdmin('appt-1');
  assert.ok(result.success);
  const { bill } = result;
  assert.deepEqual(bill.lines.map((line) => [line.id, line.kind, line.labelZh, line.pricePence, line.durationMin, line.reason]), [
    // 45 minutes booked in all, 30 of them the colour's.
    [null, 'BOOKED', '剪髮', 4500, 15, null],
    ['colour', 'CUSTOM', null, 4500, 30, null],
    ['regular', 'ADJUSTMENT', null, -500, 0, 'Regular customer'],
  ]);
  assert.equal(bill.itemsTotalPence, 8500);
  assert.equal(bill.tierDiscountPercent, 10);
  assert.equal(bill.tierDiscountPence, 900, '10% of the £90 of services, not of the adjustment');
  assert.equal(bill.dueTotalPence, 7600);
  assert.equal(bill.depositNetPence, 1500);
  assert.equal(bill.leftToPayPence, 6100);
  assert.deepEqual(await actions.getAppointmentBillForAdmin('missing'), { success: false, error: 'Appointment not found' });
});
