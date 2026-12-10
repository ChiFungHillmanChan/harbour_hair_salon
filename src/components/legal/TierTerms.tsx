import type { Messages } from '@/i18n/messages';
import type { Translate } from '@/i18n/translator';

/** The customer tier terms (owner decisions 2026-12-10), in the order /booking-terms shows them. */
export const TIER_TERM_KEYS = ['set', 'vip', 'close', 'noCombine'] as const;

/** One paragraph per term, from `tiers.terms`. */
export function TierTerms({ t }: { t: Translate<Messages['tiers']> }) {
  return (
    <>
      {TIER_TERM_KEYS.map((key) => <p key={key}>{t(`terms.${key}`)}</p>)}
    </>
  );
}
