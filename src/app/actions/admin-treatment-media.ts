'use server';

import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import prisma from '@/app/lib/prisma';
import { verifySession } from '@/app/lib/session';
import { appendAuditEvent } from '@/app/lib/audit';
import { isErasedEmail } from '@/app/lib/customer-erasure';
import { getMediaStorage } from '@/app/lib/media-storage';
import { checkMedia, isUploadInFlight, MAX_VIDEO_SECONDS, MEDIA_TYPES } from '@/app/lib/media-limits';
import { getActionT } from '@/i18n/request';

// Treatment photos and videos on a customer's record (plan §4, owner decision
// 2026-12-10). The file never passes through our server (Vercel's 4.5 MB body
// limit, and no copy on our side): startMediaUpload checks staff, consent, type
// and size, makes a PENDING row and hands back a 5-minute signed PUT URL; the
// browser uploads straight to storage; confirmMediaUpload asks storage what
// actually arrived (size and type, the only facts it can prove) and marks it
// READY. Viewing uses 5-minute signed GET URLs made by the page.

type ErrorCode =
  | 'UNAUTHORIZED' | 'INVALID' | 'NOT_FOUND' | 'CONSENT_REQUIRED' | 'STORAGE_NOT_CONFIGURED'
  | 'WRONG_TYPE' | 'TOO_LARGE' | 'EMPTY' | 'TOO_LONG' | 'NOT_UPLOADED' | 'DELETE_FAILED' | 'UPLOAD_IN_PROGRESS' | 'FAILED';

export type StartUploadResult =
  | { success: true; mediaId: string; uploadUrl: string; headers: Record<string, string> }
  | { success: false; error: string };
export type MediaActionResult = { success: true } | { success: false; error: string };

async function refuse(code: ErrorCode): Promise<{ success: false; error: string }> {
  const t = await getActionT('customerRecords');
  return { success: false, error: t(`errors.${code}`) };
}

async function adminId(): Promise<string | null> {
  const session = await verifySession();
  return session.role === 'ADMIN' ? session.userId : null;
}

const startSchema = z.object({
  recordId: z.string().min(1).max(64),
  mimeType: z.string().min(1).max(100),
  bytes: z.number().int(),
  width: z.number().int().min(1).max(20_000).nullable().optional(),
  height: z.number().int().min(1).max(20_000).nullable().optional(),
  durationSec: z.number().min(0).max(24 * 3600).nullable().optional(),
});

const recordOwner = { select: { userId: true, user: { select: { role: true, email: true, mediaConsentAt: true } } } } as const;

export async function startMediaUpload(input: z.input<typeof startSchema>): Promise<StartUploadResult> {
  const actor = await adminId();
  if (!actor) return refuse('UNAUTHORIZED');
  const parsed = startSchema.safeParse(input);
  if (!parsed.success) return refuse('INVALID');
  const { recordId, bytes, width, height, durationSec } = parsed.data;
  const mimeType = parsed.data.mimeType.toLowerCase();
  const check = checkMedia(mimeType, bytes);
  if (!check.ok) return refuse(check.reason);
  // The browser measured it; a longer video it reports is refused here too.
  if (check.kind === 'VIDEO' && durationSec != null && durationSec > MAX_VIDEO_SECONDS) return refuse('TOO_LONG');
  const storage = getMediaStorage();
  if (!storage) return refuse('STORAGE_NOT_CONFIGURED');
  try {
    const record = await prisma.treatmentRecord.findUnique({ where: { id: recordId }, ...recordOwner });
    if (!record || record.user.role !== 'USER' || isErasedEmail(record.user.email)) return refuse('NOT_FOUND');
    if (!record.user.mediaConsentAt) return refuse('CONSENT_REQUIRED');
    // Ids only in the key: it shows in the signed URL and in storage's own logs.
    const storageKey = `customers/${record.userId}/${recordId}/${randomUUID().replace(/-/g, '')}.${check.ext}`;
    const media = await prisma.treatmentMedia.create({
      data: {
        recordId, storageKey, kind: check.kind, mimeType, bytes, status: 'PENDING', createdById: actor,
        width: check.kind === 'PHOTO' ? width ?? null : null,
        height: check.kind === 'PHOTO' ? height ?? null : null,
        durationSec: check.kind === 'VIDEO' && durationSec != null ? Math.round(durationSec) : null,
      },
      select: { id: true },
    });
    const { url, headers } = storage.presignPut(storageKey, mimeType);
    return { success: true, mediaId: media.id, uploadUrl: url, headers };
  } catch (error) {
    console.error('Starting a media upload failed:', error instanceof Error ? error.name : 'unknown');
    return refuse('FAILED');
  }
}

