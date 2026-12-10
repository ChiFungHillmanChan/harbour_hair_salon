import 'server-only';
import { randomUUID } from 'node:crypto';
import type { Appointment, PaymentAttempt, Prisma, PrismaClient, Service, Stylist, User } from '@prisma/client';
import prisma from '@/app/lib/prisma';
import { isPlaceholderEmail } from '@/app/lib/walk-in-customer';
import { isBookingBetaTester } from '@/app/lib/booking-beta';
import { isRequestLapseNoticeTimely } from '@/app/lib/appointment-timing';
import { isReminderWanted } from '@/app/lib/booking-constants';
import { isRefundCountedAsReturned } from './appointment-bill';
import { prepareAppointmentEmail, sendPreparedEmail, type AppointmentEmailKind, type AppointmentEmailOptions, type PreparedEmail } from './email-service';
import { isRetiredCustomerEmailKind, isSalonEmailKind, RESCHEDULE_REQUEST_EMAIL_KINDS, type DepositOutcome, type EmailDeposit, type EmailPrice } from './email-content';
import { recordedPrice } from './pricing/recorded-price';
import { bookedTierDiscount, type EmailTierDiscount } from './email-tier';
import { DEFAULT_LOCALE, isLocale, localeOrDefault, type Locale } from '@/i18n/config';

type QueueDb = Pick<Prisma.TransactionClient, 'notificationDelivery' | 'appointment'> & Partial<Pick<Prisma.TransactionClient, 'contentTranslation' | 'siteSettings'>>;
type NotificationAppointment = Pick<Appointment, 'id' | 'date' | 'priceAtBooking' | 'durationAtBooking' | 'notificationVersion' | 'notes'>
  & Partial<Pick<Appointment, 'quoteJson' | 'notificationLocale' | 'serviceId' | 'consultationCreditPence' | 'tierAtBooking' | 'tierDiscountPence'>> & {
  user: Pick<User, 'email' | 'name'> & Partial<Pick<User, 'phone'>>;
  stylist: Pick<Stylist, 'name'>;
  service: Pick<Service, 'name' | 'duration'> & Partial<Pick<Service, 'id' | 'price' | 'isConsultation' | 'isPatchTest'>>;
  /** The booking's card deposit, when the caller knows it (services/payment-attempts.ts). */
  paymentAttempt?: Pick<PaymentAttempt, 'status' | 'amountPence'> | null;
};

/**
 * Snapshot schema 3 (current): schema 2 plus the booking's card deposit as it
 * stood when the event was queued (null = none), so an email can mention a
 * hold on the card, a deposit paid, or (with the queued `depositOutcome`) a
 * refund, a released hold or a kept deposit without a database read at send time.
 *
 * Schema 2: the service name already in the event's language, the booking's
 * frozen price with its NHS/VAT meaning, and the language itself. Schema 2
 * events carry no deposit and are delivered without deposit wording. Schema 1
 * events (queued before languages existed) carry `service.price` and no
 * locale; they are still delivered, in English, with no NHS/VAT wording added
 * after the fact.
 */
