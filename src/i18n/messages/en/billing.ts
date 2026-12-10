import type { MessageTree } from '../../format';

/** An appointment's bill and the money taken for it (services/appointment-bill.ts). */
const billing = {
  total: 'Total',
  paid: 'Paid',
  leftToPay: 'Left to pay',
  overpaid: 'Overpaid {amount}',
  unknown: 'Price not known',
  method: {
    CASH: 'Cash',
    CARD_TERMINAL: 'Card (terminal)',
    BANK_TRANSFER: 'Bank transfer',
    OTHER: 'Other',
  },
} satisfies MessageTree;

export default billing;
