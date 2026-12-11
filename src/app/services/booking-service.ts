import { assertOnlineBookingReadyFor } from '@/app/lib/booking-maintenance';
import { enqueueAppointmentNotification } from './notification-outbox-service';
import prisma from '@/app/lib/prisma';
import { retryOnSerializationFailure, SERIALIZABLE_MAX_ATTEMPTS } from '@/app/lib/serializable-retry';
import { Prisma, type Appointment, type Service } from '@prisma/client';
import {
  evaluatePatchTestEligibility,
  type EligibilityResult,
} from './patch-test-eligibility';
import { salonDayWindow, toSalonDateStr, resolveSalonDateTime, salonDateKey, formatSalonTime, fitsWithinAvailability } from './salon-time';
import { firstFreeStylist, hasConflict, buildSlotsForWindow, type BookedInterval, type TimeSlot } from './scheduling';
import { loadExternalBusy, toBookedInterval, toSlotAppointment } from './external-busy';
import { BookingError, SlotUnavailableError, DiscountUnavailableError } from './booking-errors';
import { quoteForNewBooking } from './pricing/quote-service';
import { readCustomerTier, tierSnapshot, withTierFrom } from './pricing/tier-quote';
import { quoteMatches, serializeQuote, type PriceQuote, type QuoteExpectation } from './pricing/quote';
import { penceToDecimalString } from './pricing/money';
import type { Locale } from '@/i18n/config';
import { bookingCoverageEndsAt, isBookableDateWindow, isWithinBookingHorizon } from './booking-horizon';
import { buildBookingDays, type BookingDay, type WorkingHours } from './booking-days';
import { loadChairContext } from './diary-chair-load';
import { diaryChairAllows } from './diary-chair-rule';
import { ANY_STYLIST_ID, meetsMinimumNotice } from '@/app/lib/booking-constants';
import { getTreatwellApiConfiguration, initialTreatwellSyncStatus } from './treatwell-api';

/**
 * Run a Serializable transaction, retrying on Postgres serialization failures
 * (Prisma P2034) after a short jittered back-off (`lib/serializable-retry.ts`).
 * Under Serializable isolation, two concurrent bookings that read the same
 * day-window can trip a write-conflict even when their slots don't actually
 * overlap — a transparent retry then succeeds instead of showing the customer a
 * spurious "Failed to create booking".
 */
export async function runSerializableWithRetry<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
  maxAttempts = SERIALIZABLE_MAX_ATTEMPTS,
): Promise<T> {
  return retryOnSerializationFailure(() => prisma.$transaction(fn, { isolationLevel: 'Serializable' }), { maxAttempts });
}

export type { TimeSlot } from './scheduling';

const slotAppointmentSelect = {
  stylistId: true, date: true, durationAtBooking: true,
  service: { select: { duration: true } },
} satisfies Prisma.AppointmentSelect;

async function assertActiveBookingLimit(tx: Prisma.TransactionClient, userId: string) {
  // The predicate must be read in the Serializable transaction that inserts the
  // booking. Concurrent inserts for this user then conflict and retry the count.
  const count = await tx.appointment.count({
    where: { userId, status: { in: ['PENDING', 'CONFIRMED'] }, date: { gt: new Date() } },
  });
  if (count >= 6) throw new BookingError('MAX_UPCOMING');
}

