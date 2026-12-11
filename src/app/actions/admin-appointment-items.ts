'use server';

import { z } from 'zod';
import { revalidatePath } from 'next/cache';
import type { Prisma } from '@prisma/client';
import prisma from '@/app/lib/prisma';
import { appendAuditEvent } from '@/app/lib/audit';
import { verifySession } from '@/app/lib/session';
import { MIN_DURATION_MINUTES } from '@/app/lib/calendar-geometry';
import { runSerializableWithRetry } from '@/app/services/booking-service';
import { describeAdminMoveClashes, type MoveClash } from '@/app/services/admin-move-clashes';
import { BookingError, bookingErrorText, describeBookingError } from '@/app/services/booking-errors';
import { invalidateStylistIcalFeed } from '@/app/services/stylist-ical-cache';
import { changedTreatwellSyncStatus, getTreatwellApiConfiguration } from '@/app/services/treatwell-api';
import { billSelect, bookedLineMinutes, loadBillInput } from '@/app/services/appointment-bill-loader';
import { computeBill, LEGACY_FREE_BOOKED_LINE_PERCENT } from '@/app/services/appointment-bill';
import { toPence } from '@/app/services/pricing/money';
import { describeFault } from '@/app/lib/fault';
import { translator } from '@/i18n/messages';
import { getActionLocale } from '@/i18n/request';
import { revalidateAllLocales } from '@/i18n/revalidate';
import type { Locale } from '@/i18n/config';

// Staff edit a booking's bill (plan §3, docs/superpowers/plans/2026-12-10-client-requests-plan.md):
// a customer booked a haircut and decides in the salon to add a colour, so
// staff add "Add colour £45" at their own price. Owner decisions 2026-12-10:
// every admin may edit prices; the customer sees the lines and the new total in
// My Bookings but is never emailed about them; added time that runs into the
// next booking only WARNS the admin (who may save anyway), and neither customer
// is told. priceAtBooking and quoteJson never change: the bill lives in
// AppointmentItem, and services/appointment-bill.ts adds it up.

/** Item problems the editor can name; anything else is a booking error. */
const ITEM_ERROR_CODES = ['REASON_REQUIRED', 'LABEL_REQUIRED', 'ITEM_NOT_FOUND', 'BOOKED_NOT_REMOVABLE', 'SERVICE_UNAVAILABLE', 'CANCELLED', 'PRICE_UNKNOWN', 'MINUTES_INVALID'] as const;
type ItemErrorCode = (typeof ITEM_ERROR_CODES)[number];

class ItemError extends Error {
  constructor(readonly code: ItemErrorCode) {
    super(code);
    this.name = 'ItemError';
  }
}

function itemErrorText(locale: Locale, code: ItemErrorCode): string {
  return translator(locale, 'billing').dynamic(`items.errors.${code}`);
}

/** Highest single line, either way: £5,000. A typo of an extra zero or two still fits; a pasted card number does not. */
const MAX_LINE_PENCE = 500_000;
const MAX_LINE_MINUTES = 12 * 60;

const penceSchema = z.number().int().min(0).max(MAX_LINE_PENCE);
const signedPenceSchema = z.number().int().min(-MAX_LINE_PENCE).max(MAX_LINE_PENCE);
const minutesSchema = z.number().int().min(0).max(MAX_LINE_MINUTES);
const labelSchema = z.string().trim().min(1, 'LABEL_REQUIRED').max(100);
const labelZhSchema = z.string().trim().max(100).optional();
const reasonSchema = z.string().trim().max(200).optional();

const guardSchema = z.object({
  appointmentId: z.string().min(1),
  /** The booking's updatedAt as the dialog loaded it: two admins editing at once get "refresh", never a silent overwrite. */
  expectedUpdatedAt: z.string().min(1),
});

const addSchema = z.discriminatedUnion('source', [
  // A service from the menu: its listed price and length are offered, both editable.
  guardSchema.extend({ source: z.literal('SERVICE'), serviceId: z.string().min(1), pricePence: penceSchema, durationMin: minutesSchema, reason: reasonSchema, overrideClashes: z.boolean() }),
  // Something staff type ("Add colour £45").
  guardSchema.extend({ source: z.literal('CUSTOM'), label: labelSchema, labelZh: labelZhSchema, pricePence: penceSchema, durationMin: minutesSchema, reason: reasonSchema, overrideClashes: z.boolean() }),
  // Money on or off ("Regular customer −£5"): may be negative, always says why, takes no time.
  guardSchema.extend({ source: z.literal('ADJUSTMENT'), label: labelSchema, labelZh: labelZhSchema, pricePence: signedPenceSchema, reason: z.string().trim().min(1, 'REASON_REQUIRED').max(200) }),
]);

