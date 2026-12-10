/**
 * The confirmation step of "Cancel booking" for a confirmed booking whose
 * deposit was taken (plan §7b). The "Refund the £X deposit" box used to sit in
 * the dialog body beside Save, which ignored it: staff ticked it, pressed
 * Save, and nothing was refunded (2026-12-10). It now lives here, so it is
 * plainly part of cancelling; refunding without cancelling is "Refund
 * deposit" (DepositRefundButton.tsx). The semantics are unchanged: ticked by
 * default, unticked once the visit time has passed (a no-show keeps it), and
 * the dialog's own help text and confirm sentence. No hooks: the dialog
 * passes every word, already translated.
 */
export function CancelDepositStep({ title, refundLabel, refund, onRefundChange, help, confirmText, confirmLabel, backLabel, saving, onConfirm, onBack }: {
  title: string;
  refundLabel: string;
  refund: boolean;
  onRefundChange: (refund: boolean) => void;
  help: string;
  confirmText: string;
  confirmLabel: string;
  backLabel: string;
  saving: boolean;
  onConfirm: () => void;
  onBack: () => void;
}) {
  return (
    <div role="group" aria-label={title} className="shrink-0 border-t border-zinc-200 bg-zinc-50 px-4 py-3 sm:px-5">
      <label className="flex items-center gap-2 text-sm text-zinc-800">
        <input type="checkbox" checked={refund} onChange={(event) => onRefundChange(event.target.checked)} />
        {refundLabel}
      </label>
      <p className="mt-1 text-xs text-zinc-500">{help}</p>
      <p className="mt-2 text-sm font-medium text-zinc-900">{confirmText}</p>
      <div className="mt-2 flex flex-wrap gap-2">
        <button type="button" disabled={saving} onClick={onConfirm}
          className="rounded border border-red-300 bg-white px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50">
          {confirmLabel}
        </button>
        <button type="button" disabled={saving} onClick={onBack}
          className="rounded border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50">
          {backLabel}
        </button>
      </div>
    </div>
  );
}