/** Recheck the full reserved duration and current calendar inside a mutation. */
export async function assertAppointmentSlotAvailable(
  tx: Prisma.TransactionClient,
  appointment: Pick<Appointment, 'id' | 'stylistId' | 'durationAtBooking'> & { service: Pick<Service, 'duration'> },
  date: Date,
  loadedBlocking?: BookedInterval[],
  options: { chairRule?: boolean } = {},
) {
  const duration = appointment.durationAtBooking ?? appointment.service.duration;
  if (!isWithinBookingHorizon(date, duration)) {
    throw new BookingError('OUTSIDE_HORIZON');
  }
  const salon = resolveSalonDateTime(salonDateKey(date), formatSalonTime(date));
  const availability = await tx.availability.findFirst({
    where: { stylistId: appointment.stylistId, dayOfWeek: salon.dayOfWeek, isOff: false, stylist: { isActive: true } },
    select: { startTime: true, endTime: true },
  });
  if (!availability) throw new BookingError('STYLIST_OFF_THAT_DAY');
  if (!fitsWithinAvailability(salon.timeMinutes, duration, availability.startTime, availability.endTime)) {
    throw new BookingError('OUTSIDE_HOURS');
  }

  let blocking = loadedBlocking;
  if (!blocking) {
    const window = salonDayWindow(date);
    const [existing, external] = await Promise.all([
      tx.appointment.findMany({
        where: {
          stylistId: appointment.stylistId,
          date: { gte: window.start, lte: window.end },
          status: { not: 'CANCELLED' },
          id: { not: appointment.id },
        },
        select: slotAppointmentSelect,
      }),
      loadExternalBusy(tx, [appointment.stylistId], window),
    ]);
    // Every synced block is a real clash, even one with exactly this booking's
    // times: Fresha imports our busy feed as "Imported event" blocked time but
    // never re-exports it (verified 2026-09-29), so no copy of our own booking
    // comes back. Re-verify before linking a calendar that might echo.
    blocking = [
      ...existing.map((row) => ({ start: row.date, durationMin: row.durationAtBooking ?? row.service.duration })),
      ...external.map(toBookedInterval),
    ];
  }
  if (hasConflict(date, duration, blocking)) throw new SlotUnavailableError();
  // The diary chair rule (spec §6): customer paths only. Staff confirming a
  // request or approving a move pass { chairRule: false }; admin create/move
  // warn instead (admin-move-clashes.ts).
  if (options.chairRule !== false) {
    const chair = await loadChairContext(tx, salonDayWindow(date), { excludeAppointmentId: appointment.id || undefined });
    if (!diaryChairAllows(chair, appointment.stylistId, date, duration)) throw new SlotUnavailableError();
  }
}

type SlotAppointment = { date: Date; service: { duration: number } };

/**
 * Build the bookable slot start-times for one stylist from already-fetched
 * availability + appointments. Thin adapter over the pure, prisma-free
 * `buildSlotsForWindow` (unit-tested in scheduling.test.ts). Shared by the
 * single-stylist and "Anyone" union paths so both compute slots identically.
 */
function buildStylistSlots(
  availability: { startTime: string; endTime: string },
  existingAppointments: SlotAppointment[],
  dateStr: string,
  serviceDuration: number,
  now: Date = new Date(),
): TimeSlot[] {
  const booked: BookedInterval[] = existingAppointments.map((appt) => ({
    start: new Date(appt.date),
    durationMin: appt.service.duration,
  }));
  return buildSlotsForWindow(dateStr, availability, booked, serviceDuration, now);
}

/**
 * Reduce a callers' date input to the single salon-local frame everything below
 * must share: the calendar date string (grid), the day window (conflict scan)
 * and the weekday (availability). Callers now pass a `YYYY-MM-DD` string (the
 * day the customer SAW); a legacy `Date` is still accepted for safety. Deriving
 * these three from a browser-local `Date` split them across three frames (UTC
 * date vs London window vs host weekday) — the wrong-day booking bug.
 */
function salonDayFrame(date: string | Date): { dateStr: string; dayOfWeek: number; window: { start: Date; end: Date } } {
  const dateStr = toSalonDateStr(date);
  // Noon is safely inside the salon calendar day (never near a DST/midnight edge),
  // so its window and weekday describe exactly `dateStr`.
  const salonNoon = resolveSalonDateTime(dateStr, '12:00');
  return { dateStr, dayOfWeek: salonNoon.dayOfWeek, window: salonDayWindow(salonNoon.utc) };
}

