'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { DepositView } from '@/app/lib/deposit-display';
import { formatGBP } from '@/app/services/pricing/money';
import { HTML_LANG } from '@/i18n/config';
import { useT } from '@/i18n/client';

/** "12", "12.5", "12.50" → pence; anything else → null. Whole pence only, never floating point. */
export function parsePounds(text: string): number | null {
  const match = /^\s*£?\s*(\d{1,6})(?:\.(\d{1,2}))?\s*$/.exec(text);
  if (!match) return null;
  const pence = Number(match[1]) * 100 + Number((match[2] ?? '0').padEnd(2, '0'));
  return pence > 0 ? pence : null;
}

/** Pence as the amount field shows it: "20.00". */
const poundsText = (pence: number) => `${Math.floor(pence / 100)}.${String(pence % 100).padStart(2, '0')}`;

/**
 * "Refund deposit" in the booking dialog's deposit area (plan §7b): refund all
 * or part of a booking's taken deposit without changing the booking
 * (actions/admin-deposit-refund.ts). Offered whatever the booking's status
 * while something is left to refund (2026-12-11): a cancelled booking's kept
 * deposit (late cancellation, no-show) can be given back as goodwill, and the
 * panel then says the booking stays cancelled. Cancelled bookings open this
 * dialog from the list under the day/week grids and from the phone's agenda. A panel opens with the
 * amount prefilled to everything still refundable (editable), a reason, and
 * "email the customer" ticked; its submit button names the amount and says the
 * booking stays. Once Square accepts, the board refreshes and the chip reads
 * "Refunded £X"; while Square still reports the refund pending, the working-day
 * sentence shows under it. Monochrome, like the chip.
 *
 * The dialog keeps it mounted for any deposit, so its answer survives the
 * board refresh that follows (dialog-target.ts withLiveDeposit).
 */
export function DepositRefundButton({ appointmentId, customerName, bookingStatus, deposit }: {
  appointmentId: string;
  customerName: string;
  bookingStatus: string;
  deposit: DepositView;
}) {
  const t = useT('depositRefund');
  const router = useRouter();
  const refundable = deposit.refundablePence ?? 0;
  const [open, setOpen] = useState(false);
  const [amountText, setAmountText] = useState(() => poundsText(refundable));
  const [note, setNote] = useState('');
  const [notify, setNotify] = useState(true);
  const [saving, setSaving] = useState(false);
  const [answer, setAnswer] = useState<{ ok: boolean; line: string } | null>(null);
  // A second click before the button re-renders as disabled asks nothing more.
  const inFlight = useRef(false);
  const money = (pence: number) => formatGBP(pence, HTML_LANG[t.locale]);

  // The server decides again (services/deposit-staff-refund.ts); the status only picks the wording.
  const offered = refundable > 0;
  const cancelled = bookingStatus === 'CANCELLED';
  const amountPence = parsePounds(amountText);
  const amountOk = amountPence !== null && amountPence <= refundable;
  const noteOk = note.trim().length > 0;

  const submit = async () => {
    if (!offered || amountPence === null || !amountOk || !noteOk || inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    try {
      const { refundDepositByAdmin } = await import('@/app/actions/admin-deposit-refund');
      const result = await refundDepositByAdmin({ appointmentId, amountPence, note, notifyCustomer: notify, expectedRefundablePence: refundable });
      setAnswer(result.success ? { ok: true, line: result.message } : { ok: false, line: result.error });
      if (result.success) setOpen(false);
      if (result.success || result.refresh) router.refresh();
    } catch {
      setAnswer({ ok: false, line: t('result.error') });
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const timing = deposit.state === 'REFUNDED' && deposit.inTransit;
  if (!offered && !answer && !timing) return null;

  return (
    <div className="mt-2">
      {timing && <p className="text-xs text-zinc-600">{t('timing')}</p>}
      {offered && !open && (
        <button
          type="button"
          onClick={() => { setAnswer(null); setAmountText(poundsText(refundable)); setOpen(true); }}
          className="mt-1 rounded border border-zinc-300 bg-white px-2 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100"
        >
          {t('button')}
        </button>
      )}
      {offered && open && (
        <div className="mt-2 space-y-2 rounded border border-zinc-300 bg-white p-3">
          <p className="text-xs text-zinc-600">{t(cancelled ? 'panel.helpCancelled' : 'panel.help', { amount: money(refundable) })}</p>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700" htmlFor="deposit-refund-amount">{t('panel.amount')}</label>
            <input
              id="deposit-refund-amount"
              type="text"
              inputMode="decimal"
              value={amountText}
              aria-invalid={!amountOk}
              onChange={(event) => setAmountText(event.target.value)}
              className="w-32 rounded border border-zinc-300 px-2 py-1 text-base sm:text-sm tabular-nums text-zinc-900 focus:border-zinc-900 focus:outline-none"
            />
            {!amountOk && <p role="alert" className="mt-1 text-xs text-zinc-900">{amountPence !== null ? t('result.tooMuch', { amount: money(refundable) }) : t('result.amountInvalid')}</p>}
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-zinc-700" htmlFor="deposit-refund-note">{t('panel.note')}</label>
            <textarea
              id="deposit-refund-note"
              rows={2}
              maxLength={300}
              value={note}
              placeholder={t('panel.notePlaceholder')}
              onChange={(event) => setNote(event.target.value)}
              className="w-full rounded border border-zinc-300 px-2 py-1 text-base sm:text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none"
            />
          </div>
          <label className="flex items-center gap-2 text-xs text-zinc-800">
            <input type="checkbox" checked={notify} onChange={(event) => setNotify(event.target.checked)} />
            {t('panel.notify')}
          </label>
          {amountOk && amountPence !== null && <p className="text-xs font-medium text-zinc-900">{t(cancelled ? 'panel.confirmCancelled' : 'panel.confirm', { amount: money(amountPence), customer: customerName })}</p>}
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={submit}
              disabled={saving || !amountOk || !noteOk}
              className="rounded bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {saving ? t('panel.sending') : t('panel.submit', { amount: amountOk && amountPence !== null ? money(amountPence) : '' })}
            </button>
            <button
              type="button"
              onClick={() => setOpen(false)}
              disabled={saving}
              className="rounded border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50"
            >
              {t('panel.back')}
            </button>
          </div>
        </div>
      )}
      {answer && (
        <p role="status" className={`mt-2 rounded border px-2 py-1.5 text-xs ${answer.ok ? 'border-zinc-200 bg-white text-zinc-700' : 'border-zinc-500 bg-white text-zinc-900'}`}>
          {answer.line}
        </p>
      )}
    </div>
  );
}
