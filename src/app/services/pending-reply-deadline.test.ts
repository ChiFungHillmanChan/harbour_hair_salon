import test from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';
import { onlineRequestAlertKey, ONLINE_REQUEST_ALERT_SUFFIX } from './request-lapse-notice';

const now = new Date('2026-12-14T12:00:00Z');
const hoursFromNow = (count: number) => new Date(now.getTime() + count * 3_600_000);

type Row = { id: string; status: string; date: Date; createdAt: Date; notifications: { eventKey: string; kind: string }[] };

function fixture(rows: Row[], options: { settings?: { pendingResponseHours: number } | null; settingsFail?: boolean; enqueueFailsFor?: string } = {}) {
  const queries: Record<string, unknown>[] = [];
  const enqueued: { id: string; kind: string; replyBy: string }[] = [];
  const matches = (row: Row, where: Record<string, unknown>) => {
    const { status, date, notifications } = where as { status: string; date: { gt: Date }; notifications: { some: { eventKey: { endsWith: string } }; none: { kind: string } } };
    return row.status === status && row.date > date.gt
      && row.notifications.some((n) => n.eventKey.endsWith(notifications.some.eventKey.endsWith))
      && !row.notifications.some((n) => n.kind === notifications.none.kind);
  };
  const db = {
    siteSettings: { findUnique: async () => {
      if (options.settingsFail) throw new Error('cold start');
      return options.settings === undefined ? { pendingResponseHours: 24 } : options.settings;
    } },
    appointment: { findMany: async ({ where, take }: { where: Record<string, unknown>; take: number }) => {
      queries.push(where);
      return rows.filter((row) => matches(row, where)).slice(0, take).map((row) => ({ ...row, user: { email: 'a@example.test', name: 'Amy' }, stylist: { name: 'Ivan' }, service: { name: 'Cut', duration: 60 } }));
    } },
  };
  const service = loadServerModule<typeof import('./pending-reply-deadline')>('src/app/services/pending-reply-deadline.ts', {
    '@/app/lib/prisma': db,
    './notification-outbox-service': {
      enqueueAppointmentNotification: async (_db: unknown, kind: string, row: Row, opts: { replyBy: Date }) => {
        if (options.enqueueFailsFor === row.id) throw new Error('enqueue failed');
        const eventKey = `appointment/${row.id}/0/${kind}`;
        // The outbox's own idempotency: one row per event key.
        if (!row.notifications.some((n) => n.eventKey === eventKey)) {
          row.notifications.push({ eventKey, kind });
          enqueued.push({ id: row.id, kind, replyBy: opts.replyBy.toISOString() });
        }
        return { id: eventKey };
      },
    },
  });
  return { service, queries, enqueued };
}

const online = (id: string, createdAt: Date, date: Date, status = 'PENDING'): Row => ({
  id, status, date, createdAt, notifications: [{ eventKey: onlineRequestAlertKey(id), kind: 'SALON_ALERT' }],
});

test('the online-request suffix matches the online request alert key and not a moved pencil-in’s', () => {
  assert.ok(onlineRequestAlertKey('abc').endsWith(ONLINE_REQUEST_ALERT_SUFFIX));
  assert.ok(!'appointment/abc/1/SALON_ALERT'.endsWith(ONLINE_REQUEST_ALERT_SUFFIX));
  assert.ok(!'appointment/abc/10/SALON_ALERT'.endsWith(ONLINE_REQUEST_ALERT_SUFFIX));
});

test('the reply deadline is read from the live row; an unreadable or out-of-range value skips it', async (t) => {
  t.mock.method(console, 'error', () => {});
  assert.equal(await fixture([]).service.readPendingResponseHours(), 24);
  assert.equal(await fixture([], { settings: { pendingResponseHours: 48 } }).service.readPendingResponseHours(), 48);
  assert.equal(await fixture([], { settings: null }).service.readPendingResponseHours(), null);
  assert.equal(await fixture([], { settings: { pendingResponseHours: 1 } }).service.readPendingResponseHours(), null);
  assert.equal(await fixture([], { settingsFail: true }).service.readPendingResponseHours(), null);
});

test('a request is reminded once, from halfway to its deadline, and never after the deadline', async () => {
  const rows = [
    online('halfway', hoursFromNow(-12), hoursFromNow(72)),
    online('not-yet', hoursFromNow(-11.9), hoursFromNow(72)),
    // Start sooner: made 2 hours ago for 1 hour from now → deadline at the start, halfway was 30 minutes ago.
    online('soon', hoursFromNow(-2), hoursFromNow(1)),
    // Past its deadline but not lapsed yet (the lapse step runs first): no point reminding.
    online('overdue', hoursFromNow(-30), hoursFromNow(72)),
    // A staff pencil-in has no version-0 alert.
    { id: 'pencil', status: 'PENDING', date: hoursFromNow(72), createdAt: hoursFromNow(-20), notifications: [] },
    online('answered', hoursFromNow(-20), hoursFromNow(72), 'CONFIRMED'),
    online('started', hoursFromNow(-20), hoursFromNow(-0.5)),
  ];
  const f = fixture(rows);
  assert.deepEqual(await f.service.remindPendingRequestsAwaitingReply(now, 24), { reminded: 2, failed: 0 });
  assert.deepEqual(f.enqueued, [
    { id: 'halfway', kind: 'SALON_REPLY_REMINDER', replyBy: hoursFromNow(12).toISOString() },
    { id: 'soon', kind: 'SALON_REPLY_REMINDER', replyBy: hoursFromNow(1).toISOString() },
  ]);
  // Once per request: the next run finds the reminder row and skips it.
  assert.deepEqual(await f.service.remindPendingRequestsAwaitingReply(new Date(now.getTime() + 30 * 60_000), 24), { reminded: 1, failed: 0 });
  assert.deepEqual(f.enqueued.map((row) => row.id), ['halfway', 'soon', 'not-yet']);
  assert.deepEqual(await f.service.remindPendingRequestsAwaitingReply(new Date(now.getTime() + 60 * 60_000), 24), { reminded: 0, failed: 0 });
  assert.equal(f.enqueued.length, 3);
});

test('one failing reminder is counted and the rest still go', async (t) => {
  t.mock.method(console, 'error', () => {});
  const f = fixture([online('a', hoursFromNow(-13), hoursFromNow(72)), online('b', hoursFromNow(-13), hoursFromNow(72))], { enqueueFailsFor: 'a' });
  assert.deepEqual(await f.service.remindPendingRequestsAwaitingReply(now, 24), { reminded: 1, failed: 1 });
  assert.deepEqual(f.enqueued.map((row) => row.id), ['b']);
});
