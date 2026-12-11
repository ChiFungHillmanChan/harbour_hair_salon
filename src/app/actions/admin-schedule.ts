'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import { randomUUID } from 'node:crypto';
import { after } from 'next/server';
import { invalidateStylistIcalFeed } from '@/app/services/stylist-ical-cache';
import type { Prisma, User } from '@prisma/client';
import prisma, { getDatabaseProvider } from '@/app/lib/prisma';
import { verifySession } from '@/app/lib/session';
import { runSerializableWithRetry } from '@/app/services/booking-service';
import { describeAdminMoveClashes, type MoveClash } from '@/app/services/admin-move-clashes';
import {
  enqueueAppointmentNotification,
  dispatchAppointmentNotifications,
} from '@/app/services/notification-outbox-service';
import {
  changedTreatwellSyncStatus,
  getTreatwellApiConfiguration,
  initialTreatwellSyncStatus,
} from '@/app/services/treatwell-api';
import { quoteForNewBooking } from '@/app/services/pricing/quote-service';
import { quoteMatches, serializeQuote, type PriceQuote } from '@/app/services/pricing/quote';
import { readCustomerTier, tierSnapshot, withTierFrom } from '@/app/services/pricing/tier-quote';
import { isCustomerTier } from '@/app/lib/customer-tier';
import { penceToDecimalString } from '@/app/services/pricing/money';
import { recordedPrice } from '@/app/services/pricing/recorded-price';
import { capturedDepositPence, findApplicableConsultationCredit } from '@/app/services/consultation-credit';
import { getActionLocale } from '@/i18n/request';
import { isLocale, type Locale } from '@/i18n/config';
import { revalidateAllLocales } from '@/i18n/revalidate';
import { ERASED_EMAIL_DOMAIN, PLACEHOLDER_EMAIL_DOMAIN, isPlaceholderEmail, placeholderEmailFor } from '@/app/lib/walk-in-customer';
import { isErasedEmail } from '@/app/lib/customer-erasure';
import { resolveSalonDateTime, salonDateKey, SALON_DATE_RE, SALON_TIME_RE } from '@/app/services/salon-time';
import { MIN_DURATION_MINUTES } from '@/app/lib/calendar-geometry';
import { isArrivalWindowOpen } from '@/app/lib/late-arrival';
import { BookingError, bookingErrorText, describeBookingError, type BookingErrorCode } from '@/app/services/booking-errors';

/** Every admin write on this board answers to the same gate. */
async function requireAdmin(locale: Locale): Promise<string | null> {
  const session = await verifySession();
  return session.role === 'ADMIN' ? null : bookingErrorText(locale, 'NOT_AUTHORISED');
}

/**
 * Zod issues on this board carry a message CODE (e.g. 'CHOOSE_SERVICE'), so the
 * text is chosen in the admin's language here — never matched from English.
 */
function issueText(locale: Locale, issue: { message: string } | undefined): string {
  const code = issue?.message;
  return code && /^[A-Z_]+$/.test(code) ? bookingErrorText(locale, code as BookingErrorCode) : bookingErrorText(locale, 'INVALID_REQUEST');
}

/** The part of a new quote the board shows before an admin confirms a service change. */
export type AdminQuote = Pick<PriceQuote, 'serviceId' | 'priceVersion' | 'amountPence' | 'priceType' | 'vatDisplay' | 'priceNature'>;

class AdminPriceChanged extends BookingError {
  constructor(readonly quote: PriceQuote) {
    super('PRICE_CHANGED');
  }
}

const expectedQuoteSchema = z.object({
  serviceId: z.string().min(1),
  priceVersion: z.number().int().min(0),
  amountPence: z.number().int().min(0),
});

const moveSchema = z.object({
  appointmentId: z.string().min(1),
  dateStr: z.string().regex(SALON_DATE_RE, 'INVALID_DATE_TIME'),
  time: z.string().regex(SALON_TIME_RE, 'INVALID_DATE_TIME'),
  durationMin: z.number().int().min(MIN_DURATION_MINUTES).max(12 * 60),
  stylistId: z.string().min(1),
  overrideClashes: z.boolean(),
  expectedUpdatedAt: z.string().min(1),
});

/**
 * An edit is a move plus the fields a drag cannot express. Everything optional
 * here is left untouched when omitted, so the drag path keeps its exact shape.
 */
