'use client';

import { useActionState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { confirmEmailVerificationCode, sendEmailVerificationCode, type EmailCodeState } from '@/app/actions/email-code';
import { useT } from '@/i18n/client';

/**
 * The confirm step for a signed-in customer whose address is not confirmed
 * yet (booking needs it: lib/email-verification.ts). They type the 6-digit
 * code we emailed, here, instead of leaving for the link; once it is right
 * the page re-renders for the confirmed account and the wizard carries on at
 * the confirm step with every choice (plan §5 A0 point 4).
 */
export function EmailCodePanel({ email, returnPath }: { email: string; returnPath: string }) {
  const t = useT('bookingAccess');
  const router = useRouter();
  const [checked, check, checking] = useActionState<EmailCodeState, FormData>(confirmEmailVerificationCode, { status: 'idle' });
  const [sent, send, sending] = useActionState<EmailCodeState, FormData>(sendEmailVerificationCode, { status: 'idle' });
  const verified = checked.status === 'verified' || sent.status === 'verified';
  useEffect(() => {
    if (verified) router.refresh();
  }, [verified, router]);

  return (
    <section aria-labelledby="booking-code-title" className="rounded-xl border border-zinc-300 bg-white p-4 sm:p-6">
      <h3 id="booking-code-title" className="font-serif text-lg text-zinc-900">{t('code.title')}</h3>
      <p className="mt-1 break-words text-sm text-zinc-600">{t('code.body', { email })}</p>

      <form action={check} className="mt-4 space-y-3">
        <label htmlFor="booking-email-code" className="block text-sm font-medium text-zinc-900">{t('code.label')}</label>
        <input
          id="booking-email-code"
          name="code"
          type="text"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9 \-]{6,9}"
          maxLength={9}
          required
          className="block w-full max-w-[12rem] rounded-md border-0 py-3 px-4 text-center font-mono text-xl tracking-[0.4em] text-zinc-900 shadow-sm ring-1 ring-inset ring-zinc-300 focus:ring-2 focus:ring-inset focus:ring-black"
        />
        {checked.status === 'error' && <p role="alert" className="text-sm text-red-700">{checked.message}</p>}
        <button type="submit" disabled={checking || verified} className="min-h-11 w-full rounded-md bg-zinc-900 px-4 py-3 text-sm font-semibold text-white hover:bg-black disabled:opacity-70 sm:w-auto">
          {checking ? t('code.checking') : t('code.submit')}
        </button>
      </form>

      <p className="mt-4 text-xs text-zinc-500">{t('code.linkToo')}</p>
      <form action={send} className="mt-2">
        <input type="hidden" name="returnPath" value={returnPath} />
        {sent.status === 'sent' && <p role="status" className="mb-2 text-sm text-zinc-700">{t('code.sent', { email })}</p>}
        {sent.status === 'error' && <p role="alert" className="mb-2 text-sm text-red-700">{sent.message}</p>}
        <button type="submit" disabled={sending} className="min-h-11 text-sm font-medium text-zinc-700 underline hover:text-zinc-900 disabled:opacity-50">
          {sending ? t('code.sending') : t('code.resend')}
        </button>
      </form>
    </section>
  );
}