type SnapshotV3 = {
  schema: 3;
  id: string;
  date: string;
  notes: string | null;
  user: { email: string; name: string | null; phone?: string | null };
  stylist: { name: string };
  service: { name: string; duration: number };
  price: EmailPrice;
  deposit: EmailDeposit | null;
  /**
   * The consultation credit recorded on the booking (pence), and whether the
   * booked service is itself a consultation or patch test (its confirmation
   * says its fee is credited). Both optional: events queued before credit
   * existed carry neither and render exactly as they did.
   */
  consultationCreditPence?: number | null;
  isConsultation?: boolean;
  /** The customer tier discount frozen on the booking (email-tier.ts); absent before tiers. */
  tierDiscount?: EmailTierDiscount | null;
};
type SnapshotV2 = Omit<SnapshotV3, 'schema' | 'deposit'> & { schema: 2 };
type SnapshotV1 = { id: string; date: string; notes?: string | null; user: SnapshotV2['user']; stylist: SnapshotV2['stylist']; service: { name: string; price: number; duration: number } };
type NotificationPayload = {
  version: number;
  date: string;
  locale?: Locale;
  email?: PreparedEmail;
  appointment?: SnapshotV1 | SnapshotV2 | SnapshotV3;
  /**
   * `wasConfirmed`: CANCELLATION only; `depositOutcome`: CANCELLATION and
   * REQUEST_LAPSED; `holdExpired`: REQUEST_LAPSED only; `depositLocked`: RESCHEDULE and CANCELLATION;
   * `refundedPence` / `refundId`: DEPOSIT_REFUNDED only — see
   * AppointmentEmailOptions. Each is absent on mail queued before it existed,
   * which renders as it always did.
   */
  options?: {
    salonPhone?: string; oldDate?: string; requestedDate?: string; requestedAt?: string; wasConfirmed?: boolean;
    depositOutcome?: DepositOutcome; holdExpired?: boolean; depositLocked?: boolean; refundedPence?: number; refundId?: string;
    /** REQUEST_LAPSED: closed at the salon's reply deadline. SALON_REPLY_REMINDER: that deadline (ISO). */
    replyDeadline?: boolean; replyBy?: string;
  };
};

/** The customer's language for their own mail; never the language of whoever triggered the event. */
function eventLocale(kind: AppointmentEmailKind, appointment: NotificationAppointment, salonLocale: Locale): Locale {
  return isSalonEmailKind(kind) ? salonLocale : localeOrDefault(appointment.notificationLocale);
}

async function salonLocaleFrom(db: QueueDb): Promise<Locale> {
  // The salon's own alerts default to Traditional Chinese (owner decision).
  if (!db.siteSettings) return 'zh-HK';
  const settings = await db.siteSettings.findUnique({ where: { id: 'singleton' }, select: { salonNotificationLocale: true } });
  return isLocale(settings?.salonNotificationLocale) ? settings.salonNotificationLocale : 'zh-HK';
}

/** The PUBLISHED name of the booked service in `locale`, falling back to the booked (English) name. */
async function serviceNameIn(db: QueueDb, appointment: NotificationAppointment, locale: Locale): Promise<string> {
  const serviceId = appointment.serviceId ?? appointment.service.id;
  if (locale === DEFAULT_LOCALE || !serviceId || !db.contentTranslation) return appointment.service.name;
  const row = await db.contentTranslation.findUnique({
    where: { entityType_entityId_locale: { entityType: 'SERVICE', entityId: serviceId, locale } },
    select: { fieldsJson: true },
  });
  try {
    const name = row ? (JSON.parse(row.fieldsJson) as { name?: unknown }).name : null;
    return typeof name === 'string' && name.trim() ? name : appointment.service.name;
  } catch {
    return appointment.service.name;
  }
}

function emailPrice(appointment: NotificationAppointment): EmailPrice {
  const recorded = recordedPrice({ priceAtBooking: appointment.priceAtBooking, quoteJson: appointment.quoteJson ?? null });
  if (!recorded.known) return { known: false };
  return { known: true, amountPence: recorded.amountPence, priceType: recorded.priceType, vatDisplay: recorded.vatDisplay, priceNature: recorded.priceNature };
}

/** Only an amount and a state: no Square identifiers travel with the email. */
function emailDeposit(appointment: NotificationAppointment): EmailDeposit | null {
  const attempt = appointment.paymentAttempt;
  if (!attempt || !Number.isSafeInteger(attempt.amountPence) || attempt.amountPence <= 0) return null;
  return { amountPence: attempt.amountPence, status: attempt.status };
}
/** A recorded credit worth showing: a positive whole number of pence, else null. */
function emailCredit(appointment: NotificationAppointment): number | null {
  const pence = appointment.consultationCreditPence;
  return typeof pence === 'number' && Number.isSafeInteger(pence) && pence > 0 ? pence : null;
}
const LEASE_MS = 5 * 60_000;
const RETRY_WINDOW_MS = 23 * 60 * 60_000;
const MAX_ATTEMPTS = 12;