const editSchema = moveSchema.extend({
  serviceId: z.string().min(1).optional(),
  notes: z.string().max(1000).optional(),
  /**
   * The new service's price as the dialog showed it. A service change is only
   * written against the price the admin saw; if it moved, the board gets the
   * new quote back to confirm instead.
   */
  expectedQuote: expectedQuoteSchema.optional(),
  /**
   * The dialog's "Consultation credit — deduct from this booking" box. Ticked:
   * the credit is looked up again here (never an amount from the browser);
   * unticked: cleared. Omitted (a drag): the recorded credit stays as it is,
   * unless the service changes.
   */
  applyConsultationCredit: z.boolean().optional(),
});

export type MoveAppointmentInput = z.infer<typeof moveSchema>;
export type EditAppointmentInput = z.infer<typeof editSchema>;

export type MoveAppointmentResult =
  | { success: true }
  | { success: false; error: string; quote?: AdminQuote }
  | { success: false; clashes: MoveClash[] };

/** The two columns that record a consultation credit on a booking (spec §2.1). */
type ConsultationCreditColumns = { consultationCreditFromId: string | null; consultationCreditPence: number | null };

const NO_CONSULTATION_CREDIT: ConsultationCreditColumns = { consultationCreditFromId: null, consultationCreditPence: null };

/**
 * The consultation credit a booking records, read inside the booking's own
 * Serializable transaction. A second booking racing for the same consultation
 * conflicts with this read, is retried by runSerializableWithRetry, and then
 * finds the credit used.
 */
async function consultationCreditColumns(
  tx: Prisma.TransactionClient,
  input: Parameters<typeof findApplicableConsultationCredit>[1],
): Promise<ConsultationCreditColumns> {
  const credit = await findApplicableConsultationCredit(tx, input);
  return credit ? { consultationCreditFromId: credit.fromAppointmentId, consultationCreditPence: credit.amountPence } : NO_CONSULTATION_CREDIT;
}

function toAdminQuote(quote: PriceQuote): AdminQuote {
  const { serviceId, priceVersion, amountPence, priceType, vatDisplay, priceNature } = quote;
  return { serviceId, priceVersion, amountPence, priceType, vatDisplay, priceNature };
}

/**
 * Move, resize, restyle or re-service an appointment from the admin board.
 *
 * Differs from the customer reschedule path (actions/booking.ts) in four ways,
 * all deliberate:
 *
 *  - It can change the DURATION, the STYLIST, the DAY and the SERVICE, not just
 *    the start time.
 *  - Clashes warn instead of refusing. `overrideClashes` lets the salon
 *    deliberately double-book — a blow-dry during colour processing time is
 *    normal practice — but only after being told exactly what it collides with.
 *  - The 24-hour policy does NOT apply. That rule exists to stop *customers*
 *    rearranging same-day work; applying it here would block the exact case this
 *    feature is for, an appointment over-running today.
 *  - `assertOnlineBookingReady` is NOT called. That gate closes *online* booking
 *    when an external calendar feed goes stale; an admin standing in the salon
 *    must still be able to fix today's board.
 */