export async function getAvailableSlots(
  stylistId: string,
  date: string | Date,
  serviceDuration: number
): Promise<TimeSlot[]> {
  const { dateStr, dayOfWeek, window } = salonDayFrame(date);
  const now = new Date();
  if (window.start >= bookingCoverageEndsAt(now) || window.end <= now) return [];

  // 1. Get stylist availability for this day
  const availability = await prisma.availability.findFirst({
    where: { stylistId, dayOfWeek, isOff: false, stylist: { isActive: true } },
    select: { startTime: true, endTime: true },
  });
  if (!availability) {
    return [];
  }

  // 2. Get existing appointments for this stylist on this date. The appointment
  // query and the external-busy query are independent, so run them concurrently.
  const [existingAppointments, externalBlocks, chair] = await Promise.all([
    prisma.appointment.findMany({
      where: {
        stylistId,
        date: { gte: window.start, lte: window.end },
        status: { not: 'CANCELLED' },
      },
      select: slotAppointmentSelect,
    }),
    loadExternalBusy(prisma, [stylistId], window),
    loadChairContext(prisma, window),
  ]);

  // 3. Merge Treatwell (external) busy blocks for this stylist/day, then build slots.
  // Use the frozen booking duration so a later service-duration edit doesn't make
  // us offer a slot the conflict check would then reject.
  const busy = [
    ...existingAppointments.map((appt) => ({
      ...appt,
      service: { duration: appt.durationAtBooking ?? appt.service.duration },
    })),
    ...externalBlocks.map(toSlotAppointment),
  ];

  return buildStylistSlots(availability, busy, dateStr, serviceDuration, now)
    .filter((slot) => {
      const start = resolveSalonDateTime(dateStr, slot.time).utc;
      return isRequestableOnline(start, serviceDuration, now) && diaryChairAllows(chair, stylistId, start, serviceDuration);
    });
}

/**
 * A free start a customer may request online: inside the booking horizon and
 * with enough notice for staff to approve it (MIN_BOOKING_NOTICE_MINUTES).
 */
function isRequestableOnline(start: Date, durationMinutes: number, now: Date): boolean {
  return isWithinBookingHorizon(start, durationMinutes, now) && meetsMinimumNotice(start, now);
}

/**
 * Union of available slot start-times across every stylist for a given date —
 * used by the "Anyone / first available" booking path so the customer sees a
 * slot whenever at least one stylist is free.
 *
 * Four batched reads: working hours, appointments, external busy blocks and red
 * diary entries, plus three when the day holds a red diary entry (the chair
 * rule, diary-chair-load.ts). Their number is independent of stylist count —
 * no per-stylist fan-out.
 */
export async function getAvailableSlotsUnion(
  date: string | Date,
  serviceDuration: number,
): Promise<TimeSlot[]> {
  const { dateStr, dayOfWeek, window } = salonDayFrame(date);
  const now = new Date();
  if (window.start >= bookingCoverageEndsAt(now) || window.end <= now) return [];

  const availabilities = await prisma.availability.findMany({
    // "Anyone" only ever means a stylist customers can see.
    where: { dayOfWeek, isOff: false, stylist: { isActive: true, showOnWebsite: true } },
    select: { stylistId: true, startTime: true, endTime: true },
  });
  if (availabilities.length === 0) return [];

  const stylistIds = availabilities.map((a) => a.stylistId);

  // The appointment query and the external-busy load are independent (both keyed
  // by stylistIds + the same day window), so run them concurrently.
  const [appointments, externalBlocks, chair] = await Promise.all([
    prisma.appointment.findMany({
      where: {
        stylistId: { in: stylistIds },
        date: { gte: window.start, lte: window.end },
        status: { not: 'CANCELLED' },
      },
      select: slotAppointmentSelect,
    }),
    loadExternalBusy(prisma, stylistIds, window),
    loadChairContext(prisma, window),
  ]);

  const apptsByStylist = new Map<string, SlotAppointment[]>();
  for (const appt of appointments) {
    const list = apptsByStylist.get(appt.stylistId) ?? [];
    // Frozen booking duration wins over the live service duration (see getAvailableSlots).
    list.push({ ...appt, service: { duration: appt.durationAtBooking ?? appt.service.duration } });
    apptsByStylist.set(appt.stylistId, list);
  }

  // Merge Treatwell (external) busy blocks per stylist for this day.
  for (const row of externalBlocks) {
    const list = apptsByStylist.get(row.stylistId) ?? [];
    list.push(toSlotAppointment(row));
    apptsByStylist.set(row.stylistId, list);
  }

  const times = new Set<string>();
  for (const availability of availabilities) {
    const slots = buildStylistSlots(
      availability,
      apptsByStylist.get(availability.stylistId) ?? [],
      dateStr,
      serviceDuration,
      now,
    );
    for (const slot of slots) {
      const start = resolveSalonDateTime(dateStr, slot.time).utc;
      if (slot.available && diaryChairAllows(chair, availability.stylistId, start, serviceDuration) && isRequestableOnline(start, serviceDuration, now)) times.add(slot.time);
    }
  }

  return Array.from(times)
    .sort()
    .map((time) => ({ time, available: true }));
}