/**
 * When a booking was confirmed, as far as the outbox can tell: when its
 * earliest CONFIRMATION email was queued (staff confirming a request, or
 * entering a confirmed booking with "email the customer"). Null: none was.
 */
export async function confirmationQueuedAt(db: Pick<Prisma.TransactionClient, 'notificationDelivery'>, appointmentId: string): Promise<Date | null> {
  const first = await db.notificationDelivery.findFirst({
    where: { appointmentId, kind: 'CONFIRMATION' },
    orderBy: { createdAt: 'asc' },
    select: { createdAt: true },
  });
  return first?.createdAt ?? null;
}

/**
 * Must be called inside the appointment transaction, before it commits.
 * Returns null, writing nothing, for a walk-in placeholder address and for a
 * retired customer email (RETIRED_CUSTOMER_EMAIL_KINDS).
 */
export async function enqueueAppointmentNotification(
  db: QueueDb,
  kind: AppointmentEmailKind,
  appointment: NotificationAppointment,
  options: AppointmentEmailOptions & { requestedAt?: Date; notBefore?: Date } = {},
) {
  // Switched off by the owner (email-content.ts): no row at all.
  if (isRetiredCustomerEmailKind(kind)) return null;
  // Phone bookings have an unroutable identity, but may still alert the salon.
  if (!isSalonEmailKind(kind) && isPlaceholderEmail(appointment.user.email)) return null;
  const forRequest = RESCHEDULE_REQUEST_EMAIL_KINDS.includes(kind);
  if (forRequest && (!options.requestedAt || !options.requestedDate)) {
    throw new Error(`${kind} requires requestedDate and requestedAt`);
  }
  if (kind === 'DEPOSIT_REFUNDED' && (!options.refundId || !options.refundedPence)) throw new Error('DEPOSIT_REFUNDED requires refundId and refundedPence');
  // A replaced request is a different event: key request mail by the request.
  // A deposit refund is keyed by its refund row: one email per refund.
  const eventKey = `appointment/${appointment.id}/${appointment.notificationVersion}/${kind}${forRequest ? `/${options.requestedAt!.toISOString()}` : ''}${kind === 'DEPOSIT_REFUNDED' ? `/${options.refundId}` : ''}`;
  // Fast path avoids regenerating a date-relative subject for an existing event.
  const existing = await db.notificationDelivery.findUnique({ where: { eventKey }, select: { id: true } });
  if (existing) return existing;
  const locale = eventLocale(kind, appointment, isSalonEmailKind(kind) ? await salonLocaleFrom(db) : DEFAULT_LOCALE);
  const snapshot: SnapshotV3 = {
    schema: 3,
    id: appointment.id,
    date: appointment.date.toISOString(),
    notes: appointment.notes,
    user: { email: appointment.user.email, name: appointment.user.name, phone: appointment.user.phone },
    stylist: { name: appointment.stylist.name },
    service: { name: await serviceNameIn(db, appointment, locale), duration: appointment.durationAtBooking ?? appointment.service.duration },
    // The booking's own frozen amount, never today's price list; unknown stays unknown.
    price: emailPrice(appointment),
    deposit: emailDeposit(appointment),
    // Recorded beside the price, never inside it: the booking's own amount stays the treatment's.
    consultationCreditPence: emailCredit(appointment),
    isConsultation: Boolean(appointment.service.isConsultation || appointment.service.isPatchTest),
    // Beside the price, never inside it, like the credit: the booking's own amount stays the list price.
    tierDiscount: bookedTierDiscount(appointment),
  };
  // Saving a booking/cancellation must not depend on email configuration or rendering.
  const payload: NotificationPayload = {
    version: appointment.notificationVersion, date: appointment.date.toISOString(), locale, appointment: snapshot,
    options: {
      salonPhone: options.salonPhone, oldDate: options.oldDate?.toISOString(), requestedDate: options.requestedDate?.toISOString(),
      requestedAt: options.requestedAt?.toISOString(), wasConfirmed: options.wasConfirmed,
      depositOutcome: options.depositOutcome, holdExpired: options.holdExpired, depositLocked: options.depositLocked,
      refundedPence: options.refundedPence, refundId: options.refundId,
      replyDeadline: options.replyDeadline, replyBy: options.replyBy?.toISOString(),
    },
  };
  return db.notificationDelivery.upsert({
    where: { eventKey },
    create: { eventKey, appointmentId: appointment.id, kind, payloadJson: JSON.stringify(payload), ...(options.notBefore ? { nextAttemptAt: options.notBefore } : {}) },
    update: {},
    select: { id: true },
  });
}

