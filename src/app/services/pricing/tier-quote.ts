import type { Prisma } from '@prisma/client';
import { isCustomerTier, TIER_DISCOUNT_PERCENT, tierWaivesDeposit, type CustomerTier } from '@/app/lib/customer-tier';
import { computeBill } from '../appointment-bill';
import { toPence } from './money';
import type { PriceQuote, TierPricing } from './quote';
import { quoteForNewBooking, type QuotableServiceRow } from './quote-service';

// Customer tiers on a new booking (owner decisions 2026-12-10,
// docs/superpowers/plans/2026-12-10-client-requests-plan.md §1). The tier is
// always read from the customer's own row here, on the server, at the moment
// of quoting: never from the browser. A tier is not an offer or discount code,
// so DISCOUNTS_PAUSED does not touch it (see policy.ts).

/** What computeBill charges for one line at this tier percent: the one place a discount is worked out. */
function billedAt(pricePence: number, percent: number, bookedLineTierDiscountPence?: number): { discountPence: number; payablePence: number } {
  const bill = computeBill({
    priceAtBookingPence: pricePence,
    bookedLabel: '',
    items: [],
    tierDiscountPercent: percent,
    bookedLineTierDiscountPence,
    consultationCreditPence: null,
    depositCapturedPence: 0,
    depositRefundedPence: 0,
    salonPayments: [],
  });
  return { discountPence: bill.tierDiscountPence, payablePence: bill.dueTotalPence };
}

/**
 * The tier applied to a quote. VIP1/VIP2 take 10%/20% of a standard price;
 * NONE and CLOSE take nothing, a close customer's consultation or patch test
 * included (owner 2026-12-11: "it is not free, it is just no booking fee").
 *
 * An NHS/student price never stacks with a tier discount (Q1.1), but a tier
 * customer never pays more for choosing it either (owner rule 2026-12-10,
 * made true 2026-12-11; until then a VIP 2 paid £32 for a £40 standard cut but
 * £36 for its £36 NHS option): they pay the cheaper of the NHS price with no
 * tier discount and the standard option's price (`standardPence`, see
 * standardPairPence) less the tier discount. The difference is frozen as the
 * NHS line's own discount (tierDiscountPence; computeBill's
 * bookedLineTierDiscountPence) and `percent` stays the tier's, for lines staff
 * add (owner decision 2026-12-10 round 3: a VIP's discount applies to them).
 * Without a standard option to compare, the NHS price stands.
 */
export function priceForTier(quote: Pick<PriceQuote, 'amountPence' | 'priceType'>, tier: CustomerTier, standardPence: number | null = null): TierPricing {
  const percent = TIER_DISCOUNT_PERCENT[tier];
  const waivesDeposit = tierWaivesDeposit(tier);
  if (quote.priceType !== 'NHS') {
    return { tier, percent, ...billedAt(quote.amountPence, percent), waivesDeposit };
  }
  const compared = standardPence !== null && percent > 0;
  // The standard price less the tier discount, added up by computeBill like any bill.
  const viaStandard = compared ? billedAt(standardPence, percent).payablePence : null;
  const lineDiscount = viaStandard === null ? 0 : Math.max(0, quote.amountPence - viaStandard);
  return {
    tier,
    percent,
    ...billedAt(quote.amountPence, percent, lineDiscount),
    waivesDeposit,
    ...(compared ? { standardPence } : {}),
  };
}

/** The quote with its tier block. amountPence stays the list price (priceAtBooking). */
export function withTier(quote: PriceQuote, tier: CustomerTier, standardPence: number | null = null): PriceQuote {
  return { ...quote, tier: priceForTier(quote, tier, standardPence) };
}

/**
 * The standard option an NHS/student option is compared with (priceForTier):
 * the same menu item and hair length (the schema's pair, offeringId +
 * hairLength + priceType), still open for new bookings — a retired standard
 * option's price is no longer a price anyone can book. Null, and no query,
 * when there is nothing to compare: not an NHS option, no menu item, or a tier
 * that takes no discount.
 */
export async function standardPairPence(
  db: Pick<Prisma.TransactionClient, 'service'>,
  service: { offeringId: string | null; hairLength: string | null; priceType: string },
  tier: CustomerTier,
): Promise<number | null> {
  if (service.priceType !== 'NHS' || !service.offeringId || TIER_DISCOUNT_PERCENT[tier] <= 0) return null;
  const pair = await db.service.findFirst({
    where: { offeringId: service.offeringId, hairLength: service.hairLength, priceType: 'STANDARD', isBookable: true },
    select: { price: true },
    orderBy: { id: 'asc' },
  });
  return pair ? toPence(pair.price) : null;
}

/** withTier, reading the standard option an NHS/student quote is compared with in the same client. */
export async function withTierFrom(
  db: Pick<Prisma.TransactionClient, 'service'>,
  quote: PriceQuote,
  tier: CustomerTier,
  service: { offeringId: string | null; hairLength: string | null; priceType: string },
): Promise<PriceQuote> {
  return withTier(quote, tier, await standardPairPence(db, service, tier));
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
  return { service, quote: await withTierFrom(db, quote, tier, service) };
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