/**
 * Up to two weeks of the booking page's date strip and time grid for one
 * stylist or "Anyone". Four batched reads cover the whole range — working
 * hours, appointments, synced busy blocks (a Fresha "Pause" arrives as one of
 * those) and red diary entries, plus three when the range holds a red diary
 * entry (the chair rule, diary-chair-load.ts) — so a visit costs the same few
 * queries however many days it shows.
 */
export async function getBookingDays(stylistId: string, dates: string[], serviceDuration: number): Promise<BookingDay[]> {
  const now = new Date();
  // The reads below span min..max of `dates`; an unbounded range is a whole-
  // calendar scan. The action already refuses these; this keeps any other
  // caller from reaching the database with one either.
  if (!isBookableDateWindow(dates, now)) return [];
  const ordered = [...dates].sort();
  const window = {
    start: salonDayWindow(resolveSalonDateTime(ordered[0], '12:00').utc).start,
    end: salonDayWindow(resolveSalonDateTime(ordered[ordered.length - 1], '12:00').utc).end,
  };
  const rows = await prisma.availability.findMany({
    // "Anyone" only ever means a stylist customers can see; a stylist named
    // here may be hidden (a customer rescheduling an existing booking with them).
    where: stylistId === ANY_STYLIST_ID
      ? { isOff: false, stylist: { isActive: true, showOnWebsite: true } }
      : { isOff: false, stylist: { isActive: true }, stylistId },
    select: { stylistId: true, dayOfWeek: true, startTime: true, endTime: true },
  });
  const stylistIds = [...new Set(rows.map((row) => row.stylistId))];
  const [appointments, externalBlocks, chair] = stylistIds.length === 0
    ? [[], [], null]
    : await Promise.all([
      prisma.appointment.findMany({
        where: { stylistId: { in: stylistIds }, date: { gte: window.start, lte: window.end }, status: { not: 'CANCELLED' } },
        select: slotAppointmentSelect,
      }),
      loadExternalBusy(prisma, stylistIds, window),
      loadChairContext(prisma, window),
    ]);

  // Append in place: copying each list per row made grouping quadratic.
  const hoursByStylist = new Map<string, WorkingHours[]>();
  for (const row of rows) {
    const list = hoursByStylist.get(row.stylistId);
    if (list) list.push(row);
    else hoursByStylist.set(row.stylistId, [row]);
  }
  const busyByStylist = new Map<string, BookedInterval[]>();
  const addBusy = (id: string, interval: BookedInterval) => {
    const list = busyByStylist.get(id);
    if (list) list.push(interval);
    else busyByStylist.set(id, [interval]);
  };
  // Frozen booking duration wins over the live service duration (see getAvailableSlots).
  for (const appt of appointments) addBusy(appt.stylistId, { start: new Date(appt.date), durationMin: appt.durationAtBooking ?? appt.service.duration });
  for (const block of externalBlocks) addBusy(block.stylistId, toBookedInterval(block));

  return buildBookingDays({
    dates, duration: serviceDuration, now, hoursByStylist, busyByStylist,
    bookable: (start, duration) => isWithinBookingHorizon(start, duration, now),
    // Too soon for staff to approve: still shown, greyed like a taken time.
    requestable: (start) => meetsMinimumNotice(start, now),
    chairAllows: (id, start, duration) => diaryChairAllows(chair, id, start, duration),
  });
}

