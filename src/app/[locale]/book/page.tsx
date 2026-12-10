import type { Metadata } from 'next';
import prisma from '@/app/lib/prisma';
import { OG_BASE } from '@/app/lib/og-defaults';
import Image from 'next/image';
import { BookingWizard } from '@/components/booking/BookingWizard';
import { BookingClosedNotice, type BookingClosedContact } from '@/components/booking/BookingClosedNotice';
import { getAggregateRating } from '@/app/services/review-service';
import { redirect } from 'next/navigation';
import { isBookingAdvertised, isBookingEnabledFor } from '@/app/lib/booking-maintenance';
import { publicSquareConfig } from '@/app/lib/online-booking-lock';
import { activeMarketplaces } from '@/app/services/marketplace-channels';
import { getSession } from '@/app/lib/session';
import { EMAIL_VERIFICATION_SELECT, hasVerifiedEmail } from '@/app/lib/email-verification';
import { VerifyEmailResendForm } from '@/components/auth/VerifyEmailResendForm';
import { getSiteSettings } from '@/app/services/site-settings-service';
import { getPublicCatalog } from '@/app/services/pricing/public-catalog';
import { loadPublishedTranslations, overlay } from '@/app/services/content/translations';
import { getLocale, getT } from '@/i18n/server';
import { ClientMessages } from '@/i18n/ClientMessages';
import { alternatesFor, ogLocale } from '@/i18n/metadata';
import { localizeHref } from '@/i18n/paths';

export async function generateMetadata(): Promise<Metadata> {
  const [locale, t] = await Promise.all([getLocale(), getT('booking')]);
  return {
    title: t('meta.title'),
    description: t('meta.description'),
    alternates: alternatesFor(locale, '/book'),
    robots: { index: false, follow: true },
    openGraph: {
      ...OG_BASE,
      ...ogLocale(locale),
      title: t('meta.ogTitle'),
      description: t('meta.ogDescription'),
    },
  };
}

// Whether booking is open now lives in the database and the signed-in check
// moved here from middleware, so this route reads per-request state and cannot
// be ISR-cached.
//
// The cost of that is NOT negligible, and an earlier version of this comment
// claimed it was on the grounds that "SiteSettings is still cached" — which is
// wrong, because `isBookingEnabled()` on the very next line routes to
// `assertOnlineBookingReady`, which bypasses that cache by design. Every hit
// here used to be three or four uncached Neon queries, on a route linked from
// every page's footer and the sticky mobile bar. `isBookingEnabled()` is now
// cached for 60s and invalidated by the admin toggle; see booking-maintenance.ts
// for why that is safe. Keep it that way — and note the gate MUST stay above the
// sign-in redirect below, because a signed-out visitor is supposed to see the
// marketplace/phone page when booking is closed, not a sign-in redirect. The
// same order holds on /zh-hk/book. A signed-out visitor is answered from the
// day-cached switch alone (2026-11-08): the full gate would wake Neon on every
// crawler hit. If a feed outage has closed booking in opening hours they meet
// the closed page after signing in rather than before.
//
// Beta booking: while the public gate is closed, a signed-in account on the beta
// list (Admin → Settings) still gets the wizard. The session is read from the
// cookie alone, and `isBookingEnabledFor` runs no query at all for a signed-out
// visitor while booking is closed — they get the closed page, as before (beta
// testers sign in first).
export const dynamic = 'force-dynamic';

async function getStylists(locale: Awaited<ReturnType<typeof getLocale>>) {
  // Only public-safe fields — the full row includes the secret treatwellIcalUrl,
  // which must never reach this client component / the RSC payload.
  // Only stylists shown on the website (Admin → Stylists) are offered.
  const stylists = await prisma.stylist.findMany({
    where: { isActive: true, showOnWebsite: true },
    orderBy: { name: 'asc' },
    select: { id: true, name: true, role: true, imageUrl: true },
  });
  const translations = await loadPublishedTranslations(prisma, 'STYLIST', stylists.map((s) => s.id), locale);
  // Names are never translated; only the role line is. A role with no published
  // translation is shown in English, and the wizard marks it lang="en" so a
  // screen reader on /zh-hk pronounces it as English.
  return stylists.map((stylist) => {
    const { translated, ...localized } = overlay(stylist, translations.get(stylist.id), ['role']);
    return { ...localized, translated: locale === 'en-GB' || translated };
  });
}

/**
 * Phone and marketplace links come from SiteSettings so the salon can change
 * them from the admin panel without a redeploy — including removing one
 * entirely, which a hardcoded fallback used to make impossible.
 */
async function closedContact(): Promise<BookingClosedContact> {
  const settings = await getSiteSettings();
  return { phone: settings.phone, marketplaces: activeMarketplaces(settings) };
}

