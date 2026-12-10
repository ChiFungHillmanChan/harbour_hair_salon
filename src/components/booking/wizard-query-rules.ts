import { addDays, format, startOfToday } from 'date-fns';
import { ANY_STYLIST_ID, BOOKING_DAYS_MAX } from '@/app/lib/booking-constants';
import { resolveConsultationTarget, type RoutableService } from '@/app/services/consultation-routing';
import type { WizardQueryRules } from './wizard-url-state';

/** The days the wizard's date strip shows (the browser's today onwards), as it computes them. */
export function bookingStripDays(): string[] {
  return Array.from({ length: BOOKING_DAYS_MAX }, (_, offset) => format(addDays(startOfToday(), offset), 'yyyy-MM-dd'));
}


/**
 * The rules a wizard query is checked against (wizard-url-state.ts), from
 * the catalogue and stylists the page offers: the server builds them for the
 * URL, the browser for its sessionStorage backup.
 */
export function wizardQueryRules<S extends RoutableService & { isBookable: boolean }>(input: {
  services: readonly S[];
  stylistIds: readonly string[];
  isDate: (date: string) => boolean;
}): WizardQueryRules {
  const byId = new Map(input.services.map((service) => [service.id, service]));
  const stylists = new Set([ANY_STYLIST_ID, ...input.stylistIds]);
  return {
    isService: (id) => byId.get(id)?.isBookable === true,
    isOriginFor: (originId, serviceId) => {
      const origin = byId.get(originId);
      if (!origin?.requiresConsultation) return false;
      return resolveConsultationTarget(origin, [...input.services])?.target.id === serviceId;
    },
    isStylist: (id) => stylists.has(id),
    isDate: input.isDate,
  };
}