const updateSchema = guardSchema.extend({
  /** null: the booked service's line before it has a row of its own. */
  itemId: z.string().min(1).nullable(),
  label: labelSchema.optional(),
  labelZh: labelZhSchema,
  pricePence: signedPenceSchema.optional(),
  durationMin: minutesSchema.optional(),
  reason: reasonSchema,
  overrideClashes: z.boolean(),
});

const removeSchema = guardSchema.extend({ itemId: z.string().min(1) });

export type AddAppointmentItemInput = z.infer<typeof addSchema>;
export type UpdateAppointmentItemInput = z.infer<typeof updateSchema>;
export type RemoveAppointmentItemInput = z.infer<typeof removeSchema>;

export type AppointmentItemResult =
  | { success: true }
  | { success: false; error: string }
  | { success: false; clashes: MoveClash[] };

/** Every write here answers to the same gate, before any read. */
async function adminSession(locale: Locale): Promise<{ userId: string } | { error: string }> {
  const session = await verifySession();
  return session.role === 'ADMIN' ? { userId: session.userId } : { error: bookingErrorText(locale, 'NOT_AUTHORISED') };
}

function issueText(locale: Locale, issue: { message: string } | undefined): string {
  const code = issue?.message;
  return code && (ITEM_ERROR_CODES as readonly string[]).includes(code)
    ? itemErrorText(locale, code as ItemErrorCode)
    : bookingErrorText(locale, 'INVALID_REQUEST');
}

const currentSelect = {
  id: true, status: true, date: true, userId: true, stylistId: true, serviceId: true,
  priceAtBooking: true, durationAtBooking: true, treatwellBookingId: true,
  stylist: { select: { treatwellExternalId: true } },
  service: { select: { name: true, duration: true, treatwellExternalId: true } },
} satisfies Prisma.AppointmentSelect;
type Current = Prisma.AppointmentGetPayload<{ select: typeof currentSelect }>;

async function loadCurrent(tx: Prisma.TransactionClient, appointmentId: string): Promise<Current> {
  const current = await tx.appointment.findUnique({ where: { id: appointmentId }, select: currentSelect });
  if (!current) throw new BookingError('APPOINTMENT_NOT_FOUND');
  // A cancelled booking's bill is history; a completed one is still settled at the desk.
  if (current.status === 'CANCELLED') throw new ItemError('CANCELLED');
  return current;
}

/** The PUBLISHED Chinese name of a service, snapshotted with the line (none: English only). */
async function serviceNameZh(tx: Pick<Prisma.TransactionClient, 'contentTranslation'>, serviceId: string): Promise<string | null> {
  const row = await tx.contentTranslation.findUnique({
    where: { entityType_entityId_locale: { entityType: 'SERVICE', entityId: serviceId, locale: 'zh-HK' } },
    select: { fieldsJson: true },
  });
  try {
    const name = row ? (JSON.parse(row.fieldsJson) as { name?: unknown }).name : null;
    return typeof name === 'string' && name.trim() ? name.trim() : null;
  } catch {
    return null;
  }
}

/**
 * The booked service as a real line, made on the bill's first edit so staff can
 * reprice it: priced from priceAtBooking, as long as the booking runs. Until
 * then computeBill shows it as a virtual line. Returns the live row (made or found).
 * A price that was never recorded makes no row unless staff give one now.
 */
