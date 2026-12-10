// The bill editor's forms, turned into the actions' inputs
// (actions/admin-appointment-items.ts). Pure, so the rules the editor applies
// before it asks the server are tested without React. The server checks every
// one of them again: these only save staff a round trip.
import type { AddAppointmentItemInput, AdminBillLine, UpdateAppointmentItemInput } from '@/app/actions/admin-appointment-items';
import { parsePoundsInput, penceToDecimalString } from '@/app/services/pricing/money';
import type { Locale } from '@/i18n/config';

export type AddMode = 'SERVICE' | 'CUSTOM' | 'ADJUSTMENT';

/** What staff type into "＋ Add item". Money and minutes stay text until saved. */
export type AddForm = {
  mode: AddMode;
  serviceId: string;
  /** The chosen service's listed price: any other price needs a reason. */
  listedPence: number | null;
  label: string;
  labelZh: string;
  price: string;
  minutes: string;
  reason: string;
};

export const EMPTY_ADD_FORM: AddForm = { mode: 'SERVICE', serviceId: '', listedPence: null, label: '', labelZh: '', price: '', minutes: '0', reason: '' };

/** Editing one line in place. */
export type LineForm = { label: string; price: string; minutes: string; reason: string };

/** Message keys under billing.items (or billing.items.errors) the editor shows for a form it will not send. */
export type FormProblem = 'errors.LABEL_REQUIRED' | 'errors.REASON_REQUIRED' | 'errors.PRICE_INVALID' | 'errors.MINUTES_INVALID' | 'chooseService';

type Guard = { appointmentId: string; expectedUpdatedAt: string };

/** "45", "45.5", "-5" or "−5" (a typographic minus, as phones offer it) as pence; null if not an amount. */
export function parseSignedPounds(text: string): number | null {
  const trimmed = text.trim().replace(/^[−–]/, '-');
  if (trimmed.startsWith('-')) {
    const pence = parsePoundsInput(trimmed.slice(1));
    return pence === null ? null : -pence;
  }
  return parsePoundsInput(trimmed);
}

function parseMinutes(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === '') return 0;
  return /^\d{1,3}$/.test(trimmed) && Number(trimmed) <= 720 ? Number(trimmed) : null;
}

/** A price box's starting text: "45.00", "-5.00". */
export function poundsText(pence: number): string {
  return penceToDecimalString(pence);
}

export function buildAddInput(form: AddForm, guard: Guard, overrideClashes: boolean):
  { ok: true; input: AddAppointmentItemInput } | { ok: false; problem: FormProblem } {
  const price = form.mode === 'ADJUSTMENT' ? parseSignedPounds(form.price) : parsePoundsInput(form.price);
  if (form.mode === 'SERVICE' && !form.serviceId) return { ok: false, problem: 'chooseService' };
  if (form.mode !== 'SERVICE' && !form.label.trim()) return { ok: false, problem: 'errors.LABEL_REQUIRED' };
  if (price === null) return { ok: false, problem: 'errors.PRICE_INVALID' };
  if (form.mode === 'ADJUSTMENT') {
    if (!form.reason.trim()) return { ok: false, problem: 'errors.REASON_REQUIRED' };
    return { ok: true, input: { ...guard, source: 'ADJUSTMENT', label: form.label.trim(), labelZh: form.labelZh.trim(), pricePence: price, reason: form.reason.trim() } };
  }
  const minutes = parseMinutes(form.minutes);
  if (minutes === null) return { ok: false, problem: 'errors.MINUTES_INVALID' };
  const reason = form.reason.trim() || undefined;
  if (form.mode === 'SERVICE' && form.listedPence !== null && price !== form.listedPence && !reason) return { ok: false, problem: 'errors.REASON_REQUIRED' };
  return form.mode === 'SERVICE'
    ? { ok: true, input: { ...guard, source: 'SERVICE', serviceId: form.serviceId, pricePence: price, durationMin: minutes, reason, overrideClashes } }
    : { ok: true, input: { ...guard, source: 'CUSTOM', label: form.label.trim(), labelZh: form.labelZh.trim(), pricePence: price, durationMin: minutes, reason, overrideClashes } };
}

/** Only what changed is sent; a changed price needs a reason. */
export function buildUpdateInput(line: AdminBillLine, form: LineForm, guard: Guard, overrideClashes: boolean):
  { ok: true; input: UpdateAppointmentItemInput } | { ok: false; problem: FormProblem } {
  const price = line.kind === 'ADJUSTMENT' ? parseSignedPounds(form.price) : parsePoundsInput(form.price);
  if (price === null) return { ok: false, problem: 'errors.PRICE_INVALID' };
  const minutes = line.kind === 'ADJUSTMENT' ? line.durationMin : parseMinutes(form.minutes);
  if (minutes === null) return { ok: false, problem: 'errors.MINUTES_INVALID' };
  const label = form.label.trim();
  if (!label) return { ok: false, problem: 'errors.LABEL_REQUIRED' };
  const priceChanged = price !== line.pricePence;
  if (priceChanged && !form.reason.trim()) return { ok: false, problem: 'errors.REASON_REQUIRED' };
  return {
    ok: true,
    input: {
      ...guard,
      itemId: line.id,
      ...(priceChanged ? { pricePence: price, reason: form.reason.trim() } : form.reason.trim() ? { reason: form.reason.trim() } : {}),
      ...(minutes !== line.durationMin ? { durationMin: minutes } : {}),
      ...(label !== line.label ? { label } : {}),
      overrideClashes,
    },
  };
}

/** A line's name in the page language: the Chinese snapshot when there is one. */
export function lineName(line: Pick<AdminBillLine, 'label' | 'labelZh'>, locale: Locale): string {
  return locale === 'zh-HK' && line.labelZh ? line.labelZh : line.label;
}
