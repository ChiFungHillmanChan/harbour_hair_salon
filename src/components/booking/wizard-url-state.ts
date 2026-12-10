import { SALON_DATE_RE, isValidSalonTime } from '@/app/services/salon-time';

/**
 * The booking wizard's choices, mirrored in its URL (plan §5 A0, owner
 * decision 2026-12-10): `/book?service=…&stylist=…&date=…&time=…&step=confirm`.
 * Signing in, registering, a Google round trip or the emailed confirmation
 * link all come back to that URL, so the customer continues where they were
 * instead of choosing everything again.
 *
 * Pure and shared: /book parses the query on the server against the live
 * catalogue, and the wizard parses its sessionStorage backup by the same
 * rules. Nothing here is trusted later — the slot lookups and submitBooking
 * check every value again — so an unknown or stale value simply drops the
 * customer back to the step that chooses it.
 */

export type WizardStep = 'SERVICE' | 'STYLIST' | 'DATE' | 'CONFIRM';
export const WIZARD_STEPS: readonly WizardStep[] = ['SERVICE', 'STYLIST', 'DATE', 'CONFIRM'];

export type WizardSelection = {
  serviceId: string | null;
  /** The consultation-gated service a consultation was chosen for (`for`). */
  originId: string | null;
  stylistId: string | null;
  /** Salon-local YYYY-MM-DD. */
  date: string | null;
  /** Salon-local HH:mm. */
  time: string | null;
  step: WizardStep;
};

export const EMPTY_WIZARD_SELECTION: WizardSelection = { serviceId: null, originId: null, stylistId: null, date: null, time: null, step: 'SERVICE' };

/** The query keys the wizard owns; any other parameter (e.g. utm_source) is left alone. */
export const WIZARD_QUERY_KEYS = ['service', 'for', 'stylist', 'date', 'time', 'step'] as const;

/** Ids are cuids (or the "any" stylist); nothing longer is ever ours. */
const MAX_VALUE_LENGTH = 64;

export type WizardQuery = URLSearchParams | Record<string, string | string[] | undefined>;

/** What the caller knows to be bookable right now. */
export type WizardQueryRules = {
  /** A service the wizard may hold as its choice (bookable, or a consultation/patch-test target). */
  isService(id: string): boolean;
  /** `originId` is a consultation-gated service whose consultation is `serviceId`. */
  isOriginFor(originId: string, serviceId: string): boolean;
  /** A stylist offered on the website, or the "anyone" choice. */
  isStylist(id: string): boolean;
  /** A day inside the strip the wizard shows. */
  isDate(date: string): boolean;
};

function read(query: WizardQuery, key: string): string | null {
  const raw = query instanceof URLSearchParams ? query.get(key) : query[key];
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= MAX_VALUE_LENGTH ? trimmed : null;
}

function readStep(query: WizardQuery): WizardStep | null {
  const value = read(query, 'step')?.toUpperCase();
  return WIZARD_STEPS.find((step) => step === value) ?? null;
}

/** Whether the query carries any wizard choice at all (an empty /book does not). */
export function hasWizardQuery(query: WizardQuery): boolean {
  return WIZARD_QUERY_KEYS.some((key) => read(query, key) !== null);
}

/**
 * The selection a query describes, keeping only what is valid now and the
 * steps that depend on it: no service → nothing; no stylist → no day or time;
 * no day → no time. The step is the one asked for, but never past the
 * furthest step the valid choices reach (no `step`: that furthest step).
 */
export function parseWizardQuery(query: WizardQuery, rules: WizardQueryRules): WizardSelection {
  const serviceId = read(query, 'service');
  if (!serviceId || !rules.isService(serviceId)) return EMPTY_WIZARD_SELECTION;

  const origin = read(query, 'for');
  const originId = origin && rules.isOriginFor(origin, serviceId) ? origin : null;

  const stylist = read(query, 'stylist');
  const stylistId = stylist && rules.isStylist(stylist) ? stylist : null;

  const day = stylistId ? read(query, 'date') : null;
  const date = day && SALON_DATE_RE.test(day) && rules.isDate(day) ? day : null;

  const clock = date ? read(query, 'time') : null;
  const time = clock && isValidSalonTime(clock) ? clock : null;

  const furthest: WizardStep = time ? 'CONFIRM' : stylistId ? 'DATE' : 'STYLIST';
  const asked = readStep(query) ?? furthest;
  const step = WIZARD_STEPS.indexOf(asked) <= WIZARD_STEPS.indexOf(furthest) ? asked : furthest;
  return { serviceId, originId, stylistId, date, time, step };
}

/** The wizard's own query parameters for a selection, in a stable order. */
export function wizardQueryParams(selection: WizardSelection): [string, string][] {
  const params: [string, string][] = [];
  if (!selection.serviceId) return params;
  params.push(['service', selection.serviceId]);
  if (selection.originId) params.push(['for', selection.originId]);
  if (selection.stylistId) {
    params.push(['stylist', selection.stylistId]);
    if (selection.date) params.push(['date', selection.date]);
    if (selection.date && selection.time) params.push(['time', selection.time]);
  }
  params.push(['step', selection.step.toLowerCase()]);
  return params;
}

/**
 * `search` (a location.search) with the wizard's parameters replaced by
 * `selection`'s; every other parameter is kept in place. Returns '' or '?…'.
 */
export function mergeWizardQuery(search: string, selection: WizardSelection): string {
  const params = new URLSearchParams(search);
  for (const key of WIZARD_QUERY_KEYS) params.delete(key);
  for (const [key, value] of wizardQueryParams(selection)) params.append(key, value);
  const text = params.toString();
  return text ? `?${text}` : '';
}
