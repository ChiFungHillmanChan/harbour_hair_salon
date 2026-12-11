'use client';

import Link from '@/i18n/link';
import { useActionState, useEffect } from 'react';
import type { ServiceActionState } from '@/app/actions/admin-services';
import { CalendarColorPicker } from './CalendarColorPicker';
import { BilingualContentEditor } from './BilingualContentEditor';
import { useT } from '@/i18n/client';
import { clearDraft, usePreservedForm } from '@/i18n/draft-store';
import { HAIR_LENGTHS, PRICE_NATURES, PRICE_TYPES, VAT_DISPLAYS } from '@/app/services/pricing/policy';
import { penceToDecimalString } from '@/app/services/pricing/money';

type FormAction = (prev: ServiceActionState, formData: FormData) => Promise<ServiceActionState>;

type ServiceLite = {
  id: string;
  duration: number;
  category: string;
  imageUrl: string | null;
  requiresPatchTest: boolean;
  isPatchTest: boolean;
  requiresConsultation: boolean;
  isConsultation: boolean;
  treatwellExternalId: string | null;
  calendarColor: string | null;
  offeringId: string | null;
  hairLength: string | null;
  priceType: string;
  vatDisplay: string;
  priceNature: string;
  isPublic: boolean;
  isBookable: boolean;
  durationConfirmed: boolean;
  /** Online deposit: null follows the salon policy, 0 never takes one, N is fixed pence. */
  depositOverridePence: number | null;
  /** Set for a composite option (e.g. extra long = long + surcharge): shown read-only. */
  composite?: { baseName: string; surcharge: string } | null;
};

interface ServiceFormProps {
  mode: 'create' | 'edit';
  action: FormAction;
  service?: ServiceLite;
  saved?: boolean;
  /**
   * The page's own check on load (services/pricing/nhs-price-check.ts): this
   * option's NHS/student price is not below its standard price. A warning
   * only, never a block (owner 2026-12-11); a save answers with its own.
   */
  nhsWarning?: string | null;
  existingCategories: string[];
  offerings: { id: string; key: string; name: string }[];
}

const fieldClass = 'min-w-0 w-full border border-zinc-300 rounded px-3 sm:px-4 py-3 text-base focus:outline-none focus:ring-2 focus:ring-zinc-900 focus:border-transparent';
const labelClass = 'block text-xs font-medium uppercase tracking-wider text-zinc-600 mb-2';

/**
 * Service SETTINGS — the operational part of a service, saved immediately.
 * In edit mode the customer-facing text and price live in the separate
 * bilingual editor on the same page (draft → publish). In create mode the
 * bilingual editor is embedded here, because a new service needs its text in
 * both languages before it can exist.
 *
 * Unsaved edits survive an interface-language switch: the uncontrolled fields
 * are snapshotted in memory (usePreservedForm) and written back after the
 * page remounts in the other language.
 */
