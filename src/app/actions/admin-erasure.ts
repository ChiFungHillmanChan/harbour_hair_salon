'use server';

import { randomBytes } from 'node:crypto';
import { revalidatePath } from 'next/cache';
import { Resend } from 'resend';
import { appendAuditEvent } from '@/app/lib/audit';
import { ERASED_CUSTOMER_NAME, erasedEmailFor, erasureConfirmed, isErasedEmail } from '@/app/lib/customer-erasure';
import { hashPassword } from '@/app/lib/password';
import { verifySession } from '@/app/lib/session';
import { withinTimeout } from '@/app/lib/within-timeout';
import { runSerializableWithRetry } from '@/app/services/booking-service';
import { scheduleGoogleCalendarPush } from '@/app/services/stylist-ical-cache';
import { purgeCustomerMediaObjects } from '@/app/services/treatment-media-purge';
import { revalidateAllLocales } from '@/i18n/revalidate';
import { getActionT } from '@/i18n/request';

export type EraseCustomerResult = { success: true; message: string } | { success: false; error: string };

type Refusal = 'NOT_FOUND' | 'ERASE_ADMIN' | 'ALREADY_ERASED' | 'CONFIRMATION_MISMATCH' | 'HAS_UPCOMING';
type Outcome = { refused: Refusal; count?: number } | { erasedEmail: string; appointmentIds: string[] };
type Tx = Parameters<Parameters<typeof runSerializableWithRetry>[0]>[0];

/** Every reason to refuse, read inside a transaction; otherwise the address on the account. */
async function refusalFor(tx: Tx, userId: string, confirmation: string, now: Date): Promise<{ refused: Refusal; count?: number } | { email: string }> {
  const user = await tx.user.findUnique({ where: { id: userId }, select: { id: true, email: true, role: true } });
  if (!user) return { refused: 'NOT_FOUND' };
  if (user.role !== 'USER') return { refused: 'ERASE_ADMIN' };
  if (isErasedEmail(user.email)) return { refused: 'ALREADY_ERASED' };
  if (!erasureConfirmed(confirmation, user.email)) return { refused: 'CONFIRMATION_MISMATCH' };
  const upcoming = await tx.appointment.count({ where: { userId, status: { in: ['PENDING', 'CONFIRMED'] }, date: { gt: now } } });
  if (upcoming > 0) return { refused: 'HAS_UPCOMING', count: upcoming };
  return { email: user.email };
}

/** The account changed between the read and the anonymising write. */
class ErasureRaced extends Error {}

/**
 * Honour a customer's erasure request (UK GDPR art. 17) from Admin -> Users.
 * Procedure, and what is kept and why: docs/data-erasure.md.
 *
 * The User row itself stays — deleting it would cascade away the appointment
 * history the salon must keep as business records — but everything that
 * identifies the person goes, in one transaction: name, email (moved to an
 * undeliverable address, so nothing is ever mailed to it again), phone,
 * password (replaced by a hash of a secret nobody holds), verification,
 * language, MFA material, every session (version bump), linked Google
 * sign-in, reset links, the free-text notes on their bookings and every copy
 * of them held in the notification outbox. Their reviews are deleted: the
 * privacy notice keeps a review only while the account is open, and its text
 * (with the visit's date, service and stylist) can identify the person.
 * Their bookings' copies in the salon's Google Calendar are re-rendered with
 * the anonymised name (marked in the transaction, pushed after it).
 * Treatment records, their photos and videos, the long-term notes and the
 * photo consent go too (plan §4): the files are deleted from storage before
 * the transaction, and if any is not, nothing is erased.
 *
 * Refused for administrators, for the acting admin, and while the customer has
 * an upcoming PENDING/CONFIRMED booking (staff cancel those first, so no
 * appointment is left without a way to reach the customer). The typed
 * confirmation is their address, or ERASE when they never gave one.
 */
