import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';
import { fitsBcryptLimit } from '../lib/password';

/**
 * The booking page's sign-in panel posts the same login/register actions with
 * `inline=1` (plan §5 A0): same checks and session, but an answer instead of a
 * redirect, so the wizard stays where it is.
 */
const WIZARD = '/book?service=cut&stylist=lox&date=2026-12-14&time=10%3A30&step=confirm';

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

function loginFixture(role: 'USER' | 'ADMIN') {
  const sessions: string[] = [];
  const { login } = loadServerModule<typeof import('./auth')>('src/app/actions/auth.ts', {
    '@/app/lib/prisma': { user: { findUnique: async () => ({ id: 'user-1', password: 'hash', role, sessionVersion: 0 }) } },
    '@/app/lib/password': { verifyPassword: async () => true },
    '@/app/lib/session': { createSession: async (id: string) => { sessions.push(id); } },
    '@/app/lib/audit': { appendAuditEvent: async () => {} },
    'next/headers': { headers: async () => new Headers() },
    'next/navigation': { redirect: (path: string) => { throw new Error(`redirect:${path}`); } },
    '@/app/lib/rate-limit': {
      loginLimiter: { check: async () => true },
      loginAccountLimiter: { check: async () => true },
      accountRateLimitKey: (email: string) => email,
    },
    '@/app/lib/login-device': { isRecognisedLoginDevice: async () => false, rememberLoginDevice: async () => {} },
  });
  return { login, sessions };
}

test('inline sign-in signs in and answers with the wizard\'s full URL instead of redirecting', async () => {
  const { login, sessions } = loginFixture('USER');
  const result = await login(undefined, form({ email: 'ada@example.test', password: 'fixture-password', redirect: WIZARD, inline: '1' }));
  assert.deepEqual(result, { ok: true, redirectTo: WIZARD, stay: true });
  assert.deepEqual(sessions, ['user-1']);
});

test('the sign-in page itself still redirects, to the full path and query', async () => {
  const { login } = loginFixture('USER');
  await assert.rejects(login(undefined, form({ email: 'ada@example.test', password: 'fixture-password', redirect: WIZARD })), new RegExp(`^Error: redirect:${WIZARD.replace(/[?]/g, '\\?')}$`));
});

test('an administrator signing in inside the wizard still goes to the admin panel', async () => {
  const { login } = loginFixture('ADMIN');
  assert.deepEqual(await login(undefined, form({ email: 'admin@example.test', password: 'fixture-password', redirect: WIZARD, inline: '1' })), { ok: true, redirectTo: '/admin', stay: false });
});

test('a hostile return path never survives inline sign-in', async () => {
  const { login } = loginFixture('USER');
  for (const hostile of ['//evil.example', '/%5Cevil.example', 'javascript:alert(1)']) {
    const result = await login(undefined, form({ email: 'ada@example.test', password: 'fixture-password', redirect: hostile, inline: '1' }));
    assert.equal((result as { redirectTo: string }).redirectTo, '/', hostile);
  }
});

test('inline registration signs in, and emails a code and a link back to the wizard', async () => {
  const afterwards: (() => Promise<void>)[] = [];
  const sent: { email: string; options: unknown }[] = [];
  const issued: string[] = [];
  const { register } = loadServerModule<typeof import('./auth')>('src/app/actions/auth.ts', {
    '@/app/lib/prisma': { __esModule: true, default: { user: {
      findUnique: async () => null,
      create: async ({ data }: { data: { email: string; name: string; phone: string } }) => ({ id: 'new-user', role: 'USER', sessionVersion: 0, ...data }),
    } } },
    '@/app/lib/password': { fitsBcryptLimit, hashPassword: async () => 'fixture-hash' },
    '@/app/lib/session': { createSession: async () => {} },
    '@/app/lib/audit': {},
    'next/headers': { headers: async () => new Headers() },
    'next/navigation': { redirect: (path: string) => { throw new Error(`redirect:${path}`); } },
    'next/server': { after: (run: () => Promise<void>) => { afterwards.push(run); } },
    '@/app/lib/rate-limit': { registerLimiter: { check: async () => true }, emailSendDailyLimiter: { check: async () => true } },
    '@/app/services/email-verification-code': { issueEmailVerificationCode: async (_db: unknown, user: { id: string }) => { issued.push(user.id); return '042137'; } },
    '@/app/services/email-service': { sendEmailVerification: async (user: { email: string }, _locale: string, options: unknown) => { sent.push({ email: user.email, options }); } },
  });
  const result = await register(undefined, form({ name: 'Ada Lovelace', email: 'ada@example.test', phone: '07700 900123', password: 'fixture-password', redirect: WIZARD, inline: '1' }));
  assert.deepEqual(result, { ok: true, redirectTo: WIZARD, stay: true });
  for (const run of afterwards) await run();
  assert.deepEqual(issued, ['new-user']);
  assert.deepEqual(sent, [{ email: 'ada@example.test', options: { code: '042137', returnPath: WIZARD } }]);
});
