import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';
import { matchesWhere } from '../../test/prisma-where';
import { translator } from '../../i18n/messages';
import { erasedEmailFor } from '../lib/customer-erasure';
import { MAX_PHOTO_BYTES, MAX_VIDEO_BYTES, UPLOAD_IN_FLIGHT_MS } from '../lib/media-limits';
import type { MediaStorage, StoredObject } from '../lib/media-storage';

// Treatment photos/videos (actions/admin-treatment-media.ts): staff only,
// consent first, listed types and sizes, PENDING until storage holds the file,
// and a deleted file leaves storage before its row is marked deleted.

const t = translator('en-GB', 'customerRecords');
const refusal = (code: string) => ({ success: false, error: t.dynamic(`errors.${code}`) });
type Row = Record<string, unknown> & { id: string };

function fixture(options: { role?: string; consent?: boolean; storage?: 'none' | 'ok'; stored?: StoredObject | null; removeFails?: boolean; erased?: boolean } = {}) {
  const users: Row[] = [
    { id: 'amy', role: 'USER', email: options.erased ? erasedEmailFor('amy') : 'amy@example.test', mediaConsentAt: options.consent === false ? null : new Date('2026-12-01') },
    { id: 'owner', role: 'ADMIN', email: 'owner@example.test', mediaConsentAt: new Date() },
  ];
  const records: Row[] = [{ id: 'rec-1', userId: 'amy' }, { id: 'rec-admin', userId: 'owner' }];
  const media: Row[] = [];
  const audits: Record<string, unknown>[] = [];
  const storageCalls: string[] = [];
  const order: string[] = [];
  const withRecord = (row: Row) => {
    const record = records.find((item) => item.id === row.recordId)!;
    const user = users.find((item) => item.id === record.userId)!;
    return { ...row, record: { userId: record.userId, user: { role: user.role, email: user.email, mediaConsentAt: user.mediaConsentAt } } };
  };
  const db = {
    treatmentRecord: {
      findUnique: async ({ where }: { where: { id: string } }) => {
        const record = records.find((row) => row.id === where.id);
        if (!record) return null;
        const user = users.find((row) => row.id === record.userId)!;
        return { userId: record.userId, user: { role: user.role, email: user.email, mediaConsentAt: user.mediaConsentAt } };
      },
    },
    treatmentMedia: {
      create: async ({ data }: { data: Row }) => { const row = { ...data, id: `media-${media.length + 1}`, deletedAt: null, createdAt: new Date() }; media.push(row); order.push('row.create'); return { id: row.id }; },
      findUnique: async ({ where }: { where: { id: string } }) => { const row = media.find((item) => item.id === where.id); return row ? withRecord(row) : null; },
      updateMany: async ({ where, data }: { where: Record<string, unknown>; data: Row }) => {
        const hit = media.filter((row) => matchesWhere(row, where));
        hit.forEach((row) => Object.assign(row, data));
        order.push('row.update');
        return { count: hit.length };
      },
    },
    $transaction: async (fn: (tx: unknown) => unknown) => fn(db),
  };
  const storage: MediaStorage = {
    driver: 'r2',
    presignPut: (key, contentType) => { storageCalls.push(`put:${key}:${contentType}`); return { url: `https://storage.example/${key}?signed`, headers: { 'Content-Type': contentType } }; },
    presignGet: (key) => `https://storage.example/${key}?signed`,
    head: async (key) => { storageCalls.push(`head:${key}`); return options.stored === undefined ? { bytes: 1000, contentType: 'image/jpeg' } : options.stored; },
    remove: async (key) => { storageCalls.push(`remove:${key}`); order.push('storage.remove'); if (options.removeFails) throw new Error('down'); },
  };
  const actions = loadServerModule<typeof import('./admin-treatment-media')>('src/app/actions/admin-treatment-media.ts', {
    '@/app/lib/prisma': { __esModule: true, default: db },
    '@/app/lib/session': { verifySession: async () => ({ userId: 'owner', role: options.role ?? 'ADMIN' }) },
    '@/app/lib/audit': { appendAuditEvent: async (event: Record<string, unknown>) => { audits.push(event); } },
    '@/app/lib/media-storage': { getMediaStorage: () => (options.storage === 'none' ? null : storage) },
  });
  return { actions, media, audits, storageCalls, order, users };
}

const photo = { recordId: 'rec-1', mimeType: 'image/jpeg', bytes: 1000, width: 1600, height: 1200 };