export async function eraseCustomerData(userId: string, confirmation: string): Promise<EraseCustomerResult> {
  const t = await getActionT('adminOps');
  const refuse = (code: string, params?: { count: number }): EraseCustomerResult =>
    ({ success: false, error: t.dynamic(`users.erasure.errors.${code}`, params, t('users.erasure.errors.FAILED')) });
  const session = await verifySession();
  if (session.role !== 'ADMIN') return refuse('UNAUTHORIZED');
  if (typeof userId !== 'string' || !userId || typeof confirmation !== 'string' || !confirmation.trim()) return refuse('INVALID');
  if (userId === session.userId) return refuse('ERASE_SELF');

  const now = new Date();
  // Treatment photos and videos live in object storage, outside any database
  // transaction: delete every file first, and only once the request would
  // otherwise go ahead (so a refused or mistyped request deletes nothing).
  // If storage does not confirm every file, nothing is erased and the admin
  // tries again: a file is never left behind without its row (plan §4).
  let purgedKeys: Set<string>;
  try {
    const check = await runSerializableWithRetry((tx) => refusalFor(tx, userId, confirmation, now));
    if ('refused' in check) return refuse(check.refused, check.count === undefined ? undefined : { count: check.count });
    const purge = await purgeCustomerMediaObjects(userId);
    if (!purge.ok) {
      const tm = await getActionT('customerRecords');
      if (purge.reason === 'UPLOAD_IN_PROGRESS') return { success: false, error: tm('erasure.uploadInProgress') };
      return { success: false, error: purge.reason === 'STORAGE_NOT_CONFIGURED' ? tm('erasure.storageMissing') : tm('erasure.mediaFailed', { failed: purge.failed, total: purge.total }) };
    }
    purgedKeys = new Set(purge.keys);
  } catch (error) {
    console.error('Customer erasure failed:', error instanceof Error ? error.name : 'unknown');
    return refuse('FAILED');
  }

  // bcrypt is slow: prepare the unusable replacement before the transaction.
  const unusablePassword = await hashPassword(randomBytes(32).toString('base64url'));
  let outcome: Outcome;
  try {
    outcome = await runSerializableWithRetry(async (tx): Promise<Outcome> => {
      const check = await refusalFor(tx, userId, confirmation, now);
      if ('refused' in check) return check;
      const user = { email: check.email };
      // Treatment records and photos go: the files were deleted from storage
      // above. A file added since then (its row unknown to that deletion)
      // stops the erasure, so no stored file is ever left without its row.
      const recordIds = (await tx.treatmentRecord.findMany({ where: { userId }, select: { id: true } })).map((row) => row.id);
      const mediaKeys = recordIds.length ? (await tx.treatmentMedia.findMany({ where: { recordId: { in: recordIds } }, select: { storageKey: true } })).map((row) => row.storageKey) : [];
      if (mediaKeys.some((key) => !purgedKeys.has(key))) throw new ErasureRaced();

      const anonymised = await tx.user.updateMany({
        where: { id: userId, role: 'USER', email: user.email },
        data: {
          name: ERASED_CUSTOMER_NAME,
          email: erasedEmailFor(userId),
          phone: null,
          password: unusablePassword,
          emailVerifiedAt: null,
          preferredLocale: null,
          sessionVersion: { increment: 1 },
          mfaSecretEncrypted: null,
          mfaEnabledAt: null,
          mfaLastUsedStep: null,
          mfaRecoveryCodesJson: '[]',
          mfaPendingSecretEncrypted: null,
          mfaPendingExpiresAt: null,
          customerNotes: null,
          mediaConsentAt: null,
        },
      });
      if (anonymised.count !== 1) throw new ErasureRaced();
      const linkedAccounts = await tx.oAuthAccount.deleteMany({ where: { userId } });
      // Email-verification links are signed tokens bound to the old address
      // (lib/email-verification.ts), so the address change above voids them.
      const resetLinks = await tx.passwordResetToken.deleteMany({ where: { userId } });

      // Appointments are business records and stay; their free text does not.
      const appointmentIds = (await tx.appointment.findMany({ where: { userId }, select: { id: true } })).map((row) => row.id);
      await tx.appointment.updateMany({ where: { userId }, data: { notes: null, notificationLocale: null } });
      let notifications = 0;
      if (appointmentIds.length > 0) {
        // Unsent mail never goes out: SKIPPED is never picked up again, and a
        // worker holding the lease loses it (its later writes match no row).
        const stopped = await tx.notificationDelivery.updateMany({
          where: { appointmentId: { in: appointmentIds }, status: { in: ['PENDING', 'PROCESSING'] } },
          data: { status: 'SKIPPED', payloadJson: '{}', lockedAt: null, lockToken: null, lastError: 'Customer data erased; never sent.' },
        });
        // Sent and failed history keeps its status for the delivery log, minus the personal copy.
        const redacted = await tx.notificationDelivery.updateMany({
          where: { appointmentId: { in: appointmentIds }, payloadJson: { not: '{}' } },
          data: { payloadJson: '{}' },
        });
        notifications = stopped.count + redacted.count;
        // Their copies in the salon's Google Calendar carry the name and phone: mark each live one
        // for re-rendering here, with the anonymisation. The push scheduled after the commit
        // re-renders them; if it fails or never runs, the next calendar sync finds them owed.
        await tx.googleCalendarEvent.updateMany({ where: { appointmentId: { in: appointmentIds }, removed: false }, data: { syncedHash: null } });
      }
      // Published reviews go with the account (privacy notice: kept while the account is open).
      const reviews = (await tx.review.deleteMany({ where: { userId } })).count;
      // Their media rows go with the records (cascade); the files are already gone.
      const treatmentRecords = recordIds.length ? (await tx.treatmentRecord.deleteMany({ where: { userId } })).count : 0;
      // Counts only: the audit trail must not become a copy of what was erased.
      await appendAuditEvent({
        actorUserId: session.userId, action: 'USER.ERASED', targetType: 'User', targetId: userId,
        metadata: { appointments: appointmentIds.length, notifications, linkedAccounts: linkedAccounts.count, resetLinks: resetLinks.count, reviews, treatmentRecords, mediaFiles: mediaKeys.length },
      }, tx);
      return { erasedEmail: user.email, appointmentIds };
    });
  } catch (error) {
    if (error instanceof ErasureRaced) return refuse('CHANGED');
    console.error('Customer erasure failed:', error instanceof Error ? error.name : 'unknown');
    return refuse('FAILED');
  }
  if ('refused' in outcome) return refuse(outcome.refused, outcome.count === undefined ? undefined : { count: outcome.count });

  revalidateAllLocales(revalidatePath, '/admin/users');
  revalidateAllLocales(revalidatePath, '/admin/customers');
  revalidateAllLocales(revalidatePath, '/admin');
  revalidateAllLocales(revalidatePath, '/admin/reviews');
  // The public reviews page names review authors.
  revalidateAllLocales(revalidatePath, '/reviews');
  // The salon's Google Calendar holds a copy of each booking with the customer's
  // name and phone: re-render them all now, by id so it reaches past the push's
  // 7-day window (spec §9). Nothing while the sync is off; the rows marked above
  // keep them owed until a push succeeds.
  scheduleGoogleCalendarPush(outcome.appointmentIds);

  const marketing = await removeFromMarketingAudience(outcome.erasedEmail);
  return marketing === 'failed'
    ? { success: true, message: t('users.erasure.doneMarketingManual', { email: outcome.erasedEmail }) }
    : { success: true, message: t('users.erasure.done') };
}