export default async function BookPage() {
  const [locale, t] = await Promise.all([getLocale(), getT('booking')]);

  const session = await getSession();
  // A signed-out visitor is only being shown the way in, so the day-cached
  // setting is enough and nothing here reaches Neon. The full gate runs for a
  // signed-in customer and again inside the booking transaction.
  const open = session?.userId
    ? await isBookingEnabledFor(session.userId)
    : isBookingAdvertised((await getSiteSettings()).bookingEnabled);
  if (!open) {
    const contact = await closedContact();
    return (
      <div className="min-h-screen bg-zinc-50 flex items-center justify-center px-4 py-8 sm:py-16">
        <div className="max-w-xl w-full bg-white rounded-lg shadow border border-zinc-200 p-5 sm:p-8 md:p-12 text-center">
          <BookingClosedNotice t={t} {...contact} />
        </div>
      </div>
    );
  }

  // Booking is open — it requires an account, so send anonymous visitors to
  // sign in (this gate used to live in middleware). Both hops stay in the
  // visitor's language, and the return target is still a relative path that
  // sanitizeRedirect accepts.
  const signIn = localizeHref(locale, `/auth/signin?redirect=${encodeURIComponent(localizeHref(locale, '/book'))}`);
  if (!session?.userId) redirect(signIn);

  // Booking needs a confirmed address; submitBooking refuses without one (see
  // lib/email-verification.ts). Say so up front, with a way to get a new link,
  // instead of letting the customer fill in the whole wizard first.
  const account = await prisma.user.findUnique({
    where: { id: session.userId },
    // The name and email also go to Square with a card deposit, to verify the card.
    // The phone pre-fills the contact number the booking asks for (lib/phone.ts).
    select: { email: true, name: true, phone: true, sessionVersion: true, ...EMAIL_VERIFICATION_SELECT },
  });
  // The cookie alone is not enough to show the account: a token revoked by
  // sign-out (or an erased account) is signed out — verifySession's rule, in
  // the same query.
  if (!account || account.sessionVersion !== (session.sessionVersion ?? 0)) redirect(signIn);
  if (!hasVerifiedEmail(account)) {
    const ta = await getT('auth');
    return (
      <div className="min-h-screen bg-zinc-50 flex items-center justify-center px-4 py-8 sm:py-16">
        <div className="max-w-xl w-full bg-white rounded-lg shadow border border-zinc-200 p-5 sm:p-8 md:p-12 text-center">
          <div className="w-12 h-[2px] bg-zinc-300 mx-auto mb-6" />
          <h1 className="text-3xl md:text-4xl font-serif text-zinc-900 mb-4 tracking-tight">{ta('verifyEmail.promptTitle')}</h1>
          <p className="text-zinc-600 leading-relaxed mb-8 break-words">{ta('verifyEmail.promptBody', { email: account.email })}</p>
          <ClientMessages sections={{ auth: ['verifyEmail'] }}>
            <VerifyEmailResendForm email={account.email} />
          </ClientMessages>
        </div>
      </div>
    );
  }

  // The closed-booking contact is for the wizard: booking can close while it is
  // open (the nightly pause, or staff switching it off). Settings are cached and
  // already read by the layout, so this costs no extra query.
  const [catalog, stylists, aggregateRating, contact] = await Promise.all([
    getPublicCatalog(locale),
    getStylists(locale),
    getAggregateRating(),
    closedContact(),
  ]);

  return (
    <div className="min-h-screen bg-zinc-50">
      {/* Hero Section */}
      <section className="relative py-6 md:py-24 bg-zinc-900 text-white overflow-hidden">
        <div className="absolute inset-0">
          <Image
            src="/images/hero-salon.webp"
            alt={t('hero.heroAlt')}
            fill
            priority
            sizes="100vw"
            className="object-cover opacity-25 md:opacity-40"
          />
        </div>
        <div className="relative z-10 container mx-auto px-4 text-center">
          <div className="hidden md:block w-12 h-[2px] bg-white/50 mx-auto mb-6" />
          <h1 className="text-3xl md:text-6xl font-serif mb-3 md:mb-6 tracking-tight">
            {t('hero.titleStart')} <span className="text-zinc-200 md:text-zinc-400">{t('hero.titleEnd')}</span>
          </h1>
          <p className="text-sm md:text-xl text-zinc-300 max-w-2xl mx-auto font-light leading-relaxed">
            {t('hero.subtitle')}
          </p>
          {aggregateRating.count > 0 && (
            <p className="mt-3 md:mt-6 inline-flex items-center gap-2 text-sm text-zinc-300">
              <span className="text-zinc-300" aria-hidden="true">★</span>
              <span className="font-semibold text-white">{aggregateRating.average.toFixed(1)}</span>
              <span aria-hidden="true">·</span>
              <span>{t('hero.verifiedReviews', { count: aggregateRating.count })}</span>
            </p>
          )}
        </div>
      </section>

      <div className="container mx-auto px-3 py-4 sm:px-4 md:py-12">
        <ClientMessages namespaces={['pricing', 'tiers', 'bookingAccess']} sections={{ booking: ['steps', 'service', 'gate', 'stylist', 'date', 'confirm', 'deposit', 'done', 'closed'] }}>
          <BookingWizard
            services={catalog.services}
            offerings={catalog.offerings}
            categories={catalog.categories}
            stylists={stylists}
            closedContact={contact}
            customerPhone={account.phone}
            replyHours={(await getSiteSettings()).pendingResponseHours}
            // Card deposits: only Square's public values, read now (never at
            // build time) — null when no deposit can be taken here. The access
            // token never leaves the server.
            payment={{ square: publicSquareConfig(), payer: { name: account.name, email: account.email } }}
          />
        </ClientMessages>
      </div>
    </div>
  );
}