/**
 * The customer confirmed a price that is no longer the price (a new price list
 * went live, or an option was re-priced, between viewing and submitting).
 * Carries the CURRENT quote so the page can show it for a fresh confirmation;
 * nothing is written.
 */
export class PriceChangedError extends BookingError {
  readonly quote: PriceQuote;
  constructor(quote: PriceQuote) {
    super('PRICE_CHANGED');
    this.name = 'PriceChangedError';
    this.quote = quote;
  }
}

/**
 * Offers and discount codes are paused (pricing/policy.ts). A request that
 * still carries a code — an old tab, a crafted call — is refused before any
 * database work, so no code is ever validated, applied or counted as used.
 */
function refuseDiscountCode(code: string | undefined) {
  if (code && code.trim()) throw new DiscountUnavailableError('DISCOUNTS_PAUSED');
}

/**
 * A card deposit Square already holds for this request (services/payment-attempts.ts).
 * The booking transaction links it to the appointment it creates — atomically,
 * so a deposit is never attached to a booking that was not made.
 */
export type BookingDeposit = { attemptId: string; amountPence: number };

type NewBookingInput = {
  serviceId: string;
  date: Date;
  userId: string;
  /** Always refused while discounts are paused; accepted only to give a clear answer. */
  discountCode?: string;
  notes?: string;
  /** What the page showed. When given it must still be the live quote. */
  expectedQuote?: QuoteExpectation | null;
  /** Language the customer booked in; their emails for this booking use it. */
  locale?: Locale;
  /** The authorized deposit for this request; staff-entered bookings never have one. */
  deposit?: BookingDeposit;
};

// The customer's tier is read here, in the booking's own transaction
// (pricing/tier-quote.ts): the expectation carries the tier the page priced
// with, so a tier staff changed meanwhile is refused as a price change, and
// the snapshot records exactly the tier this booking was priced at.
async function quoteInTx(tx: Prisma.TransactionClient, data: NewBookingInput) {
  const quoted = await quoteForNewBooking(tx, data.serviceId, 'CUSTOMER');
  const { service } = quoted;
  const quote = await withTierFrom(tx, quoted.quote, await readCustomerTier(tx, data.userId), service);
  if (data.expectedQuote !== undefined && !quoteMatches(quote, data.expectedQuote)) throw new PriceChangedError(quote);
  return { service, quote };
}

function appointmentPriceFields(quote: PriceQuote, locale: Locale | undefined) {
  return {
    priceAtBooking: penceToDecimalString(quote.amountPence),
    quoteJson: serializeQuote(quote),
    // The tier and its discount, frozen: a later tier change never reprices it.
    ...tierSnapshot(quote),
    notificationLocale: locale ?? null,
  };
}

/** What a booking request returns, whether it made the appointment or found it already made. */
const bookingResultInclude = {
  // phone is here for the salon's internal new-request alert email.
  user: { select: { email: true, name: true, phone: true } },
  stylist: { select: { name: true } },
  service: { select: { name: true, price: true, duration: true } },
} satisfies Prisma.AppointmentInclude;

/**
 * The request this customer already holds for exactly this service and start
 * time, if it still stands. Seeing it again means the answer to the first
 * attempt was lost (a dropped connection, a second tap) and the customer sent
 * the same request twice. It is returned as the result instead of booking
 * again: "Anyone" would otherwise take the same time with the next free
 * stylist, and a named stylist would be refused their own slot. Read inside the
 * booking transaction and before the booking cap — a retry of the sixth
 * booking is not a seventh — so two concurrent copies still serialize and the
 * loser's retry finds the winner's row.
 *
 * `stylistId` (a request naming a stylist) matches only that stylist: the same
 * time with a DIFFERENT named stylist is a deliberate second booking (one
 * account booking for two people), not a repeat. "Anyone" passes none and
 * matches whichever stylist the first attempt was given.
 */
async function findRepeatRequest(tx: Prisma.TransactionClient, data: NewBookingInput, stylistId?: string) {
  return tx.appointment.findFirst({ where: repeatRequestWhere(data, stylistId), include: bookingResultInclude });
}

