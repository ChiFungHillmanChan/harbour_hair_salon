/**
 * Announce that this tab signed in without leaving the page (the booking
 * page's inline panel, plan §5 A0), so the header — which otherwise re-reads
 * the session hint only on navigation — shows the account straight away.
 */
export const SESSION_CHANGED_EVENT = 'harbour:session-changed';

export function announceSessionChange(): void {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SESSION_CHANGED_EVENT));
}
