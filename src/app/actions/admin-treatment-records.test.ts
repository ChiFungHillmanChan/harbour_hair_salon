import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';
import { translator } from '../../i18n/messages';
import { erasedEmailFor } from '../lib/customer-erasure';
import type { MediaStorage } from '../lib/media-storage';
import { removeStoredObjects } from '../services/treatment-media-purge';

// Treatment records, long-term notes and photo consent
// (actions/admin-treatment-records.ts): staff only, the customer's own
// bookings only, audited with ids and counts, never the text.

const t = translator('en-GB', 'customerRecords');
const refusal = (code: string) => ({ success: false, error: t.dynamic(`errors.${code}`) });
type Row = Record<string, unknown> & { id: string };

function fixture(options: { role?: string; storage?: 'none' | 'ok' | 'failing'; onRemove?: (media: Row[]) => void } = {}) {
  const users: Row[] = [
    { id: 'amy', role: 'USER', email: 'amy@example.test', mediaConsentAt: null, customerNotes: null },
    { id: 'ben', role: 'USER', email: 'ben@example.test', mediaConsentAt: null, customerNotes: null },
    { id: 'gone', role: 'USER', email: erasedEmailFor('gone'), mediaConsentAt: null, customerNotes: null },
    { id: 'owner', role: 'ADMIN', email: 'owner@example.test' },
  ];
  const appointments: Row[] = [{ id: 'appt-amy', userId: 'amy' }, { id: 'appt-ben', userId: 'ben' }];
  const stylists: Row[] = [{ id: 'ivan' }];
  const records: Row[] = [];
  const media: Row[] = [];
  const audits: Record<string, unknown>[] = [];
  const order: string[] = [];
  let reads = 0;
  const find = (rows: Row[]) => async ({ where }: { where: { id: string } }) => { reads++; const row = rows.find((item) => item.id === where.id); return row ? { ...row } : null; };
  const db = {
    user: {
      findUnique: find(users),
      update: async ({ where, data }: { where: { id: string }; data: Row }) => { Object.assign(users.find((row) => row.id === where.id)!, data); return {}; },
    },
    appointment: { findUnique: find(appointments) },
    stylist: { findUnique: find(stylists) },
    treatmentRecord: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        reads++;
        const row = records.find((item) => item.id === where.id);
        return row ? { ...row, media: media.filter((item) => item.recordId === row.id).map(({ storageKey, status, deletedAt, createdAt }) => ({ storageKey, status, deletedAt, createdAt })) } : null;
      },
      create: async ({ data }: { data: Row }) => { const row = { ...data, id: `rec-${records.length + 1}` }; records.push(row); return { id: row.id }; },
      update: async ({ where, data }: { where: { id: string }; data: Row }) => { Object.assign(records.find((row) => row.id === where.id)!, data); return {}; },
      delete: async ({ where }: { where: { id: string } }) => {
        order.push('row.delete');
        records.splice(records.findIndex((row) => row.id === where.id), 1);
        for (const row of [...media]) if (row.recordId === where.id) media.splice(media.indexOf(row), 1);
        return {};
      },
    },
    treatmentMedia: {
      findMany: async ({ where }: { where: { recordId: string } }) => media.filter((row) => row.recordId === where.recordId).map(({ storageKey }) => ({ storageKey })),
    },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  const storage: MediaStorage = {
    driver: 'r2', presignPut: () => ({ url: '', headers: {} }), presignGet: () => '', head: async () => null,
    remove: async (key) => {
      order.push(`storage.remove:${key}`);
      if (options.storage === 'failing') throw new Error('down');
      options.onRemove?.(media);
    },
  };
  const actions = loadServerModule<typeof import('./admin-treatment-records')>('src/app/actions/admin-treatment-records.ts', {
    '@/app/lib/prisma': { __esModule: true, default: db },
    '@/app/lib/session': { verifySession: async () => ({ userId: 'owner', role: options.role ?? 'ADMIN' }) },
    '@/app/lib/audit': { appendAuditEvent: async (event: Record<string, unknown>) => { audits.push(event); } },
    '@/app/lib/media-storage': { getMediaStorage: () => (options.storage === 'none' ? null : storage) },
    '@/app/services/treatment-media-purge': { removeStoredObjects },
    '@/app/services/customer-record': {
      loadAppointmentRecordSummary: async (id: string) => (id === 'appt-amy'
        ? { customerId: 'amy', last: { date: new Date('2026-11-16T12:00:00Z'), stylistName: 'Ivan', serviceName: 'Haircut', photos: 3 } }
        : null),
    },
  });
  return { actions, users, records, media, audits, order, reads: () => reads };
}