async function ensureBookedLine(
  tx: Prisma.TransactionClient,
  current: Current,
  adminId: string,
  pricePence?: number,
): Promise<{ id: string; pricePence: number; durationMin: number; created: boolean } | null> {
  const live = await tx.appointmentItem.findFirst({
    where: { appointmentId: current.id, kind: 'BOOKED', removedAt: null },
    select: { id: true, pricePence: true, durationMin: true },
    orderBy: { createdAt: 'asc' },
  });
  if (live) return { ...live, created: false };
  const price = current.priceAtBooking === null ? pricePence : toPence(current.priceAtBooking);
  if (price === undefined) return null;
  // Lines kept through a service change already count in the length: never twice.
  const others = await tx.appointmentItem.findMany({
    where: { appointmentId: current.id, removedAt: null, kind: { not: 'BOOKED' } },
    select: { kind: true, durationMin: true, removedAt: true },
  });
  const durationMin = bookedLineMinutes(current.durationAtBooking ?? current.service.duration, others);
  const created = await tx.appointmentItem.create({
    data: {
      appointmentId: current.id,
      kind: 'BOOKED',
      serviceId: current.serviceId,
      label: current.service.name,
      labelZh: await serviceNameZh(tx, current.serviceId),
      pricePence: price,
      durationMin,
      addedById: adminId,
    },
    select: { id: true },
  });
  return { id: created.id, pricePence: price, durationMin, created: true };
}

/**
 * Write the booking itself: its length moves with the lines' minutes, and its
 * updatedAt moves either way, so the optimistic guard catches a second admin
 * and the Google Calendar push sees a change. Added time only warns: the clash
 * scan is the board's own (admin-move-clashes.ts), run in this transaction.
 * Never touches notificationVersion: no email goes to anyone.
 */
async function writeBooking(
  tx: Prisma.TransactionClient,
  current: Current,
  input: { expectedUpdatedAt: string; deltaMinutes: number; overrideClashes: boolean; requiresPatchTest: boolean },
): Promise<{ kind: 'clashes'; clashes: MoveClash[] } | { kind: 'written'; durationChanged: boolean; durationMin: number }> {
  const before = current.durationAtBooking ?? current.service.duration;
  const durationMin = Math.max(MIN_DURATION_MINUTES, before + input.deltaMinutes);
  const durationChanged = durationMin !== before;
  // The board and the dialog hold a booking to 12 hours; a line never stretches it past that
  // (one already longer, resized on the board, may still shrink).
  if (durationMin > before && durationMin > MAX_LINE_MINUTES) throw new ItemError('MINUTES_INVALID');
  if (durationMin > before || input.requiresPatchTest) {
    const clashes = await describeAdminMoveClashes(tx, {
      appointmentId: current.id,
      stylistId: current.stylistId,
      start: current.date,
      durationMin,
      userId: current.userId,
      requiresPatchTest: input.requiresPatchTest,
    });
    if (clashes.length > 0 && !input.overrideClashes) return { kind: 'clashes', clashes };
  }

  const treatwellApi = getTreatwellApiConfiguration();
  const changed = await tx.appointment.updateMany({
    where: { id: current.id, updatedAt: new Date(input.expectedUpdatedAt) },
    data: {
      updatedAt: new Date(),
      ...(durationChanged
        ? {
            durationAtBooking: durationMin,
            // As editAppointmentByAdmin: a booking whose length changed is resent to Treatwell when that API is on.
            treatwellSyncStatus: changedTreatwellSyncStatus({
              apiReady: treatwellApi.enabled && treatwellApi.configured,
              treatwellBookingId: current.treatwellBookingId,
              stylistExternalId: current.stylist.treatwellExternalId,
              serviceExternalId: current.service.treatwellExternalId,
            }),
            treatwellSyncError: null,
          }
        : {}),
    },
  });
  if (changed.count !== 1) throw new BookingError('STALE');
  return { kind: 'written', durationChanged, durationMin };
}

type Outcome = { kind: 'clashes'; clashes: MoveClash[] } | { kind: 'written'; durationChanged: boolean };

async function run(
  locale: Locale,
  label: string,
  work: () => Promise<Outcome>,
): Promise<AppointmentItemResult> {
  try {
    const outcome = await work();
    if (outcome.kind === 'clashes') return { success: false, clashes: outcome.clashes };
    // A longer or shorter booking holds the chair differently: the busy feed
    // drops its cache and the Google diary is pushed (invalidateStylistIcalFeed),
    // as for any board edit. A price alone changes neither.
    if (outcome.durationChanged) invalidateStylistIcalFeed();
    revalidateAllLocales(revalidatePath, '/admin');
    // The customer sees the lines and the new total in My Bookings (owner decision 2026-12-10, Q3.2).
    revalidateAllLocales(revalidatePath, '/appointments');
    return { success: true };
  } catch (error) {
    if (error instanceof ItemError) return { success: false, error: itemErrorText(locale, error.code) };
    if (!(error instanceof BookingError)) console.error(`${label} failed`, describeFault(error));
    return { success: false, error: describeBookingError(error, locale, 'ADMIN_UPDATE_FAILED') };
  }
}

