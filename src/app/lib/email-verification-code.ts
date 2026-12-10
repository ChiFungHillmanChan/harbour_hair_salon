import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

/**
 * Six-digit email confirmation codes (plan §5 A0 point 4, 2026-12-10).
 *
 * A customer who registers inside the booking flow types the code we email
 * into the same panel instead of leaving the page for a link; the emailed
 * link keeps working too (lib/email-verification.ts). Only a keyed hash is
 * stored (`EmailVerificationCode.codeHash`): HMAC-SHA256 under a key derived
 * from SESSION_SECRET for this purpose alone, over the account id, the
 * address the code was sent to and the code. Binding the address means a code
 * stops working if the account's email changes, as a link does.
 *
 * A code is short, so it is guarded by everything around it: 10 minutes of
 * life, 3 attempts, at most 5 codes a day per account (counted in the
 * database, so the budget holds even when Redis is down: 15 guesses a day
 * against a million codes), rate-limited sends and attempts, and a new code
 * replaces every older one (services/email-verification-code.ts). Security
 * review 2026-12-10: a guessed code would let a password someone planted on
 * an unproven address survive a later Google sign-in (lib/google-oauth.ts
 * `decideGoogleLink`), so the daily budget must not depend on Redis.
 *
 * Deliberately not `server-only` (tests load it in plain Node); `node:crypto`
 * keeps it out of browser bundles.
 */

export const EMAIL_CODE_LENGTH = 6;
export const EMAIL_CODE_TTL_MINUTES = 10;
export const EMAIL_CODE_MAX_ATTEMPTS = 3;
/** Codes issued per account in any 24 hours (database-enforced). */
export const EMAIL_CODE_DAILY_MAX = 5;

const PURPOSE = 'email-verification-code';

function codeKey(): Buffer {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error('SESSION_SECRET environment variable is required');
  return createHmac('sha256', secret).update(PURPOSE).digest();
}

/** A uniformly random code, leading zeros kept. */
export function generateEmailCode(): string {
  return String(randomInt(0, 10 ** EMAIL_CODE_LENGTH)).padStart(EMAIL_CODE_LENGTH, '0');
}

/** What the customer typed, as a code (spaces and dashes dropped), or null when it cannot be one. */
export function normalizeEmailCode(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 32) return null;
  const digits = input.replace(/[\s-]/g, '');
  return new RegExp(`^\\d{${EMAIL_CODE_LENGTH}}$`).test(digits) ? digits : null;
}

export function hashEmailCode(account: { id: string; email: string }, code: string): string {
  return createHmac('sha256', codeKey())
    .update(`${account.id}\n${account.email.trim().toLowerCase()}\n${code}`)
    .digest('hex');
}

/** Constant-time comparison of a stored hash with the hash of a candidate. */
export function emailCodeHashesMatch(stored: string, candidate: string): boolean {
  const a = Buffer.from(stored, 'hex');
  const b = Buffer.from(candidate, 'hex');
  return a.length === b.length && a.length > 0 && timingSafeEqual(a, b);
}
