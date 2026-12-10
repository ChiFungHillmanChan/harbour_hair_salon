'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { setMediaConsent } from '@/app/actions/admin-treatment-records';
import { useLocale, useT } from '@/i18n/client';
import { formatSalonMediumDate } from '@/i18n/dates';

/**
 * The customer's consent to treatment photos/videos (GDPR, owner decision
 * 2026-12-10). Without it nothing can be uploaded; withdrawing asks staff to
 * delete what is already there unless the customer agrees to keep it.
 */
export function MediaConsentToggle({ userId, consentAt, hasMedia }: { userId: string; consentAt: string | null; hasMedia: boolean }) {
  const t = useT('customerRecords');
  const locale = useLocale();
  const router = useRouter();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const change = async (consent: boolean) => {
    if (!consent && !window.confirm(t('consent.confirmWithdraw'))) return;
    setSaving(true);
    setError(null);
    try {
      const result = await setMediaConsent(userId, consent);
      if (result.success) router.refresh();
      else setError(result.error);
    } catch {
      setError(t('errors.FAILED'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <p className="text-sm font-semibold text-zinc-900">{t('consent.title')}</p>
      <p className="mt-1 text-sm text-zinc-700">
        {consentAt ? t('consent.given', { date: formatSalonMediumDate(locale, new Date(consentAt)) }) : t('consent.none')}
      </p>
      {!consentAt && hasMedia && <p className="mt-1 text-sm font-medium text-zinc-900">{t('consent.withdrawnWithMedia')}</p>}
      <p className="mt-1 text-xs text-zinc-500">{t('consent.help')}</p>
      <button type="button" disabled={saving} onClick={() => change(!consentAt)}
        className={`mt-2 min-h-11 rounded-md px-4 py-2 text-sm font-semibold disabled:opacity-50 ${consentAt ? 'border border-zinc-300 bg-white text-zinc-900 hover:bg-zinc-100' : 'bg-zinc-900 text-white hover:bg-zinc-700'}`}>
        {saving ? t('consent.saving') : consentAt ? t('consent.withdraw') : t('consent.give')}
      </button>
      {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
    </div>
  );
}