/** Add a line: a service from the menu, a typed item, or a price adjustment. */
export async function addAppointmentItem(input: AddAppointmentItemInput): Promise<AppointmentItemResult> {
  const locale = await getActionLocale();
  const admin = await adminSession(locale);
  if ('error' in admin) return { success: false, error: admin.error };
  const parsed = addSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: issueText(locale, parsed.error.issues[0]) };
  const data = parsed.data;

  return run(locale, 'addAppointmentItem', () => runSerializableWithRetry(async (tx) => {
    const current = await loadCurrent(tx, data.appointmentId);

    let line: { kind: string; serviceId: string | null; label: string; labelZh: string | null; durationMin: number; requiresPatchTest: boolean };
    if (data.source === 'SERVICE') {
      const service = await tx.service.findUnique({
        where: { id: data.serviceId },
        select: { id: true, name: true, price: true, isBookable: true, requiresPatchTest: true },
      });
      // Retired options are never offered for new work, here as in the booking dialog.
      if (!service || !service.isBookable) throw new ItemError('SERVICE_UNAVAILABLE');
      // Any price but the listed one is a price change, and says why.
      if (data.pricePence !== toPence(service.price) && !data.reason) throw new ItemError('REASON_REQUIRED');
      line = {
        kind: 'ADDED', serviceId: service.id, label: service.name, labelZh: await serviceNameZh(tx, service.id),
        durationMin: data.durationMin, requiresPatchTest: service.requiresPatchTest,
      };
    } else {
      line = {
        kind: data.source, serviceId: null, label: data.label, labelZh: data.labelZh || null,
        durationMin: data.source === 'CUSTOM' ? data.durationMin : 0, requiresPatchTest: false,
      };
    }

    const booked = await ensureBookedLine(tx, current, admin.userId);
    const written = await writeBooking(tx, current, {
      expectedUpdatedAt: data.expectedUpdatedAt,
      deltaMinutes: line.durationMin,
      overrideClashes: data.source === 'ADJUSTMENT' ? false : data.overrideClashes,
      requiresPatchTest: line.requiresPatchTest,
    });
    // Nothing is kept from a refused attempt: the transaction rolls back the booked line too.
    if (written.kind === 'clashes') throw new ClashesFound(written.clashes);

    const item = await tx.appointmentItem.create({
      data: {
        appointmentId: current.id,
        kind: line.kind,
        serviceId: line.serviceId,
        label: line.label,
        labelZh: line.labelZh,
        pricePence: data.pricePence,
        durationMin: line.durationMin,
        reason: data.reason || null,
        addedById: admin.userId,
      },
      select: { id: true },
    });
    await appendAuditEvent({
      actorUserId: admin.userId,
      action: 'APPOINTMENT.ITEM_ADDED',
      targetType: 'Appointment',
      targetId: current.id,
      metadata: {
        itemId: item.id, kind: line.kind, serviceId: line.serviceId, pricePence: data.pricePence, durationMin: line.durationMin,
        bookingMinutes: written.durationMin, bookedLineCreated: booked?.created ?? false,
        clashOverridden: data.source !== 'ADJUSTMENT' && data.overrideClashes,
      },
    }, tx);
    return { kind: 'written' as const, durationChanged: written.durationChanged };
  }).catch(clashesAsOutcome));
}

/**
 * Change a line's price, name or minutes. A new price always says why. The
 * booked service's line (itemId null) is made first if it has no row yet.
 */
