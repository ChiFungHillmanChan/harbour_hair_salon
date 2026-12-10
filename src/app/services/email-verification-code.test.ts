import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';
import { EMAIL_CODE_MAX_ATTEMPTS } from '../lib/email-verification-code';

function withSecret(t: TestContext) {
  const prior = process.env.SESSION_SECRET;
  process.env.SESSION_SECRET = 'email-code-test-secret-32-characters!';
  t.after(() => { if (prior === undefined) delete process.env.SESSION_SECRET; else process.env.SESSION_SECRET = prior; });
}

type Row = { id: string; userId: string; codeHash: string; expiresAt: Date; attempts: number; consumedAt: Date | null; createdAt: Date };

/** An in-memory stand-in for the two tables, with Prisma's conditional-update semantics. */
function fakeDb(user: { id: string; email: string; emailVerifiedAt: Date | null }) {
  const rows: Row[] = [];
  const audits: Record<string, unknown>[] = [];
  let next = 0;
  let clock = 0;
  const matches = (row: Row, where: Record<string, unknown>) => Object.entries(where).every(([key, value]) => {
    if (key === 'attempts' && value && typeof value === 'object') return row.attempts < (value as { lt: number }).lt;
    return (row as Record<string, unknown>)[key] === value;
  });
  const codes = {
    deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
      const gone = rows.filter((row) => matches(row, where));
      for (const row of gone) rows.splice(rows.indexOf(row), 1);
      return { count: gone.length };
    },
    create: async ({ data }: { data: Pick<Row, 'userId' | 'codeHash' | 'expiresAt'> }) => {
      const row = { ...data, id: `code-${++next}`, attempts: 0, consumedAt: null, createdAt: new Date(++clock) };
      rows.push(row);
      return row;
    },
    findFirst: async ({ where }: { where: Record<string, unknown> }) => {
      const found = rows.filter((row) => matches(row, where)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
      return found ? { ...found } : null;
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: { attempts: { increment: number } } }) => {
      const hit = rows.filter((row) => matches(row, where));
      for (const row of hit) row.attempts += data.attempts.increment;
      return { count: hit.length };
    },
  };
  const users = {
    updateMany: async ({ where, data }: { where: { id: string; email: string; emailVerifiedAt: null }; data: { emailVerifiedAt: Date } }) => {
      if (user.id !== where.id || user.email !== where.email || user.emailVerifiedAt !== null) return { count: 0 };
      user.emailVerifiedAt = data.emailVerifiedAt;
      return { count: 1 };
    },
  };
  const tx = { emailVerificationCode: codes, user: users };
  const db = { emailVerificationCode: codes, user: users, $transaction: async (run: (client: typeof tx) => Promise<unknown>) => run(tx) };
  return { db, rows, audits, tx };
}

function service(audits: Record<string, unknown>[], tx: unknown) {
  return loadServerModule<typeof import('./email-verification-code')>('src/app/services/email-verification-code.ts', {
    '@/app/lib/audit': {
      appendAuditEvent: async (event: Record<string, unknown>, client: unknown) => {
        assert.equal(client, tx, 'recorded in the same transaction as the proof');
        audits.push(event);
      },
    },
  });
}

const ACCOUNT = { id: 'user-1', email: 'ada@example.test' };
const NOW = new Date('2026-12-10T12:00:00Z');
const wrong = (code: string) => (code === '000000' ? '000001' : '000000');

test('the right code confirms the address once, is used up, and is audited', async (t) => {
  withSecret(t);
  const user = { ...ACCOUNT, emailVerifiedAt: null as Date | null };
  const { db, rows, audits, tx } = fakeDb(user);
  const codes = service(audits, tx);
  const code = await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW);
  assert.match(code, /^\d{6}$/);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].codeHash.includes(code), false, 'only the hash is stored');
  assert.equal(rows[0].expiresAt.getTime() - NOW.getTime(), 10 * 60_000, 'ten minutes');

  assert.deepEqual(await codes.redeemEmailVerificationCode(db as never, ACCOUNT, code, NOW), { kind: 'VERIFIED' });
  assert.equal(user.emailVerifiedAt, NOW);
  assert.deepEqual(audits.map((event) => [event.action, (event.metadata as { method: string }).method]), [['AUTH.EMAIL_VERIFIED', 'code']]);
  assert.equal(rows.length, 0, 'used up');
  assert.deepEqual(await codes.redeemEmailVerificationCode(db as never, ACCOUNT, code, NOW), { kind: 'EXPIRED' }, 'a second use proves nothing');
  assert.equal(audits.length, 1);
});

