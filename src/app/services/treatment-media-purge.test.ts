import test from 'node:test';
import assert from 'node:assert/strict';
import { matchesWhere } from '../../test/prisma-where';
import type { MediaStorage } from '../lib/media-storage';
import {
  purgeCustomerMediaObjects, retentionCutoff, runTreatmentRetention, STALE_UPLOAD_HOURS, TREATMENT_MEDIA_RETENTION_MONTHS,
} from './treatment-media-purge';

// Treatment photos/videos are deleted for good on erasure and two years after
// the customer's last visit (owner decision 2026-12-10). Files before rows.

const NOW = new Date('2026-12-10T03:15:00Z');
const CUTOFF = new Date('2024-12-10T03:15:00Z');
type Row = Record<string, unknown> & { id: string };

function fakeStorage(failing: Set<string> = new Set()) {
  const removed: string[] = [];
  const attempts: string[] = [];
  const storage: MediaStorage = {
    driver: 'r2',
    presignPut: () => ({ url: '', headers: {} }),
    presignGet: () => '',
    head: async () => null,
    remove: async (key) => { attempts.push(key); if (failing.has(key)) throw new Error('storage down'); removed.push(key); },
  };
  return { storage, removed, attempts };
}

function fixture() {
  const users: Row[] = [];
  const records: Row[] = [];
  const media: Row[] = [];
  const appointments: Row[] = [];
  const order: string[] = [];
  // The relation filters the retention query uses, evaluated against the tables.
  const userMatches = (user: Row, where: Record<string, unknown>) => {
    const { treatmentRecords, appointments: appointmentFilter, ...rest } = where as {
      treatmentRecords?: { some?: Record<string, unknown>; none?: Record<string, unknown> };
      appointments?: { none?: Record<string, unknown> };
    };
    const own = records.filter((row) => row.userId === user.id);
    if (treatmentRecords?.some && !own.some((row) => matchesWhere(row, treatmentRecords.some))) return false;
    if (treatmentRecords?.none && own.some((row) => matchesWhere(row, treatmentRecords.none))) return false;
    if (appointmentFilter?.none && appointments.filter((row) => row.userId === user.id).some((row) => matchesWhere(row, appointmentFilter.none))) return false;
    return matchesWhere(user, rest);
  };
  const table = (rows: Row[], name: string) => ({
    findMany: async ({ where, take }: { where: Record<string, unknown>; take?: number }) => rows.filter((row) => matchesWhere(row, where)).slice(0, take ?? rows.length).map((row) => ({ ...row })),
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
      const hit = rows.filter((row) => matchesWhere(row, where));
      hit.forEach((row) => Object.assign(row, data));
      order.push(`${name}.update`);
      return { count: hit.length };
    },
    deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
      const hit = rows.filter((row) => matchesWhere(row, where));
      for (const row of hit) rows.splice(rows.indexOf(row), 1);
      // Cascade, like the schema: a record's media rows go with it.
      if (name === 'treatmentRecord') for (const row of [...media]) if (hit.some((record) => record.id === row.recordId)) media.splice(media.indexOf(row), 1);
      order.push(`${name}.delete`);
      return { count: hit.length };
    },
  });
  const db = {
    user: {
      findMany: async ({ where, take }: { where: Record<string, unknown>; take: number }) => users.filter((user) => userMatches(user, where)).slice(0, take).map(({ id }) => ({ id })),
      count: async ({ where }: { where: Record<string, unknown> }) => users.filter((user) => userMatches(user, where)).length,
    },
    treatmentRecord: table(records, 'treatmentRecord'),
    treatmentMedia: table(media, 'treatmentMedia'),
  };
  const customer = (id: string, visits: { records?: Date[]; appointments?: { date: Date; status: string }[]; files?: number } = {}) => {
    users.push({ id, role: 'USER' });
    (visits.records ?? []).forEach((date, index) => {
      const recordId = `${id}-r${index}`;
      records.push({ id: recordId, userId: id, date });
      for (let file = 0; file < (visits.files ?? 0); file++) {
        media.push({ id: `${recordId}-m${file}`, recordId, storageKey: `customers/${id}/${recordId}/m${file}.jpg`, status: 'READY', deletedAt: null, createdAt: date });
      }
    });
    (visits.appointments ?? []).forEach((row, index) => appointments.push({ id: `${id}-a${index}`, userId: id, ...row }));
  };
  return { db: db as never, users, records, media, appointments, order, customer };
}