export async function updateAppointmentItem(input: UpdateAppointmentItemInput): Promise<AppointmentItemResult> {
  const locale = await getActionLocale();
  const admin = await adminSession(locale);
  if ('error' in admin) return { success: false, error: admin.error };
  const parsed = updateSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: issueText(locale, parsed.error.issues[0]) };
  const data = parsed.data;

  return run(locale, 'updateAppointmentItem', () => runSerializableWithRetry(async (tx) => {
    const current = await loadCurrent(tx, data.appointmentId);

    let bookedLineCreated = false;
    let itemId = data.itemId;
    if (itemId === null) {
      // A booked price never recorded is set here, as its first price.
      const booked = await ensureBookedLine(tx, current, admin.userId, data.pricePence);
      if (!booked) throw new ItemError('PRICE_UNKNOWN');
      itemId = booked.id;
      bookedLineCreated = booked.created;
    } else {
      // The bill's first edit makes the booked line, whichever line it is.
      bookedLineCreated = (await ensureBookedLine(tx, current, admin.userId))?.created ?? false;
    }

    const item = await tx.appointmentItem.findFirst({
      where: { id: itemId, appointmentId: current.id, removedAt: null },
      select: { id: true, kind: true, pricePence: true, durationMin: true, reason: true },
    });
    if (!item) throw new ItemError('ITEM_NOT_FOUND');

    const pricePence = data.pricePence ?? item.pricePence;
    const priceChanged = pricePence !== item.pricePence;
    if (priceChanged && !data.reason) throw new ItemError('REASON_REQUIRED');
    // Only an adjustment takes money off; an adjustment takes no time.
    if (item.kind !== 'ADJUSTMENT' && pricePence < 0) return invalid();
    const durationMin = item.kind === 'ADJUSTMENT' ? 0 : data.durationMin ?? item.durationMin;

    const written = await writeBooking(tx, current, {
      expectedUpdatedAt: data.expectedUpdatedAt,
      deltaMinutes: durationMin - item.durationMin,
      overrideClashes: data.overrideClashes,
      requiresPatchTest: false,
    });
    if (written.kind === 'clashes') throw new ClashesFound(written.clashes);

    await tx.appointmentItem.update({
      where: { id: item.id },
      data: {
        pricePence,
        durationMin,
        ...(data.label === undefined ? {} : { label: data.label }),
        ...(data.labelZh === undefined ? {} : { labelZh: data.labelZh || null }),
        // The latest reason stands beside the price; the audit log keeps every change.
        ...(data.reason ? { reason: data.reason } : {}),
      },
    });
    await appendAuditEvent({
      actorUserId: admin.userId,
      action: priceChanged ? 'APPOINTMENT.ITEM_PRICE_CHANGED' : 'APPOINTMENT.ITEM_UPDATED',
      targetType: 'Appointment',
      targetId: current.id,
      metadata: {
        itemId: item.id, kind: item.kind, pricePence, previousPricePence: item.pricePence,
        durationMin, previousDurationMin: item.durationMin, bookingMinutes: written.durationMin,
        bookedLineCreated, clashOverridden: data.overrideClashes,
      },
    }, tx);
    return { kind: 'written' as const, durationChanged: written.durationChanged };
  }).catch(clashesAsOutcome));
}

/** Take a line off the bill. Never deleted: removedAt/removedById keep the history. */
export async function removeAppointmentItem(input: RemoveAppointmentItemInput): Promise<AppointmentItemResult> {
  const locale = await getActionLocale();
  const admin = await adminSession(locale);
  if ('error' in admin) return { success: false, error: admin.error };
  const parsed = removeSchema.safeParse(input);
  if (!parsed.success) return { success: false, error: issueText(locale, parsed.error.issues[0]) };
  const data = parsed.data;

  return run(locale, 'removeAppointmentItem', () => runSerializableWithRetry(async (tx) => {
    const current = await loadCurrent(tx, data.appointmentId);
    const item = await tx.appointmentItem.findFirst({
      where: { id: data.itemId, appointmentId: current.id, removedAt: null },
      select: { id: true, kind: true, pricePence: true, durationMin: true },
    });
    if (!item) throw new ItemError('ITEM_NOT_FOUND');
    // Removing it would bring back the booked price unseen (computeBill's virtual line): reprice it instead.
    if (item.kind === 'BOOKED') throw new ItemError('BOOKED_NOT_REMOVABLE');
    const bookedLineCreated = (await ensureBookedLine(tx, current, admin.userId))?.created ?? false;

    // A shorter booking never clashes more than it did.
    const written = await writeBooking(tx, current, {
      expectedUpdatedAt: data.expectedUpdatedAt,
      deltaMinutes: -item.durationMin,
      overrideClashes: false,
      requiresPatchTest: false,
    });
    if (written.kind === 'clashes') throw new ClashesFound(written.clashes);

    await tx.appointmentItem.update({
      where: { id: item.id },
      data: { removedAt: new Date(), removedById: admin.userId },
    });
    await appendAuditEvent({
      actorUserId: admin.userId,
      action: 'APPOINTMENT.ITEM_REMOVED',
      targetType: 'Appointment',
      targetId: current.id,
      metadata: { itemId: item.id, kind: item.kind, pricePence: item.pricePence, durationMin: item.durationMin, bookingMinutes: written.durationMin, bookedLineCreated },
    }, tx);
    return { kind: 'written' as const, durationChanged: written.durationChanged };
  }).catch(clashesAsOutcome));
}