test('only an administrator can start, confirm or delete, and nothing is read first', async () => {
  const world = fixture({ role: 'USER' });
  assert.deepEqual(await world.actions.startMediaUpload(photo), refusal('UNAUTHORIZED'));
  assert.deepEqual(await world.actions.confirmMediaUpload('media-1'), refusal('UNAUTHORIZED'));
  assert.deepEqual(await world.actions.deleteTreatmentMedia('media-1'), refusal('UNAUTHORIZED'));
  assert.deepEqual(world.storageCalls, []);
  assert.equal(world.media.length, 0);
});

test('no consent recorded: no upload, no row, no signed URL', async () => {
  const world = fixture({ consent: false });
  assert.deepEqual(await world.actions.startMediaUpload(photo), refusal('CONSENT_REQUIRED'));
  assert.equal(world.media.length, 0);
  assert.deepEqual(world.storageCalls, []);
});

test('an erased customer or an administrator’s account takes no media', async () => {
  assert.deepEqual(await fixture({ erased: true }).actions.startMediaUpload(photo), refusal('NOT_FOUND'));
  assert.deepEqual(await fixture().actions.startMediaUpload({ ...photo, recordId: 'rec-admin' }), refusal('NOT_FOUND'));
  assert.deepEqual(await fixture().actions.startMediaUpload({ ...photo, recordId: 'nope' }), refusal('NOT_FOUND'));
});

test('types and sizes are checked before any row or URL: 15 MB photos, 100 MB and 60 s videos', async () => {
  const world = fixture();
  assert.deepEqual(await world.actions.startMediaUpload({ ...photo, mimeType: 'image/gif' }), refusal('WRONG_TYPE'));
  assert.deepEqual(await world.actions.startMediaUpload({ ...photo, mimeType: 'text/html' }), refusal('WRONG_TYPE'));
  assert.deepEqual(await world.actions.startMediaUpload({ ...photo, bytes: MAX_PHOTO_BYTES + 1 }), refusal('TOO_LARGE'));
  assert.deepEqual(await world.actions.startMediaUpload({ ...photo, mimeType: 'video/mp4', bytes: MAX_VIDEO_BYTES + 1, durationSec: 10 }), refusal('TOO_LARGE'));
  assert.deepEqual(await world.actions.startMediaUpload({ ...photo, mimeType: 'video/quicktime', bytes: 5000, durationSec: 61 }), refusal('TOO_LONG'));
  assert.deepEqual(await world.actions.startMediaUpload({ ...photo, bytes: 0 }), refusal('EMPTY'));
  assert.equal(world.media.length, 0);
});

test('production without storage refuses uploads', async () => {
  assert.deepEqual(await fixture({ storage: 'none' }).actions.startMediaUpload(photo), refusal('STORAGE_NOT_CONFIGURED'));
});

test('a good upload: PENDING row with an id-only key, signed PUT for its type, then READY once storage holds it', async () => {
  const world = fixture();
  const started = await world.actions.startMediaUpload({ ...photo, mimeType: 'IMAGE/JPEG' });
  assert.ok(started.success);
  const row = world.media[0];
  assert.equal(row.status, 'PENDING');
  assert.equal(row.kind, 'PHOTO');
  assert.equal(row.mimeType, 'image/jpeg');
  assert.match(String(row.storageKey), /^customers\/amy\/rec-1\/[a-f0-9]{32}\.jpg$/);
  assert.equal(started.uploadUrl, `https://storage.example/${row.storageKey}?signed`);
  assert.deepEqual(started.headers, { 'Content-Type': 'image/jpeg' });
  assert.equal(world.audits.length, 0, 'nothing is audited until the file is really there');

  assert.deepEqual(await world.actions.confirmMediaUpload(started.mediaId), { success: true });
  assert.equal(row.status, 'READY');
  assert.equal(row.bytes, 1000);
  assert.equal(world.audits.length, 1);
  assert.equal(world.audits[0].action, 'TREATMENT_MEDIA.ADDED');
  assert.doesNotMatch(JSON.stringify(world.audits), /amy@|storage\.example/);
  assert.deepEqual(await world.actions.confirmMediaUpload(started.mediaId), { success: true }, 'confirming twice is harmless');
  assert.equal(world.audits.length, 1);
});