const dayBefore = (date: Date, days = 1) => new Date(date.getTime() - days * 86_400_000);

test('the retention period is 24 calendar months (owner decision 2026-12-10)', () => {
  assert.equal(TREATMENT_MEDIA_RETENTION_MONTHS, 24);
  assert.deepEqual(retentionCutoff(NOW), CUTOFF);
  // A leap day lands on 1 March two years earlier, never later than the period.
  assert.deepEqual(retentionCutoff(new Date('2028-02-29T00:00:00Z')), new Date('2026-03-01T00:00:00Z'));
});

test('retention picks customers whose last visit was more than 2 years ago, at the exact boundary', async () => {
  const world = fixture();
  world.customer('old', { records: [dayBefore(CUTOFF, 400), dayBefore(CUTOFF)], files: 2 });
  world.customer('boundary', { records: [CUTOFF], files: 1 });
  world.customer('just-over', { records: [new Date(CUTOFF.getTime() - 1)], files: 1 });
  world.customer('came-back', { records: [dayBefore(CUTOFF, 30)], files: 1, appointments: [{ date: dayBefore(NOW, 10), status: 'COMPLETED' }] });
  world.customer('booked-ahead', { records: [dayBefore(CUTOFF, 30)], files: 1, appointments: [{ date: new Date('2027-01-05T10:00:00Z'), status: 'CONFIRMED' }] });
  world.customer('cancelled-only', { records: [dayBefore(CUTOFF, 30)], appointments: [{ date: dayBefore(NOW, 10), status: 'CANCELLED' }] });
  world.customer('no-records', { appointments: [{ date: dayBefore(CUTOFF, 900), status: 'COMPLETED' }] });
  const { storage, removed } = fakeStorage();

  const result = await runTreatmentRetention({ now: NOW, db: world.db, storage });

  assert.deepEqual(new Set(world.records.map((row) => row.userId)), new Set(['boundary', 'came-back', 'booked-ahead']));
  assert.deepEqual(removed.sort(), [
    'customers/just-over/just-over-r0/m0.jpg', 'customers/old/old-r0/m0.jpg', 'customers/old/old-r0/m1.jpg',
    'customers/old/old-r1/m0.jpg', 'customers/old/old-r1/m1.jpg',
  ]);
  assert.equal(result.customers, 3, 'old, just-over and cancelled-only');
  assert.equal(result.records, 4);
  assert.equal(result.files, 5);
  assert.equal(result.failedFiles, 0);
  assert.ok(world.media.every((row) => !String(row.storageKey).includes('/old/')), 'their media rows went with the records');
});

test('a file storage will not delete keeps the customer’s rows for the next run, and is counted', async () => {
  const world = fixture();
  world.customer('old', { records: [dayBefore(CUTOFF, 10)], files: 2 });
  const { storage, attempts } = fakeStorage(new Set(['customers/old/old-r0/m1.jpg']));

  const result = await runTreatmentRetention({ now: NOW, db: world.db, storage });

  assert.equal(world.records.length, 1, 'rows stay');
  assert.equal(world.media.length, 2);
  assert.equal(result.failedFiles, 1);
  assert.equal(result.customers, 0);
  assert.equal(attempts.filter((key) => key.endsWith('m1.jpg')).length, 3, 'three tries before giving up for today');
});

test('without storage configured, customers with files are left alone (and counted); those without files still go', async () => {
  const world = fixture();
  world.customer('with-files', { records: [dayBefore(CUTOFF, 10)], files: 1 });
  world.customer('notes-only', { records: [dayBefore(CUTOFF, 10)] });

  const result = await runTreatmentRetention({ now: NOW, db: world.db, storage: null });

  assert.deepEqual(world.records.map((row) => row.userId), ['with-files']);
  assert.equal(result.noStorage, 1);
});

