'use server';

import { headers } from 'next/headers';
import prisma from '@/app/lib/prisma';
import { verifySession } from '@/app/lib/session';
import { createRateLimiter, emailSendDailyLimiter } from '@/app/lib/rate-limit';
import { EMAIL_VERIFICATION_SELECT, hasVerifiedEmail } from '@/app/lib/email-verification';
import { normalizeEmailCode } from '@/app/lib/email-verification-code';
import { sanitizeRedirect } from '@/app/lib/redirect';
import { issueEmailVerificationCode, redeemEmailVerificationCode, withdrawEmailVerificationCode } from '@/app/services/email-verification-code';
import { sendEmailVerification } from '@/app/services/email-service';
import { getActionT } from '@/i18n/request';

/**
 * The booking page's "confirm your email" panel (plan §5 A0 point 4): the
 * signed-in customer types the 6-digit code we emailed, or asks for a new one.
 * Both act on the session's own account only, so the forms carry no account.
 *
 * `sent` and `verified` carry no text: the panel words them in its language.
 */
export type EmailCodeState =
  | { status: 'idle' }
  | { status: 'sent' }
  | { status: 'verified' }
  | { status: 'error'; message: string };

function clientIp(headersList: Headers): string {
  return headersList.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown';
}

// Sending: each one emails the account's own address. As for the link resend
// (actions/email-verification.ts), a few an hour per account and per client,
// then the shared daily email budget.
const codeSendLimiter = createRateLimiter({ prefix: 'rl:verify-code-send', limit: 3, windowSeconds: 60 * 60 });
const codeSendIpLimiter = createRateLimiter({ prefix: 'rl:verify-code-send-ip', limit: 5, windowSeconds: 60 * 60 });
// Guessing: every code also stops after 3 tries (EMAIL_CODE_MAX_ATTEMPTS), and
// an account gets at most 5 codes a day, counted in the database;
// these cap the tries across codes, per account and per client.
const codeAttemptLimiter = createRateLimiter({ prefix: 'rl:verify-code-try', limit: 10, windowSeconds: 15 * 60 });
const codeAttemptIpLimiter = createRateLimiter({ prefix: 'rl:verify-code-try-ip', limit: 20, windowSeconds: 15 * 60 });

const ACCOUNT_SELECT = { id: true, email: true, name: true, ...EMAIL_VERIFICATION_SELECT } as const;

/**
 * Email the signed-in customer a new code (and a link) for their address.
 * `returnPath` is the page to come back to from the link (sanitized: a
 * same-site path only).
 */
export async function sendEmailVerificationCode(_prev: EmailCodeState, formData: FormData): Promise<EmailCodeState> {
  const session = await verifySession();
  const t = await getActionT('bookingAccess');

  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: ACCOUNT_SELECT });
  if (!user) return { status: 'error', message: t('code.SEND_FAILED') };
  if (hasVerifiedEmail(user)) return { status: 'verified' };

  const ip = clientIp(await headers());
  if (!(await codeSendIpLimiter.check(ip)) || !(await codeSendLimiter.check(`user:${user.id}`))) {
    return { status: 'error', message: t('code.SEND_RATE_LIMITED') };
  }
  // Last, so the client's daily email budget is spent only on an email that is sent.
  if (!(await emailSendDailyLimiter.check(ip))) {
    return { status: 'error', message: t('code.SEND_RATE_LIMITED') };
  }

  const returnPath = formData.get('returnPath');
  let code: string | null;
  try {
    code = await issueEmailVerificationCode(prisma, user);
  } catch (error) {
    console.error('Verification code failed:', error);
    return { status: 'error', message: t('code.SEND_FAILED') };
  }
  if (code === null) return { status: 'error', message: t('code.SEND_DAILY_LIMIT') };
  try {
    await sendEmailVerification(user, t.locale, { code, returnPath: typeof returnPath === 'string' ? sanitizeRedirect(returnPath) : undefined });
  } catch (error) {
    console.error('Verification code email failed:', error);
    // Nobody received it, so nobody may guess it.
    await withdrawEmailVerificationCode(prisma, user).catch((withdrawError) => console.error('Verification code withdrawal failed:', withdrawError));
    return { status: 'error', message: t('code.SEND_FAILED') };
  }
  return { status: 'sent' };
}

/** Check the code the signed-in customer typed; on success their address is confirmed. */
export async function confirmEmailVerificationCode(_prev: EmailCodeState, formData: FormData): Promise<EmailCodeState> {
  const session = await verifySession();
  const t = await getActionT('bookingAccess');

  // Junk is answered before anything is spent or read.
  const code = normalizeEmailCode(formData.get('code'));
  if (!code) return { status: 'error', message: t('code.FORMAT') };

  const ip = clientIp(await headers());
  if (!(await codeAttemptIpLimiter.check(ip)) || !(await codeAttemptLimiter.check(`user:${session.userId}`))) {
    return { status: 'error', message: t('code.TRY_RATE_LIMITED') };
  }

  const user = await prisma.user.findUnique({ where: { id: session.userId }, select: ACCOUNT_SELECT });
  if (!user) return { status: 'error', message: t('code.EXPIRED') };
  if (hasVerifiedEmail(user)) return { status: 'verified' };

  let outcome;
  try {
    outcome = await redeemEmailVerificationCode(prisma, user, code);
  } catch (error) {
    console.error('Verification code check failed:', error);
    return { status: 'error', message: t('code.CHECK_FAILED') };
  }
  switch (outcome.kind) {
    case 'VERIFIED':
      return { status: 'verified' };
    case 'WRONG':
      return { status: 'error', message: outcome.attemptsLeft > 0 ? t('code.WRONG', { count: outcome.attemptsLeft }) : t('code.TOO_MANY_ATTEMPTS') };
    case 'TOO_MANY_ATTEMPTS':
      return { status: 'error', message: t('code.TOO_MANY_ATTEMPTS') };
    default:
      return { status: 'error', message: t('code.EXPIRED') };
  }
}
