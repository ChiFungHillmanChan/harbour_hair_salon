// Customer tiers (owner decisions 2026-12-10, docs/superpowers/plans/2026-12-10-client-requests-plan.md §1).
// Every customer has one (Google, email or walk-in); only an administrator sets
// it, and money paths always read it from the database, never from the browser.
// Pure: no database, safe in client components.

export const CUSTOMER_TIERS = ['NONE', 'VIP1', 'VIP2', 'CLOSE'] as const;
export type CustomerTier = (typeof CUSTOMER_TIERS)[number];

export function isCustomerTier(value: unknown): value is CustomerTier {
  return typeof value === 'string' && (CUSTOMER_TIERS as readonly string[]).includes(value);
}

/**
 * Percent off the standard price at booking. CLOSE is 0 on everything,
 * consultations and patch tests included: a close customer pays no deposit
 * (no booking fee) and the normal price in the salon (owner 2026-12-11: "it is
 * not free, it is just no booking fee"); staff lower a price by hand on the
 * bill (Q1.2).
 */
export const TIER_DISCOUNT_PERCENT: Record<CustomerTier, number> = {
  NONE: 0,
  VIP1: 10,
  VIP2: 20,
  CLOSE: 0,
};

/**
 * True only for CLOSE: no deposit, so no card step, no PaymentAttempt and no
 * Square call. Nothing else is waived: every service, a consultation or patch
 * test included, keeps its price and is paid in the salon (owner 2026-12-11;
 * until then a close customer's consultation was priced £0, which made the
 * bill swallow every line staff added to it).
 */
export function tierWaivesDeposit(tier: CustomerTier): boolean {
  return tier === 'CLOSE';
}

/**
 * The tier discount for a booking at this price type. VIP never stacks with
 * the NHS/student price (Q1.1): an NHS-priced booking takes 0.
 */
export function tierDiscountPercentFor(tier: CustomerTier, priceType: string | null | undefined): number {
  if (priceType === 'NHS') return 0;
  return TIER_DISCOUNT_PERCENT[tier];
}
