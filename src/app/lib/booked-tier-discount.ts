import { isCustomerTier } from './customer-tier';

// The customer tier discount frozen on a booking (owner decisions 2026-12-10):
// Appointment.tierAtBooking / tierDiscountPence, beside the list price in
// priceAtBooking. Emails (via their snapshot) and My Bookings read this, never
// the customer's tier today. Pure: safe in client components.

/** A real, positive discount; absent on bookings made before tiers. */
export type BookedTierDiscount = { tier: string; pence: number };

/** The booking's frozen discount from its columns: only a real, positive one. */
export function bookedTierDiscount(appointment: { tierAtBooking?: string | null; tierDiscountPence?: number | null }): BookedTierDiscount | null {
  const { tierAtBooking: tier, tierDiscountPence: pence } = appointment;
  return isCustomerTier(tier) && tier !== 'NONE' && typeof pence === 'number' && Number.isSafeInteger(pence) && pence > 0 ? { tier, pence } : null;
}

/** The discount in pence that can be vouched for, else 0. */
export function tierDiscountPence(discount: BookedTierDiscount | null | undefined): number {
  return discount && isCustomerTier(discount.tier) && discount.tier !== 'NONE' && Number.isSafeInteger(discount.pence) && discount.pence > 0 ? discount.pence : 0;
}

/** A known price with the tier discount taken off (never below 0): what the customer pays. */
export function priceAfterTier<P extends { amountPence: number }>(price: P, discount: BookedTierDiscount | null | undefined): P {
  const pence = tierDiscountPence(discount);
  return pence > 0 ? { ...price, amountPence: Math.max(0, price.amountPence - pence) } : price;
}
