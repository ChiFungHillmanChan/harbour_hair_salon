/**
 * Owner decision 2026-12-10 (plan §5, Q5.1): the website no longer sends its
 * own visitors to the commission-taking marketplaces. The "Book on Fresha /
 * Treatwell" buttons on the homepage and the location page (BookingQuickLinks,
 * TrustBar, VisitFollowBlock) are hidden, not deleted: set this to true to
 * bring them back (they still follow the URLs in Admin → Settings). Fresha and
 * Treatwell keep taking their own bookings, and /book still lists them while
 * online booking is closed (BookingClosedNotice). The footer's social icons
 * are profiles, not booking buttons, and stay.
 */
export const SHOW_MARKETPLACE_BOOKING_LINKS = false;
