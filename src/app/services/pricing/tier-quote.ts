import type { Prisma } from '@prisma/client';
import { isCustomerTier, tierDiscountPercentFor, tierWaivesDeposit, type CustomerTier } from '@/app/lib/customer-tier';
import { computeBill } from '../appointment-bill';
import type { PriceQuote, TierPricing } from './quote';
import { quoteForNewBooking, type QuotableServiceRow } from './quote-service';

// Customer tiers on a new booking (owner decisions 2026-12-10,
// docs/superpowers/plans/2026-12-10-client-requests-plan.md §1). The tier is
// always read from the customer's own row here, on the server, at the moment
// of quoting: never from the browser. A tier is not an offer or discount code,
// so DISCOUNTS_PAUSED does not touch it (see policy.ts).

/** Whether the booked service is itself a consultation or patch test. */
export type TierServiceKind = { isConsultation: boolean; isPatchTest: boolean };

/**
 * The tier's percent off this service at this price type. VIP1/VIP2 take
 * 10%/20% but never on the NHS/student price (Q1.1). A close customer takes 0
 * on everything, a consultation or patch test included: "it is not free, it is
 * just no booking fee" (owner 2026-12-11). Until then a close customer's
 * consultation took 100, and computeBill applied that 100 to every line staff
 * added; bookings that froze it are handled there.
 */
export function tierPercentForService(tier: CustomerTier, _service: TierServiceKind, priceType: string | null | undefined): number {
  return tierDiscountPercentFor(tier, priceType);
}

/**
 * The tier applied to a quote. The discount is computeBill's own arithmetic
 * (the one place a bill is added up), so the booking-time figure is exactly
 * what the bill shows later for the booked line.
 */
export function priceForTier(quote: Pick<PriceQuote, 'amountPence' | 'priceType'>, tier: CustomerTier, service: TierServiceKind): TierPricing {
  const percent = tierPercentForService(tier, service, quote.priceType);
  const { tierDiscountPence } = computeBill({
    priceAtBookingPence: quote.amountPence,
    bookedLabel: '',
    items: [],
    tierDiscountPercent: percent,
    consultationCreditPence: null,
    depositCapturedPence: 0,
    depositRefundedPence: 0,
    salonPayments: [],
  });
  return { tier, percent, discountPence: tierDiscountPence, payablePence: quote.amountPence - tierDiscountPence, waivesDeposit: tierWaivesDeposit(tier) };
}

/** The quote with its tier block. amountPence stays the list price (priceAtBooking). */
export function withTier(quote: PriceQuote, tier: CustomerTier, service: TierServiceKind): PriceQuote {
  return { ...quote, tier: priceForTier(quote, tier, service) };
}

/** The customer's tier as stored; anything unrecognised (or no row) is NONE. */
export async function readCustomerTier(db: Pick<Prisma.TransactionClient, 'user'>, userId: string): Promise<CustomerTier> {
  const row = await db.user.findUnique({ where: { id: userId }, select: { customerTier: true } });
  return isCustomerTier(row?.customerTier) ? row.customerTier : 'NONE';
}

/**
 * quoteForNewBooking plus the customer's tier, read in the same client (pass
 * the booking transaction, so the tier the booking records is the one its
 * snapshot saw).
 */
export async function quoteForCustomer(
  db: Pick<Prisma.TransactionClient, 'service' | 'user'>,
  serviceId: string,
  userId: string,
  channel: 'CUSTOMER' | 'ADMIN' = 'CUSTOMER',
): Promise<{ service: QuotableServiceRow; quote: PriceQuote }> {
  const { service, quote } = await quoteForNewBooking(db, serviceId, channel);
  const tier = await readCustomerTier(db, userId);
  return { service, quote: withTier(quote, tier, service) };
}

/**
 * The Appointment's tier snapshot (tierAtBooking, tierDiscountPercent,
 * tierDiscountPence). A later tier change never reprices the booking. Nothing
 * for a quote with no tier block.
 */
export function tierSnapshot(quote: Pick<PriceQuote, 'tier'>): { tierAtBooking?: string; tierDiscountPercent?: number; tierDiscountPence?: number } {
  const tier = quote.tier;
  return tier ? { tierAtBooking: tier.tier, tierDiscountPercent: tier.percent, tierDiscountPence: tier.discountPence } : {};
}