export async function editAppointmentByAdmin(input: EditAppointmentInput): Promise<MoveAppointmentResult> {
  const locale = await getActionLocale();
  const unauthorised = await requireAdmin(locale);
  if (unauthorised) return { success: false, error: unauthorised };

  const parsed = editSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: issueText(locale, parsed.error.issues[0]) };
  }
  const { appointmentId, dateStr, time, durationMin, stylistId, overrideClashes, expectedUpdatedAt, serviceId, notes, expectedQuote, applyConsultationCredit } = parsed.data;

  const salon = resolveSalonDateTime(dateStr, time);
  const newDate = salon.utc;
  if (Number.isNaN(newDate.getTime())) {
    return { success: false, error: bookingErrorText(locale, 'INVALID_DATE_TIME') };
  }

  try {
    const outcome = await runSerializableWithRetry(async (tx) => {
      const current = await tx.appointment.findUnique({
        where: { id: appointmentId },
        include: {
          user: { select: { email: true, name: true, phone: true } },
          stylist: { select: { name: true, treatwellExternalId: true } },
          service: { select: { id: true, name: true, price: true, duration: true, requiresPatchTest: true, requiresConsultation: true, treatwellExternalId: true } },
          // A deposit already taken caps the consultation credit (consultation-credit.ts creditFor).
          paymentAttempt: { select: { status: true, amountPence: true } },
        },
      });
      if (!current) throw new BookingError('APPOINTMENT_NOT_FOUND');
      if (current.status === 'CANCELLED') {
        throw new BookingError('CANCELLED_CANNOT_MOVE');
      }

      // A swapped service brings its own patch-test rule and its own price, so
      // resolve it before the clash scan rather than after. Changing to another
      // service/option is a NEW price: quoted by the same rules as any new
      // booking (bookable options only, no discounts), and written only if it
      // is the price the admin was shown. Moving, resizing or restyling alone
      // never touches the recorded price.
      const serviceChanged = Boolean(serviceId) && serviceId !== current.serviceId;
      let newQuote: PriceQuote | null = null;
      let service: { id: string; requiresPatchTest: boolean; requiresConsultation: boolean; treatwellExternalId: string | null } = current.service;
      if (serviceChanged) {
        const quoted = await quoteForNewBooking(tx, serviceId!, 'ADMIN');
        if (!quoteMatches(quoted.quote, expectedQuote)) throw new AdminPriceChanged(quoted.quote);
        // The tier the booking was made at, never today's (owner decision
        // 2026-12-10): a new service is discounted as the booking was. A
        // booking from before tiers keeps none.
        newQuote = isCustomerTier(current.tierAtBooking) ? await withTierFrom(tx, quoted.quote, current.tierAtBooking, quoted.service) : quoted.quote;
        service = quoted.service;
      }

      // Always inside the transaction, on both paths: `overrideClashes` decides
      // whether a clash ABORTS the write, never whether the write is checked
      // against the same snapshot it commits against.
      const clashes = await describeAdminMoveClashes(tx, {
        appointmentId,
        stylistId,
        start: newDate,
        durationMin,
        userId: current.userId,
        requiresPatchTest: service.requiresPatchTest,
      });
      if (clashes.length > 0 && !overrideClashes) {
        return { kind: 'clashes' as const, clashes };
      }

      // The consultation credit (spec §2.3). A ticked box re-checks it at the
      // new start and price, the booking's own use of it aside. Unticking, a
      // service that needs no consultation, or a service change without the
      // box clears it. A move (no box at all) leaves it as recorded: null.
      let credit: ConsultationCreditColumns | null = null;
      if (applyConsultationCredit && service.requiresConsultation) {
        const recorded = recordedPrice(current);
        credit = await consultationCreditColumns(tx, {
          userId: current.userId,
          at: newDate,
          // What the customer pays for it: after the booking's tier discount.
          treatmentPricePence: newQuote ? newQuote.tier?.payablePence ?? newQuote.amountPence : recorded.known ? recorded.amountPence - (current.tierDiscountPence ?? 0) : null,
          // Never more than a taken deposit leaves of the price.
          capturedDepositPence: capturedDepositPence(current.paymentAttempt),
          excludeAppointmentId: appointmentId,
          // Keep the consultation it already records while that still qualifies.
          preferAppointmentId: current.consultationCreditFromId ?? undefined,
        });
      } else if (applyConsultationCredit !== undefined || serviceChanged) {
        credit = NO_CONSULTATION_CREDIT;
      }

      const oldDate = current.date;
      const startMoved = oldDate.getTime() !== newDate.getTime();
      const stylistChanged = current.stylistId !== stylistId;
      // An arrival belongs to the visit's time: moved to a start whose arrival
      // window is closed, it no longer holds (the late-arrival rule may then
      // reach the booking at its new time). Within the window the customer is
      // still here; so is one whose OLD window is open right now (they are in
      // the salon) when the push stays on the same salon day.
      const moveNow = new Date();
      const arrivalLapses = startMoved && Boolean(current.arrivedAt)
        && !isArrivalWindowOpen(newDate, durationMin, moveNow)
        && !(isArrivalWindowOpen(oldDate, current.durationAtBooking ?? current.service.duration, moveNow)
          && salonDateKey(oldDate) === salonDateKey(newDate));
      // The customer's open request this edit closes, so their email can say so.
      const closedRequestDate = (startMoved || stylistChanged) && current.rescheduleRequestedAt ? current.rescheduleRequestedDate : null;

      const treatwellApi = getTreatwellApiConfiguration();
      const treatwellSyncStatus = changedTreatwellSyncStatus({
        apiReady: treatwellApi.enabled && treatwellApi.configured,
        treatwellBookingId: current.treatwellBookingId,
        stylistExternalId: current.stylist.treatwellExternalId,
        serviceExternalId: service.treatwellExternalId,
      });

      // Optimistic guard. The board reloads every 60 seconds, so two admins can
      // easily be dragging the same block; this turns that into an explicit
      // "refresh and try again" instead of a silent overwrite.
      const changed = await tx.appointment.updateMany({
        where: { id: appointmentId, updatedAt: new Date(expectedUpdatedAt) },
        data: {
          date: newDate,
          durationAtBooking: durationMin,
          stylistId,
          ...(newQuote
            ? {
                serviceId: service.id,
                // Re-freeze the price against the new service, exactly as the
                // booking path does — otherwise the diary shows one service and
                // the payroll/reporting figures still charge for the old one.
                priceAtBooking: penceToDecimalString(newQuote.amountPence),
                quoteJson: serializeQuote(newQuote),
                ...tierSnapshot(newQuote),
              }
            : {}),
          ...(notes === undefined ? {} : { notes: notes.trim() || null }),
          ...(credit ?? {}),
          // A reminder already sent describes the OLD time.
          ...(startMoved ? { reminderSent: false } : {}),
          ...(arrivalLapses ? { arrivedAt: null } : {}),
          // Staff have moved it themselves: a customer's pending request is moot.
          ...((startMoved || stylistChanged) ? { rescheduleRequestedDate: null, rescheduleRequestedAt: null } : {}),
          treatwellSyncStatus,
          treatwellSyncError: null,
          // A silent resize must not cancel an outstanding confirmation or
          // reminder; only a change to the customer's plans creates a version.
          ...((startMoved || stylistChanged || serviceChanged) ? { notificationVersion: { increment: 1 } } : {}),
        },
      });
      if (changed.count !== 1) throw new BookingError('STALE');
      // A staff-edited bill line for the old service goes with it: the bill
      // prices the new service from priceAtBooking again (appointment-bill.ts).
      if (newQuote) await tx.appointmentItem.updateMany({ where: { appointmentId, kind: 'BOOKED', removedAt: null }, data: { removedAt: new Date() } });

      // Only a changed arrival time, stylist or service is news to the customer.
      // A pure resize or a note edit leaves their plans untouched, so it stays
      // silent — as does a walk-in with no real address to mail.
      const notifiable = (startMoved || stylistChanged || serviceChanged)
        && ['CONFIRMED', 'PENDING'].includes(current.status)
        && !isPlaceholderEmail(current.user.email);
      if (notifiable) {
        const updated = await tx.appointment.findUnique({
          where: { id: appointmentId },
          include: {
            user: { select: { email: true, name: true, phone: true } },
            stylist: { select: { name: true } },
            service: { select: { name: true, price: true, duration: true, isConsultation: true, isPatchTest: true } },
            // A fresh receipt still mentions the request's card hold.
            paymentAttempt: { select: { status: true, amountPence: true } },
          },
        });
        if (!updated) throw new BookingError('APPOINTMENT_NOT_FOUND');
        if (current.status === 'PENDING') {
          // The old version's request notices are now stale. Persist fresh
          // receipt/alert snapshots so an edit cannot silently lose them. The
          // customer's receipt is retired (RETIRED_CUSTOMER_EMAIL_KINDS, owner
          // decision 2026-10-18): the outbox queues nothing for it.
          await enqueueAppointmentNotification(tx, 'REQUEST_RECEIVED', updated);
          await enqueueAppointmentNotification(tx, 'SALON_ALERT', updated);
        } else {
          await enqueueAppointmentNotification(tx, 'RESCHEDULE', updated, { oldDate, ...(closedRequestDate ? { requestedDate: closedRequestDate } : {}) });
        }
        return { kind: 'moved' as const, notify: true };
      }

      return { kind: 'moved' as const, notify: false };
    });

    if (outcome.kind === 'clashes') {
      return { success: false, clashes: outcome.clashes };
    }
    revalidateSchedule();
    if (outcome.notify) {
      after(() => dispatchAppointmentNotifications(appointmentId));
    }
    return { success: true };
  } catch (error) {
    if (error instanceof AdminPriceChanged) return { success: false, error: error.localized(locale), quote: toAdminQuote(error.quote) };
    if (!(error instanceof BookingError)) console.error('editAppointmentByAdmin failed', error);
    return { success: false, error: describeBookingError(error, locale, 'ADMIN_UPDATE_FAILED') };
  }
}

