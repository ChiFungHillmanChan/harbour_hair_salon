'use client';

import { Suspense, useActionState, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { register } from '@/app/actions/auth';
import Link from '@/i18n/link';
import { useT } from '@/i18n/client';
import { rich } from '@/i18n/rich';
import { clearDraft, usePreservedForm } from '@/i18n/draft-store';
import PasswordVisibilityToggle from '@/components/auth/PasswordVisibilityToggle';
import GoogleAuthButton from '@/components/auth/GoogleAuthButton';

// What has been typed survives a language switch, in memory only.
const DRAFT = 'auth:register';

// The footer (and its privacy link) is hidden on auth pages, so the form links
// the policy where the details are given. A new tab keeps the form as typed.
const privacyLink = (text: string) => (
  <Link href="/privacy" target="_blank" className="font-medium text-zinc-700 underline hover:text-zinc-900">{text}</Link>
);

type RegisterState = Awaited<ReturnType<typeof register>> | undefined;

function RegisterFormInner() {
  const t = useT('auth');
  const formRef = usePreservedForm(DRAFT);
  // The server action itself (see SignInForm): the form must work before hydration.
  const [state, action, isPending] = useActionState<RegisterState, FormData>(register, undefined);
  const [showPassword, setShowPassword] = useState(false);
  const searchParams = useSearchParams();
  const redirectParam = searchParams.get('redirect');

  return (
    <div className="flex min-h-[100svh] items-center justify-center bg-zinc-50 py-8 sm:py-12 px-4 sm:px-6 lg:px-8">
      <div className="w-full max-w-md space-y-8 bg-white p-6 sm:p-10 shadow-xl rounded-xl">
        <div className="text-center">
          <h1 className="mt-2 sm:mt-6 text-2xl sm:text-3xl font-serif font-bold tracking-tight text-zinc-900">
            {t('register.title')}
          </h1>
          <p className="mt-2 text-sm text-zinc-600">
            {t('register.subtitle')}
          </p>
        </div>

        <div className="mt-8">
          <GoogleAuthButton redirect={redirectParam} />
          <p className="mt-3 text-center text-xs leading-5 text-zinc-500">
            {t('register.googleHelp')}
          </p>
        </div>

        <div className="flex items-center gap-4" aria-hidden="true">
          <div className="h-px flex-1 bg-zinc-200" />
          <span className="text-xs font-medium uppercase tracking-wider text-zinc-400">{t('register.divider')}</span>
          <div className="h-px flex-1 bg-zinc-200" />
        </div>

        {/* React empties the fields after each attempt; the draft follows. */}
        <form ref={formRef} action={action} onReset={() => clearDraft(DRAFT)} className="space-y-8">
          <input type="hidden" name="redirect" value={redirectParam || ''} />
          <div className="space-y-6 rounded-md">
            <div className="relative">
              <label htmlFor="name" className="block text-sm font-medium leading-6 text-zinc-900 mb-2">
                {t('register.name')}
              </label>
              <input
                id="name"
                name="name"
                type="text"
                autoComplete="name"
                required
                className="block w-full rounded-md border-0 py-3 px-4 text-zinc-900 shadow-sm ring-1 ring-inset ring-zinc-300 placeholder:text-zinc-400 focus:ring-2 focus:ring-inset focus:ring-black sm:text-sm sm:leading-6 transition-all"
                placeholder={t('register.namePlaceholder')}
              />
            </div>
            <div className="relative">
              <label htmlFor="email" className="block text-sm font-medium leading-6 text-zinc-900 mb-2">
                {t('fields.email')}
              </label>
              <input
                id="email"
                name="email"
                type="email"
                autoComplete="email"
                required
                className="block w-full rounded-md border-0 py-3 px-4 text-zinc-900 shadow-sm ring-1 ring-inset ring-zinc-300 placeholder:text-zinc-400 focus:ring-2 focus:ring-inset focus:ring-black sm:text-sm sm:leading-6 transition-all"
                placeholder={t('register.emailPlaceholder')}
              />
            </div>
            <div className="relative">
              <label htmlFor="phone" className="block text-sm font-medium leading-6 text-zinc-900 mb-2">
                {t('register.phone')}
              </label>
              <input
                id="phone"
                name="phone"
                type="tel"
                autoComplete="tel"
                className="block w-full rounded-md border-0 py-3 px-4 text-zinc-900 shadow-sm ring-1 ring-inset ring-zinc-300 placeholder:text-zinc-400 focus:ring-2 focus:ring-inset focus:ring-black sm:text-sm sm:leading-6 transition-all"
                placeholder={t('register.phonePlaceholder')}
              />
            </div>
            <div className="relative">
              <label htmlFor="password" className="block text-sm font-medium leading-6 text-zinc-900 mb-2">
                {t('fields.password')}
              </label>
              <div className="relative">
                <input
                  id="password"
                  name="password"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="new-password"
                  required
                  className="block w-full rounded-md border-0 py-3 pl-4 pr-12 text-zinc-900 shadow-sm ring-1 ring-inset ring-zinc-300 placeholder:text-zinc-400 focus:ring-2 focus:ring-inset focus:ring-black sm:text-sm sm:leading-6 transition-all"
                  placeholder={t('register.passwordPlaceholder')}
                />
                <PasswordVisibilityToggle
                  visible={showPassword}
                  onToggle={() => setShowPassword((v) => !v)}
                />
              </div>
            </div>
          </div>

          {state?.error && (
            <div className="p-4 rounded-md bg-red-50 text-red-600 text-sm text-center border border-red-100">
              {state.error}
            </div>
          )}

          <div>
            <button
              type="submit"
              disabled={isPending}
              className="group relative flex w-full justify-center rounded-md bg-zinc-900 px-3 py-3 text-sm font-semibold text-white hover:bg-zinc-800 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black disabled:opacity-70 transition-all"
            >
              {isPending ? t('register.submitting') : t('register.submit')}
            </button>
            <p className="mt-3 text-center text-xs leading-5 text-zinc-500">
              {rich(t('register.privacy'), { link: privacyLink })}
            </p>
          </div>
        </form>

        <div className="text-center text-sm text-zinc-500">
          {t('register.haveAccount')}{' '}
          <Link href={redirectParam ? `/auth/signin?redirect=${encodeURIComponent(redirectParam)}` : '/auth/signin'} className="font-semibold text-zinc-900 hover:text-zinc-700">
            {t('register.signIn')}
          </Link>
          {' · '}
          <Link href="/auth/forgot-password" className="font-semibold text-zinc-900 hover:text-zinc-700">
            {t('register.recover')}
          </Link>
        </div>
      </div>
    </div>
  );
}

export function RegisterForm() {
  return (
    <Suspense>
      <RegisterFormInner />
    </Suspense>
  );
}
