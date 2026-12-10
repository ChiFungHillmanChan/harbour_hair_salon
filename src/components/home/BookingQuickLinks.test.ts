import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isValidElement, type ReactElement, type ReactNode } from 'react';
import { translator } from '../../i18n/messages';
import type { Locale } from '../../i18n/config';
import { loadServerModule } from '../../test/load-server-module';

type ElementProps = { children?: ReactNode; href?: string; channel?: string; source?: string; target?: string; rel?: string; id?: string };

function elements(node: unknown): ReactElement<ElementProps>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<ElementProps>(node)) return [];
  return [node, ...elements(node.props.children)];
}

function component(locale: Locale, advertised = true) {
  return loadServerModule<typeof import('./BookingQuickLinks')>('src/components/home/BookingQuickLinks.tsx', {
    '@/i18n/server': { getT: async (namespace: 'home' | 'bookingAccess') => translator(locale, namespace) },
    // The real rule reads the environment; here only the cached switch decides.
    '@/app/lib/booking-maintenance': { isBookingAdvertised: (enabled: boolean) => enabled && advertised },
  }).BookingQuickLinks;
}

const phoneOnly = { phone: '07831 830898', treatwellUrl: '', freshaUrl: '', booksyUrl: '' };
const withMarketplaces = { ...phoneOnly, freshaUrl: 'https://example.com/fresha', treatwellUrl: 'https://example.com/treatwell', booksyUrl: '   ' };
const links = async (locale: Locale, settings: Parameters<Awaited<ReturnType<typeof component>>>[0]['settings'], advertised = true) =>
  elements(await component(locale, advertised)({ settings })).filter((node) => node.props.href);

for (const locale of ['en-GB', 'zh-HK'] as const) {
  const access = translator(locale, 'bookingAccess');
  const home = translator(locale, 'home');

  // Owner decision 2026-12-10: no "Book on Fresha / Treatwell" buttons on the website's own pages.
  test(`no marketplace booking buttons, even with every marketplace URL set (${locale})`, async () => {
    const found = await links(locale, { ...withMarketplaces, bookingEnabled: true });
    assert.deepEqual(found.map((node) => node.props.channel), ['website', 'phone', 'whatsapp']);
    assert.ok(found.every((node) => !String(node.props.href).includes('example.com')), 'no Fresha or Treatwell link');
  });

  test(`booking open: book online first, then call and WhatsApp, each click counted (${locale})`, async () => {
    const tree = elements(await component(locale)({ settings: { ...phoneOnly, bookingEnabled: true }, source: 'location_page' }));
    const found = tree.filter((node) => node.props.href);
    assert.deepEqual(found.map((node) => [node.props.channel, node.props.href]), [
      ['website', locale === 'zh-HK' ? '/zh-hk/book' : '/book'],
      ['phone', 'tel:+447831830898'],
      ['whatsapp', `https://wa.me/447831830898?text=${encodeURIComponent(access('home.whatsAppMessage'))}`],
    ]);
    assert.ok(found.every((node) => node.props.source === 'location_page'), 'counted like every booking button (booking_intent)');
    assert.equal(found[0].props.children, access('home.bookOnline'));
    assert.equal(found[2].props.children, access('home.whatsApp'));
    assert.equal(found[2].props.target, '_blank');
    assert.equal(found[2].props.rel, 'noopener noreferrer');
    assert.ok(tree.some((node) => node.props.id === 'location_page-booking-title'));
    assert.ok(tree.some((node) => node.props.children === access('home.intro')));
  });

  test(`booking closed: no online button, phone and WhatsApp stay (${locale})`, async () => {
    const found = await links(locale, { ...phoneOnly, bookingEnabled: false });
    assert.deepEqual(found.map((node) => node.props.channel), ['phone', 'whatsapp']);
    assert.equal(found[0].props.children, home('booking.call', { phone: phoneOnly.phone }));
    assert.deepEqual((await links(locale, { ...phoneOnly, bookingEnabled: true }, false)).map((node) => node.props.channel), ['phone', 'whatsapp'],
      'switched on but not advertised (a missing environment guard): no online button either');
  });

  test(`a phone WhatsApp cannot use leaves just the call button (${locale})`, async () => {
    const tree = elements(await component(locale)({ settings: { ...phoneOnly, phone: 'Ask at the desk' } }));
    assert.deepEqual(tree.filter((node) => node.props.href).map((node) => node.props.channel), ['phone']);
    assert.ok(tree.some((node) => node.props.children === home('booking.phoneOnly')));
  });
}

test('hiding the marketplace buttons is a switch, not a deletion (owner prefers reversible)', () => {
  const flag = readFileSync('src/components/home/marketplace-buttons.ts', 'utf8');
  assert.match(flag, /export const SHOW_MARKETPLACE_BOOKING_LINKS = false;/);
  assert.match(flag, /owner decision 2026-12-10/i);
  for (const file of ['BookingQuickLinks.tsx', 'TrustBar.tsx', 'VisitFollowBlock.tsx']) {
    assert.match(readFileSync(`src/components/home/${file}`, 'utf8'), /SHOW_MARKETPLACE_BOOKING_LINKS/, `${file}: every homepage marketplace button follows the switch`);
  }
  assert.match(readFileSync('src/components/home/BookingQuickLinks.tsx', 'utf8'), /marketplaces\.map/, 'the buttons are still there to switch back on');
});

test('the homepage\'s other Treatwell buttons are hidden too', async () => {
  for (const locale of ['en-GB', 'zh-HK'] as const) {
    const { TrustBar } = loadServerModule<typeof import('./TrustBar')>('src/components/home/TrustBar.tsx', {
      '@/i18n/server': { getT: async () => translator(locale, 'home') },
    });
    const tree = elements(await TrustBar({ treatwellUrl: 'https://example.com/treatwell', googleBusinessUrl: 'https://maps.example/salon' }));
    assert.deepEqual(tree.filter((node) => node.props.href).map((node) => node.props.href), ['https://maps.example/salon'], locale);
    const VisitFollowBlock = loadServerModule<typeof import('./VisitFollowBlock')>('src/components/home/VisitFollowBlock.tsx', {
      '@/i18n/server': { getT: async (namespace: 'home' | 'local') => translator(locale, namespace) },
      '@/app/services/site-settings-service': { getSiteSettings: async () => ({ treatwellUrl: 'https://example.com/treatwell', googleBusinessUrl: '', instagramUrl: '' }) },
      '@/components/layout/SocialLinks': { __esModule: true, default: () => null },
      '@/i18n/link': { __esModule: true, default: (props: Record<string, unknown>) => ({ type: 'a', props }) },
    }).default;
    const visit = elements(await VisitFollowBlock());
    assert.ok(!visit.some((node) => node.props.children === translator(locale, 'home')('visit.bookOnTreatwell')), locale);
  }
});