/** The drag path: position only. Thin wrapper so the grid cannot send more. */
export async function moveAppointmentByAdmin(input: MoveAppointmentInput): Promise<MoveAppointmentResult> {
  return editAppointmentByAdmin(input);
}

// --- Creating a booking the salon took off the website ---

const customerSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('existing'), userId: z.string().min(1) }),
  z.object({
    kind: z.literal('new'),
    name: z.string().trim().min(1, 'CUSTOMER_NAME_REQUIRED').max(100),
    // Blank is normal and expected: most phone and WhatsApp bookings arrive
    // with a name and a number, nothing else.
    email: z.union([z.literal(''), z.string().trim().toLowerCase().email('EMAIL_INVALID').max(254)]),
    phone: z.string().trim().max(40),
  }),
]);

const createSchema = z.object({
  customer: customerSchema,
  serviceId: z.string().min(1, 'CHOOSE_SERVICE'),
  stylistId: z.string().min(1, 'CHOOSE_STYLIST'),
  dateStr: z.string().regex(SALON_DATE_RE, 'INVALID_DATE_TIME'),
  time: z.string().regex(SALON_TIME_RE, 'INVALID_DATE_TIME'),
  durationMin: z.number().int().min(MIN_DURATION_MINUTES).max(12 * 60),
  // The salon is entering a booking it has already agreed with the customer, so
  // CONFIRMED is the normal case. PENDING stays available for "pencil this in".
  status: z.enum(['CONFIRMED', 'PENDING']),
  notes: z.string().max(1000),
  notifyCustomer: z.boolean(),
  overrideClashes: z.boolean(),
  /** The price the dialog showed for the chosen service/option. */
  expectedQuote: expectedQuoteSchema.optional(),
  /**
   * Email language the admin chose for a customer with none saved — a new
   * walk-in, or one on file whose account has no language yet. It is saved on
   * the account. A customer's own saved language always wins; with neither,
   * English. Never the admin's interface language.
   */
  customerLocale: z.string().optional(),
  /**
   * The dialog's "Consultation credit — deduct from this booking" box, ticked
   * by default for a consultation-required service. Only whether to apply it:
   * the credit itself is looked up here, inside the booking's transaction.
   */
  applyConsultationCredit: z.boolean().optional(),
});

