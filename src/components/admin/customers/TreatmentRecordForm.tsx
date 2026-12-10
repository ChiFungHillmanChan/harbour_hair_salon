'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { createTreatmentRecord, deleteTreatmentRecord, updateTreatmentRecord } from '@/app/actions/admin-treatment-records';
import { useT } from '@/i18n/client';

export type RecordFormOption = { id: string; label: string };
export type RecordFormValues = { date: string; appointmentId: string; stylistId: string; summary: string; formula: string; notes: string };

const inputClass = 'min-w-0 w-full rounded-md border border-zinc-300 px-3 py-2 text-base sm:text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none focus:ring-1 focus:ring-zinc-900';
const labelClass = 'mb-1 block text-sm font-medium text-zinc-700';

/**
 * Add or edit a treatment record: date, the booking it belongs to (optional),
 * stylist, what was done, the colour formula and notes. Edit mode also offers
 * deleting the record (its photos and videos go with it).
 */
export function TreatmentRecordForm({ userId, recordId, initial, appointments, stylists }: {
  userId: string;
  /** Set when editing an existing record. */
  recordId?: string;
  initial: RecordFormValues;
  appointments: RecordFormOption[];
  stylists: RecordFormOption[];
}) {
  const t = useT('customerRecords');
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState(initial);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const update = (patch: Partial<RecordFormValues>) => setValues((current) => ({ ...current, ...patch }));
  const id = recordId ?? 'new';

  const save = async () => {
    setBusy('save');
    setError(null);
    try {
      const result = recordId ? await updateTreatmentRecord(recordId, values) : await createTreatmentRecord(userId, values);
      if (!result.success) { setError(result.error); return; }
      if (!recordId) setValues(initial);
      setOpen(false);
      router.refresh();
    } catch {
      setError(t('errors.FAILED'));
    } finally {
      setBusy(null);
    }
  };

  const remove = async () => {
    if (!recordId || !window.confirm(t('record.confirmDelete'))) return;
    setBusy('delete');
    setError(null);
    try {
      const result = await deleteTreatmentRecord(recordId);
      if (result.success) router.refresh();
      else setError(result.error);
    } catch {
      setError(t('errors.FAILED'));
    } finally {
      setBusy(null);
    }
  };

  if (!open) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setOpen(true)} className={recordId
          ? 'min-h-11 rounded border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-900 hover:bg-zinc-100'
          : 'min-h-11 rounded-md bg-zinc-900 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-700'}>
          {recordId ? t('record.edit') : t('record.add')}
        </button>
        {recordId && (
          <button type="button" onClick={remove} disabled={busy !== null} className="min-h-11 rounded border border-zinc-300 bg-white px-3 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-100 disabled:opacity-50">
            {busy === 'delete' ? t('record.deleting') : t('record.delete')}
          </button>
        )}
        {error && <p role="alert" className="w-full text-sm text-red-700">{error}</p>}
      </div>
    );
  }

  return (
    <div className="space-y-3 rounded-lg border border-zinc-200 bg-zinc-50 p-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div>
          <label htmlFor={`record-date-${id}`} className={labelClass}>{t('record.date')}</label>
          <input id={`record-date-${id}`} type="date" value={values.date} onChange={(event) => update({ date: event.target.value })} className={inputClass} />
        </div>
        <div>
          <label htmlFor={`record-appointment-${id}`} className={labelClass}>{t('record.appointment')}</label>
          <select id={`record-appointment-${id}`} value={values.appointmentId} onChange={(event) => update({ appointmentId: event.target.value })} className={inputClass}>
            <option value="">{t('record.noAppointment')}</option>
            {appointments.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </div>
        <div>
          <label htmlFor={`record-stylist-${id}`} className={labelClass}>{t('record.stylist')}</label>
          <select id={`record-stylist-${id}`} value={values.stylistId} onChange={(event) => update({ stylistId: event.target.value })} className={inputClass}>
            <option value="">{t('record.noStylist')}</option>
            {stylists.map((option) => <option key={option.id} value={option.id}>{option.label}</option>)}
          </select>
        </div>
      </div>
      <div>
        <label htmlFor={`record-summary-${id}`} className={labelClass}>{t('record.summary')}</label>
        <input id={`record-summary-${id}`} value={values.summary} maxLength={300} onChange={(event) => update({ summary: event.target.value })} className={inputClass} />
      </div>
      <div>
        <label htmlFor={`record-formula-${id}`} className={labelClass}>{t('record.formula')}</label>
        <textarea id={`record-formula-${id}`} value={values.formula} maxLength={2000} rows={2} onChange={(event) => update({ formula: event.target.value })} className={inputClass} />
        <p className="mt-1 text-xs text-zinc-500">{t('record.formulaHelp')}</p>
      </div>
      <div>
        <label htmlFor={`record-notes-${id}`} className={labelClass}>{t('record.notes')}</label>
        <textarea id={`record-notes-${id}`} value={values.notes} maxLength={4000} rows={2} onChange={(event) => update({ notes: event.target.value })} className={inputClass} />
      </div>
      {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
      <div className="flex flex-wrap gap-2">
        <button type="button" onClick={save} disabled={busy !== null} className="min-h-11 rounded-md bg-zinc-900 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-700 disabled:opacity-50">
          {busy === 'save' ? t('record.saving') : t('record.save')}
        </button>
        <button type="button" onClick={() => { setOpen(false); setValues(initial); setError(null); }} className="min-h-11 rounded border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-700 hover:bg-zinc-100">
          {t('record.cancel')}
        </button>
      </div>
    </div>
  );
}