/**
 * After the browser's upload: what storage holds must be the type that was
 * signed and within its kind's size limit, or it is deleted again. Consent is
 * checked once more: if it was withdrawn meanwhile, the file does not stay.
 */
export async function confirmMediaUpload(mediaId: string): Promise<MediaActionResult> {
  const actor = await adminId();
  if (!actor) return refuse('UNAUTHORIZED');
  if (typeof mediaId !== 'string' || !mediaId) return refuse('INVALID');
  const storage = getMediaStorage();
  if (!storage) return refuse('STORAGE_NOT_CONFIGURED');
  try {
    const media = await prisma.treatmentMedia.findUnique({
      where: { id: mediaId },
      select: { id: true, status: true, deletedAt: true, storageKey: true, mimeType: true, kind: true, recordId: true, record: recordOwner },
    });
    if (!media) return refuse('NOT_FOUND');
    if (media.deletedAt || media.record.user.role !== 'USER' || isErasedEmail(media.record.user.email)) {
      // Deleted (or its customer erased) while the browser was still
      // uploading: what just arrived must not stay where no row leads to it.
      await storage.remove(media.storageKey).catch(() => console.error('Removing a late upload failed'));
      return refuse('NOT_FOUND');
    }
    if (media.status === 'READY') return { success: true };
    const stored = await storage.head(media.storageKey);
    if (!stored) return refuse('NOT_UPLOADED');
    const check = checkMedia(stored.contentType ?? '', stored.bytes);
    let problem: ErrorCode | null = null;
    if (!check.ok) problem = check.reason;
    else if ((stored.contentType ?? '').toLowerCase() !== media.mimeType || MEDIA_TYPES[media.mimeType]?.kind !== media.kind) problem = 'WRONG_TYPE';
    else if (!media.record.user.mediaConsentAt) problem = 'CONSENT_REQUIRED';
    if (problem) {
      await storage.remove(media.storageKey);
      await prisma.treatmentMedia.updateMany({ where: { id: mediaId, status: 'PENDING' }, data: { deletedAt: new Date() } });
      return refuse(problem);
    }
    await prisma.$transaction(async (tx) => {
      const marked = await tx.treatmentMedia.updateMany({ where: { id: mediaId, status: 'PENDING', deletedAt: null }, data: { status: 'READY', bytes: stored.bytes } });
      if (marked.count !== 1) return;
      await appendAuditEvent({
        actorUserId: actor, action: 'TREATMENT_MEDIA.ADDED', targetType: 'TreatmentMedia', targetId: mediaId,
        metadata: { customerId: media.record.userId, recordId: media.recordId, kind: media.kind, bytes: stored.bytes },
      }, tx);
    });
    return { success: true };
  } catch (error) {
    console.error('Confirming a media upload failed:', error instanceof Error ? error.name : 'unknown');
    return refuse('FAILED');
  }
}

/** The file is deleted from storage first; only then is the row marked deleted. */
export async function deleteTreatmentMedia(mediaId: string): Promise<MediaActionResult> {
  const actor = await adminId();
  if (!actor) return refuse('UNAUTHORIZED');
  if (typeof mediaId !== 'string' || !mediaId) return refuse('INVALID');
  try {
    const media = await prisma.treatmentMedia.findUnique({ where: { id: mediaId }, select: { storageKey: true, status: true, deletedAt: true, createdAt: true, kind: true, recordId: true, record: { select: { userId: true } } } });
    if (!media || media.deletedAt) return refuse('NOT_FOUND');
    // Its upload link still works: deleting now could leave the file behind.
    if (isUploadInFlight(media)) return refuse('UPLOAD_IN_PROGRESS');
    const storage = getMediaStorage();
    if (!storage) return refuse('STORAGE_NOT_CONFIGURED');
    try {
      await storage.remove(media.storageKey);
    } catch (error) {
      console.error('Deleting a treatment media file failed:', error instanceof Error ? error.message.slice(0, 120) : 'unknown');
      return refuse('DELETE_FAILED');
    }
    await prisma.$transaction(async (tx) => {
      const marked = await tx.treatmentMedia.updateMany({ where: { id: mediaId, deletedAt: null }, data: { deletedAt: new Date() } });
      if (marked.count !== 1) return;
      await appendAuditEvent({
        actorUserId: actor, action: 'TREATMENT_MEDIA.DELETED', targetType: 'TreatmentMedia', targetId: mediaId,
        metadata: { customerId: media.record.userId, recordId: media.recordId, kind: media.kind },
      }, tx);
    });
    return { success: true };
  } catch (error) {
    console.error('Deleting treatment media failed:', error instanceof Error ? error.name : 'unknown');
    return refuse('FAILED');
  }
}
