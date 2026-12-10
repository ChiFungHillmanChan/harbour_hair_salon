import 'server-only';
import type { Prisma, PrismaClient } from '@prisma/client';
import type { MediaStorage } from '@/app/lib/media-storage';
import { isUploadInFlight } from '@/app/lib/media-limits';

// Deleting treatment photos and videos for good (plan §4, GDPR): when a
// customer's data is erased (actions/admin-erasure.ts) and when the retention
// period after their last visit has passed (daily housekeeping). The file in
// storage always goes BEFORE the database row: a row without its file is
// harmless, a file without its row could never be found and erased again.

/** Owner decision 2026-12-10 (plan Q4.3): kept up to 2 years after the customer's last visit. */
export const TREATMENT_MEDIA_RETENTION_MONTHS = 24;
/** An upload never confirmed (the browser closed mid-way) is cleared after a day. */
export const STALE_UPLOAD_HOURS = 24;
const OBJECT_ATTEMPTS = 3;

type Db = Pick<PrismaClient, 'user' | 'treatmentRecord' | 'treatmentMedia'>;
const database = async (db?: Db): Promise<Db> => db ?? (await import('@/app/lib/prisma')).default;
const storageOrDefault = async (storage: MediaStorage | null | undefined) =>
  storage !== undefined ? storage : (await import('@/app/lib/media-storage')).getMediaStorage();

/** Each key up to three tries; reports which ones storage would not delete. */
export async function removeStoredObjects(storage: MediaStorage, keys: string[]): Promise<{ removed: string[]; failed: string[] }> {
  const removed: string[] = [];
  const failed: string[] = [];
  for (const key of keys) {
    let done = false;
    for (let attempt = 1; attempt <= OBJECT_ATTEMPTS && !done; attempt++) {
      try {
        await storage.remove(key);
        done = true;
      } catch (error) {
        if (attempt === OBJECT_ATTEMPTS) console.error('Deleting a treatment media file failed:', error instanceof Error ? error.message.slice(0, 120) : 'unknown');
      }
    }
    (done ? removed : failed).push(key);
  }
  return { removed, failed };
}

export type CustomerMediaPurge =
  | { ok: true; keys: string[] }
  | { ok: false; reason: 'STORAGE_NOT_CONFIGURED' | 'DELETE_FAILED' | 'UPLOAD_IN_PROGRESS'; failed: number; total: number };

/**
 * Every stored file of the customer's treatment records, soft-deleted ones
 * included (their file may still be there), deleted from storage. Erasure runs
 * this first and refuses to go on unless every file is gone. While an upload
 * link is still live nothing is deleted: its file could arrive after the rows
 * are gone (security review 2026-12-10), so staff retry a few minutes later.
 */
export async function purgeCustomerMediaObjects(userId: string, deps: { db?: Db; storage?: MediaStorage | null; now?: Date } = {}): Promise<CustomerMediaPurge> {
  const db = await database(deps.db);
  const records = await db.treatmentRecord.findMany({ where: { userId }, select: { id: true } });
  if (records.length === 0) return { ok: true, keys: [] };
  const media = await db.treatmentMedia.findMany({ where: { recordId: { in: records.map((row) => row.id) } }, select: { storageKey: true, status: true, deletedAt: true, createdAt: true } });
  const keys = media.map((row) => row.storageKey);
  if (keys.length === 0) return { ok: true, keys };
  if (media.some((row) => isUploadInFlight(row, deps.now))) return { ok: false, reason: 'UPLOAD_IN_PROGRESS', failed: 0, total: keys.length };
  const storage = await storageOrDefault(deps.storage);
  if (!storage) return { ok: false, reason: 'STORAGE_NOT_CONFIGURED', failed: keys.length, total: keys.length };
  const { failed } = await removeStoredObjects(storage, keys);
  return failed.length ? { ok: false, reason: 'DELETE_FAILED', failed: failed.length, total: keys.length } : { ok: true, keys };
}

/** The same day and time, 24 calendar months earlier (UTC). */
export function retentionCutoff(now: Date): Date {
  const cutoff = new Date(now);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - TREATMENT_MEDIA_RETENTION_MONTHS);
  return cutoff;
}

/**
 * A customer whose records have expired: they have treatment records, none of
 * them dated on or after the cutoff, and no booking on or after it either
 * (a visit, or one still to come: a returning customer keeps their history).
 */
