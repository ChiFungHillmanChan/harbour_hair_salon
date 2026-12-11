import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../load-server-module';
import { translator, type Namespace } from '../../i18n/messages';
import type { Locale } from '../../i18n/config';

type Element = { type: unknown; props: Record<string, unknown> };
function find(node: unknown, type: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap((child) => find(child, type));
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as Element;
  return [...(element.type === type ? [element] : []), ...find(element.props.children, type)];
}

const Wizard = () => null;
/** Enough of the public catalogue for the URL's choices to be checked against. */
const CATALOG_SERVICES = [
  { id: 'cut', name: 'Cut', price: 4000, isBookable: true, requiresConsultation: false, requiresPatchTest: false, isConsultation: false, isPatchTest: false },
  { id: 'retired', name: 'Old', price: 4000, isBookable: false, requiresConsultation: false, requiresPatchTest: false, isConsultation: false, isPatchTest: false },
];
const ClosedNotice = () => null;
const Messages = ({ children }: { children: unknown }) => children;
const SETTINGS = { phone: '0113 496 0000', freshaUrl: 'https://www.fresha.com/a/harbour-hair', treatwellUrl: '', booksyUrl: '' };
const CONTACT = { phone: '0113 496 0000', marketplaces: [{ name: 'Fresha', url: 'https://www.fresha.com/a/harbour-hair' }] };

/** A complete Square sandbox configuration, secrets included (lib/square-config.ts). */
const SQUARE_SANDBOX = {
  SQUARE_PAYMENTS_ENABLED: 'true', SQUARE_ENVIRONMENT: 'sandbox', SQUARE_ACCESS_TOKEN: 'secret-access-token',
  SQUARE_APPLICATION_ID: 'sandbox-sq0idb-public-app', SQUARE_LOCATION_ID: 'public-location',
  SQUARE_WEBHOOK_SIGNATURE_KEY: 'secret-signature-key', SQUARE_WEBHOOK_NOTIFICATION_URL: 'https://example.test/api/webhooks/square',
};
const lock = loadServerModule<typeof import('../../app/lib/online-booking-lock')>('src/app/lib/online-booking-lock.ts', {});

/** Which account each page gate was asked about. */
let gateAsked: (string | null | undefined)[] = [];
/** Database reads the page made (outside the guest cache stand-in). */
let reads: string[] = [];
/** Languages the guest view was read from the Data Cache for. */
let guestCacheReads: string[] = [];

/**
 * `enabled`: the public gate. `betaTester`: the signed-in account is on the beta
 * list (lib/booking-maintenance.ts). `userId: null`: signed out. `revoked`: the
 * cookie's token predates a sign-out (the account's sessionVersion moved on).
 */
function loadPage(options: { enabled: boolean; locale?: Locale; stylistTranslations?: Record<string, string>; squareEnv?: Record<string, string>; accountName?: string | null; userId?: string | null; betaTester?: boolean; revoked?: boolean; verified?: boolean }) {
  gateAsked = [];
  reads = [];
  guestCacheReads = [];
  let cached = false;
  const userId = options.userId === undefined ? 'user-1' : options.userId;
  const locale = options.locale ?? 'en-GB';
  const stylists = [
    { id: 'ivan', name: 'Ivan', role: 'Senior Stylist', imageUrl: null },
    { id: 'lox', name: 'Lox', role: 'Stylist', imageUrl: null },
  ];
  return loadServerModule<typeof import('../../app/[locale]/book/page')>('src/app/[locale]/book/page.tsx', {
    // The real rule, over the environment the test chose instead of process.env.
    '@/app/lib/online-booking-lock': { publicSquareConfig: () => lock.publicSquareConfig(options.squareEnv ?? {}) },
    '@/app/lib/prisma': {
      stylist: { findMany: async () => { if (!cached) reads.push('stylist'); return stylists; } },
      user: { findUnique: async () => { reads.push('user'); return { email: 'customer@example.test', name: options.accountName === undefined ? 'Ada Lovelace' : options.accountName, phone: '07700 900123', sessionVersion: options.revoked ? 1 : 0, emailVerifiedAt: options.verified === false ? null : new Date(), oauthAccounts: [] }; } },
      contentTranslation: {
        findMany: async () => Object.entries(options.stylistTranslations ?? {})
          .map(([entityId, role]) => ({ entityId, fieldsJson: JSON.stringify({ role }) })),
      },
    },
    'next/image': { __esModule: true, default: () => null },
    'next/navigation': { redirect: (to: string) => { throw new Error(`redirected to ${to}`); } },
    '@/components/booking/BookingWizard': { BookingWizard: Wizard },
    '@/components/booking/BookingClosedNotice': { BookingClosedNotice: ClosedNotice },
    '@/components/auth/VerifyEmailResendForm': { VerifyEmailResendForm: () => null },
    '@/app/services/review-service': { getAggregateRating: async () => ({ count: 0, average: 0 }) },
    '@/app/lib/booking-maintenance': {
      isBookingEnabledFor: async (asked: string | null | undefined) => {
        gateAsked.push(asked);
        return options.enabled || Boolean(asked && options.betaTester);
      },
      isBookingAdvertised: (bookingEnabled: boolean) => bookingEnabled,
    },
    '@/app/lib/session': { getSession: async () => (userId ? { userId, sessionVersion: 0 } : null) },
    '@/app/services/site-settings-service': { getSiteSettings: async () => ({ ...SETTINGS, bookingEnabled: options.enabled }) },
    '@/app/services/pricing/public-catalog': { getPublicCatalog: async () => ({ services: CATALOG_SERVICES, offerings: [], categories: [] }) },
    // The Data Cache stand-in: the guest view is computed once, as a warm cache would hold it.
    '@/app/services/booking-page-cache': {
      cachedForGuests: async (cacheLocale: string, load: () => Promise<unknown>) => {
        guestCacheReads.push(cacheLocale);
        cached = true;
        try { return await load(); } finally { cached = false; }
      },
    },
    '@/i18n/server': { getLocale: async () => locale, getT: async (namespace: Namespace) => translator(locale, namespace) },
    '@/i18n/ClientMessages': { ClientMessages: Messages },
  });
}