export type CreateAppointmentInput = z.infer<typeof createSchema>;

/**
 * A staff booking whose start has come, or is within one board step (the
 * dialog's 15-minute grain, MIN_DURATION_MINUTES) of now: the customer is at
 * the desk (late-arrival design §4.1).
 */
function isWalkIn(start: Date, now: number = Date.now()): boolean {
  return start.getTime() <= now + MIN_DURATION_MINUTES * 60_000;
}

export type CreateAppointmentResult =
  | { success: true; appointmentId: string }
  | { success: false; error: string; quote?: AdminQuote }
  | { success: false; clashes: MoveClash[] };

/**
 * Add a booking the salon took by phone, WhatsApp or at the desk.
 *
 * Shares the clash reporting and the transaction shape with the edit path above,
 * and deliberately skips three gates the *customer* booking flow applies:
 * the online-booking kill switch, the per-user booking cap, and the rate limit.
 * All three exist to police the public internet; none should stop a stylist
 * writing down the appointment standing in front of them.
 */
export async function createAppointmentByAdmin(input: CreateAppointmentInput): Promise<CreateAppointmentResult> {
  const locale = await getActionLocale();
  const unauthorised = await requireAdmin(locale);
  if (unauthorised) return { success: false, error: unauthorised };

  const parsed = createSchema.safeParse(input);
  if (!parsed.success) {
    return { success: false, error: issueText(locale, parsed.error.issues[0]) };
  }
  const { customer, serviceId, stylistId, dateStr, time, durationMin, status, notes, notifyCustomer, overrideClashes, expectedQuote, customerLocale, applyConsultationCredit } = parsed.data;

  const salon = resolveSalonDateTime(dateStr, time);
  const date = salon.utc;
  if (Number.isNaN(date.getTime())) {
    return { success: false, error: bookingErrorText(locale, 'INVALID_DATE_TIME') };
  }

  try {
    const outcome = await runSerializableWithRetry(async (tx) => {
      const [{ service, quote }, stylist] = await Promise.all([
        quoteForNewBooking(tx, serviceId, 'ADMIN'),
        tx.stylist.findUnique({ where: { id: stylistId }, select: { id: true, isActive: true, treatwellExternalId: true } }),
      ]);
      if (!quoteMatches(quote, expectedQuote)) throw new AdminPriceChanged(quote);
      if (!stylist) throw new BookingError('STYLIST_NOT_FOUND');
      if (!stylist.isActive) throw new BookingError('STYLIST_RETIRED_ADMIN');

      const chosenLocale = isLocale(customerLocale) ? customerLocale : null;
      const user = await resolveCustomer(tx, customer, chosenLocale);
      // The customer's tier applies to bookings staff enter too, automatically
      // (owner decision 2026-12-10, Q1.5): read here, in this transaction.
      // Staff lower a price further on the bill by hand.
      const tiered = await withTierFrom(tx, quote, await readCustomerTier(tx, user.id), service);

      const clashes = await describeAdminMoveClashes(tx, {
        // No row to exclude yet; '' never matches a cuid.
        appointmentId: '',
        stylistId,
        start: date,
        durationMin,
        userId: user.id,
        requiresPatchTest: service.requiresPatchTest,
      });
      if (clashes.length > 0 && !overrideClashes) {
        return { kind: 'clashes' as const, clashes };
      }

      const credit = applyConsultationCredit && service.requiresConsultation
        ? await consultationCreditColumns(tx, { userId: user.id, at: date, treatmentPricePence: tiered.tier?.payablePence ?? quote.amountPence })
        : NO_CONSULTATION_CREDIT;

      const api = getTreatwellApiConfiguration();
      const created = await tx.appointment.create({
        data: {
          date,
          userId: user.id,
          stylistId,
          serviceId: service.id,
          status,
          priceAtBooking: penceToDecimalString(quote.amountPence),
          quoteJson: serializeQuote(tiered),
          ...tierSnapshot(tiered),
          // The CUSTOMER's language for their mail, never the admin's screen.
          notificationLocale: user.preferredLocale ?? chosenLocale ?? 'en-GB',
          durationAtBooking: durationMin,
          notes: notes.trim() || null,
          // A separate, recorded deduction: priceAtBooking/quoteJson stay the treatment's own price.
          ...credit,
          // A walk-in entered once its start has come is here already: the
          // late-arrival rule must never cancel it. The dialog's default time
          // rounds UP to the next board step, so a start within one step of
          // now is a walk-in too.
          ...(status === 'CONFIRMED' && isWalkIn(date) ? { arrivedAt: new Date() } : {}),
          treatwellSyncStatus: initialTreatwellSyncStatus({
            apiEnabled: api.enabled && api.configured,
            stylistExternalId: stylist.treatwellExternalId,
            serviceExternalId: service.treatwellExternalId,
          }),
        },
        include: {
          user: { select: { email: true, name: true, phone: true } },
          stylist: { select: { name: true } },
          service: { select: { name: true, price: true, duration: true, isConsultation: true, isPatchTest: true } },
        },
      });

      // A walk-in with a synthesised address must never reach the outbox: the
      // domain cannot resolve, so every attempt would burn 12 retries.
      const notify = notifyCustomer && status === 'CONFIRMED' && !isPlaceholderEmail(created.user.email);
      if (notify) await enqueueAppointmentNotification(tx, 'CONFIRMATION', created);

      return { kind: 'created' as const, appointmentId: created.id, notify };
    });

    if (outcome.kind === 'clashes') {
      return { success: false, clashes: outcome.clashes };
    }
    revalidateSchedule();
    if (outcome.notify) {
      after(() => dispatchAppointmentNotifications(outcome.appointmentId));
    }
    return { success: true, appointmentId: outcome.appointmentId };
  } catch (error) {
    if (error instanceof AdminPriceChanged) return { success: false, error: error.localized(locale), quote: toAdminQuote(error.quote) };
    if (!(error instanceof BookingError)) console.error('createAppointmentByAdmin failed', error);
    return { success: false, error: describeBookingError(error, locale, 'ADMIN_CREATE_FAILED') };
  }
}

