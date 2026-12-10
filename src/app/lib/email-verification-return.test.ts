import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { SignJWT } from 'jose';
import { createHmac } from 'node:crypto';
import { createEmailVerificationToken, readEmailVerificationToken } from './email-verification';
import { emailVerificationContent, renderPlainText } from '../services/email-content';
import { loadServerModule } from '../../test/load-server-module';
import { translator, type Namespace } from '../../i18n/messages';
import { localizeHref } from '../../i18n/paths';

/**
 * Coming back to the booking from the emailed link (plan §5 A0, 2026-12-10):
 * the link carries the page it was sent from, and the email carries a code.
 */
function withSecret(t: TestContext) {
  const prior = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'email-return-test-secret-32-characters';
  t.after(() => { if (prior === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = prior; });
}

const WIZARD = '/zh-hk/book?service=cut&stylist=lox&date=2026-12-14&time=10%3A30&step=confirm';
const customer = { id: 'user-1', email: 'client@example.invalid', name: 'Client' };

test('a link signs the page to continue on; a hostile one is dropped', async (t) => {
  withSecret(t);
  const token = await createEmailVerificationToken(customer, 'zh-HK', WIZARD);
  assert.deepEqual(await readEmailVerificationToken(token), { userId: 'user-1', email: 'client@example.invalid', locale: 'zh-HK', next: WIZARD });
  for (const hostile of ['//evil.example', 'https://evil.example', '/%2F%2Fevil.example', null, '/']) {
    const claim = await readEmailVerificationToken(await createEmailVerificationToken(customer, 'en-GB', hostile));
    assert.equal(claim && 'next' in claim, false, String(hostile));
  }
  // Even a token we signed with a hostile `next` (older code, a bug) is sanitized on reading.
  const key = createHmac('sha256', process.env.SESSION_SECRET!).update('email-verification').digest();
  const forged = await new SignJWT({ purpose: 'email-verification', email: customer.email, next: '//evil.example' })
    .setProtectedHeader({ alg: 'HS256' }).setSubject(customer.id).setExpirationTime('1h').sign(key);
  assert.equal((await readEmailVerificationToken(forged))?.next, undefined);
});

test('the email carries the code and the link, and says how long each works', () => {
  for (const locale of ['en-GB', 'zh-HK'] as const) {
    const emails = translator(locale, 'emails');
    const content = emailVerificationContent('tok', 48, locale, { code: '042137', expiresInMinutes: 10 });
    assert.deepEqual(content.callout, { title: emails('emailVerification.codeTitle'), body: '042137' });
    assert.equal(content.intro, emails('emailVerification.introWithCode'));
    assert.match(content.cta!.href, /\/auth\/verify-email\/confirm\?token=tok$/);
    assert.deepEqual(content.footnotes.slice(0, 2), [emails('emailVerification.codeExpiry', { minutes: 10 }), emails('emailVerification.expiry', { hours: 48 })]);
    assert.ok(renderPlainText(content).includes('042137'), 'the plain-text part shows the code too');
    assert.equal(emailVerificationContent('tok', 48, locale).callout, undefined, 'no code: the link-only mail as before');
  }
});

test('confirming from the link continues on the page it was sent from', async (t) => {
  withSecret(t);
  const user = { ...customer, emailVerifiedAt: null as Date | null };
  const tx = { user: { updateMany: async () => { user.emailVerifiedAt = new Date(); return { count: 1 }; } } };
  const actions = loadServerModule<typeof import('../actions/email-verification')>('src/app/actions/email-verification.ts', {
    '@/app/lib/prisma': { user: { findUnique: async () => user }, $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) },
    '@/app/lib/audit': { appendAuditEvent: async () => {} },
    '@/app/lib/session': {},
    'next/headers': { headers: async () => new Headers() },
    'next/navigation': { redirect: (path: string) => { throw new Error(`redirect:${path}`); } },
    '@/app/lib/rate-limit': { createRateLimiter: () => ({ check: async () => true }), emailSendDailyLimiter: { check: async () => true } },
    '@/app/services/email-service': {},
    '@/i18n/request': { getActionT: async (namespace: 'auth') => translator('zh-HK', namespace), localizedPath: async (path: string) => localizeHref('zh-HK', path) },
  });
  const form = new FormData();
  form.set('token', await createEmailVerificationToken(customer, 'zh-HK', WIZARD));
  await assert.rejects(actions.confirmEmailVerification({ status: 'idle' }, form),
    new Error(`redirect:/zh-hk/auth/verify-email?status=verified&next=${encodeURIComponent(WIZARD)}`));
});

const Link = (props: Record<string, unknown>) => props;
type Element = { type: unknown; props: Record<string, unknown> };
const elements = (node: unknown): Element[] => {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  return [node as Element, ...elements((node as Element).props.children)];
};

function verifyPage(locale: 'en-GB' | 'zh-HK') {
  return loadServerModule<typeof import('../[locale]/auth/verify-email/page')>('src/app/[locale]/auth/verify-email/page.tsx', {
    '@/app/lib/prisma': { user: { findUnique: async () => null } },
    '@/app/lib/session': { getSession: async () => null },
    '@/components/auth/VerifyEmailResendForm': { VerifyEmailResendForm: () => null },
    '@/i18n/ClientMessages': { ClientMessages: ({ children }: { children: unknown }) => children },
    '@/i18n/server': { getLocale: async () => locale, getT: async (namespace: Namespace) => translator(locale, namespace) },
    '@/i18n/link': { __esModule: true, default: Link },
  });
}

test('the outcome page continues the booking, in its own language, and nowhere else', async () => {
  const links = async (locale: 'en-GB' | 'zh-HK', query: Record<string, string>) =>
    elements(await verifyPage(locale).default({ searchParams: Promise.resolve(query) })).filter((node) => node.type === Link).map((node) => [node.props.href, node.props.children]);
  assert.deepEqual(await links('zh-HK', { status: 'verified', next: WIZARD }), [[WIZARD, translator('zh-HK', 'bookingAccess')('continueBooking')]]);
  assert.deepEqual(await links('en-GB', { status: 'verified', next: WIZARD }), [[WIZARD.replace('/zh-hk', ''), 'Continue your booking']], 'moved into the page\'s language');
  assert.deepEqual(await links('en-GB', { status: 'verified' }), [['/book', 'Book an appointment']], 'no return path: the booking page');
  assert.deepEqual(await links('en-GB', { status: 'verified', next: '//evil.example' }), [['/book', 'Book an appointment']], 'a refused target is ignored');
  assert.deepEqual(await links('en-GB', { status: 'invalid', next: WIZARD }), [[`/auth/signin?redirect=${encodeURIComponent(WIZARD.replace('/zh-hk', ''))}`, 'Sign in']],
    'a signed-out visitor with a dead link signs in and still comes back to the booking');
});