/** The one repeat rule, shared by findRepeatRequest and findExistingRequest (see findRepeatRequest). */
function repeatRequestWhere(data: Pick<NewBookingInput, 'userId' | 'serviceId' | 'date'>, stylistId?: string): Prisma.AppointmentWhereInput {
  return { userId: data.userId, serviceId: data.serviceId, date: data.date, ...(stylistId ? { stylistId } : {}), status: { in: ['PENDING', 'CONFIRMED'] } };
}

/**
 * The request this customer already holds for exactly this service and start
 * — the named stylist's, or any stylist's for "Anyone" (no `stylistId`) —
 * read outside any transaction: a repeated submission is answered with it
 * before any money moves. The same rule as findRepeatRequest, so nothing the
 * booking transaction would book is answered as a repeat here, and nothing it
 * would answer as a repeat reaches the card. findRepeatRequest inside the
 * booking transaction still decides a race.
 */
export async function findExistingRequest(data: Pick<NewBookingInput, 'userId' | 'serviceId' | 'date'>, stylistId?: string): Promise<{ id: string } | null> {
  return prisma.appointment.findFirst({ where: repeatRequestWhere(data, stylistId), select: { id: true } });
}

/**
 * Attach the request's authorized deposit to the appointment just created, in
 * the same transaction: only an AUTHORIZED attempt of this customer that no
 * booking has claimed yet. Anything else aborts the booking (rolled back) and
 * the caller releases the hold.
 */
async function linkDeposit(tx: Prisma.TransactionClient, data: NewBookingInput, appointmentId: string) {
  if (!data.deposit) return null;
  const linked = await tx.paymentAttempt.updateMany({
    where: { id: data.deposit.attemptId, userId: data.userId, status: 'AUTHORIZED', appointmentId: null },
    data: { appointmentId },
  });
  if (linked.count !== 1) throw new Error('The authorized deposit could not be linked to the booking');
  // What the request emails say about the deposit (notification-outbox-service.ts).
  return { status: 'AUTHORIZED', amountPence: data.deposit.amountPence };
}

/**
 * A new online booking only goes to a stylist customers can see: active and
 * shown on the website (Admin → Stylists). Staff bookings and a customer's
 * existing bookings never come here.
 */
function assertShownOnWebsite<T extends { isActive: boolean; showOnWebsite: boolean }>(stylist: T | null): asserts stylist is T {
  if (!stylist?.isActive || stylist.showOnWebsite === false) throw new BookingError('STYLIST_UNAVAILABLE');
}

export async function createBooking(data: NewBookingInput & { stylistId: string }) {
  refuseDiscountCode(data.discountCode);
  // Use Serializable transaction to prevent double-booking race conditions
  const appointment = await runSerializableWithRetry(async (tx) => {
    const settings = await assertOnlineBookingReadyFor(tx, data.userId);
    const made = await findRepeatRequest(tx, data, data.stylistId);
    if (made) return { ...made, repeat: true as const };
    await assertActiveBookingLimit(tx, data.userId);
    const [{ service, quote }, stylist] = await Promise.all([
      quoteInTx(tx, data),
      tx.stylist.findUnique({
        where: { id: data.stylistId },
        select: { isActive: true, showOnWebsite: true, treatwellExternalId: true },
      }),
    ]);
    assertShownOnWebsite(stylist);

    await assertAppointmentSlotAvailable(tx, { id: '', stylistId: data.stylistId, durationAtBooking: service.duration, service }, data.date);

    const api = getTreatwellApiConfiguration();
    const treatwellSyncStatus = initialTreatwellSyncStatus({
      apiEnabled: api.enabled && api.configured,
      stylistExternalId: stylist.treatwellExternalId,
      serviceExternalId: service.treatwellExternalId,
    });

    const created = await tx.appointment.create({
      data: {
        date: data.date,
        stylistId: data.stylistId,
        serviceId: data.serviceId,
        userId: data.userId,
        // Double-confirm flow: requests start PENDING and only become CONFIRMED
        // when an admin approves them from the schedule board (updateAppointmentStatus).
        status: 'PENDING',
        ...appointmentPriceFields(quote, data.locale),
        durationAtBooking: service.duration,
        notes: data.notes ?? null,
        treatwellSyncStatus,
      },
      include: bookingResultInclude,
    });
    const paymentAttempt = await linkDeposit(tx, data, created.id);
    // The customer's receipt is retired (RETIRED_CUSTOMER_EMAIL_KINDS, owner
    // decision 2026-10-18): the outbox queues nothing for it. The salon alert,
    // queued at version 0, also marks this as an online request
    // (request-lapse-notice.ts onlineRequestAlertKey).
    await enqueueAppointmentNotification(tx, 'REQUEST_RECEIVED', { ...created, paymentAttempt }, { salonPhone: settings.phone });
    await enqueueAppointmentNotification(tx, 'SALON_ALERT', { ...created, paymentAttempt });
    return { ...created, repeat: false as const };
  });

  return appointment;
}