/**
 * Clashes found after the booked line was made must roll that row back, so
 * they leave the transaction as an error and come back here as the warning.
 */
class ClashesFound extends Error {
  constructor(readonly clashes: MoveClash[]) {
    super('CLASHES');
    this.name = 'ClashesFound';
  }
}

function clashesAsOutcome(error: unknown): Outcome {
  if (error instanceof ClashesFound) return { kind: 'clashes', clashes: error.clashes };
  throw error;
}

function invalid(): never {
  throw new BookingError('INVALID_REQUEST');
}

/** One line as the editor shows it. */
export type AdminBillLine = {
  id: string | null;
  kind: string;
  label: string;
  labelZh: string | null;
  pricePence: number;
  durationMin: number;
  reason: string | null;
};

export type AdminBillView = {
  appointmentId: string;
  status: string;
  lines: AdminBillLine[];
  known: boolean;
  itemsTotalPence: number;
  /** null when the discount is not one percent of the lines (NHS/student booking, legacy close consultation). */
  tierDiscountPercent: number | null;
  tierDiscountPence: number;
  creditPence: number;
  dueTotalPence: number;
  depositNetPence: number;
  paidInSalonPence: number;
  paidTotalPence: number;
  leftToPayPence: number;
};

/** The bill for the booking dialog. Admin only; every amount is the server's (computeBill). */
export async function getAppointmentBillForAdmin(appointmentId: string): Promise<{ success: true; bill: AdminBillView } | { success: false; error: string }> {
  const locale = await getActionLocale();
  const admin = await adminSession(locale);
  if ('error' in admin) return { success: false, error: admin.error };
  if (typeof appointmentId !== 'string' || !appointmentId) return { success: false, error: bookingErrorText(locale, 'INVALID_REQUEST') };

  const row = await prisma.appointment.findUnique({
    where: { id: appointmentId },
    select: {
      ...billSelect, id: true, status: true, serviceId: true, durationAtBooking: true,
      service: { select: { name: true, duration: true } },
      items: { ...billSelect.items, select: { ...billSelect.items.select, reason: true } },
    },
  });
  if (!row) return { success: false, error: bookingErrorText(locale, 'APPOINTMENT_NOT_FOUND') };
  const input = loadBillInput(row);
  const bill = computeBill(input);
  // One percent describes the discount only when it is a percent of every
  // line: not on an NHS/student booking (its own line carries a frozen
  // amount) nor on a legacy close consultation (100% of the booked line only).
  const percentOfLines = input.bookedLineTierDiscountPence == null && (row.tierDiscountPercent ?? 0) < LEGACY_FREE_BOOKED_LINE_PERCENT;
  const reasons = new Map(row.items.map((item) => [item.id, item.reason]));
  // The virtual booked line has no row: its Chinese name is the published one, read only when it shows.
  const virtualZh = bill.lines.some((line) => line.id === null) ? await serviceNameZh(prisma, row.serviceId) : null;
  return {
    success: true,
    bill: {
      appointmentId: row.id,
      status: row.status,
      lines: bill.lines.map((line) => ({
        ...line,
        labelZh: line.id === null ? virtualZh : line.labelZh,
        // The virtual booked line takes what its row would: the length less the other lines.
        durationMin: line.id === null ? bookedLineMinutes(row.durationAtBooking ?? row.service.duration, row.items) : line.durationMin,
        reason: line.id === null ? null : reasons.get(line.id) ?? null,
      })),
      known: bill.known,
      itemsTotalPence: bill.itemsTotalPence,
      tierDiscountPercent: percentOfLines ? row.tierDiscountPercent : null,
      tierDiscountPence: bill.tierDiscountPence,
      creditPence: bill.creditPence,
      dueTotalPence: bill.dueTotalPence,
      depositNetPence: bill.depositNetPence,
      paidInSalonPence: bill.paidInSalonPence,
      paidTotalPence: bill.paidTotalPence,
      leftToPayPence: bill.leftToPayPence,
    },
  };
}
