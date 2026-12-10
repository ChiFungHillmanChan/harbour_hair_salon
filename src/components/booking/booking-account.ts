/** Who is booking, as /book knows it: null = signed out (plan §5 A0). */
export type BookingAccount = { email: string; verified: boolean } | null;

/** Whether the confirm step must show the account panel instead of the request form. */
export function needsAccountStep(account: BookingAccount | undefined): boolean {
  // undefined: an older caller that only renders the wizard for confirmed accounts.
  return account !== undefined && (account === null || !account.verified);
}