async function isCurrent(db: QueueDb & Partial<Pick<Prisma.TransactionClient, 'paymentRefund'>>, appointmentId: string | null, kind: string, payload: NotificationPayload, now: Date) {
  if (!appointmentId) return false;
  const current = await db.appointment.findUnique({ where: { id: appointmentId }, select: { date: true, status: true, notificationVersion: true, rescheduleRequestedAt: true, lateCancelledAt: true, review: { select: { id: true } } } });
  if (!current) return false;
  // Money went back whatever happened to the booking since (a move, a
  // cancellation): true while that refund still counts as returned (plan §7b),
  // never once Square failed it.
  if (kind === 'DEPOSIT_REFUNDED') {
    const refundId = payload.options?.refundId;
    if (!refundId || !db.paymentRefund) return false;
    const refund = await db.paymentRefund.findUnique({ where: { id: refundId }, select: { status: true, attempt: { select: { appointmentId: true } } } });
    return refund !== null && refund.attempt.appointmentId === appointmentId && isRefundCountedAsReturned(refund.status);
  }
  if (current.notificationVersion !== payload.version || current.date.toISOString() !== payload.date) return false;
  const thisRequestOpen = Boolean(payload.options?.requestedAt) && current.rescheduleRequestedAt?.toISOString() === payload.options?.requestedAt;
  switch (kind) {
    case 'CANCELLATION': return current.status === 'CANCELLED';
    // A booking request closed unanswered (pending-request-lapse.ts); the
    // version/date match above drops it if anything changed since, and mail
    // held back (sending switched off) is dropped once it would arrive too late.
    case 'REQUEST_LAPSED': return current.status === 'CANCELLED' && isRequestLapseNoticeTimely(current.date, now);
    // Cancelled by the late-arrival rule and not restored; mail held back while
    // sending was switched off is dropped once it would arrive a day late.
    case 'LATE_CANCELLED': return current.status === 'CANCELLED' && current.lateCancelledAt !== null
      && now.getTime() - current.date.getTime() <= 24 * 3_600_000;
    case 'REQUEST_RECEIVED':
    case 'SALON_ALERT': return current.status === 'PENDING' && current.date > now;
    // Still unanswered and still answerable (pending-reply-deadline.ts).
    case 'SALON_REPLY_REMINDER': return current.status === 'PENDING' && current.date > now
      && Boolean(payload.options?.replyBy) && new Date(payload.options!.replyBy!) > now;
    case 'CONFIRMATION':
    case 'RESCHEDULE': return current.status === 'CONFIRMED' && current.date > now;
    // Only for a booking confirmed REMINDER_MIN_CONFIRMED_AHEAD_HOURS or more
    // before its start (owner decision 2026-10-18): re-checked here, so a
    // reminder queued before the rule, or before a move, obeys it too.
    case 'REMINDER': return current.status === 'CONFIRMED' && current.date > now
      && isReminderWanted(current.date, await confirmationQueuedAt(db, appointmentId));
    case 'REVIEW_REQUEST': return ['CONFIRMED', 'COMPLETED'].includes(current.status) && current.date < now && !current.review;
    // Mail about an open request goes only while that same request is open.
    case 'RESCHEDULE_REQUEST_RECEIVED':
    case 'SALON_RESCHEDULE_ALERT':
      return current.status === 'CONFIRMED' && thisRequestOpen && new Date(payload.options!.requestedDate!) > now;
    // Mail about a closed request goes only while the original booking stands.
    case 'RESCHEDULE_DECLINED':
    case 'RESCHEDULE_LAPSED':
      return current.status === 'CONFIRMED' && !thisRequestOpen && current.date > now;
    default: return false;
  }
}

