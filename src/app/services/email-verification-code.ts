import 'server-only';
import { appendAuditEvent } from '@/app/lib/audit';
import {
  EMAIL_CODE_MAX_ATTEMPTS, EMAIL_CODE_TTL_MINUTES, emailCodeHashesMatch, generateEmailCode, hashEmailCode,
} from '@/app/lib/email-verification-code';
import type { Prisma, PrismaClient } from '@prisma/client';

/**
 * Issue and redeem email confirmation codes (lib/email-verification-code.ts).
 * The callers (actions/email-code.ts, actions/auth.ts) check the session and
 * the rate limits first; this module only keeps the codes honest.
 */

type CodeDb = Pick<PrismaClient, 'emailVerificationCode' | '$transaction'>;
type Account = { id: string; email: string };

/**
 * A new code for the account, replacing every older one: only the latest
 * code ever works, and the table holds at most one pending code per account.
 * Returns the code itself, which only the email ever sees.
 */
export async function issueEmailVerificationCode(db: CodeDb, account: Account, now = new Date()): Promise<string> {
  const code = generateEmailCode();
  await db.$transaction(async (tx: Prisma.TransactionClient) => {
    await tx.emailVerificationCode.deleteMany({ where: { userId: account.id } });
    await tx.emailVerificationCode.create({
      data: {
        userId: account.id,
        codeHash: hashEmailCode(account, code),
        expiresAt: new Date(now.getTime() + EMAIL_CODE_TTL_MINUTES * 60_000),
      },
    });
  });
  return code;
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
