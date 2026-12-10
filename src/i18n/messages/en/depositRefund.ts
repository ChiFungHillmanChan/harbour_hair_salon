import type { MessageTree } from '../../format';

/** Refunding a deposit without cancelling the booking (plan §7b). */
const depositRefund = {
  button: 'Refund deposit',
  /** Square UK: a pending refund shows within 1–3 working days, done in 2–7. */
  timing: 'The customer usually sees the refund within 2–3 working days; depending on their bank it can take up to 7–10 working days.',
} satisfies MessageTree;

export default depositRefund;
