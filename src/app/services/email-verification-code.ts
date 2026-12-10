import 'server-only';
import { appendAuditEvent } from '@/app/lib/audit';
import {
  EMAIL_CODE_DAILY_MAX, EMAIL_CODE_MAX_ATTEMPTS, EMAIL_CODE_TTL_MINUTES, emailCodeHashesMatch, generateEmailCode, hashEmailCode,
} from '@/app/lib/email-verification-code';
import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * Issue and redeem email confirmation codes (lib/email-verification-code.ts).
 * The callers (actions/email-code.ts, actions/auth.ts) check the session and
 * the rate limits first; this module only keeps the codes honest.
 */

type CodeDb = Pick<PrismaClient, 'emailVerificationCode' | '$transaction'>;
type Account = { id: string; email: string };

const DAY_MS = 86_400_000;

/**
 * A new code for the account, replacing every older one: only the latest
 * code ever works. Returns the code itself, which only the email ever sees,
 * or null once the account has had EMAIL_CODE_DAILY_MAX codes in 24 hours.
 *
 * Replaced codes are marked used, not deleted, so they still count towards
 * the daily budget; rows older than a day are dropped here, the next time the
 * account asks (and with the account on erasure). The count and the insert
 * share a Serializable transaction, so parallel requests cannot go past the
 * budget even when the Redis limiters are down (security review 2026-12-10).
 */
export async function issueEmailVerificationCode(db: CodeDb, account: Account, now = new Date()): Promise<string | null> {
  const code = generateEmailCode();
  const dayAgo = new Date(now.getTime() - DAY_MS);
  const issued = await db.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.emailVerificationCode.deleteMany({ where: { userId: account.id, createdAt: { lt: dayAgo } } });
    const recent = await tx.emailVerificationCode.count({ where: { userId: account.id, createdAt: { gte: dayAgo } } });
    if (recent >= EMAIL_CODE_DAILY_MAX) return false;
    await tx.emailVerificationCode.updateMany({ where: { userId: account.id, consumedAt: null }, data: { consumedAt: now } });
    await tx.emailVerificationCode.create({
      data: {
        userId: account.id,
        codeHash: hashEmailCode(account, code),
        expiresAt: new Date(now.getTime() + EMAIL_CODE_TTL_MINUTES * 60_000),
        createdAt: now,
      },
    });
    return true;
  }, { isolationLevel: 'Serializable' });
  return issued ? code : null;
}

/**
 * The email carrying the account's latest code could not be sent: that code
 * must not stay live to be guessed (security review 2026-12-10). It is
 * deleted, so it does not count towards the daily budget either.
 */
export async function withdrawEmailVerificationCode(db: CodeDb, account: Pick<Account, 'id'>): Promise<void> {
  await db.emailVerificationCode.deleteMany({ where: { userId: account.id, consumedAt: null } });
}

export type EmailCodeOutcome =
  | { kind: 'VERIFIED' }
  | { kind: 'WRONG'; attemptsLeft: number }
  /** No live code: never sent, replaced, used, or older than 10 minutes. */
  | { kind: 'EXPIRED' }
  | { kind: 'TOO_MANY_ATTEMPTS' };

/**
 * Check a typed code against the account's latest one. Each check spends an
 * attempt BEFORE comparing, in one conditional update, so parallel guesses
 * cannot go past the cap. The right code is claimed (deleted) in the same
 * transaction that records the proof, so it works once.
 */
export async function redeemEmailVerificationCode(db: CodeDb, account: Account, code: string, now = new Date()): Promise<EmailCodeOutcome> {
  const latest = await db.emailVerificationCode.findFirst({
    where: { userId: account.id, consumedAt: null },
    orderBy: { createdAt: 'desc' },
    select: { id: true, codeHash: true, expiresAt: true, attempts: true },
  });
  if (!latest || latest.expiresAt <= now) return { kind: 'EXPIRED' };
  if (latest.attempts >= EMAIL_CODE_MAX_ATTEMPTS) return { kind: 'TOO_MANY_ATTEMPTS' };

  const spent = await db.emailVerificationCode.updateMany({
    where: { id: latest.id, consumedAt: null, attempts: { lt: EMAIL_CODE_MAX_ATTEMPTS } },
    data: { attempts: { increment: 1 } },
  });
  if (spent.count !== 1) return { kind: 'TOO_MANY_ATTEMPTS' };

  if (!emailCodeHashesMatch(latest.codeHash, hashEmailCode(account, code))) {
    return { kind: 'WRONG', attemptsLeft: Math.max(0, EMAIL_CODE_MAX_ATTEMPTS - latest.attempts - 1) };
  }

  const claimed = await db.$transaction(async (tx: Prisma.TransactionClient) => {
    const used = await tx.emailVerificationCode.deleteMany({ where: { id: latest.id } });
    if (used.count !== 1) return false;
    // The address must still be the one the code was sent to (the hash also
    // binds it). Already confirmed (a link in another tab): nothing to write.
    const confirmed = await tx.user.updateMany({
      where: { id: account.id, email: account.email, emailVerifiedAt: null },
      data: { emailVerifiedAt: now },
    });
    if (confirmed.count === 1) {
      await appendAuditEvent({ actorUserId: account.id, action: 'AUTH.EMAIL_VERIFIED', targetType: 'User', targetId: account.id, metadata: { method: 'code' } }, tx);
    }
    return true;
  });
  return claimed ? { kind: 'VERIFIED' } : { kind: 'EXPIRED' };
}