export function ServiceForm({ mode, action, service, saved, nhsWarning, existingCategories, offerings }: ServiceFormProps) {
  const t = useT('adminCatalog');
  const tc = useT('common');
  const tp = useT('pricing');
  const draftKey = `service-form:${service?.id ?? 'new'}`;
  const formRef = usePreservedForm(draftKey);
  const [state, formAction, pending] = useActionState<ServiceActionState, FormData>(action, {
    status: 'idle',
  });

  // A saved form starts clean next time.
  useEffect(() => {
    if (state.status === 'success') clearDraft(draftKey);
  }, [state.status, draftKey]);

  return (
    <form ref={formRef} action={formAction} className="min-w-0 space-y-4 sm:space-y-6">
      {mode === 'edit' && service && <input type="hidden" name="id" value={service.id} />}

      {saved && state.status === 'idle' && (
        <div className="bg-emerald-50 border border-emerald-200 text-emerald-700 px-4 py-3 rounded text-sm" role="status">
          ✓ {t('serviceForm.saved')}
        </div>
      )}

      {nhsWarning && state.status === 'idle' && (
        <div className="bg-amber-50 border border-amber-200 text-amber-800 px-4 py-3 rounded text-sm" role="status">
          {nhsWarning}
        </div>
      )}

      {mode === 'create' && (
        <>
          <BilingualContentEditor mode="create" type="SERVICE" />
          <section className="bg-white border border-zinc-200 rounded-lg p-3 sm:p-6">
            <label htmlFor="service-price" className={labelClass}>{t('serviceForm.price')} *</label>
            <input id="service-price" type="text" inputMode="decimal" name="price" required pattern="\d{1,6}(\.\d{1,2})?" placeholder="0.00" className={`${fieldClass} max-w-48 font-mono`} />
          </section>
        </>
      )}

      <section className="bg-white border border-zinc-200 rounded-lg p-3 sm:p-6 space-y-5">
        <div>
          <h2 className="text-sm uppercase tracking-wider font-bold text-zinc-700">{t('serviceForm.settingsTitle')}</h2>
          <p className="mt-1 text-xs leading-5 text-zinc-500">{t('serviceForm.settingsHelp')}</p>
        </div>

        <div className="grid [&>*]:min-w-0 md:grid-cols-3 gap-5">
          <div>
            <label htmlFor="service-duration" className={labelClass}>{t('serviceForm.duration')} *</label>
            {/* min must be a multiple of step: with min=1 the browser's valid
                values were 1, 6, 11 … 41, 46, so every real duration (15, 30,
                45, 60, 90) failed HTML5 validation and the form silently
                refused to submit. */}
            <input id="service-duration" type="number" name="duration" required min={5} max={1440} step={5} defaultValue={service?.duration} placeholder="30" className={`${fieldClass} font-mono`} />
          </div>
          <div>
            <label htmlFor="service-category" className={labelClass}>{t('serviceForm.category')} *</label>
            <input id="service-category" type="text" name="category" required list="category-suggestions" maxLength={100} defaultValue={service?.category} placeholder="Haircuts" className={fieldClass} />
            <datalist id="category-suggestions">
              {existingCategories.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
            <p className="text-xs text-zinc-500 mt-1">{t('serviceForm.categoryHelp')}</p>
          </div>
          <div>
            <label className="flex min-h-11 items-center gap-3 cursor-pointer md:mt-7">
              <input type="checkbox" name="durationConfirmed" defaultChecked={service?.durationConfirmed ?? true} className="h-5 w-5 shrink-0 sm:h-4 sm:w-4 rounded border-zinc-300" />
              <span className="text-sm text-zinc-700">{t('serviceForm.durationConfirmed')}</span>
            </label>
          </div>
        </div>

        <fieldset className="min-w-0 grid [&>*]:min-w-0 md:grid-cols-3 gap-5">
          <legend className={labelClass}>{t('serviceForm.optionTitle')}</legend>
          <div>
            <label htmlFor="service-offering" className="block text-xs text-zinc-600 mb-1">{t('serviceForm.offering')}</label>
            <select id="service-offering" name="offeringId" defaultValue={service?.offeringId ?? ''} className={fieldClass}>
              <option value="">{t('serviceForm.noOffering')}</option>
              {offerings.map((offering) => <option key={offering.id} value={offering.id}>{offering.name}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="service-length" className="block text-xs text-zinc-600 mb-1">{t('serviceForm.hairLength')}</label>
            <select id="service-length" name="hairLength" defaultValue={service?.hairLength ?? ''} className={fieldClass}>
              <option value="">{t('serviceForm.noLength')}</option>
              {HAIR_LENGTHS.map((length) => <option key={length} value={length}>{tp.dynamic(`hairLength.${length}`)}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="service-price-type" className="block text-xs text-zinc-600 mb-1">{t('serviceForm.priceType')}</label>
            <select id="service-price-type" name="priceType" defaultValue={service?.priceType ?? 'STANDARD'} className={fieldClass}>
              {PRICE_TYPES.map((type) => <option key={type} value={type}>{tp.dynamic(`priceType.${type}`)}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="service-vat" className="block text-xs text-zinc-600 mb-1">{t('serviceForm.vatDisplay')}</label>
            <select id="service-vat" name="vatDisplay" defaultValue={service?.vatDisplay ?? 'UNSPECIFIED'} className={fieldClass}>
              {VAT_DISPLAYS.map((vat) => <option key={vat} value={vat}>{t.dynamic(`serviceForm.vat.${vat}`)}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="service-nature" className="block text-xs text-zinc-600 mb-1">{t('serviceForm.priceNature')}</label>
            <select id="service-nature" name="priceNature" defaultValue={service?.priceNature ?? 'LISTED'} className={fieldClass}>
              {PRICE_NATURES.map((nature) => <option key={nature} value={nature}>{t.dynamic(`serviceForm.nature.${nature}`)}</option>)}
            </select>
          </div>
          {service?.composite && (
            <p className="md:col-span-3 text-xs text-zinc-600">{t('serviceForm.composite', { base: service.composite.baseName, surcharge: service.composite.surcharge })}</p>
          )}
        </fieldset>

        <fieldset className="min-w-0 space-y-3">
          <legend className={labelClass}>{t('serviceForm.availabilityTitle')}</legend>
          <label className="flex min-h-11 items-center gap-3 cursor-pointer">
            <input type="checkbox" name="isPublic" defaultChecked={service?.isPublic ?? true} className="h-5 w-5 shrink-0 sm:h-4 sm:w-4 rounded border-zinc-300" />
            <span className="text-sm text-zinc-700">{t('serviceForm.isPublic')}</span>
          </label>
          <label className="flex min-h-11 items-center gap-3 cursor-pointer">
            <input type="checkbox" name="isBookable" defaultChecked={service?.isBookable ?? true} className="h-5 w-5 shrink-0 sm:h-4 sm:w-4 rounded border-zinc-300" />
            <span className="text-sm text-zinc-700">{t('serviceForm.isBookable')}</span>
          </label>
          <p className="text-xs text-zinc-500">{t('serviceForm.availabilityHelp')}</p>
        </fieldset>

        <div>
          <label htmlFor="service-image" className={labelClass}>
            {t('serviceForm.imageUrl')} <span className="text-zinc-400 normal-case tracking-normal">{t('serviceForm.optional')}</span>
          </label>
          <input id="service-image" type="text" name="imageUrl" maxLength={500} defaultValue={service?.imageUrl ?? ''} placeholder={t('serviceForm.imageUrlPlaceholder')} className={`${fieldClass} font-mono`} />
        </div>

        <div className="space-y-3 pt-2">
          <p className="text-xs font-medium uppercase tracking-wider text-zinc-600">{t('serviceForm.colourFlags')}</p>
          <label className="flex min-h-11 items-center gap-3 cursor-pointer">
            <input type="checkbox" name="requiresPatchTest" defaultChecked={service?.requiresPatchTest ?? false} className="h-5 w-5 shrink-0 sm:h-4 sm:w-4 rounded border-zinc-300 text-zinc-900 focus:ring-zinc-900" />
            <span className="text-sm text-zinc-700">{t('serviceForm.requiresPatchTest')} <span className="text-zinc-400">{t('serviceForm.requiresPatchTestHelp')}</span></span>
          </label>
          <label className="flex min-h-11 items-center gap-3 cursor-pointer">
            <input type="checkbox" name="isPatchTest" defaultChecked={service?.isPatchTest ?? false} className="h-5 w-5 shrink-0 sm:h-4 sm:w-4 rounded border-zinc-300 text-zinc-900 focus:ring-zinc-900" />
            <span className="text-sm text-zinc-700">{t('serviceForm.isPatchTest')}</span>
          </label>
          <p className="text-xs font-medium uppercase tracking-wider text-zinc-600 pt-2">{t('serviceForm.consultationGate')}</p>
          <label className="flex min-h-11 items-center gap-3 cursor-pointer">
            <input type="checkbox" name="requiresConsultation" defaultChecked={service?.requiresConsultation ?? false} className="h-5 w-5 shrink-0 sm:h-4 sm:w-4 rounded border-zinc-300 text-zinc-900 focus:ring-zinc-900" />
            <span className="text-sm text-zinc-700">{t('serviceForm.requiresConsultation')} <span className="text-zinc-400">{t('serviceForm.requiresConsultationHelp')}</span></span>
          </label>
          <label className="flex min-h-11 items-center gap-3 cursor-pointer">
            <input type="checkbox" name="isConsultation" defaultChecked={service?.isConsultation ?? false} className="h-5 w-5 shrink-0 sm:h-4 sm:w-4 rounded border-zinc-300 text-zinc-900 focus:ring-zinc-900" />
            <span className="text-sm text-zinc-700">{t('serviceForm.isConsultation')}</span>
          </label>
        </div>
      </section>

      <section className="bg-white border border-zinc-200 rounded-lg p-3 sm:p-6 space-y-5">
        <div>
          <h2 className="text-sm uppercase tracking-wider font-bold text-zinc-700">{t('serviceForm.depositTitle')}</h2>
          <p id="service-deposit-help" className="mt-1 text-xs leading-5 text-zinc-500">{t('serviceForm.depositHelp')}</p>
        </div>
        <div>
          <label htmlFor="service-deposit" className={labelClass}>
            {t('serviceForm.depositOverride')} <span className="text-zinc-400 normal-case tracking-normal">{t('serviceForm.optional')}</span>
          </label>
          <input
            id="service-deposit"
            type="text"
            inputMode="decimal"
            name="depositOverride"
            pattern="\d{1,6}(\.\d{1,2})?"
            defaultValue={service?.depositOverridePence == null ? '' : penceToDecimalString(service.depositOverridePence)}
            placeholder={t('serviceForm.depositPlaceholder')}
            aria-describedby="service-deposit-help"
            className={`${fieldClass} max-w-48 font-mono`}
          />
        </div>
      </section>

      <section className="bg-white border border-zinc-200 rounded-lg p-3 sm:p-6 space-y-5">
        <h2 className="text-sm uppercase tracking-wider font-bold text-zinc-700">{t('serviceForm.scheduleBoard')}</h2>
        <CalendarColorPicker
          name="calendarColor"
          label={t('serviceForm.calendarColour')}
          initial={service?.calendarColor}
          help={t('serviceForm.calendarColourHelp')}
        />
      </section>

      <section className="bg-white border border-zinc-200 rounded-lg p-3 sm:p-6 space-y-5">
        <div>
          <h2 className="text-sm uppercase tracking-wider font-bold text-zinc-700">{t('serviceForm.integrations')}</h2>
          <p className="mt-1 text-xs leading-5 text-zinc-500">{t('serviceForm.integrationsHelp')}</p>
        </div>
        <div>
          <label htmlFor="service-treatwell" className={labelClass}>
            {t('serviceForm.treatwellId')} <span className="text-zinc-400 normal-case tracking-normal">{t('serviceForm.treatwellIdHint')}</span>
          </label>
          <input id="service-treatwell" type="text" name="treatwellExternalId" maxLength={200} defaultValue={service?.treatwellExternalId ?? ''} className={`${fieldClass} font-mono`} />
        </div>
      </section>

      <div className="flex flex-col-reverse items-stretch justify-between gap-2 sm:flex-row sm:items-center sm:gap-4 bg-zinc-50 py-4 border-t border-zinc-200">
        <Link href="/admin/services" className="inline-flex min-h-11 items-center justify-center text-sm font-medium text-zinc-600 hover:text-zinc-900 sm:justify-start">
          ← {t('serviceForm.backToList')}
        </Link>
        {/* The result sits beside the button: the form is long, and a banner at
            its top was off-screen when staff pressed Save (2026-12-03). */}
        <div className="flex flex-col-reverse items-stretch gap-2 sm:flex-row sm:items-center sm:gap-4">
          {state.status === 'success' && (
            <div role="status">
              <p className="text-sm text-emerald-700">✓ {t('serviceForm.saved')}</p>
              {state.warning && <p className="mt-1 max-w-md text-sm text-amber-800">{state.warning}</p>}
            </div>
          )}
          {state.status === 'error' && (
            <p className="text-sm text-red-700" role="alert">{state.message}</p>
          )}
          <button
            type="submit"
            disabled={pending}
            className="min-h-11 bg-zinc-900 hover:bg-zinc-800 text-white px-4 sm:px-8 py-3 text-sm sm:uppercase sm:tracking-[0.15em] font-bold transition-colors rounded disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {pending ? tc('actions.saving') : mode === 'create' ? t('serviceForm.create') : t('serviceForm.saveSettings')}
          </button>
        </div>
      </div>
    </form>
  );
}
