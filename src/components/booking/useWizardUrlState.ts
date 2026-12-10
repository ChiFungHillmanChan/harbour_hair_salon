'use client';

import { useEffect, useRef } from 'react';
import { EMPTY_WIZARD_SELECTION, hasWizardQuery, mergeWizardQuery, wizardQueryParams, type WizardSelection } from './wizard-url-state';

/**
 * sessionStorage backup of the wizard's query (plan §5 A0): if the customer
 * reaches a bare /book in the same tab — a header link, a sign-in route that
 * lost the query — their choices come back. Only ids, a day, a time and a
 * step are kept: nothing personal.
 */
const BACKUP_KEY = 'booking-wizard:selection';

function readBackup(): URLSearchParams | null {
  try {
    const stored = window.sessionStorage.getItem(BACKUP_KEY);
    return stored ? new URLSearchParams(stored) : null;
  } catch {
    // Storage blocked (private mode, a strict browser): the URL still works.
    return null;
  }
}

function writeBackup(selection: WizardSelection) {
  try {
    if (selection.serviceId) window.sessionStorage.setItem(BACKUP_KEY, new URLSearchParams(wizardQueryParams(selection)).toString());
    else window.sessionStorage.removeItem(BACKUP_KEY);
  } catch {
    // As above.
  }
}

/** Forget the backup (the request was made). */
export function clearWizardBackup() {
  try {
    window.sessionStorage.removeItem(BACKUP_KEY);
  } catch {
    // As above.
  }
}

/**
 * Mirror the wizard's choices into the address bar (replaceState: no new
 * history entry, no server request) and into the backup. On first mount, a
 * bare /book restores the backup through `restore`, which validates it by the
 * same rules the server uses for the query. `done`: the request was made —
 * the address bar drops the choices and the backup is forgotten.
 */
export function useWizardUrlState(
  selection: WizardSelection,
  options: { done: boolean; parse: (query: URLSearchParams) => WizardSelection; restore: (selection: WizardSelection) => void },
) {
  const restoring = useRef(true);
  const { parse, restore } = options;

  useEffect(() => {
    if (!restoring.current) return;
    restoring.current = false;
    if (options.done || hasWizardQuery(new URLSearchParams(window.location.search))) return;
    const backup = readBackup();
    if (!backup) return;
    const restored = parse(backup);
    if (restored.serviceId) restore(restored);
    // Runs once, on mount: later changes are the customer's own.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const { serviceId, originId, stylistId, date, time, step } = selection;
  useEffect(() => {
    const current = options.done ? EMPTY_WIZARD_SELECTION : { serviceId, originId, stylistId, date, time, step };
    const search = mergeWizardQuery(window.location.search, current);
    if (search !== window.location.search) {
      window.history.replaceState(null, '', `${window.location.pathname}${search}${window.location.hash}`);
    }
    if (options.done) clearWizardBackup();
    else writeBackup(current);
  }, [serviceId, originId, stylistId, date, time, step, options.done]);
}