/**
 * Find or make the customer row a salon-entered booking hangs off.
 *
 * An email the salon types is matched against existing customers first, so
 * repeat phone bookings accumulate on one account instead of failing the unique
 * constraint. Never touches an ADMIN row's details.
 */
async function resolveCustomer(
  tx: Prisma.TransactionClient,
  customer: z.infer<typeof customerSchema>,
  chosenLocale: Locale | null,
): Promise<{ id: string; email: string; preferredLocale: string | null }> {
  if (customer.kind === 'existing') {
    const existing = await tx.user.findUnique({ where: { id: customer.userId }, select: { id: true, email: true, role: true, preferredLocale: true } });
    // The search never offers an erased account, but a dialog left open while
    // the customer was erased still holds their id (review 2026-10-25).
    if (!existing || isErasedEmail(existing.email)) throw new BookingError('CUSTOMER_GONE');
    return fillCustomerGaps(tx, existing, { locale: chosenLocale });
  }

  if (customer.email) {
    const existing = await tx.user.findUnique({ where: { email: customer.email }, select: { id: true, email: true, role: true, phone: true, preferredLocale: true } });
    if (existing) return fillCustomerGaps(tx, existing, { phone: customer.phone, locale: chosenLocale });
  }

  return tx.user.create({
    // randomUUID, not the name: two customers called "Mary Smith" must not
    // collide on the unique email column.
    data: {
      email: customer.email || placeholderEmailFor(randomUUID()),
      name: customer.name,
      phone: customer.phone || null,
      preferredLocale: chosenLocale,
    },
    select: { id: true, email: true, preferredLocale: true },
  });
}