test('each run is bounded: a few customers, and the rest wait for tomorrow', async () => {
  const world = fixture();
  for (let index = 0; index < 5; index++) world.customer(`c${index}`, { records: [dayBefore(CUTOFF, 10)], files: 1 });
  const result = await runTreatmentRetention({ now: NOW, db: world.db, storage: fakeStorage().storage, maxCustomers: 2 });
  assert.equal(result.customers, 2);
  assert.equal(world.records.length, 3);
});

test('uploads never confirmed are cleared after a day: file first, then the row is marked deleted', async () => {
  const world = fixture();
  world.customer('c', { records: [NOW] });
  world.media.push(
    { id: 'stale', recordId: 'c-r0', storageKey: 'customers/c/c-r0/stale.jpg', status: 'PENDING', deletedAt: null, createdAt: new Date(NOW.getTime() - STALE_UPLOAD_HOURS * 3_600_000 - 1) },
    { id: 'fresh', recordId: 'c-r0', storageKey: 'customers/c/c-r0/fresh.jpg', status: 'PENDING', deletedAt: null, createdAt: new Date(NOW.getTime() - 60_000) },
  );
  const { storage, removed } = fakeStorage();
  const result = await runTreatmentRetention({ now: NOW, db: world.db, storage });
  assert.deepEqual(removed, ['customers/c/c-r0/stale.jpg']);
  assert.equal(result.staleUploads, 1);
  assert.deepEqual(world.media.find((row) => row.id === 'stale')?.deletedAt, NOW);
  assert.equal(world.media.find((row) => row.id === 'fresh')?.deletedAt, null);
});

test('erasure purge: every file of the customer, deleted ones too, or a refusal saying how many failed', async () => {
  const world = fixture();
  world.customer('amy', { records: [NOW, dayBefore(NOW)], files: 1 });
  world.customer('ben', { records: [NOW], files: 1 });
  world.media.push({ id: 'soft', recordId: 'amy-r0', storageKey: 'customers/amy/amy-r0/soft.jpg', status: 'READY', deletedAt: dayBefore(NOW), createdAt: NOW });

  const ok = fakeStorage();
  const done = await purgeCustomerMediaObjects('amy', { db: world.db, storage: ok.storage });
  assert.equal(done.ok, true);
  assert.deepEqual(ok.removed.sort(), ['customers/amy/amy-r0/m0.jpg', 'customers/amy/amy-r0/soft.jpg', 'customers/amy/amy-r1/m0.jpg']);
  assert.equal(world.media.length, 4, 'the purge deletes files only; erasure deletes the rows in its transaction');

  const failing = fakeStorage(new Set(['customers/amy/amy-r1/m0.jpg']));
  assert.deepEqual(await purgeCustomerMediaObjects('amy', { db: world.db, storage: failing.storage }), { ok: false, reason: 'DELETE_FAILED', failed: 1, total: 3 });
  assert.deepEqual(await purgeCustomerMediaObjects('amy', { db: world.db, storage: null }), { ok: false, reason: 'STORAGE_NOT_CONFIGURED', failed: 3, total: 3 });
  assert.deepEqual(await purgeCustomerMediaObjects('nobody', { db: world.db, storage: null }), { ok: true, keys: [] }, 'no files: nothing to ask storage');
});

test('erasure purge deletes nothing while an upload link is still live, and says so', async () => {
  const world = fixture();
  world.customer('amy', { records: [dayBefore(NOW)], files: 1 });
  world.media.push({ id: 'live', recordId: 'amy-r0', storageKey: 'customers/amy/amy-r0/live.jpg', status: 'PENDING', deletedAt: null, createdAt: new Date(NOW.getTime() - 60_000) });
  const storage = fakeStorage();
  assert.deepEqual(await purgeCustomerMediaObjects('amy', { db: world.db, storage: storage.storage, now: NOW }), { ok: false, reason: 'UPLOAD_IN_PROGRESS', failed: 0, total: 2 });
  assert.deepEqual(storage.attempts, []);
  const later = new Date(NOW.getTime() + 10 * 60_000);
  assert.equal((await purgeCustomerMediaObjects('amy', { db: world.db, storage: storage.storage, now: later })).ok, true, 'once the link has expired');
});