/**
 * The first candidate (in priority order) free for the whole appointment, from
 * one read of the day's appointments and synced busy blocks. Shared by the
 * "Anyone" booking transaction and the pre-check before a deposit.
 */
async function chooseFreeStylist(db: Prisma.TransactionClient, candidateStylistIds: string[], date: Date, durationMinutes: number) {
  const { start: dayStart, end: dayEnd } = salonDayWindow(date);

  const existing = await db.appointment.findMany({
    where: {
      stylistId: { in: candidateStylistIds },
      date: { gte: dayStart, lte: dayEnd },
      status: { not: 'CANCELLED' },
    },
    select: slotAppointmentSelect,
  });

  const bookedByStylist = new Map<string, BookedInterval[]>();
  for (const appt of existing) {
    const list = bookedByStylist.get(appt.stylistId) ?? [];
    // Frozen duration wins over the live service duration (see createBooking).
    list.push({ start: new Date(appt.date), durationMin: appt.durationAtBooking ?? appt.service.duration });
    bookedByStylist.set(appt.stylistId, list);
  }

  // Merge Treatwell (external) busy blocks per candidate stylist.
  const externalBlocks = await loadExternalBusy(db, candidateStylistIds, { start: dayStart, end: dayEnd });
  for (const row of externalBlocks) {
    const list = bookedByStylist.get(row.stylistId) ?? [];
    list.push(toBookedInterval(row));
    bookedByStylist.set(row.stylistId, list);
  }

  // The diary chair rule, in this transaction: only candidates that leave every red
  // diary event a free stylist. "Anyone" then takes the first of them that is free.
  const chair = await loadChairContext(db, { start: dayStart, end: dayEnd });
  const allowed = candidateStylistIds.filter((id) => diaryChairAllows(chair, id, date, durationMinutes));
  const stylistId = firstFreeStylist(allowed, date, durationMinutes, bookedByStylist);
  if (!stylistId) throw new SlotUnavailableError('NO_STYLIST_AT_TIME');
  return { stylistId, blocking: bookedByStylist.get(stylistId) ?? [] };
}

/**
 * Create a booking for the first stylist (in the given priority order) who is
 * free for the whole appointment. Stylist resolution and the conflict check run
 * inside one Serializable transaction so two concurrent "Anyone" bookings can't
 * be assigned the same stylist for the same slot.
 */
