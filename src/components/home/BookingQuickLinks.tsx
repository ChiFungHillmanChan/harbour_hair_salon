import { activeMarketplaces } from '@/app/services/marketplace-channels';
import { toTelHref } from '@/app/lib/phone';
import { whatsAppHref } from '@/app/lib/whatsapp';
import { isBookingAdvertised } from '@/app/lib/booking-maintenance';
import type { SiteSettings } from '@/app/services/site-settings-service';
import { getT } from '@/i18n/server';
import { localizeHref } from '@/i18n/paths';
import { BookingIntentLink } from './BookingIntentLink';
import { SHOW_MARKETPLACE_BOOKING_LINKS } from './marketplace-buttons';

const secondary = 'inline-flex min-h-11 flex-1 items-center justify-center border border-white/75 bg-black/20 px-3 py-2.5 sm:flex-none sm:px-5 sm:py-3 text-sm font-semibold text-white transition-colors hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white';

/**
 * Uses the homepage's cached settings; no live booking-readiness/database check.
 * Every button counts its clicks the same way (`booking_intent`, Vercel Analytics).
 */
export async function BookingQuickLinks({ settings, source = 'home_hero' }: {
  settings: Pick<SiteSettings, 'phone' | 'freshaUrl' | 'treatwellUrl' | 'booksyUrl'> & Partial<Pick<SiteSettings, 'bookingEnabled'>>;
  source?: 'home_hero' | 'location_page' | 'about_page';
}) {
  const [t, ta] = await Promise.all([getT('home'), getT('bookingAccess')]);
  const marketplaces = SHOW_MARKETPLACE_BOOKING_LINKS ? activeMarketplaces(settings) : [];
  // Only when /book would show the wizard (the cached switch and the two
  // environment guards: isBookingAdvertised, no query).
  const bookOnline = isBookingAdvertised(settings.bookingEnabled === true);
  const whatsApp = whatsAppHref(settings.phone, ta('home.whatsAppMessage'));

  return (
    <div className="mx-auto max-w-2xl" aria-labelledby={`${source}-booking-title`}>
      <h2 id={`${source}-booking-title`} className="text-lg font-semibold text-white">
        {t('booking.title')}
      </h2>
      <p className="mt-1 text-sm leading-relaxed text-zinc-200">
        {marketplaces.length > 0 ? t('booking.withPartners') : bookOnline || whatsApp ? ta('home.intro') : t('booking.phoneOnly')}
      </p>
      <div className="mt-4 flex flex-wrap justify-center gap-2 sm:gap-3">
        {bookOnline && (
          <BookingIntentLink
            href={localizeHref(t.locale, '/book')}
            channel="website"
            source={source}
            className="inline-flex min-h-11 w-full items-center justify-center bg-white px-4 py-2.5 sm:w-auto sm:px-5 sm:py-3 text-sm font-semibold text-zinc-900 transition-colors hover:bg-zinc-200 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white"
          >
            {ta('home.bookOnline')}
          </BookingIntentLink>
        )}
        <BookingIntentLink
          href={toTelHref(settings.phone)}
          channel="phone"
          source={source}
          className={bookOnline ? secondary : 'inline-flex min-h-11 w-full items-center justify-center bg-white px-4 py-2.5 sm:w-auto sm:px-5 sm:py-3 text-sm font-semibold text-zinc-900 transition-colors hover:bg-zinc-200 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-white'}
        >
          {t('booking.call', { phone: settings.phone })}
        </BookingIntentLink>
        {whatsApp && (
          <BookingIntentLink
            href={whatsApp}
            channel="whatsapp"
            source={source}
            target="_blank"
            rel="noopener noreferrer"
            className={secondary}
          >
            {ta('home.whatsApp')}
          </BookingIntentLink>
        )}
        {marketplaces.map(({ name, url }) => (
          <BookingIntentLink
            key={name}
            href={url}
            channel={name}
            source={source}
            target="_blank"
            rel="noopener noreferrer"
            className={secondary}
          >
            {t('booking.bookOn', { name })}
          </BookingIntentLink>
        ))}
      </div>
    </div>
  );
}