const input = { date: '2026-12-10', appointmentId: 'appt-amy', stylistId: 'ivan', summary: 'Root touch-up', formula: '6.1 + 20 vol, 35 min', notes: '' };

test('every action refuses anyone but an administrator, before reading anything', async () => {
  const world = fixture({ role: 'USER' });
  assert.deepEqual(await world.actions.createTreatmentRecord('amy', input), refusal('UNAUTHORIZED'));
  assert.deepEqual(await world.actions.updateTreatmentRecord('rec-1', input), refusal('UNAUTHORIZED'));
  assert.deepEqual(await world.actions.deleteTreatmentRecord('rec-1'), refusal('UNAUTHORIZED'));
  assert.deepEqual(await world.actions.updateCustomerNotes('amy', 'x'), refusal('UNAUTHORIZED'));
  assert.deepEqual(await world.actions.setMediaConsent('amy', true), refusal('UNAUTHORIZED'));
  assert.deepEqual(await world.actions.getAppointmentRecordSummary('appt-amy'), { found: false });
  assert.equal(world.reads(), 0);
});

test('a record is created with the salon day, linked to the customer’s own booking, and audited without its text', async () => {
  const world = fixture();
  const result = await world.actions.createTreatmentRecord('amy', input);
  assert.deepEqual(result, { success: true, id: 'rec-1' });
  const record = world.records[0];
  assert.equal(record.userId, 'amy');
  assert.equal(record.appointmentId, 'appt-amy');
  assert.equal(record.stylistId, 'ivan');
  assert.equal(record.formula, '6.1 + 20 vol, 35 min');
  assert.equal(record.notes, null, 'blank text is stored as nothing');
  assert.deepEqual(record.date, new Date('2026-12-10T12:00:00Z'), 'noon on the salon day');
  assert.equal(record.createdById, 'owner');
  assert.equal(world.audits[0].action, 'TREATMENT_RECORD.CREATED');
  assert.doesNotMatch(JSON.stringify(world.audits), /Root touch-up|6\.1/);
});

test('another customer’s booking, an unknown stylist, an erased or admin account, or an empty record are refused', async () => {
  const world = fixture();
  assert.deepEqual(await world.actions.createTreatmentRecord('amy', { ...input, appointmentId: 'appt-ben' }), refusal('APPOINTMENT_MISMATCH'));
  assert.deepEqual(await world.actions.createTreatmentRecord('amy', { ...input, stylistId: 'nobody' }), refusal('STYLIST_NOT_FOUND'));
  assert.deepEqual(await world.actions.createTreatmentRecord('gone', input), refusal('NOT_FOUND'));
  assert.deepEqual(await world.actions.createTreatmentRecord('owner', input), refusal('NOT_FOUND'));
  assert.deepEqual(await world.actions.createTreatmentRecord('amy', { date: '2026-12-10' }), refusal('INVALID'));
  assert.deepEqual(await world.actions.createTreatmentRecord('amy', { ...input, date: '10/12/2026' }), refusal('INVALID'));
  assert.deepEqual(await world.actions.createTreatmentRecord('amy', { ...input, summary: 'x'.repeat(301) }), refusal('INVALID'));
  assert.equal(world.records.length, 0);
});

test('a record can be edited and unlinked from its booking', async () => {
  const world = fixture();
  await world.actions.createTreatmentRecord('amy', input);
  assert.deepEqual(await world.actions.updateTreatmentRecord('rec-1', { ...input, appointmentId: '', summary: 'Full head' }), { success: true, id: 'rec-1' });
  assert.equal(world.records[0].appointmentId, null);
  assert.equal(world.records[0].summary, 'Full head');
  assert.equal(world.audits.at(-1)?.action, 'TREATMENT_RECORD.UPDATED');
  assert.deepEqual(await world.actions.updateTreatmentRecord('rec-1', { ...input, appointmentId: 'appt-ben' }), refusal('APPOINTMENT_MISMATCH'));
});

