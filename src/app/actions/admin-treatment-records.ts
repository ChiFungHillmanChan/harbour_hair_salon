'use server';

import { z } from 'zod';
import prisma from '@/app/lib/prisma';
import { verifySession } from '@/app/lib/session';
import { appendAuditEvent } from '@/app/lib/audit';
import { isErasedEmail } from '@/app/lib/customer-erasure';
import { resolveSalonDateTime, SALON_DATE_RE } from '@/app/services/salon-time';
import { loadAppointmentRecordSummary } from '@/app/services/customer-record';
import { removeStoredObjects } from '@/app/services/treatment-media-purge';
import { getMediaStorage } from '@/app/lib/media-storage';
import { isUploadInFlight } from '@/app/lib/media-limits';
import { getActionT } from '@/i18n/request';

// Admin → Customers → a customer's record (plan §4): treatment records (what
// was done, the colour formula, notes), the customer's long-term notes and their
// photo/video consent. Staff only: every action checks the admin session before
// it reads anything, and every write lands in the audit trail (ids and counts
// only, never the text). Photos and videos: actions/admin-treatment-media.ts.

export type TreatmentActionResult = { success: true; id?: string } | { success: false; error: string };

type ErrorCode =
  | 'UNAUTHORIZED' | 'INVALID' | 'NOT_FOUND' | 'APPOINTMENT_MISMATCH' | 'STYLIST_NOT_FOUND'
  | 'STORAGE_NOT_CONFIGURED' | 'DELETE_FAILED' | 'UPLOAD_IN_PROGRESS' | 'FAILED';

async function refuse(code: ErrorCode): Promise<TreatmentActionResult> {
  const t = await getActionT('customerRecords');
  return { success: false, error: t(`errors.${code}`) };
}

/** The acting admin's id, or null for anyone else. */
async function adminId(): Promise<string | null> {
  const session = await verifySession();
  return session.role === 'ADMIN' ? session.userId : null;
}

/** A customer staff may keep a record on: a USER account that was never erased. */
async function findCustomer(userId: string) {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { id: true, role: true, email: true, mediaConsentAt: true } });
  return user && user.role === 'USER' && !isErasedEmail(user.email) ? user : null;
}

const text = (max: number) => z.string().trim().max(max).optional().transform((value) => (value ? value : null));

const recordSchema = z.object({
  date: z.string().regex(SALON_DATE_RE),
  appointmentId: z.string().max(64).optional().transform((value) => value || null),
  stylistId: z.string().max(64).optional().transform((value) => value || null),
  summary: text(300),
  formula: text(2000),
  notes: text(4000),
});

type RecordInput = z.input<typeof recordSchema>;

/** Checks the linked booking is this customer's and the stylist exists; the date is the salon day at noon. */
async function recordData(userId: string, input: RecordInput): Promise<{ data: { date: Date; appointmentId: string | null; stylistId: string | null; summary: string | null; formula: string | null; notes: string | null } } | { error: ErrorCode }> {
  const parsed = recordSchema.safeParse(input);
  if (!parsed.success) return { error: 'INVALID' };
  const { date, appointmentId, stylistId, summary, formula, notes } = parsed.data;
  const at = resolveSalonDateTime(date, '12:00').utc;
  if (Number.isNaN(at.getTime())) return { error: 'INVALID' };
  if (!summary && !formula && !notes) return { error: 'INVALID' };
  if (appointmentId) {
    const appointment = await prisma.appointment.findUnique({ where: { id: appointmentId }, select: { userId: true } });
    if (!appointment || appointment.userId !== userId) return { error: 'APPOINTMENT_MISMATCH' };
  }
  if (stylistId && !(await prisma.stylist.findUnique({ where: { id: stylistId }, select: { id: true } }))) return { error: 'STYLIST_NOT_FOUND' };
  return { data: { date: at, appointmentId, stylistId, summary, formula, notes } };
}

export async function createTreatmentRecord(userId: string, input: RecordInput): Promise<TreatmentActionResult> {
  const actor = await adminId();
  if (!actor) return refuse('UNAUTHORIZED');
  if (typeof userId !== 'string' || !userId) return refuse('INVALID');
  try {
    if (!(await findCustomer(userId))) return refuse('NOT_FOUND');
    const checked = await recordData(userId, input);
    if ('error' in checked) return refuse(checked.error);
    const id = await prisma.$transaction(async (tx) => {
      const record = await tx.treatmentRecord.create({ data: { userId, ...checked.data, createdById: actor }, select: { id: true } });
      await appendAuditEvent({
        actorUserId: actor, action: 'TREATMENT_RECORD.CREATED', targetType: 'TreatmentRecord', targetId: record.id,
        metadata: { customerId: userId, linkedToBooking: checked.data.appointmentId !== null },
      }, tx);
      return record.id;
    });
    return { success: true, id };
  } catch (error) {
    console.error('Creating a treatment record failed:', error instanceof Error ? error.name : 'unknown');
    return refuse('FAILED');
  }
}

export async function updateTreatmentRecord(recordId: string, input: RecordInput): Promise<TreatmentActionResult> {
  const actor = await adminId();
  if (!actor) return refuse('UNAUTHORIZED');
  if (typeof recordId !== 'string' || !recordId) return refuse('INVALID');
  try {
    const record = await prisma.treatmentRecord.findUnique({ where: { id: recordId }, select: { userId: true } });
    if (!record || !(await findCustomer(record.userId))) return refuse('NOT_FOUND');
    const checked = await recordData(record.userId, input);
    if ('error' in checked) return refuse(checked.error);
    await prisma.$transaction(async (tx) => {
      await tx.treatmentRecord.update({ where: { id: recordId }, data: checked.data });
      await appendAuditEvent({ actorUserId: actor, action: 'TREATMENT_RECORD.UPDATED', targetType: 'TreatmentRecord', targetId: recordId, metadata: { customerId: record.userId } }, tx);
    });
    return { success: true, id: recordId };
  } catch (error) {
    console.error('Updating a treatment record failed:', error instanceof Error ? error.name : 'unknown');
    return refuse('FAILED');
  }
}

