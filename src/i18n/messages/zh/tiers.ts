import type { Localized, Messages } from '../types';

const tiers: Localized<Messages['tiers']> = {
  label: {
    NONE: '一般顧客',
    VIP1: 'VIP 1',
    VIP2: 'VIP 2',
    CLOSE: '熟客',
  },
  badge: {
    VIP1: 'VIP 1',
    VIP2: 'VIP 2',
    CLOSE: '熟客',
  },
  discount: '{tier} 折扣 −{amount}',
};

export default tiers;
