'use client';

import { useEffect, useRef, useState } from 'react';
import {
  addAppointmentItem,
  getAppointmentBillForAdmin,
  removeAppointmentItem,
  updateAppointmentItem,
  type AdminBillLine,
  type AdminBillView,
  type AppointmentItemResult,
} from '@/app/actions/admin-appointment-items';
import type { MoveClash } from '@/app/services/admin-move-clashes';
import { describeClash } from '@/app/lib/describe-clash';
import { formatGBP } from '@/app/services/pricing/money';
import { useLocale, useT } from '@/i18n/client';
import { HTML_LANG } from '@/i18n/config';
import type { DialogService } from './AppointmentDialog';
import {
  EMPTY_ADD_FORM,
  buildAddInput,
  buildUpdateInput,
  lineName,
  poundsText,
  type AddForm,
  type AddMode,
  type FormProblem,
  type LineForm,
} from './appointment-items-form';

const inputClass =
  'min-w-0 w-full rounded-md border border-zinc-300 px-3 py-2 text-base sm:text-sm text-zinc-900 focus:border-zinc-900 focus:outline-none focus:ring-1 focus:ring-zinc-900';
const labelClass = 'mb-1 block text-xs font-medium text-zinc-700';
const smallButton = 'rounded border border-zinc-300 bg-white px-3 py-2 text-xs font-medium text-zinc-800 hover:bg-zinc-50 disabled:opacity-50';
const primaryButton = 'rounded bg-zinc-900 px-3 py-2 text-xs font-medium text-white hover:bg-zinc-800 disabled:opacity-50';

/** A save that was answered with clashes, kept so "Save anyway" sends it again with the override. */
type Pending = { send: (overrideClashes: boolean) => Promise<AppointmentItemResult> };

/**
 * The booking's bill in the booking dialog (plan §3): its lines, "＋ Add item"
 * (a service from the menu, a typed item, or a price adjustment), a price
 * change with its reason, removal, and the running bill from computeBill. Each
 * change is saved at once and closes the dialog (`onSaved`): the dialog's own
 * fields were loaded with the booking's old length and updatedAt, so it must
 * not stay open to overwrite the change. Added time that clashes only warns.
 * The customer is never emailed about any of it (owner decision 2026-12-10).
 */
export function AppointmentItemsEditor({
  appointmentId,
  updatedAt,
  services,
  onSaved,
}: {
  appointmentId: string;
  /** The booking's updatedAt as the dialog opened it: the server refuses a stale edit. */
  updatedAt: string;
  services: DialogService[];
  onSaved: () => void;
}) {
  const t = useT('billing');
  const [bill, setBill] = useState<AdminBillView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    getAppointmentBillForAdmin(appointmentId)
      .then((result) => {
        if (!live) return;
        if (result.success) setBill(result.bill);
        else setLoadError(result.error);
      })
      .catch(() => { if (live) setLoadError(t('items.loadFailed')); });
    return () => { live = false; };
  }, [appointmentId, t]);

  return (
    <section className="min-w-0 rounded-xl border border-zinc-200 p-3" aria-label={t('items.heading')}>
      <p className="text-sm font-medium text-zinc-700">{t('items.heading')}</p>
      {loadError ? (
        <p role="alert" className="mt-2 text-sm text-red-700">{loadError}</p>
      ) : bill ? (
        <AppointmentItemsPanel bill={bill} updatedAt={updatedAt} services={services} onSaved={onSaved} />
      ) : (
        <p role="status" className="mt-2 text-sm text-zinc-500">{t('items.loading')}</p>
      )}
    </section>
  );
}