test('closed: /book shows the shared closed notice with the salon phone and live marketplaces', async () => {
  const tree = await loadPage({ enabled: false }).default({});
  const [notice] = find(tree, ClosedNotice);
  assert.ok(notice, 'the closed copy comes from BookingClosedNotice');
  assert.equal(notice.props.phone, CONTACT.phone);
  assert.deepEqual(notice.props.marketplaces, CONTACT.marketplaces);
  assert.equal(typeof notice.props.t, 'function');
  assert.deepEqual(find(tree, Wizard), []);
});

test('closed: a signed-out visitor gets the closed notice, never a sign-in redirect', async () => {
  const tree = await loadPage({ enabled: false, userId: null }).default({});
  assert.ok(find(tree, ClosedNotice)[0]);
  assert.deepEqual(find(tree, Wizard), []);
  assert.deepEqual(gateAsked, [], 'a signed-out visit never reaches the database-backed gate');
});

test('beta: while booking is closed, a signed-in beta tester gets the wizard', async () => {
  const tree = await loadPage({ enabled: false, betaTester: true }).default({});
  assert.ok(find(tree, Wizard)[0]);
  assert.deepEqual(find(tree, ClosedNotice), []);
  assert.deepEqual(gateAsked, ['user-1']);
});

test('beta: while booking is closed, any other signed-in account gets the closed notice', async () => {
  const tree = await loadPage({ enabled: false, betaTester: false }).default({});
  assert.ok(find(tree, ClosedNotice)[0]);
  assert.deepEqual(find(tree, Wizard), []);
});

// Guest browsing (plan §5 A0, owner decision 2026-12-10).
test('open: a signed-out visitor gets the wizard as a guest, from the Data Cache, in their language', async () => {
  for (const locale of ['en-GB', 'zh-HK'] as const) {
    const tree = await loadPage({ enabled: true, userId: null, locale }).default({});
    const [wizard] = find(tree, Wizard);
    assert.ok(wizard, locale);
    assert.equal(wizard.props.account, null, 'signed out: the confirm step asks them to sign in');
    assert.equal(wizard.props.customerId, null, 'quoted as a guest');
    assert.equal(wizard.props.customerPhone, undefined);
    assert.deepEqual((wizard.props.payment as { payer: unknown }).payer, { name: null, email: null });
    assert.deepEqual(guestCacheReads, [locale], 'catalogue, stylists and reviews come from one cached read');
    assert.deepEqual(reads, [], 'nothing outside the cache touches the database');
    assert.deepEqual(gateAsked, [], 'crawlers and signed-out visitors cost Neon nothing here');
  }
});

test('the choices in the URL reach the wizard, checked against what is on offer', async () => {
  const page = loadPage({ enabled: true, userId: null });
  const restore = async (query: Record<string, string>) => find(await page.default({ searchParams: Promise.resolve(query) }), Wizard)[0].props.initial;
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date(Date.now() + 2 * 86_400_000));
  assert.deepEqual(await restore({ service: 'cut', stylist: 'ivan', date: day, time: '10:30', step: 'confirm' }),
    { serviceId: 'cut', originId: null, stylistId: 'ivan', date: day, time: '10:30', step: 'CONFIRM' });
  assert.deepEqual(await restore({ service: 'cut', stylist: 'someone-else', date: day, time: '10:30', step: 'confirm' }),
    { serviceId: 'cut', originId: null, stylistId: null, date: null, time: null, step: 'STYLIST' }, 'a stylist not offered drops back a step');
  assert.deepEqual(await restore({ service: 'cut', stylist: 'ivan', date: '2001-01-01', time: '10:30' }),
    { serviceId: 'cut', originId: null, stylistId: 'ivan', date: null, time: null, step: 'DATE' }, 'a day outside the booking window drops back to the times');
  assert.equal((await restore({ service: 'retired', step: 'stylist' }) as { serviceId: unknown }).serviceId, null, 'a service no longer bookable starts over');
});

