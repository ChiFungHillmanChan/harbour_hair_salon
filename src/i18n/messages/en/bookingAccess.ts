import type { MessageTree } from '../../format';

/** Signing in or signing up inside the booking flow, and coming back to the same step (plan §5 A0). */
const bookingAccess = {
  signInToConfirm: 'Sign in to confirm your booking',
} satisfies MessageTree;

export default bookingAccess;