/** The loaded bill and its forms; split out so it renders without the server read. */
export function AppointmentItemsPanel({
  bill,
  updatedAt,
  services,
  onSaved,
}: {
  bill: AdminBillView;
  updatedAt: string;
  services: DialogService[];
  onSaved: () => void;
}) {
  const t = useT('billing');
  const ts = useT('adminSchedule');
  const tp = useT('pricing');
  const locale = useLocale();
  const [adding, setAdding] = useState<AddForm | null>(null);
  const [editing, setEditing] = useState<{ key: string; form: LineForm } | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [clashes, setClashes] = useState<MoveClash[] | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  // A double tap before the buttons re-render as disabled sends nothing more.
  const inFlight = useRef(false);

  const money = (pence: number) => formatGBP(pence, HTML_LANG[locale]);
  const guard = { appointmentId: bill.appointmentId, expectedUpdatedAt: updatedAt };
  const bookable = services.filter((service) => service.isBookable);
  // Grouped by category, as the menu is: a long flat list is hard to scroll on a phone.
  const categories = [...new Set(bookable.map((service) => service.category))];
  const problemText = (problem: FormProblem) => t.dynamic(`items.${problem}`);

  const save = async (attempt: Pending, overrideClashes: boolean) => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError(null);
    try {
      const result = await attempt.send(overrideClashes);
      if (result.success) return onSaved();
      if ('clashes' in result) {
        setPending(attempt);
        return setClashes(result.clashes);
      }
      setError(result.error);
    } catch {
      setError(ts('appointment.updateFailed'));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  };

  const submitAdd = () => {
    if (!adding) return;
    const built = buildAddInput(adding, guard, false);
    if (!built.ok) return setError(problemText(built.problem));
    void save({ send: (override) => addAppointmentItem(override && built.input.source !== 'ADJUSTMENT' ? { ...built.input, overrideClashes: true } : built.input) }, false);
  };

  const submitEdit = (line: AdminBillLine) => {
    if (!editing) return;
    const built = buildUpdateInput(line, editing.form, guard, false);
    if (!built.ok) return setError(problemText(built.problem));
    void save({ send: (override) => updateAppointmentItem({ ...built.input, overrideClashes: override }) }, false);
  };

  const remove = (line: AdminBillLine) => {
    if (!line.id || !window.confirm(t('items.removeConfirm', { label: lineName(line, locale) }))) return;
    const itemId = line.id;
    void save({ send: () => removeAppointmentItem({ ...guard, itemId }) }, false);
  };

  const chooseMode = (mode: AddMode) => setAdding({ ...EMPTY_ADD_FORM, mode });
  const chooseService = (serviceId: string) => {
    const service = bookable.find((option) => option.id === serviceId);
    // The listed price and length are offered; staff may change both.
    setAdding((previous) => previous && ({
      ...previous,
      serviceId,
      ...(service ? { price: poundsText(service.amountPence), minutes: String(service.duration), listedPence: service.amountPence } : {}),
    }));
  };
  const updateAdd = (patch: Partial<AddForm>) => setAdding((previous) => previous && ({ ...previous, ...patch }));
  const updateEdit = (patch: Partial<LineForm>) => setEditing((previous) => previous && ({ ...previous, form: { ...previous.form, ...patch } }));

  const lineKey = (line: AdminBillLine, index: number) => line.id ?? `booked-${index}`;

  return (
    <div className="mt-1 space-y-3">
      <p className="text-xs text-zinc-500">{t('items.help')}</p>

      {error && <p role="alert" className="rounded border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{error}</p>}

      {clashes && pending && (
        <div role="alert" className="rounded border border-zinc-400 bg-zinc-50 px-3 py-3">
          <p className="text-sm font-semibold text-zinc-900">{t('items.clashTitle')}</p>
          <ul className="mt-1 mb-2 list-inside list-disc text-sm text-zinc-800">
            {clashes.map((clash, index) => <li key={index}>{describeClash(clash, ts)}</li>)}
          </ul>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={saving} className={primaryButton} onClick={() => { setClashes(null); void save(pending, true); }}>
              {t('items.saveAnyway')}
            </button>
            <button type="button" className={smallButton} onClick={() => { setClashes(null); setPending(null); }}>
              {t('items.goBack')}
            </button>
          </div>
        </div>
      )}

      <ul className="divide-y divide-zinc-100 rounded border border-zinc-200">
        {bill.lines.map((line, index) => {
          const key = lineKey(line, index);
          const open = editing?.key === key ? editing.form : null;
          return (
            <li key={key} className="px-3 py-2 text-sm">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="break-words text-zinc-900">{lineName(line, locale)}</p>
                  <p className="text-xs text-zinc-500">
                    {[
                      t.dynamic(`items.kind.${line.kind}`, undefined, line.kind),
                      line.kind !== 'BOOKED' && line.durationMin > 0 ? t('items.extraMinutes', { count: line.durationMin }) : '',
                      line.reason ? t('items.reasonShown', { reason: line.reason }) : '',
                    ].filter(Boolean).join(' · ')}
                  </p>
                </div>
                <span className="shrink-0 font-medium tabular-nums text-zinc-900">{money(line.pricePence)}</span>
              </div>
              {open ? (
                <div className="mt-2 space-y-2">
                  <div>
                    <label className={labelClass} htmlFor={`item-label-${key}`}>{t('items.label')}</label>
                    <input id={`item-label-${key}`} className={inputClass} value={open.label} onChange={(event) => updateEdit({ label: event.target.value })} />
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <label className={labelClass} htmlFor={`item-price-${key}`}>{line.kind === 'ADJUSTMENT' ? t('items.adjustment') : t('items.price')}</label>
                      <input id={`item-price-${key}`} className={inputClass} inputMode="decimal" value={open.price} onChange={(event) => updateEdit({ price: event.target.value })} />
                    </div>
                    {line.kind !== 'ADJUSTMENT' && (
                      <div>
                        <label className={labelClass} htmlFor={`item-minutes-${key}`}>{t('items.minutes')}</label>
                        <input id={`item-minutes-${key}`} className={inputClass} inputMode="numeric" pattern="[0-9]*" value={open.minutes} onChange={(event) => updateEdit({ minutes: event.target.value })} />
                      </div>
                    )}
                  </div>
                  <div>
                    <label className={labelClass} htmlFor={`item-reason-${key}`}>{t('items.reason')}</label>
                    <input id={`item-reason-${key}`} className={inputClass} value={open.reason} placeholder={t('items.reasonPlaceholder')} onChange={(event) => updateEdit({ reason: event.target.value })} />
                    <p className="mt-1 text-xs text-zinc-500">{t('items.reasonNeeded')}</p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" disabled={saving} className={primaryButton} onClick={() => submitEdit(line)}>{saving ? t('items.saving') : t('items.save')}</button>
                    <button type="button" disabled={saving} className={smallButton} onClick={() => { setEditing(null); setError(null); }}>{t('items.cancel')}</button>
                  </div>
                </div>
              ) : (
                <div className="mt-1 flex flex-wrap gap-2">
                  <button type="button" disabled={saving} className={smallButton} onClick={() => {
                    setAdding(null);
                    setError(null);
                    setEditing({ key, form: { label: line.label, price: poundsText(line.pricePence), minutes: String(line.durationMin), reason: '' } });
                  }}>{t('items.edit')}</button>
                  {line.id && line.kind !== 'BOOKED' && (
                    <button type="button" disabled={saving} className={smallButton} onClick={() => remove(line)}>{t('items.remove')}</button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {!bill.known && <p className="text-xs text-zinc-500">{t('items.unknownHelp')}</p>}

      {adding ? (
        <div className="space-y-2 rounded border border-zinc-200 bg-zinc-50 px-3 py-3">
          <div role="radiogroup" aria-label={t('items.add')} className="flex flex-wrap gap-2">
            {(['SERVICE', 'CUSTOM', 'ADJUSTMENT'] as const).map((mode) => (
              <button key={mode} type="button" role="radio" aria-checked={adding.mode === mode}
                className={adding.mode === mode ? primaryButton : smallButton} onClick={() => chooseMode(mode)}>
                {t(mode === 'SERVICE' ? 'items.addFromService' : mode === 'CUSTOM' ? 'items.addCustom' : 'items.addAdjustment')}
              </button>
            ))}
          </div>
          {adding.mode === 'SERVICE' ? (
            <div>
              <label className={labelClass} htmlFor="item-add-service">{t('items.service')}</label>
              <select id="item-add-service" className={inputClass} value={adding.serviceId} onChange={(event) => chooseService(event.target.value)}>
                <option value="" disabled>{t('items.chooseService')}</option>
                {categories.map((category) => (
                  <optgroup key={category} label={tp.dynamic(`categories.${category}`, undefined, category)}>
                    {bookable.filter((service) => service.category === category).map((service) => (
                      <option key={service.id} value={service.id}>{`${service.name} · ${money(service.amountPence)} · ${tp('minutes', { count: service.duration })}`}</option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </div>
          ) : (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <label className={labelClass} htmlFor="item-add-label">{t('items.label')}</label>
                <input id="item-add-label" className={inputClass} value={adding.label} placeholder={t('items.labelPlaceholder')} onChange={(event) => updateAdd({ label: event.target.value })} />
              </div>
              <div>
                <label className={labelClass} htmlFor="item-add-label-zh">{t('items.labelZh')}</label>
                <input id="item-add-label-zh" className={inputClass} value={adding.labelZh} lang="zh-HK" onChange={(event) => updateAdd({ labelZh: event.target.value })} />
              </div>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className={labelClass} htmlFor="item-add-price">{adding.mode === 'ADJUSTMENT' ? t('items.adjustment') : t('items.price')}</label>
              <input id="item-add-price" className={inputClass} inputMode="decimal" value={adding.price} onChange={(event) => updateAdd({ price: event.target.value })} />
            </div>
            {adding.mode !== 'ADJUSTMENT' && (
              <div>
                <label className={labelClass} htmlFor="item-add-minutes">{t('items.minutes')}</label>
                <input id="item-add-minutes" className={inputClass} inputMode="numeric" pattern="[0-9]*" value={adding.minutes} onChange={(event) => updateAdd({ minutes: event.target.value })} />
              </div>
            )}
          </div>
          <div>
            <label className={labelClass} htmlFor="item-add-reason">{t('items.reason')}</label>
            <input id="item-add-reason" className={inputClass} value={adding.reason} placeholder={t('items.reasonPlaceholder')} onChange={(event) => updateAdd({ reason: event.target.value })} />
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={saving} className={primaryButton} onClick={submitAdd}>{saving ? t('items.saving') : t('items.save')}</button>
            <button type="button" disabled={saving} className={smallButton} onClick={() => { setAdding(null); setError(null); }}>{t('items.cancel')}</button>
          </div>
        </div>
      ) : (
        <button type="button" disabled={saving} className={smallButton} onClick={() => { setEditing(null); setError(null); chooseMode('SERVICE'); }}>
          {t('items.add')}
        </button>
      )}

      <dl className="space-y-1 rounded border border-zinc-200 bg-zinc-50 px-3 py-2 text-sm tabular-nums">
        <BillRow label={t('items.itemsTotal')} value={bill.known ? money(bill.itemsTotalPence) : t('unknown')} />
        {/* No single percent on an NHS/student booking or a legacy close consultation (getAppointmentBillForAdmin). */}
        {bill.tierDiscountPence > 0 && <BillRow label={bill.tierDiscountPercent === null ? t('items.tierDiscountPlain') : t('items.tierDiscount', { percent: bill.tierDiscountPercent })} value={`−${money(bill.tierDiscountPence)}`} />}
        {bill.creditPence > 0 && <BillRow label={t('items.credit')} value={`−${money(bill.creditPence)}`} />}
        <BillRow label={t('total')} value={bill.known ? money(bill.dueTotalPence) : t('unknown')} strong />
        {bill.depositNetPence > 0 && <BillRow label={t('items.depositPaid')} value={`−${money(bill.depositNetPence)}`} />}
        {bill.paidInSalonPence > 0 && <BillRow label={t('items.paidInSalon')} value={`−${money(bill.paidInSalonPence)}`} />}
        {bill.known && (bill.leftToPayPence < 0
          ? <BillRow label={t('leftToPay')} value={t('overpaid', { amount: money(-bill.leftToPayPence) })} strong />
          : <BillRow label={t('leftToPay')} value={money(bill.leftToPayPence)} strong />)}
      </dl>
    </div>
  );
}

function BillRow({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex justify-between gap-3">
      <dt className={strong ? 'font-semibold text-zinc-900' : 'text-zinc-600'}>{label}</dt>
      <dd className={strong ? 'font-semibold text-zinc-900' : 'text-zinc-800'}>{value}</dd>
    </div>
  );
}