export function expiredRecordsCustomerWhere(cutoff: Date): Prisma.UserWhereInput {
  return {
    treatmentRecords: { some: {}, none: { date: { gte: cutoff } } },
    appointments: { none: { date: { gte: cutoff }, status: { in: ['PENDING', 'CONFIRMED', 'COMPLETED'] } } },
  };
}

export type TreatmentRetentionResult = {
  customers: number;
  records: number;
  files: number;
  failedFiles: number;
  /** Customers whose files could not be deleted because no storage is configured. */
  noStorage: number;
  staleUploads: number;
  /** Stopped early to stay inside the cron function's time limit; tomorrow carries on. */
  outOfTime: boolean;
};

/**
 * The daily retention step (housekeeping cron, behind HOUSEKEEPING_ENABLED):
 * bounded to a few customers and files per run, and the next day carries on.
 * A customer whose files storage would not delete keeps their rows for the next
 * run; nothing is skipped silently (the counts go to the cron's answer).
 */
export async function runTreatmentRetention(options: {
  now?: Date; db?: Db; storage?: MediaStorage | null; maxCustomers?: number; maxFiles?: number;
  /** Epoch ms when the calling function is cut off: nothing new starts in its last 30 seconds. */
  deadline?: number;
} = {}): Promise<TreatmentRetentionResult> {
  const db = await database(options.db);
  const now = options.now ?? new Date();
  const maxCustomers = options.maxCustomers ?? 25;
  const maxFiles = options.maxFiles ?? 200;
  const result: TreatmentRetentionResult = { customers: 0, records: 0, files: 0, failedFiles: 0, noStorage: 0, staleUploads: 0, outOfTime: false };
  let storage: MediaStorage | null | undefined = options.storage;
  const getStorage = async () => (storage === undefined ? (storage = await storageOrDefault(undefined)) : storage);

  // Uploads never confirmed: their file may or may not have arrived.
  const stale = await db.treatmentMedia.findMany({
    where: { status: 'PENDING', deletedAt: null, createdAt: { lt: new Date(now.getTime() - STALE_UPLOAD_HOURS * 3_600_000) } },
    select: { id: true, storageKey: true }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }], take: 50,
  });
  if (stale.length && (await getStorage())) {
    const { removed, failed } = await removeStoredObjects((await getStorage())!, stale.map((row) => row.storageKey));
    result.failedFiles += failed.length;
    const ids = stale.filter((row) => removed.includes(row.storageKey)).map((row) => row.id);
    if (ids.length) result.staleUploads = (await db.treatmentMedia.updateMany({ where: { id: { in: ids }, status: 'PENDING', deletedAt: null }, data: { deletedAt: now } })).count;
  }

  const cutoff = retentionCutoff(now);
  const expired = expiredRecordsCustomerWhere(cutoff);
  const customers = await db.user.findMany({ where: expired, select: { id: true }, orderBy: { id: 'asc' }, take: maxCustomers });
  let filesLeft = maxFiles;
  for (const { id: userId } of customers) {
    if (options.deadline !== undefined && Date.now() > options.deadline - 30_000) { result.outOfTime = true; break; }
    const records = await db.treatmentRecord.findMany({ where: { userId }, select: { id: true } });
    const recordIds = records.map((row) => row.id);
    const media = await db.treatmentMedia.findMany({ where: { recordId: { in: recordIds } }, select: { storageKey: true } });
    const keys = media.map((row) => row.storageKey);
    if (keys.length > 0) {
      const store = await getStorage();
      if (!store) { result.noStorage++; continue; }
      if (keys.length > filesLeft && result.customers > 0) break;
      filesLeft -= keys.length;
      const { failed } = await removeStoredObjects(store, keys);
      result.files += keys.length - failed.length;
      if (failed.length) { result.failedFiles += failed.length; continue; }
    }
    // Still expired (nothing booked or recorded meanwhile), and no file added since the list above.
    if ((await db.user.count({ where: { id: userId, ...expired } })) !== 1) continue;
    const current = await db.treatmentMedia.findMany({ where: { recordId: { in: recordIds } }, select: { storageKey: true } });
    if (current.some((row) => !keys.includes(row.storageKey))) continue;
    result.records += (await db.treatmentRecord.deleteMany({ where: { userId, id: { in: recordIds } } })).count;
    result.customers++;
  }
  return result;
}
