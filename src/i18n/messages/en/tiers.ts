import type { MessageTree } from '../../format';

/** Customer tiers (lib/customer-tier.ts, owner decisions 2026-12-10): staff and customer views. */
const tiers = {
  label: {
    NONE: 'No tier',
    VIP1: 'VIP 1',
    VIP2: 'VIP 2',
    CLOSE: 'Close customer',
  },
  /** The small tag beside a customer's name. NONE shows no tag. */
  badge: {
    VIP1: 'VIP 1',
    VIP2: 'VIP 2',
    CLOSE: 'Close',
  },
  discount: '{tier} discount −{amount}',
  /** Emails and summaries that show the discount as a label and a value. */
  discountLabel: '{tier} discount',
  discountValue: '−{amount}',
  /** The booking page's price block (components/booking/TierPriceRows.tsx). */
  booking: {
    priceAfter: 'Your price',
    noDeposit: 'No deposit needed. As a close customer of the salon you pay nothing now: the price is paid in the salon. The salon will confirm your request.',
    /** A VIP on an NHS/student option (pricing/tier-quote.ts priceForTier): never both, the cheaper of the two. */
    nhsIsLower: 'Your {tier} discount is not combined with an NHS or student price. You pay whichever is lower: here, the NHS or student price.',
    standardIsLower: 'Your {tier} discount is not combined with an NHS or student price. You pay whichever is lower: here, the standard price less your {tier} discount.',
  },
  /** Admin → Users: every customer, with the tier select. */
  users: {
    title: 'Customers',
    intro: 'Every customer account: Google, email sign-up and walk-ins entered by staff. Erased accounts are not listed. Only an administrator can set a tier; a customer never can. A new tier applies to new bookings only.',
    filterLabel: 'Show',
    filters: { ALL: 'All', GOOGLE: 'Google', EMAIL: 'Email', WALK_IN: 'Walk-in', VIP1: 'VIP 1', VIP2: 'VIP 2', CLOSE: 'Close customers' },
    kinds: { GOOGLE: 'Google', EMAIL: 'Email', WALK_IN: 'Walk-in' },
    searchLabel: 'Search customers',
    searchPlaceholder: 'Name, email or phone',
    search: 'Search',
    empty: 'No customers match.',
    noEmail: 'No email',
    columns: { name: 'Name', contact: 'Contact', kind: 'Account', tier: 'Tier', action: 'Action' },
  },
  /** The tier select on each customer row (components/admin/CustomerTierSelect.tsx). */
  select: {
    label: 'Tier for {name}',
    saving: 'Saving…',
    saved: 'Saved',
  },
  /** setCustomerTier refusals (actions/admin-customer-tier.ts). */
  errors: {
    UNAUTHORIZED: 'Only an administrator can change a tier.',
    INVALID: 'That tier could not be saved. Refresh the page and try again.',
    NOT_FOUND: 'This customer no longer exists.',
    NOT_CUSTOMER: 'Tiers are for customers, not administrators.',
    ERASED: 'This customer’s data was erased, so they have no tier.',
    STALE: 'Someone else changed this tier just now. Refresh the page and try again.',
    FAILED: 'The tier could not be saved. Please try again.',
  },
  /** /booking-terms (components/legal/TierTerms.tsx) and the privacy notice. */
  terms: {
    title: 'Customer tiers',
    set: 'The salon may give a customer a tier: VIP 1, VIP 2 or close customer. Only the salon sets or changes a tier; you cannot apply for one or change it yourself, and the salon may change or remove it at any time. A tier belongs to your account and cannot be transferred or sold.',
    vip: 'VIP 1 takes 10% and VIP 2 takes 20% off the listed price of a service. The discount is worked out when you book and shown before you confirm; any deposit is worked out from the price after the discount. A change of tier applies to new bookings, not to ones already made.',
    close: 'Close customers pay no deposit (no booking fee) when they book online. Every service, consultations and patch tests included, is at its normal price and paid in the salon. The salon still confirms each booking request.',
    noCombine: 'A tier discount is never combined with an NHS or student price. If you choose the NHS or student option, you pay whichever is lower: the NHS or student price, or the standard price less your tier discount. A tier discount has no cash value.',
  },
  privacy: {
    use: '<b>To apply your customer tier:</b> if the salon gives you one, we record the tier, when it was set and by which staff member, and the discount on each booking. Basis: contract (it sets the price of the service you book).',
  },
} satisfies MessageTree;

export default tiers;