test('confirm trusts storage, not the browser: missing, oversized or retyped files are refused (and removed)', async () => {
  const missing = fixture({ stored: null });
  const a = await missing.actions.startMediaUpload(photo);
  assert.ok(a.success);
  assert.deepEqual(await missing.actions.confirmMediaUpload(a.mediaId), refusal('NOT_UPLOADED'));
  assert.equal(missing.media[0].status, 'PENDING', 'staff can try the upload again');

  const big = fixture({ stored: { bytes: MAX_PHOTO_BYTES + 1, contentType: 'image/jpeg' } });
  const b = await big.actions.startMediaUpload(photo);
  assert.ok(b.success);
  assert.deepEqual(await big.actions.confirmMediaUpload(b.mediaId), refusal('TOO_LARGE'));
  assert.ok(big.media[0].deletedAt instanceof Date);
  assert.deepEqual(big.order.slice(-2), ['storage.remove', 'row.update'], 'file first, then the row');

  const retyped = fixture({ stored: { bytes: 1000, contentType: 'image/png' } });
  const c = await retyped.actions.startMediaUpload(photo);
  assert.ok(c.success);
  assert.deepEqual(await retyped.actions.confirmMediaUpload(c.mediaId), refusal('WRONG_TYPE'));
  assert.equal(retyped.media[0].status, 'PENDING');
});

test('consent withdrawn between start and confirm: the file does not stay', async () => {
  const world = fixture();
  const started = await world.actions.startMediaUpload(photo);
  assert.ok(started.success);
  world.users[0].mediaConsentAt = null;
  assert.deepEqual(await world.actions.confirmMediaUpload(started.mediaId), refusal('CONSENT_REQUIRED'));
  assert.ok(world.storageCalls.some((call) => call.startsWith('remove:')));
});

test('delete: storage first, then the row is marked deleted and audited; a storage failure changes nothing', async () => {
  const world = fixture();
  const started = await world.actions.startMediaUpload(photo);
  assert.ok(started.success);
  await world.actions.confirmMediaUpload(started.mediaId);
  assert.deepEqual(await world.actions.deleteTreatmentMedia(started.mediaId), { success: true });
  assert.deepEqual(world.order.slice(-2), ['storage.remove', 'row.update']);
  assert.ok(world.media[0].deletedAt instanceof Date);
  assert.equal(world.audits.at(-1)?.action, 'TREATMENT_MEDIA.DELETED');
  assert.deepEqual(await world.actions.deleteTreatmentMedia(started.mediaId), refusal('NOT_FOUND'), 'already deleted');

  const failing = fixture({ removeFails: true });
  const again = await failing.actions.startMediaUpload(photo);
  assert.ok(again.success);
  failing.media[0].createdAt = new Date(Date.now() - UPLOAD_IN_FLIGHT_MS - 1);
  assert.deepEqual(await failing.actions.deleteTreatmentMedia(again.mediaId), refusal('DELETE_FAILED'));
  assert.equal(failing.media[0].deletedAt, null, 'the row stays visible so staff can try again');
});

test('an upload whose link still works cannot be deleted yet: its file could land after the row is gone', async () => {
  const world = fixture();
  const started = await world.actions.startMediaUpload(photo);
  assert.ok(started.success);
  assert.deepEqual(await world.actions.deleteTreatmentMedia(started.mediaId), refusal('UPLOAD_IN_PROGRESS'));
  assert.equal(world.storageCalls.some((call) => call.startsWith('remove:')), false, 'nothing deleted');
  assert.equal(world.media[0].deletedAt, null);

  world.media[0].createdAt = new Date(Date.now() - UPLOAD_IN_FLIGHT_MS - 1);
  assert.deepEqual(await world.actions.deleteTreatmentMedia(started.mediaId), { success: true }, 'once the link has expired');
});

test('a file that arrives for a deleted row, or an erased customer, is removed from storage when the browser confirms it', async () => {
  const world = fixture();
  const started = await world.actions.startMediaUpload(photo);
  assert.ok(started.success);
  world.media[0].deletedAt = new Date();
  assert.deepEqual(await world.actions.confirmMediaUpload(started.mediaId), refusal('NOT_FOUND'));
  assert.ok(world.storageCalls.includes(`remove:${world.media[0].storageKey}`));

  const erased = fixture();
  const late = await erased.actions.startMediaUpload(photo);
  assert.ok(late.success);
  erased.users[0].email = erasedEmailFor('amy');
  assert.deepEqual(await erased.actions.confirmMediaUpload(late.mediaId), refusal('NOT_FOUND'));
  assert.ok(erased.storageCalls.includes(`remove:${erased.media[0].storageKey}`));
});