/**
 * Beta booking (lib/booking-beta.ts): whether this appointment's customer is
 * on the beta list in Admin → Settings, read from the live row. The list is
 * read first, so an empty one costs a single query.
 */
async function isBetaTesterAppointment(db: PrismaClient, appointmentId: string): Promise<boolean> {
  const settings = await db.siteSettings.findUnique({ where: { id: 'singleton' }, select: { bookingBetaEmails: true } });
  if (!settings?.bookingBetaEmails.trim()) return false;
  const appointment = await db.appointment.findUnique({ where: { id: appointmentId }, select: { user: { select: { email: true } } } });
  return isBookingBetaTester(appointment?.user.email, settings.bookingBetaEmails);
}

export async function dispatchPendingNotifications(options: { db?: PrismaClient; now?: Date; limit?: number; budgetMs?: number; appointmentId?: string } = {}) {
  const result = { sent: 0, failed: 0, skipped: 0, deferred: 0 };
  // Immediate actions and scheduled workers share the same delivery switch.
  // Preserve queued events while disabled so valid ones can resume later.
  // Beta booking is the one exception: with the switch off, a call scoped to
  // ONE appointment (dispatchAppointmentNotifications) still delivers that
  // appointment's mail — the customer's and the salon's alert — when its
  // customer is a beta tester. Every other customer stays email-free, and an
  // unscoped call (the crons, Admin → Operations) returns here before any
  // database access, exactly as before.
  if (process.env.NOTIFICATIONS_ENABLED !== 'true') {
    if (!options.appointmentId) return result;
    if (!(await isBetaTesterAppointment(options.db ?? prisma, options.appointmentId))) return result;
  }
  const db = options.db ?? prisma;
  const now = options.now ?? new Date();
  const started = Date.now();
  const budgetMs = options.budgetMs ?? 40_000;
  const eligible: Prisma.NotificationDeliveryWhereInput = {
    ...(options.appointmentId ? { appointmentId: options.appointmentId } : {}),
    OR: [{ status: 'PENDING', nextAttemptAt: { lte: now } }, { status: 'PROCESSING', lockedAt: { lt: new Date(now.getTime() - LEASE_MS) } }],
  };
  const rows = await db.notificationDelivery.findMany({ where: eligible, orderBy: { createdAt: 'asc' }, take: options.limit ?? 20, select: { id: true, firstAttemptAt: true } });
  for (const candidate of rows) {
    // Reserve a complete HTTP timeout plus persistence time before starting.
    if (Date.now() - started + 12_000 > budgetMs) { result.deferred++; continue; }
    const lockToken = randomUUID();
    const claim = await db.notificationDelivery.updateMany({ where: { id: candidate.id, ...eligible }, data: { status: 'PROCESSING', lockedAt: now, lockToken, firstAttemptAt: candidate.firstAttemptAt ?? now, attempts: { increment: 1 } } });
    if (claim.count !== 1) continue;
    const row = await db.notificationDelivery.findUnique({ where: { id: candidate.id } });
    if (!row || row.lockToken !== lockToken) continue;
    const finish = (data: Prisma.NotificationDeliveryUpdateManyMutationInput) => db.notificationDelivery.updateMany({ where: { id: row.id, lockToken }, data: { ...data, lockToken: null, lockedAt: null } });
    try {
      // A customer email retired after it was queued (RETIRED_CUSTOMER_EMAIL_KINDS): never sent.
      if (isRetiredCustomerEmailKind(row.kind)) {
        await finish({ status: 'SKIPPED', lastError: null, payloadJson: '{}' });
        result.skipped++;
        continue;
      }
      // An unknown outcome must not resend after Resend's 24-hour key retention.
      if (row.attempts > 1 && row.firstAttemptAt && now.getTime() - row.firstAttemptAt.getTime() >= RETRY_WINDOW_MS) {
        await finish({ status: 'FAILED', lastError: 'Retry window expired. Check provider delivery logs before any manual resend.' });
        result.failed++;
        continue;
      }
      const payload = JSON.parse(row.payloadJson) as NotificationPayload;
      const placeholderRecipient = payload.email
        ? isPlaceholderEmail(payload.email.to)
        : !isSalonEmailKind(row.kind as AppointmentEmailKind) && isPlaceholderEmail(payload.appointment?.user.email);
      if (placeholderRecipient || !Number.isInteger(payload.version) || !(await isCurrent(db, row.appointmentId, row.kind, payload, now))) {
        await finish({ status: 'SKIPPED', lastError: null, payloadJson: '{}' });
        result.skipped++;
        continue;
      }
      if (!payload.email) {
        if (!payload.appointment) throw new Error('Notification snapshot is missing');
        payload.email = await prepareAppointmentEmail(
          row.kind as AppointmentEmailKind,
          { ...payload.appointment, date: new Date(payload.appointment.date) },
          // `sequence`: the version this event was queued at orders the customer's calendar file updates.
          { ...payload.options, oldDate: payload.options?.oldDate ? new Date(payload.options.oldDate) : undefined, requestedDate: payload.options?.requestedDate ? new Date(payload.options.requestedDate) : undefined, replyBy: payload.options?.replyBy ? new Date(payload.options.replyBy) : undefined, now, sequence: payload.version },
          // Schema-1 events have no language: English, as they were written.
          localeOrDefault(payload.locale),
        );
        // Persist the exact request before transmission so ambiguous retries stay identical.
        const saved = await db.notificationDelivery.updateMany({ where: { id: row.id, lockToken }, data: { payloadJson: JSON.stringify(payload) } });
        if (saved.count !== 1) continue;
      }
      // Rendering/persisting the body may overlap a cancellation or reschedule.
      // Recheck after that work, immediately before contacting the provider.
      if (!(await isCurrent(db, row.appointmentId, row.kind, payload, options.now ?? new Date()))) {
        await finish({ status: 'SKIPPED', lastError: null, payloadJson: '{}' });
        result.skipped++;
        continue;
      }
      await sendPreparedEmail(payload.email, row.eventKey);
      await db.$transaction(async (tx) => {
        const marked = await tx.notificationDelivery.updateMany({ where: { id: row.id, lockToken }, data: { status: 'SENT', sentAt: new Date(), lastError: null, lockedAt: null, lockToken: null, payloadJson: '{}' } });
        if (marked.count === 1 && row.appointmentId && ['REMINDER', 'REVIEW_REQUEST'].includes(row.kind)) {
          await tx.appointment.updateMany({ where: { id: row.appointmentId, date: new Date(payload.date), notificationVersion: payload.version }, data: row.kind === 'REMINDER' ? { reminderSent: true } : { reviewRequestSent: true } });
        }
      });
      result.sent++;
    } catch {
      const exhausted = row.attempts >= MAX_ATTEMPTS;
      await finish({ status: exhausted ? 'FAILED' : 'PENDING', nextAttemptAt: new Date(now.getTime() + Math.min(30 * 60_000, 60_000 * 2 ** Math.min(row.attempts, 10))), lastError: exhausted ? 'Delivery failed repeatedly. Check the email provider and sender configuration.' : 'Delivery failed. A retry is scheduled; check provider status and sender configuration.' });
      result.failed++;
    }
  }
  return result;
}

/** Only notification delivery failure is swallowed; transactional enqueue failure is not. */
export async function dispatchAppointmentNotifications(appointmentId: string) {
  try { return await dispatchPendingNotifications({ appointmentId, limit: 4, budgetMs: 30_000 }); }
  catch { console.error('Notification worker could not process the committed appointment. The scheduled worker will retry.'); }
}