/**
 * The record goes with every photo and video on it. Their files are deleted
 * from storage first; if storage does not confirm, nothing is deleted and
 * staff try again (a file must never outlive the row that leads to it).
 */
export async function deleteTreatmentRecord(recordId: string): Promise<TreatmentActionResult> {
  const actor = await adminId();
  if (!actor) return refuse('UNAUTHORIZED');
  if (typeof recordId !== 'string' || !recordId) return refuse('INVALID');
  try {
    const record = await prisma.treatmentRecord.findUnique({ where: { id: recordId }, select: { userId: true, media: { select: { storageKey: true, status: true, deletedAt: true, createdAt: true } } } });
    if (!record) return refuse('NOT_FOUND');
    // An upload link that still works could land a file after its row is gone.
    if (record.media.some((row) => isUploadInFlight(row))) return refuse('UPLOAD_IN_PROGRESS');
    const keys = record.media.map((row) => row.storageKey);
    if (keys.length > 0) {
      const storage = getMediaStorage();
      if (!storage) return refuse('STORAGE_NOT_CONFIGURED');
      const { failed } = await removeStoredObjects(storage, keys);
      if (failed.length) return refuse('DELETE_FAILED');
    }
    const deleted = await prisma.$transaction(async (tx) => {
      // A photo started since the files were deleted: its file was not, so
      // the record stays and staff try again in a few minutes.
      const now = await tx.treatmentMedia.findMany({ where: { recordId }, select: { storageKey: true } });
      if (now.some((row) => !keys.includes(row.storageKey))) return false;
      await tx.treatmentRecord.delete({ where: { id: recordId } });
      await appendAuditEvent({ actorUserId: actor, action: 'TREATMENT_RECORD.DELETED', targetType: 'TreatmentRecord', targetId: recordId, metadata: { customerId: record.userId, files: keys.length } }, tx);
      return true;
    });
    if (!deleted) return refuse('UPLOAD_IN_PROGRESS');
    return { success: true };
  } catch (error) {
    console.error('Deleting a treatment record failed:', error instanceof Error ? error.name : 'unknown');
    return refuse('FAILED');
  }
}

/** Staff's long-term notes (allergies, preferences). Never shown to the customer. */
export async function updateCustomerNotes(userId: string, notes: string): Promise<TreatmentActionResult> {
  const actor = await adminId();
  if (!actor) return refuse('UNAUTHORIZED');
  if (typeof userId !== 'string' || !userId || typeof notes !== 'string' || notes.length > 4000) return refuse('INVALID');
  try {
    if (!(await findCustomer(userId))) return refuse('NOT_FOUND');
    const value = notes.trim() || null;
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { customerNotes: value } });
      await appendAuditEvent({ actorUserId: actor, action: 'CUSTOMER.NOTES_UPDATED', targetType: 'User', targetId: userId, metadata: { length: value?.length ?? 0 } }, tx);
    });
    return { success: true };
  } catch (error) {
    console.error('Saving customer notes failed:', error instanceof Error ? error.name : 'unknown');
    return refuse('FAILED');
  }
}

/**
 * The customer's consent to treatment photos/videos on their record (GDPR,
 * owner decision 2026-12-10). Withdrawing stops new uploads; it does not delete
 * what is there (the page asks staff to, unless the customer agrees to keep it).
 */
export async function setMediaConsent(userId: string, consent: boolean): Promise<TreatmentActionResult> {
  const actor = await adminId();
  if (!actor) return refuse('UNAUTHORIZED');
  if (typeof userId !== 'string' || !userId || typeof consent !== 'boolean') return refuse('INVALID');
  try {
    if (!(await findCustomer(userId))) return refuse('NOT_FOUND');
    await prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { mediaConsentAt: consent ? new Date() : null } });
      await appendAuditEvent({ actorUserId: actor, action: consent ? 'CUSTOMER.MEDIA_CONSENT_GIVEN' : 'CUSTOMER.MEDIA_CONSENT_WITHDRAWN', targetType: 'User', targetId: userId }, tx);
    });
    return { success: true };
  } catch (error) {
    console.error('Saving media consent failed:', error instanceof Error ? error.name : 'unknown');
    return refuse('FAILED');
  }
}

export type CustomerRecordSummaryResult =
  | { found: false }
  | { found: true; customerId: string; last: { date: string; stylistName: string | null; serviceName: string | null; photos: number } | null };

/** The booking dialog's "Customer record" link and its one-line summary of the last visit. */
export async function getAppointmentRecordSummary(appointmentId: string): Promise<CustomerRecordSummaryResult> {
  if (!(await adminId())) return { found: false };
  if (typeof appointmentId !== 'string' || !appointmentId) return { found: false };
  try {
    const summary = await loadAppointmentRecordSummary(appointmentId);
    if (!summary) return { found: false };
    return { found: true, customerId: summary.customerId, last: summary.last && { ...summary.last, date: summary.last.date.toISOString() } };
  } catch (error) {
    console.error('Loading the customer record summary failed:', error instanceof Error ? error.name : 'unknown');
    return { found: false };
  }
}