export async function createBookingForFirstAvailable(data: NewBookingInput & { candidateStylistIds: string[] }) {
  refuseDiscountCode(data.discountCode);
  const appointment = await runSerializableWithRetry(async (tx) => {
    const settings = await assertOnlineBookingReadyFor(tx, data.userId);
    // Before choosing a stylist: a repeat must not be given the next free one.
    // Any stylist matches — the first attempt may have been given any of them.
    const made = await findRepeatRequest(tx, data);
    if (made) return { ...made, repeat: true as const };
    await assertActiveBookingLimit(tx, data.userId);
    const { service, quote } = await quoteInTx(tx, data);

    const { stylistId, blocking } = await chooseFreeStylist(tx, data.candidateStylistIds, data.date, service.duration);

    const stylist = await tx.stylist.findUnique({
      where: { id: stylistId },
      select: { isActive: true, showOnWebsite: true, treatwellExternalId: true },
    });
    assertShownOnWebsite(stylist);

    const api = getTreatwellApiConfiguration();
    const treatwellSyncStatus = initialTreatwellSyncStatus({
      apiEnabled: api.enabled && api.configured,
      stylistExternalId: stylist.treatwellExternalId,
      serviceExternalId: service.treatwellExternalId,
    });

    // chooseFreeStylist applied the chair rule in this transaction.
    await assertAppointmentSlotAvailable(tx, { id: '', stylistId, durationAtBooking: service.duration, service }, data.date, blocking, { chairRule: false });
    const created = await tx.appointment.create({
      data: {
        date: data.date,
        stylistId,
        serviceId: data.serviceId,
        userId: data.userId,
        // Double-confirm flow: requests start PENDING and only become CONFIRMED
        // when an admin approves them from the schedule board (updateAppointmentStatus).
        status: 'PENDING',
        ...appointmentPriceFields(quote, data.locale),
        durationAtBooking: service.duration,
        notes: data.notes ?? null,
        treatwellSyncStatus,
      },
      include: bookingResultInclude,
    });
    const paymentAttempt = await linkDeposit(tx, data, created.id);
    // The customer's receipt is retired (RETIRED_CUSTOMER_EMAIL_KINDS, owner
    // decision 2026-10-18): the outbox queues nothing for it. The salon alert,
    // queued at version 0, also marks this as an online request
    // (request-lapse-notice.ts onlineRequestAlertKey).
    await enqueueAppointmentNotification(tx, 'REQUEST_RECEIVED', { ...created, paymentAttempt }, { salonPhone: settings.phone });
    await enqueueAppointmentNotification(tx, 'SALON_ALERT', { ...created, paymentAttempt });
    return { ...created, repeat: false as const };
  });

  return appointment;
}

/**
 * Before a deposit is authorized: every check the booking transaction will
 * make, read without its isolation or any lock — online booking still open,
 * the customer's upcoming-booking cap, the price they saw, the stylist and the
 * time free — so a request that would be refused is refused BEFORE money
 * moves. Throws the same errors the transaction would (PriceChangedError
 * included). The transaction still decides: a time taken in between is
 * refused there, and the caller then releases the hold. Not for repeats: the
 * customer's own existing request would read as a clash, so check
 * findExistingRequest first.
 */
export async function precheckBookingRequest(data: NewBookingInput & ({ stylistId: string } | { candidateStylistIds: string[] })): Promise<void> {
  refuseDiscountCode(data.discountCode);
  await assertOnlineBookingReadyFor(prisma, data.userId);
  await assertActiveBookingLimit(prisma, data.userId);
  const { service } = await quoteInTx(prisma, data);
  if ('candidateStylistIds' in data) {
    const { stylistId, blocking } = await chooseFreeStylist(prisma, data.candidateStylistIds, data.date, service.duration);
    // chooseFreeStylist applied the chair rule in this transaction.
    await assertAppointmentSlotAvailable(prisma, { id: '', stylistId, durationAtBooking: service.duration, service }, data.date, blocking, { chairRule: false });
    return;
  }
  const stylist = await prisma.stylist.findUnique({ where: { id: data.stylistId }, select: { isActive: true, showOnWebsite: true } });
  assertShownOnWebsite(stylist);
  await assertAppointmentSlotAvailable(prisma, { id: '', stylistId: data.stylistId, durationAtBooking: service.duration, service }, data.date);
}

/**
 * Eligibility for booking a colour service on `colourDate`:
 * the user must have a COMPLETED patch-test appointment >=48h before and within 6 months.
 * A caller inside a transaction passes its `tx`, so the read is part of that
 * snapshot instead of taking a second pooled connection.
 */
export async function getValidPatchTest(
  userId: string,
  colourDate: Date,
  db: Pick<Prisma.TransactionClient, 'appointment'> = prisma,
): Promise<EligibilityResult> {
  const tests = await db.appointment.findMany({
    where: { userId, service: { isPatchTest: true } },
    select: { date: true, status: true },
    orderBy: { date: 'desc' },
    take: 20,
  });
  return evaluatePatchTestEligibility(tests, colourDate);
}
