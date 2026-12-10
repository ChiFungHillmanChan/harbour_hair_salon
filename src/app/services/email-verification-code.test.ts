import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';
import { EMAIL_CODE_DAILY_MAX, EMAIL_CODE_MAX_ATTEMPTS } from '../lib/email-verification-code';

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
  const isolation: (string | undefined)[] = [];
  let next = 0;
  let clock = 0;
  const matches = (row: Row, where: Record<string, unknown>) => Object.entries(where).every(([key, value]) => {
    const field = (row as Record<string, unknown>)[key];
    if (value && typeof value === 'object' && !(value instanceof Date)) {
      const range = value as { lt?: number | Date; gte?: Date };
      if (range.lt !== undefined) return (field as number | Date) < range.lt;
      if (range.gte !== undefined) return (field as Date) >= range.gte;
    }
    return field === value;
  });
  const codes = {
    deleteMany: async ({ where }: { where: Record<string, unknown> }) => {
      const gone = rows.filter((row) => matches(row, where));
      for (const row of gone) rows.splice(rows.indexOf(row), 1);
      return { count: gone.length };
    },
    count: async ({ where }: { where: Record<string, unknown> }) => rows.filter((row) => matches(row, where)).length,
    create: async ({ data }: { data: Pick<Row, 'userId' | 'codeHash' | 'expiresAt' | 'createdAt'> }) => {
      // Same-instant codes still sort in issue order, as the database's would.
      const row = { ...data, id: `code-${++next}`, attempts: 0, consumedAt: null, createdAt: new Date(data.createdAt.getTime() + ++clock) };
      rows.push(row);
      return row;
    },
    findFirst: async ({ where }: { where: Record<string, unknown> }) => {
      const found = rows.filter((row) => matches(row, where)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
      return found ? { ...found } : null;
    },
    updateMany: async ({ where, data }: { where: Record<string, unknown>; data: { attempts?: { increment: number }; consumedAt?: Date } }) => {
      const hit = rows.filter((row) => matches(row, where));
      for (const row of hit) {
        if (data.attempts) row.attempts += data.attempts.increment;
        if (data.consumedAt) row.consumedAt = data.consumedAt;
      }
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
  const db = { emailVerificationCode: codes, user: users, $transaction: async (run: (client: typeof tx) => Promise<unknown>, options?: { isolationLevel?: string }) => {
    isolation.push(options?.isolationLevel);
    return run(tx);
  } };
  return { db, rows, audits, tx, isolation };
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
  const code = (await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW))!;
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

test('a wrong code spends one of three attempts; after three even the right code is refused', async (t) => {
  withSecret(t);
  const user = { ...ACCOUNT, emailVerifiedAt: null as Date | null };
  const { db, audits, tx } = fakeDb(user);
  const codes = service(audits, tx);
  const code = (await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW))!;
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
  const code = (await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW))!;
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
  const code = (await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW))!;
  assert.deepEqual(await codes.redeemEmailVerificationCode(db as never, ACCOUNT, code, new Date(NOW.getTime() + 10 * 60_000)), { kind: 'EXPIRED' });
  assert.equal(user.emailVerifiedAt, null);
});

test('a new code replaces the older one: only the latest works', async (t) => {
  withSecret(t);
  const user = { ...ACCOUNT, emailVerifiedAt: null as Date | null };
  const { db, rows, audits, tx } = fakeDb(user);
  const codes = service(audits, tx);
  const first = (await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW))!;
  let second = (await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW))!;
  if (second === first) second = (await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW))!;
  assert.equal(rows.filter((row) => row.consumedAt === null).length, 1, 'one live code per account');
  assert.equal((await codes.redeemEmailVerificationCode(db as never, ACCOUNT, first, NOW)).kind, 'WRONG');
  assert.deepEqual(await codes.redeemEmailVerificationCode(db as never, ACCOUNT, second, NOW), { kind: 'VERIFIED' });
});

test('at most five codes a day per account, replaced ones included; a day later a new one is issued', async (t) => {
  withSecret(t);
  const { db, rows, audits, tx, isolation } = fakeDb({ ...ACCOUNT, emailVerifiedAt: null });
  const codes = service(audits, tx);
  for (let i = 0; i < EMAIL_CODE_DAILY_MAX; i++) assert.match((await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW))!, /^\d{6}$/);
  assert.equal(await codes.issueEmailVerificationCode(db as never, ACCOUNT, new Date(NOW.getTime() + 23 * 3_600_000)), null, 'the budget is spent');
  assert.equal(rows.length, EMAIL_CODE_DAILY_MAX, 'nothing issued past the budget');
  assert.ok(isolation.every((level) => level === 'Serializable'), 'the budget count and the insert cannot interleave');
  assert.equal(EMAIL_CODE_DAILY_MAX * EMAIL_CODE_MAX_ATTEMPTS, 15, 'fifteen guesses a day against a million codes');

  const tomorrow = new Date(NOW.getTime() + 24 * 3_600_000 + 60_000);
  assert.match((await codes.issueEmailVerificationCode(db as never, ACCOUNT, tomorrow))!, /^\d{6}$/);
  assert.equal(rows.length, 1, 'rows older than a day are dropped');
});

test('a withdrawn code (its email failed) proves nothing and frees its place in the budget', async (t) => {
  withSecret(t);
  const user = { ...ACCOUNT, emailVerifiedAt: null as Date | null };
  const { db, rows, audits, tx } = fakeDb(user);
  const codes = service(audits, tx);
  const code = (await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW))!;
  await codes.withdrawEmailVerificationCode(db as never, ACCOUNT);
  assert.equal(rows.length, 0);
  assert.deepEqual(await codes.redeemEmailVerificationCode(db as never, ACCOUNT, code, NOW), { kind: 'EXPIRED' });
  assert.equal(user.emailVerifiedAt, null);
});

test('a code sent to an address the account no longer has proves nothing', async (t) => {
  withSecret(t);
  const user = { id: ACCOUNT.id, email: 'changed@example.test', emailVerifiedAt: null as Date | null };
  const { db, audits, tx } = fakeDb(user);
  const codes = service(audits, tx);
  const code = (await codes.issueEmailVerificationCode(db as never, ACCOUNT, NOW))!;
  assert.equal((await codes.redeemEmailVerificationCode(db as never, { id: ACCOUNT.id, email: user.email }, code, NOW)).kind, 'WRONG');
  assert.equal(user.emailVerifiedAt, null);
});

test('no code was ever sent: nothing to check', async (t) => {
  withSecret(t);
  const { db, audits, tx } = fakeDb({ ...ACCOUNT, emailVerifiedAt: null });
  assert.deepEqual(await service(audits, tx).redeemEmailVerificationCode(db as never, ACCOUNT, '123456', NOW), { kind: 'EXPIRED' });
});