test('deleting a record deletes its files from storage first; if storage fails, nothing is deleted', async () => {
  const world = fixture();
  await world.actions.createTreatmentRecord('amy', input);
  world.media.push({ id: 'm1', recordId: 'rec-1', storageKey: 'customers/amy/rec-1/a.jpg' }, { id: 'm2', recordId: 'rec-1', storageKey: 'customers/amy/rec-1/b.mp4' });
  assert.deepEqual(await world.actions.deleteTreatmentRecord('rec-1'), { success: true });
  assert.deepEqual(world.order, ['storage.remove:customers/amy/rec-1/a.jpg', 'storage.remove:customers/amy/rec-1/b.mp4', 'row.delete']);
  assert.equal(world.records.length, 0);
  assert.equal(world.audits.at(-1)?.action, 'TREATMENT_RECORD.DELETED');
  assert.equal(world.audits.at(-1)?.metadata && (world.audits.at(-1)!.metadata as { files: number }).files, 2);

  const failing = fixture({ storage: 'failing' });
  await failing.actions.createTreatmentRecord('amy', input);
  failing.media.push({ id: 'm1', recordId: 'rec-1', storageKey: 'customers/amy/rec-1/a.jpg' });
  assert.deepEqual(await failing.actions.deleteTreatmentRecord('rec-1'), refusal('DELETE_FAILED'));
  assert.equal(failing.records.length, 1);

  const noStorage = fixture({ storage: 'none' });
  await noStorage.actions.createTreatmentRecord('amy', input);
  noStorage.media.push({ id: 'm1', recordId: 'rec-1', storageKey: 'customers/amy/rec-1/a.jpg' });
  assert.deepEqual(await noStorage.actions.deleteTreatmentRecord('rec-1'), refusal('STORAGE_NOT_CONFIGURED'));
  assert.equal(noStorage.records.length, 1);
});

test('long-term notes and consent are saved and audited (length only, never the notes)', async () => {
  const world = fixture();
  assert.deepEqual(await world.actions.updateCustomerNotes('amy', '  Sensitive to PPD  '), { success: true });
  assert.equal(world.users[0].customerNotes, 'Sensitive to PPD');
  assert.deepEqual(world.audits.at(-1), { actorUserId: 'owner', action: 'CUSTOMER.NOTES_UPDATED', targetType: 'User', targetId: 'amy', metadata: { length: 16 } });
  assert.deepEqual(await world.actions.updateCustomerNotes('amy', 'x'.repeat(4001)), refusal('INVALID'));
  assert.deepEqual(await world.actions.updateCustomerNotes('gone', 'x'), refusal('NOT_FOUND'));

  assert.deepEqual(await world.actions.setMediaConsent('amy', true), { success: true });
  assert.ok(world.users[0].mediaConsentAt instanceof Date);
  assert.equal(world.audits.at(-1)?.action, 'CUSTOMER.MEDIA_CONSENT_GIVEN');
  assert.deepEqual(await world.actions.setMediaConsent('amy', false), { success: true });
  assert.equal(world.users[0].mediaConsentAt, null);
  assert.equal(world.audits.at(-1)?.action, 'CUSTOMER.MEDIA_CONSENT_WITHDRAWN');
  assert.deepEqual(await world.actions.setMediaConsent('owner', true), refusal('NOT_FOUND'));
});

test('the booking dialog summary is the customer’s id and last visit, as plain data', async () => {
  const world = fixture();
  assert.deepEqual(await world.actions.getAppointmentRecordSummary('appt-amy'), {
    found: true, customerId: 'amy', last: { date: '2026-11-16T12:00:00.000Z', stylistName: 'Ivan', serviceName: 'Haircut', photos: 3 },
  });
  assert.deepEqual(await world.actions.getAppointmentRecordSummary('appt-erased'), { found: false });
});

test('a record with an upload still in flight is not deleted; nor is one that gains a photo while its files are deleted', async () => {
  const world = fixture();
  await world.actions.createTreatmentRecord('amy', input);
  world.media.push({ id: 'm1', recordId: 'rec-1', storageKey: 'customers/amy/rec-1/a.jpg', status: 'PENDING', deletedAt: null, createdAt: new Date() });
  assert.deepEqual(await world.actions.deleteTreatmentRecord('rec-1'), refusal('UPLOAD_IN_PROGRESS'));
  assert.deepEqual([world.order, world.records.length], [[], 1], 'no file deleted, the record stays');

  let added = false;
  const racing = fixture({ onRemove: (media) => {
    if (added) return;
    added = true;
    media.push({ id: 'late', recordId: 'rec-1', storageKey: 'customers/amy/rec-1/late.jpg' });
  } });
  await racing.actions.createTreatmentRecord('amy', input);
  racing.media.push({ id: 'm1', recordId: 'rec-1', storageKey: 'customers/amy/rec-1/a.jpg' });
  assert.deepEqual(await racing.actions.deleteTreatmentRecord('rec-1'), refusal('UPLOAD_IN_PROGRESS'));
  assert.equal(racing.records.length, 1, 'its row stays, so a retry deletes the late file');
  assert.ok(racing.media.some((row) => row.id === 'late'));
});
