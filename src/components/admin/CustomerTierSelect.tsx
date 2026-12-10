'use client';

import { useState, useTransition } from 'react';
import { setCustomerTier } from '@/app/actions/admin-customer-tier';
import { CUSTOMER_TIERS, type CustomerTier } from '@/app/lib/customer-tier';
import { useT } from '@/i18n/client';

/**
 * A customer's tier on Admin → Users (owner decisions 2026-12-10). Saved as
 * soon as it changes (setCustomerTier: admin only, audited); a refusal puts
 * the select back and says why. New bookings use the new tier; existing ones
 * keep the tier they were made at.
 */
export function CustomerTierSelect({ userId, name, tier }: { userId: string; name: string; tier: CustomerTier }) {
  const t = useT('tiers');
  const [value, setValue] = useState<CustomerTier>(tier);
  const [status, setStatus] = useState<{ kind: 'saved' } | { kind: 'error'; message: string } | null>(null);
  const [pending, startTransition] = useTransition();

  const change = (next: CustomerTier) => {
    const previous = value;
    setValue(next);
    setStatus(null);
    startTransition(async () => {
      try {
        const result = await setCustomerTier(userId, next);
        if (result.success) {
          setStatus({ kind: 'saved' });
        } else {
          setValue(previous);
          setStatus({ kind: 'error', message: result.error });
        }
      } catch {
        setValue(previous);
        setStatus({ kind: 'error', message: t('errors.FAILED') });
      }
    });
  };

  return (
    <div className="flex flex-col items-start gap-1">
      <select
        value={value}
        disabled={pending}
        aria-label={t('select.label', { name })}
        onChange={(event) => change(event.target.value as CustomerTier)}
        className="min-h-11 rounded border border-zinc-300 bg-white px-2 py-2 text-sm text-zinc-900 disabled:opacity-60"
      >
        {CUSTOMER_TIERS.map((option) => <option key={option} value={option}>{t(`label.${option}`)}</option>)}
      </select>
      <span aria-live="polite" className="min-h-4 text-xs">
        {pending ? <span className="text-zinc-500">{t('select.saving')}</span>
          : status?.kind === 'saved' ? <span className="text-zinc-600">{t('select.saved')}</span>
            : status?.kind === 'error' ? <span role="alert" className="text-red-700">{status.message}</span> : null}
      </span>
    </div>
  );
}