/**
 * Fill in a blank phone number or email language on a customer already on
 * file, in one write. Never overwrites what the customer themselves set, and
 * never edits an administrator's record.
 */
async function fillCustomerGaps(
  tx: Prisma.TransactionClient,
  row: Pick<User, 'id' | 'email' | 'role' | 'preferredLocale'> & { phone?: string | null },
  fill: { phone?: string; locale: Locale | null },
): Promise<{ id: string; email: string; preferredLocale: string | null }> {
  const editable = row.role !== 'ADMIN';
  const phone = editable && !row.phone && fill.phone ? fill.phone : null;
  const preferredLocale = editable && !row.preferredLocale ? fill.locale : null;
  if (phone || preferredLocale) {
    await tx.user.update({
      where: { id: row.id },
      data: { ...(phone ? { phone } : {}), ...(preferredLocale ? { preferredLocale } : {}) },
    });
  }
  return { id: row.id, email: row.email, preferredLocale: row.preferredLocale ?? preferredLocale };
}

/** `preferredLocale` lets the booking dialog ask for a language only when none is saved. */
export type AdminCustomerMatch = Pick<User, 'id' | 'name' | 'email' | 'phone' | 'preferredLocale'>;

/**
 * Type-ahead over the salon's customers for the booking form.
 *
 * Narrowed in the database, so a long-standing customer is found however many
 * have registered since. It used to read the newest 2,000 rows and filter them
 * in memory, which silently missed everyone older once walk-in and erased rows
 * filled the cap (review 2026-10-24). Prisma's `mode: 'insensitive'` is
 * Postgres-only and throws on the SQLite dev schema, whose `contains` (LIKE)
 * already ignores ASCII case. The client debounces and requires two
 * characters, so this stays a handful of small reads per booking.
 */
export async function searchAdminCustomers(query: string): Promise<AdminCustomerMatch[]> {
  const unauthorised = await requireAdmin(await getActionLocale());
  if (unauthorised) return [];

  const needle = query.trim();
  if (needle.length < 2) return [];
  const matches = getDatabaseProvider() === 'postgresql'
    ? { contains: needle, mode: 'insensitive' as const }
    : { contains: needle };

  return prisma.user.findMany({
    where: {
      role: 'USER',
      // An erased customer's record is history only; a returning customer is
      // booked as someone new (actions/admin-erasure.ts).
      NOT: { email: { endsWith: `@${ERASED_EMAIL_DOMAIN}` } },
      OR: [
        { name: matches },
        { phone: matches },
        // A walk-in's synthetic address is never what staff are typing.
        { AND: [{ email: matches }, { NOT: { email: { endsWith: `@${PLACEHOLDER_EMAIL_DOMAIN}` } } }] },
      ],
    },
    select: { id: true, name: true, email: true, phone: true, preferredLocale: true },
    orderBy: { createdAt: 'desc' },
    take: 8,
  });
}

function revalidateSchedule() {
  // Salon-entered and moved bookings occupy the chair exactly like online ones,
  // so the marketplaces' cached busy feed has to drop with them.
  invalidateStylistIcalFeed();
  revalidateAllLocales(revalidatePath, '/admin');
  revalidateAllLocales(revalidatePath, '/appointments');
  revalidateAllLocales(revalidatePath, '/book');
}
