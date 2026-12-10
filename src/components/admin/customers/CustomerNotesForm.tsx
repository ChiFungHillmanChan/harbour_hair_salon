'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { updateCustomerNotes } from '@/app/actions/admin-treatment-records';
import { useT } from '@/i18n/client';

/** The customer's long-term notes (allergies, preferences): staff only. */
export function CustomerNotesForm({ userId, initial }: { userId: string; initial: string }) {
  const t = useT('customerRecords');
  const router = useRouter();
  const [notes, setNotes] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  const save = async () => {
    setSaving(true);
    setMessage(null);
    try {
      const result = await updateCustomerNotes(userId, notes);
      setMessage(result.success ? { ok: true, text: t('notes.saved') } : { ok: false, text: result.error });
      if (result.success) router.refresh();
    } catch {
      setMessage({ ok: false, text: t('errors.FAILED') });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <label htmlFor="customer-notes" className="mb-1 block text-sm font-semibold text-zinc-900">{t('notes.title')}</label>
      <p className="mb-2 text-xs text-zinc-500">{t('notes.help')}</p>
      <textarea id="customer-notes" value={notes} maxLength={4000} rows={4} onChange={(event) => setNotes(event.target.value)}
        className="w-full rounded-md border border-zinc-300 px-3 py-2 text-base sm:text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none focus:ring-1 focus:ring-zinc-900" />
      <div className="mt-2 flex flex-wrap items-center gap-3">
        <button type="button" onClick={save} disabled={saving} className="min-h-11 rounded-md bg-zinc-900 px-4 py-2 text-sm font-semibold text-white hover:bg-zinc-700 disabled:opacity-50">
          {saving ? t('notes.saving') : t('notes.save')}
        </button>
        {message && <p role="status" className={`text-sm ${message.ok ? 'text-zinc-600' : 'text-red-700'}`}>{message.text}</p>}
      </div>
    </div>
  );
}
