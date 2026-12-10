import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';
import { translator } from '../../i18n/messages';

type Outcome = { kind: 'VERIFIED' } | { kind: 'WRONG'; attemptsLeft: number } | { kind: 'EXPIRED' } | { kind: 'TOO_MANY_ATTEMPTS' };
const t = translator('en-GB', 'bookingAccess');

/**
 * The booking panel's code actions with everything around them stubbed.
 * `signedIn: false`: verifySession redirects, as it does for a signed-out caller.
 */
function fixture(options: { signedIn?: boolean; verified?: boolean; allowed?: (prefix: string) => boolean; outcome?: Outcome; sendFails?: boolean; budgetSpent?: boolean } = {}) {
  const calls = { reads: 0, issued: 0, withdrawn: 0, redeemed: [] as string[], sent: [] as { email: string; options: unknown }[], limiter: [] as string[] };
  const actions = loadServerModule<typeof import('./email-code')>('src/app/actions/email-code.ts', {
    '@/app/lib/session': {
      verifySession: async () => {
        if (options.signedIn === false) throw new Error('redirect:/auth/signin');
        return { userId: 'user-1', role: 'USER' };
      },
    },
    '@/app/lib/prisma': {
      __esModule: true,
      default: { user: { findUnique: async () => { calls.reads++; return { id: 'user-1', email: 'ada@example.test', name: 'Ada', emailVerifiedAt: options.verified ? new Date() : null, oauthAccounts: [] }; } } },
    },
    'next/headers': { headers: async () => new Headers({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' }) },
    '@/app/lib/rate-limit': {
      createRateLimiter: ({ prefix }: { prefix: string }) => ({ check: async (key: string) => { calls.limiter.push(`${prefix}|${key}`); return options.allowed?.(prefix) ?? true; } }),
      emailSendDailyLimiter: { check: async () => options.allowed?.('daily') ?? true },
    },
    '@/app/services/email-verification-code': {
      issueEmailVerificationCode: async () => { calls.issued++; return options.budgetSpent ? null : '042137'; },
      withdrawEmailVerificationCode: async () => { calls.withdrawn++; },
      redeemEmailVerificationCode: async (_db: unknown, _account: unknown, code: string) => { calls.redeemed.push(code); return options.outcome ?? { kind: 'VERIFIED' }; },
    },
    '@/app/services/email-service': {
      sendEmailVerification: async (user: { email: string }, _locale: string, sendOptions: unknown) => {
        if (options.sendFails) throw new Error('provider down');
        calls.sent.push({ email: user.email, options: sendOptions });
      },
    },
    '@/i18n/request': { getActionT: async (namespace: 'bookingAccess') => translator('en-GB', namespace) },
  });
  const form = (fields: Record<string, string>) => {
    const data = new FormData();
    for (const [key, value] of Object.entries(fields)) data.set(key, value);
    return data;
  };
  return {
    calls,
    send: (returnPath = '/book?service=cut&step=confirm') => actions.sendEmailVerificationCode({ status: 'idle' }, form({ returnPath })),
    check: (code: string) => actions.confirmEmailVerificationCode({ status: 'idle' }, form({ code })),
  };
}

test('signed out: neither action reads or sends anything', async () => {
  const f = fixture({ signedIn: false });
  await assert.rejects(f.send(), /redirect:\/auth\/signin/);
  await assert.rejects(f.check('123456'), /redirect:\/auth\/signin/);
  assert.deepEqual([f.calls.reads, f.calls.issued, f.calls.sent.length, f.calls.redeemed.length], [0, 0, 0, 0]);
});

test('a new code is emailed with the link back to the booking, never to anywhere else', async () => {
  const f = fixture();
  assert.deepEqual(await f.send('/zh-hk/book?service=cut&stylist=any&step=confirm'), { status: 'sent' });
  assert.deepEqual(f.calls.sent, [{ email: 'ada@example.test', options: { code: '042137', returnPath: '/zh-hk/book?service=cut&stylist=any&step=confirm' } }]);
  for (const hostile of ['//evil.example', 'https://evil.example', '/%2F%2Fevil.example']) {
    const g = fixture();
    await g.send(hostile);
    assert.equal((g.calls.sent[0].options as { returnPath: string }).returnPath, '/', hostile);
  }
  assert.ok(f.calls.limiter.includes('rl:verify-code-send-ip|203.0.113.7'), 'limited per client address');
  assert.ok(f.calls.limiter.includes('rl:verify-code-send|user:user-1'), 'and per account');
});

test('sending is rate-limited, and a confirmed account is sent nothing', async () => {
  for (const blocked of ['rl:verify-code-send', 'rl:verify-code-send-ip', 'daily']) {
    const f = fixture({ allowed: (prefix) => prefix !== blocked });
    assert.deepEqual(await f.send(), { status: 'error', message: t('code.SEND_RATE_LIMITED') }, blocked);
    assert.equal(f.calls.issued, 0, blocked);
  }
  const done = fixture({ verified: true });
  assert.deepEqual(await done.send(), { status: 'verified' });
  assert.equal(done.calls.issued, 0);
  const failing = fixture({ sendFails: true });
  assert.deepEqual(await failing.send(), { status: 'error', message: t('code.SEND_FAILED') });
  assert.equal(failing.calls.withdrawn, 1, 'a code nobody received is withdrawn, so it cannot be guessed');
});

test('past the daily code budget nothing is emailed, and the customer is pointed at the link', async () => {
  const f = fixture({ budgetSpent: true });
  assert.deepEqual(await f.send(), { status: 'error', message: t('code.SEND_DAILY_LIMIT') });
  assert.deepEqual([f.calls.issued, f.calls.sent.length, f.calls.withdrawn], [1, 0, 0]);
});

test('a typed code is checked once it looks like one, within the attempt limits', async () => {
  const junk = fixture();
  assert.deepEqual(await junk.check('12ab'), { status: 'error', message: t('code.FORMAT') });
  assert.deepEqual([junk.calls.limiter, junk.calls.reads], [[], 0], 'junk spends no attempt and reads nothing');

  const ok = fixture();
  assert.deepEqual(await ok.check(' 042 137 '), { status: 'verified' });
  assert.deepEqual(ok.calls.redeemed, ['042137']);

  for (const blocked of ['rl:verify-code-try', 'rl:verify-code-try-ip']) {
    const limited = fixture({ allowed: (prefix) => prefix !== blocked });
    assert.deepEqual(await limited.check('042137'), { status: 'error', message: t('code.TRY_RATE_LIMITED') }, blocked);
    assert.deepEqual(limited.calls.redeemed, [], blocked);
  }
});

test('each outcome is said in the customer\'s words', async () => {
  assert.deepEqual(await fixture({ outcome: { kind: 'WRONG', attemptsLeft: 2 } }).check('000000'), { status: 'error', message: 'That code is not right. You have 2 more tries.' });
  assert.deepEqual(await fixture({ outcome: { kind: 'WRONG', attemptsLeft: 0 } }).check('000000'), { status: 'error', message: t('code.TOO_MANY_ATTEMPTS') });
  assert.deepEqual(await fixture({ outcome: { kind: 'TOO_MANY_ATTEMPTS' } }).check('000000'), { status: 'error', message: t('code.TOO_MANY_ATTEMPTS') });
  assert.deepEqual(await fixture({ outcome: { kind: 'EXPIRED' } }).check('000000'), { status: 'error', message: t('code.EXPIRED') });
  const already = fixture({ verified: true });
  assert.deepEqual(await already.check('000000'), { status: 'verified' });
  assert.deepEqual(already.calls.redeemed, [], 'a confirmed account spends no code');
});
