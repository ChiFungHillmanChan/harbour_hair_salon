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
} satisfies MessageTree;

export default tiers;