test('a signed-in customer with an unconfirmed email gets the wizard, and confirms with a code at the end', async () => {
  const tree = await loadPage({ enabled: true, verified: false }).default({});
  const [wizard] = find(tree, Wizard);
  assert.deepEqual(wizard.props.account, { email: 'customer@example.test', verified: false });
  assert.equal(wizard.props.customerPhone, '07700 900123');
  const verified = find(await loadPage({ enabled: true }).default({}), Wizard)[0];
  assert.deepEqual(verified.props.account, { email: 'customer@example.test', verified: true });
  // Review 2026-12-11 #5: the same wizard stays mounted across the inline sign-in; the id makes it quote again.
  assert.equal(verified.props.customerId, 'user-1');
  assert.deepEqual(guestCacheReads, [], 'a signed-in customer reads live data');
});

test('the sign-in panel\'s Google button and labels reach the browser', async () => {
  const tree = await loadPage({ enabled: true, userId: null }).default({});
  const [messages] = find(tree, Messages);
  assert.deepEqual((messages.props.sections as { auth: string[] }).auth, ['google', 'password', 'fields']);
  assert.ok((messages.props.namespaces as string[]).includes('bookingAccess'));
});

test('a token revoked by sign-out is signed out: sent to sign in, the account never shown', async () => {
  await assert.rejects(loadPage({ enabled: true, revoked: true }).default({}), /redirected to \/auth\/signin\?redirect=%2Fbook/);
  await assert.rejects(loadPage({ enabled: true, revoked: true }).default({ searchParams: Promise.resolve({ service: 'cut', step: 'stylist' }) }),
    /redirected to \/auth\/signin\?redirect=%2Fbook%3Fservice%3Dcut%26step%3Dstylist$/, 'with its choices, to come back to');
  await assert.rejects(loadPage({ enabled: false, betaTester: true, revoked: true }).default({}), /redirected to \/auth\/signin/,
    'a beta tester\'s old cookie gets no wizard either');
});

type WizardStylist = { id: string; role: string; translated: boolean };
const roles = (stylists: unknown) => (stylists as WizardStylist[]).map(({ id, role, translated }) => ({ id, role, translated }));

test('on /zh-hk the wizard is told which stylist roles fell back to English (marked lang="en")', async () => {
  const tree = await loadPage({ enabled: true, locale: 'zh-HK', stylistTranslations: { ivan: '資深髮型師' } }).default({});
  assert.deepEqual(roles(find(tree, Wizard)[0].props.stylists), [
    { id: 'ivan', role: '資深髮型師', translated: true },
    { id: 'lox', role: 'Stylist', translated: false },
  ]);
});

test('in English no role is a fallback', async () => {
  const tree = await loadPage({ enabled: true }).default({});
  assert.ok(roles(find(tree, Wizard)[0].props.stylists).every((stylist) => stylist.translated));
});

test('open: the wizard gets the same contact details and the closed copy, for when booking closes mid-way', async () => {
  const tree = await loadPage({ enabled: true }).default({});
  const [wizard] = find(tree, Wizard);
  assert.deepEqual(wizard.props.closedContact, CONTACT);
  const [messages] = find(tree, Messages);
  assert.ok((messages.props.sections as { booking: string[] }).booking.includes('closed'));
});

test('card deposits: the wizard gets only Square’s public values and the account holder, never a secret', async () => {
  const tree = await loadPage({ enabled: true, squareEnv: SQUARE_SANDBOX }).default({});
  const [wizard] = find(tree, Wizard);
  assert.deepEqual(wizard.props.payment, {
    square: { applicationId: 'sandbox-sq0idb-public-app', locationId: 'public-location', environment: 'sandbox' },
    payer: { name: 'Ada Lovelace', email: 'customer@example.test' },
  });
  const props = JSON.stringify(wizard.props);
  for (const secret of ['secret-access-token', 'secret-signature-key', 'webhooks/square']) assert.ok(!props.includes(secret), secret);
  const [messages] = find(tree, Messages);
  assert.ok((messages.props.sections as { booking: string[] }).booking.includes('deposit'), 'the card form copy reaches the browser');
});

test('card deposits: no usable Square configuration reaches the wizard as none', async (t) => {
  t.mock.method(console, 'error', () => {});
  const production = { ...SQUARE_SANDBOX, SQUARE_ENVIRONMENT: 'production', SQUARE_APPLICATION_ID: 'sq0idp-public-app' };
  for (const squareEnv of [
    {}, { ...SQUARE_SANDBOX, SQUARE_PAYMENTS_ENABLED: 'false' }, { ...SQUARE_SANDBOX, NODE_ENV: 'production', VERCEL_ENV: 'production' },
    // Production credentials on a preview: never a live card form there.
    { ...production, NODE_ENV: 'production', VERCEL_ENV: 'preview' },
  ]) {
    const tree = await loadPage({ enabled: true, squareEnv, accountName: null }).default({});
    assert.deepEqual(find(tree, Wizard)[0].props.payment, { square: null, payer: { name: null, email: 'customer@example.test' } }, JSON.stringify(squareEnv));
  }
});