/**
 * The marketing list lives in a Resend audience, not in our database. Best
 * effort, after the erasure has committed: a failure only asks the admin to
 * remove the address by hand. No audience configured means no list to clean.
 * The SDK has no time limit of its own, so a provider that stops answering is
 * given up on after 10 seconds, like an email send (review 2026-10-24).
 */
const RESEND_CONTACT_TIMEOUT_MS = 10_000;

async function removeFromMarketingAudience(email: string): Promise<'removed' | 'not-configured' | 'failed'> {
  const apiKey = process.env.RESEND_API_KEY?.trim();
  const audienceId = process.env.RESEND_AUDIENCE_ID?.trim();
  if (!apiKey || !audienceId) return 'not-configured';
  try {
    const { error } = await withinTimeout(new Resend(apiKey).contacts.remove({ email, audienceId }), RESEND_CONTACT_TIMEOUT_MS);
    // Never on the list (or already removed): nothing to erase there.
    if (!error || error.statusCode === 404 || /not.?found|does not exist|could not find/i.test(error.message ?? '')) return 'removed';
    console.error('Removing an erased customer from the marketing audience failed:', error.statusCode ?? 'unknown');
    return 'failed';
  } catch (error) {
    console.error('Removing an erased customer from the marketing audience failed:', error instanceof Error ? error.name : 'unknown');
    return 'failed';
  }
}
