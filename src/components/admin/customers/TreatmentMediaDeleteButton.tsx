'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { deleteTreatmentMedia } from '@/app/actions/admin-treatment-media';
import { useT } from '@/i18n/client';

/** Deletes one photo or video: from storage first, then its row (actions/admin-treatment-media.ts). */
export function TreatmentMediaDeleteButton({ mediaId }: { mediaId: string }) {
  const t = useT('customerRecords');
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const remove = async () => {
    if (!window.confirm(t('media.confirmDelete'))) return;
    setBusy(true);
    setError(null);
    try {
      const result = await deleteTreatmentMedia(mediaId);
      if (result.success) router.refresh();
      else setError(result.error);
    } catch {
      setError(t('errors.FAILED'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" onClick={remove} disabled={busy} className="text-xs font-medium text-zinc-600 underline disabled:opacity-50">
        {busy ? t('media.deleting') : t('media.delete')}
      </button>
      {error && <span role="alert" className="block text-xs text-red-700">{error}</span>}
    </>
  );
}
