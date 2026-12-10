'use client';

import { useActionState, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { login, register } from '@/app/actions/auth';
import GoogleAuthButton from '@/components/auth/GoogleAuthButton';
import PasswordVisibilityToggle from '@/components/auth/PasswordVisibilityToggle';
import { announceSessionChange } from '@/app/lib/session-change';
import Link from '@/i18n/link';
import { useT } from '@/i18n/client';
import { rich } from '@/i18n/rich';

type AuthState = Awaited<ReturnType<typeof login>> | undefined;

const inputClass = 'block w-full rounded-md border-0 py-3 px-4 text-zinc-900 shadow-sm ring-1 ring-inset ring-zinc-300 placeholder:text-zinc-400 focus:ring-2 focus:ring-inset focus:ring-black sm:text-sm';
const labelClass = 'block text-sm font-medium text-zinc-900 mb-2';
const privacyLink = (text: string) => (
  <Link href="/privacy" target="_blank" className="font-medium text-zinc-700 underline hover:text-zinc-900">{text}</Link>
);

/**
 * Where a signed-in answer leads: the page itself, re-rendered for the new
 * account (the wizard keeps every choice — it stays mounted, and its URL
 * already holds them), or the admin panel for an administrator.
 */
function useContinueAfter(state: AuthState) {
  const router = useRouter();
  useEffect(() => {
    if (!state?.ok) return;
    announceSessionChange();
    if (state.stay) router.refresh();
    else window.location.assign(state.redirectTo);
  }, [state, router]);
}

/**
 * The confirm step for a visitor who is not signed in (plan §5 A0, owner
 * decision 2026-12-10): sign in or register here, without leaving the
 * wizard. Google first (most new customers use it); its round trip returns to
 * `returnPath`, the wizard's URL with every choice. The email forms post the
 * same actions as the sign-in and register pages (rate limits, checks and
 * session included), with `inline=1` so they answer instead of redirecting.
 */
export function InlineSignInPanel({ returnPath }: { returnPath: string }) {
  const t = useT('bookingAccess');
  const ta = useT('auth');
  const [mode, setMode] = useState<'choose' | 'signin' | 'register'>('choose');
  const [showPassword, setShowPassword] = useState(false);
  const [signInState, signInAction, signingIn] = useActionState<AuthState, FormData>(login, undefined);
  const [registerState, registerAction, creating] = useActionState<AuthState, FormData>(register, undefined);
  useContinueAfter(signInState);
  useContinueAfter(registerState);

  const hidden = (
    <>
      <input type="hidden" name="inline" value="1" />
      <input type="hidden" name="redirect" value={returnPath} />
    </>
  );
  const password = (autoComplete: 'current-password' | 'new-password', describedBy?: string) => (
    <div>
      <label htmlFor={`booking-${autoComplete}`} className={labelClass}>{ta('fields.password')}</label>
      <div className="relative">
        <input
          id={`booking-${autoComplete}`}
          name="password"
          type={showPassword ? 'text' : 'password'}
          autoComplete={autoComplete}
          required
          minLength={autoComplete === 'new-password' ? 8 : undefined}
          aria-describedby={describedBy}
          className={`${inputClass} pr-12`}
        />
        <PasswordVisibilityToggle visible={showPassword} onToggle={() => setShowPassword((visible) => !visible)} />
      </div>
    </div>
  );
  const error = (state: AuthState) => state?.error ? (
    <p role="alert" className="rounded-md border border-red-100 bg-red-50 p-3 text-sm text-red-700">{state.error}</p>
  ) : null;

  return (
    <section aria-labelledby="booking-account-title" className="rounded-xl border border-zinc-300 bg-white p-4 sm:p-6">
      <h3 id="booking-account-title" className="font-serif text-lg text-zinc-900">{t('signInToConfirm')}</h3>
      <p className="mt-1 text-sm text-zinc-600">{t('panel.intro')}</p>

      <div className="mt-5">
        <GoogleAuthButton redirect={returnPath} />
      </div>

      <div className="my-5 flex items-center gap-4" aria-hidden="true">
        <div className="h-px flex-1 bg-zinc-200" />
        <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">{t('panel.or')}</span>
        <div className="h-px flex-1 bg-zinc-200" />
      </div>

      {mode === 'choose' && (
        <div className="flex flex-col gap-2 sm:flex-row">
          <button type="button" onClick={() => setMode('signin')} className="min-h-11 flex-1 rounded-md border border-zinc-300 px-4 py-2.5 text-sm font-semibold text-zinc-900 hover:bg-zinc-50">
            {t('panel.useEmail')}
          </button>
          <button type="button" onClick={() => setMode('register')} className="min-h-11 flex-1 rounded-md border border-zinc-300 px-4 py-2.5 text-sm font-semibold text-zinc-900 hover:bg-zinc-50">
            {t('panel.createAccount')}
          </button>
        </div>
      )}

      {mode === 'signin' && (
        <form action={signInAction} className="space-y-4">
          {hidden}
          <div>
            <label htmlFor="booking-signin-email" className={labelClass}>{ta('fields.email')}</label>
            <input id="booking-signin-email" name="email" type="email" autoComplete="email" required className={inputClass} />
          </div>
          {password('current-password')}
          {error(signInState)}
          <button type="submit" disabled={signingIn} className="min-h-11 w-full rounded-md bg-zinc-900 px-4 py-3 text-sm font-semibold text-white hover:bg-black disabled:opacity-70">
            {signingIn ? t('panel.signingIn') : t('panel.signIn')}
          </button>
          <div className="flex flex-wrap justify-between gap-2 text-sm">
            <button type="button" onClick={() => setMode('register')} className="min-h-11 font-medium text-zinc-700 underline hover:text-zinc-900">{t('panel.createAccount')}</button>
            {/* A new tab: this page, and every choice on it, stays open. */}
            <Link href="/auth/forgot-password" target="_blank" className="inline-flex min-h-11 items-center font-medium text-zinc-600 hover:text-zinc-900">{t('panel.forgotPassword')}</Link>
          </div>
        </form>
      )}

      {mode === 'register' && (
        <form action={registerAction} className="space-y-4">
          {hidden}
          <div>
            <label htmlFor="booking-register-name" className={labelClass}>{t('panel.name')}</label>
            <input id="booking-register-name" name="name" type="text" autoComplete="name" required minLength={2} maxLength={100} className={inputClass} />
          </div>
          <div>
            <label htmlFor="booking-register-email" className={labelClass}>{ta('fields.email')}</label>
            <input id="booking-register-email" name="email" type="email" autoComplete="email" required className={inputClass} />
          </div>
          <div>
            <label htmlFor="booking-register-phone" className={labelClass}>{t('panel.phone')}</label>
            {/* Every booking needs a phone (lib/phone.ts); asking now saves a step later. */}
            <input id="booking-register-phone" name="phone" type="tel" autoComplete="tel" inputMode="tel" required maxLength={20} aria-describedby="booking-register-phone-help" className={inputClass} />
            <p id="booking-register-phone-help" className="mt-2 text-xs text-zinc-500">{t('panel.phoneHelp')}</p>
          </div>
          {password('new-password', 'booking-register-password-help')}
          <p id="booking-register-password-help" className="-mt-2 text-xs text-zinc-500">{t('panel.passwordHelp')}</p>
          {error(registerState)}
          <button type="submit" disabled={creating} className="min-h-11 w-full rounded-md bg-zinc-900 px-4 py-3 text-sm font-semibold text-white hover:bg-black disabled:opacity-70">
            {creating ? t('panel.creating') : t('panel.create')}
          </button>
          <p className="text-center text-xs leading-5 text-zinc-500">{rich(t('panel.privacy'), { link: privacyLink })}</p>
          <button type="button" onClick={() => setMode('signin')} className="min-h-11 text-sm font-medium text-zinc-700 underline hover:text-zinc-900">{t('panel.haveAccount')}</button>
        </form>
      )}
    </section>
  );
}
