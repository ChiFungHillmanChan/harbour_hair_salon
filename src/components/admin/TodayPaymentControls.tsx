'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { SALON_PAYMENT_METHODS } from '@/app/services/appointment-bill';
import { formatGBP, parsePoundsInput } from '@/app/services/pricing/money';
import { HTML_LANG } from '@/i18n/config';
import { useT } from '@/i18n/client';
import { formatSalonClock } from '@/i18n/dates';
import type { TodayPayment } from '@/app/services/admin-today';

type Props = {
  appointmentId: string;
  status: string;
  /** From computeBill on the server; null when the booking's price is not known. */
  leftToPayPence: number | null;
  payments: TodayPayment[];
};

const BUTTON = 'rounded border border-zinc-300 bg-white px-2.5 py-1 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50';
const PRIMARY = 'rounded bg-zinc-900 px-2.5 py-1 text-xs font-medium text-white hover:bg-zinc-700 disabled:opacity-50';

/**
 * One booking's salon payments on Admin → Today: the list (void ones struck
 * through, with the reason), "Take payment" prefilled with what is left to
 * pay (offered only while something is), "Void" with a required reason, and
 * "Mark completed" once nothing is left to pay. The server re-checks
 * everything (actions/admin-salon-payments.ts), refusing more than is left or
 * a tab whose left-to-pay is out of date.
 */
export function TodayPaymentControls({ appointmentId, status, leftToPayPence, payments }: Props) {
  const t = useT('billing');
  const router = useRouter();
  const lang = HTML_LANG[t.locale];
  const [mode, setMode] = useState<{ kind: 'idle' } | { kind: 'take' } | { kind: 'void'; paymentId: string }>({ kind: 'idle' });
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<string>('CASH');
  const [note, setNote] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A second click before the button re-renders as disabled sends nothing more.
  const inFlight = useRef(false);

  const run = async (work: () => Promise<{ success: boolean; error?: string }>) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const result = await work();
      if (result.success) {
        setMode({ kind: 'idle' });
        router.refresh();
      } else {
        setError(result.error ?? t('payment.failed'));
      }
    } catch {
      setError(t('payment.failed'));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const openTake = () => {
    setAmount(leftToPayPence !== null && leftToPayPence > 0 ? (leftToPayPence / 100).toFixed(2) : '');
    setMethod('CASH');
    setNote('');
    setError(null);
    setMode({ kind: 'take' });
  };

  const take = () => {
    const amountPence = parsePoundsInput(amount);
    if (amountPence === null || amountPence <= 0) {
      setError(t('payment.amountInvalid'));
      return;
    }
    return run(async () => {
      const { recordSalonPayment } = await import('@/app/actions/admin-salon-payments');
      // What this tab showed as left: the server refuses it once that changed (another payment, a bill edit).
      return recordSalonPayment({ appointmentId, amountPence, method, note: note.trim() || undefined, expectedLeftToPayPence: leftToPayPence });
    });
  };

  const voidPayment = (paymentId: string) => {
    if (!reason.trim()) {
      setError(t('errors.VOID_REASON_REQUIRED'));
      return;
    }
    return run(async () => {
      const { voidSalonPayment } = await import('@/app/actions/admin-salon-payments');
      return voidSalonPayment({ paymentId, reason: reason.trim() });
    });
  };

  const complete = () => run(async () => {
    const { updateAppointmentStatus } = await import('@/app/actions/admin');
    return updateAppointmentStatus(appointmentId, 'COMPLETED');
  });

  const methodLabel = (code: string) =>
    (SALON_PAYMENT_METHODS as readonly string[]).includes(code) ? t(`method.${code as (typeof SALON_PAYMENT_METHODS)[number]}`) : code;
  const canComplete = status === 'CONFIRMED' && leftToPayPence !== null && leftToPayPence <= 0;
  // The server takes no more than is left to pay (review 2026-12-11), so a settled bill offers no payment.
  const canTake = leftToPayPence === null || leftToPayPence > 0;

  return (
    <div className="space-y-2 text-xs">
      {payments.length > 0 && (
        <ul className="space-y-1">
          {payments.map((payment) => (
            <li key={payment.id} className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className={payment.voidedAt ? 'text-zinc-400 line-through' : 'text-zinc-800'}>
                {t('payment.takenAt', {
                  amount: formatGBP(payment.amountPence, lang),
                  method: methodLabel(payment.method),
                  time: formatSalonClock(t.locale, new Date(payment.createdAt)),
                })}
              </span>
              {payment.note && <span className="text-zinc-500">{payment.note}</span>}
              {payment.voidedAt
                ? <span className="text-zinc-500">{t('payment.voided', { reason: payment.voidReason ?? '' })}</span>
                : mode.kind !== 'void' && (
                  <button type="button" className={BUTTON} disabled={busy} onClick={() => { setReason(''); setError(null); setMode({ kind: 'void', paymentId: payment.id }); }}>
                    {t('payment.void')}
                  </button>
                )}
              {mode.kind === 'void' && mode.paymentId === payment.id && (
                <span className="flex w-full flex-wrap items-center gap-2">
                  <label className="sr-only" htmlFor={`void-${payment.id}`}>{t('payment.voidReason')}</label>
                  <input
                    id={`void-${payment.id}`}
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    maxLength={300}
                    placeholder={t('payment.voidReason')}
                    className="min-w-0 flex-1 rounded border border-zinc-300 px-2 py-1"
                  />
                  <button type="button" className={PRIMARY} disabled={busy} onClick={() => voidPayment(payment.id)}>
                    {busy ? t('payment.voiding') : t('payment.voidSave')}
                  </button>
                  <button type="button" className={BUTTON} disabled={busy} onClick={() => setMode({ kind: 'idle' })}>{t('payment.cancel')}</button>
                </span>
              )}
            </li>
          ))}
        </ul>
      )}

      {mode.kind === 'take' ? (
        <div className="grid gap-2 rounded border border-zinc-200 bg-zinc-50 p-2">
          <label className="grid gap-1">
            <span className="text-zinc-600">{t('payment.amount')}</span>
            <input inputMode="decimal" value={amount} onChange={(event) => setAmount(event.target.value)} className="rounded border border-zinc-300 bg-white px-2 py-1" />
          </label>
          <label className="grid gap-1">
            <span className="text-zinc-600">{t('payment.method')}</span>
            <select value={method} onChange={(event) => setMethod(event.target.value)} className="rounded border border-zinc-300 bg-white px-2 py-1">
              {SALON_PAYMENT_METHODS.map((code) => <option key={code} value={code}>{t(`method.${code}`)}</option>)}
            </select>
          </label>
          <label className="grid gap-1">
            <span className="text-zinc-600">{t('payment.note')}</span>
            <input value={note} onChange={(event) => setNote(event.target.value)} maxLength={300} className="rounded border border-zinc-300 bg-white px-2 py-1" />
          </label>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={PRIMARY} disabled={busy} onClick={take}>{busy ? t('payment.saving') : t('payment.save')}</button>
            <button type="button" className={BUTTON} disabled={busy} onClick={() => setMode({ kind: 'idle' })}>{t('payment.cancel')}</button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          {canTake && <button type="button" className={PRIMARY} disabled={busy} onClick={openTake}>{t('payment.take')}</button>}
          {canComplete && (
            <button type="button" className={PRIMARY} disabled={busy} onClick={complete}>
              {busy ? t('payment.completing') : t('payment.markCompleted')}
            </button>
          )}
        </div>
      )}

      {error && <p role="alert" className="text-red-700">{error}</p>}
    </div>
  );
}
