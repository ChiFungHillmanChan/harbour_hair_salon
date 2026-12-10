'use client';

import type { BookingAccount } from './booking-account';
import { EmailCodePanel } from './EmailCodePanel';
import { InlineSignInPanel } from './InlineSignInPanel';

/**
 * What the confirm step shows instead of the request form until the
 * customer can send one: a sign-in panel, or the email-code panel. The
 * booking itself is still refused without both on the server (verifySession,
 * then EMAIL_NOT_VERIFIED in submitBooking).
 */
export function BookingAccountGate({ account, returnPath }: { account: BookingAccount; returnPath: string }) {
  if (!account) return <InlineSignInPanel returnPath={returnPath} />;
  if (!account.verified) return <EmailCodePanel email={account.email} returnPath={returnPath} />;
  return null;
}
