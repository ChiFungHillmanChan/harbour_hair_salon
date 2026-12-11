import type { MessageTree } from '../../format';

/** Refunding a deposit without cancelling the booking (plan §7b). */
const depositRefund = {
  button: 'Refund deposit',
  /** Square UK: a pending refund shows within 1–3 working days, done in 2–7. Staff wording. */
  timing: 'Customers usually see the refund within 2–3 working days; depending on their bank it can take up to 7–10 working days.',
  /** The same, said to the customer (My Bookings, the email, /booking-terms). */
  timingCustomer: 'You should usually see the refund within 2–3 working days; depending on your bank it can take up to 7–10 working days.',
  /** Admin → Schedule → booking: the "Refund deposit" panel (components/admin/DepositRefundButton.tsx). */
  panel: {
    help: 'Refund all or part of the deposit without cancelling the booking (for example a deposit taken by mistake). Up to {amount} can be refunded.',
    /** A cancelled booking: the deposit kept on a late cancellation or no-show, given back as goodwill. */
    helpCancelled: 'Refund all or part of the deposit kept when this booking was cancelled (for example as goodwill after a late cancellation or a no-show). The booking stays cancelled. Up to {amount} can be refunded.',
    amount: 'Amount to refund (£)',
    note: 'Reason (for staff, not sent to the customer)',
    notePlaceholder: 'e.g. deposit taken by mistake',
    notify: 'Email the customer that the deposit was refunded',
    confirm: 'Refund {amount} to {customer}? The booking is not cancelled.',
    confirmCancelled: 'Refund {amount} to {customer}? The booking stays cancelled.',
    submit: 'Refund {amount}',
    sending: 'Refunding…',
    back: 'Back',
  },
  /** The panel's answers (actions/admin-deposit-refund.ts). */
  result: {
    refunded: 'Refunded {amount}. The booking is unchanged.',
    emailed: 'The customer has been emailed.',
    notEmailed: 'The customer was not emailed.',
    unconfirmed: 'The {amount} refund was sent to Square but Square has not confirmed it yet. It is retried automatically with the same key, so it can never be paid twice; use Re-check payment in a few minutes. The customer has not been emailed.',
    failed: 'Square refused the {amount} refund, so nothing was refunded. Check the Square Dashboard, or refund the customer another way.',
    amountInvalid: 'Enter an amount in pounds and pence, at least £0.01.',
    noteRequired: 'Give a reason for the refund (at most {max} characters).',
    tooMuch: 'At most {amount} can still be refunded.',
    nothingLeft: 'This deposit has already been refunded in full.',
    changed: 'This deposit changed while the dialog was open (perhaps it was just refunded). The board has been refreshed: check it before trying again.',
    notTaken: 'This booking has no deposit taken to refund.',
    unavailable: 'Square payments are switched off here, or this deposit was taken with other Square credentials, so it cannot be refunded from this site. Refund it in the Square Dashboard.',
    notFound: 'This booking no longer exists. Close it and refresh the board.',
    error: 'The refund could not be started. Nothing was refunded; try again.',
  },
  /** The customer's email (services/email-content.ts DEPOSIT_REFUNDED). */
  email: {
    subject: 'Your {amount} deposit has been refunded — Harbour Hair Salon',
    preview: 'We’ve refunded {amount} to the card you paid with.',
    eyebrow: 'Deposit refunded',
    title: 'Your deposit has been refunded',
    intro: 'We’ve refunded {amount} of your deposit to the card you paid with.',
    refundedLabel: 'Refunded',
    footnote: 'This refund does not change your booking.',
    cta: 'View my bookings',
  },
} satisfies MessageTree;

export default depositRefund;