test('a wrong code spends one of five attempts; after five even the right code is refused', async (t) => {
  withSecret(t);
  const user = { ...ACCOUNT, emailVerifiedAt: null as Date | null };
  const { db, audits, tx } = fakeDb(user);
  const codes = service(audits, tx);
  const code = await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW);
  for (let left = EMAIL_CODE_MAX_ATTEMPTS - 1; left >= 0; left--) {
    assert.deepEqual(await codes.redeemEmailVerificationCode(db as never, ACCOUNT, wrong(code), NOW), { kind: 'WRONG', attemptsLeft: left });
  }
  assert.deepEqual(await codes.redeemEmailVerificationCode(db as never, ACCOUNT, code, NOW), { kind: 'TOO_MANY_ATTEMPTS' });
  assert.equal(user.emailVerifiedAt, null);
});

test('parallel guesses cannot go past the cap: each spends its attempt before it is compared', async (t) => {
  withSecret(t);
  const { db, rows, audits, tx } = fakeDb({ ...ACCOUNT, emailVerifiedAt: null });
  const codes = service(audits, tx);
  const code = await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW);
  const outcomes = await Promise.all(Array.from({ length: 12 }, () => codes.redeemEmailVerificationCode(db as never, ACCOUNT, wrong(code), NOW)));
  assert.equal(rows[0].attempts, EMAIL_CODE_MAX_ATTEMPTS);
  assert.equal(outcomes.filter((outcome) => outcome.kind === 'WRONG').length, EMAIL_CODE_MAX_ATTEMPTS);
  assert.ok(outcomes.filter((outcome) => outcome.kind !== 'WRONG').every((outcome) => outcome.kind === 'TOO_MANY_ATTEMPTS'));
});

test('a code older than ten minutes proves nothing', async (t) => {
  withSecret(t);
  const user = { ...ACCOUNT, emailVerifiedAt: null as Date | null };
  const { db, audits, tx } = fakeDb(user);
  const codes = service(audits, tx);
  const code = await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW);
  assert.deepEqual(await codes.redeemEmailVerificationCode(db as never, ACCOUNT, code, new Date(NOW.getTime() + 10 * 60_000)), { kind: 'EXPIRED' });
  assert.equal(user.emailVerifiedAt, null);
});

test('a new code replaces the older one: only the latest works', async (t) => {
  withSecret(t);
  const user = { ...ACCOUNT, emailVerifiedAt: null as Date | null };
  const { db, rows, audits, tx } = fakeDb(user);
  const codes = service(audits, tx);
  const first = await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW);
  let second = await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW);
  while (second === first) second = await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW);
  assert.equal(rows.length, 1, 'one pending code per account');
  assert.equal((await codes.redeemEmailVerificationCode(db as never, ACCOUNT, first, NOW)).kind, 'WRONG');
  assert.deepEqual(await codes.redeemEmailVerificationCode(db as never, ACCOUNT, second, NOW), { kind: 'VERIFIED' });
});

test('a code sent to an address the account no longer has proves nothing', async (t) => {
  withSecret(t);
  const user = { id: ACCOUNT.id, email: 'changed@example.test', emailVerifiedAt: null as Date | null };
  const { db, audits, tx } = fakeDb(user);
  const codes = service(audits, tx);
  const code = await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW);
  assert.equal((await codes.redeemEmailVerificationCode(db as never, { id: ACCOUNT.id, email: user.email }, code, NOW)).kind, 'WRONG');
  assert.equal(user.emailVerifiedAt, null);
});

test('no code was ever sent: nothing to check', async (t) => {
  withSecret(t);
  const { db, audits, tx } = fakeDb({ ...ACCOUNT, emailVerifiedAt: null });
  assert.deepEqual(await service(audits, tx).redeemEmailVerificationCode(db as never, ACCOUNT, '123456', NOW), { kind: 'EXPIRED' });
});
