import type { CustomerTier } from '@/app/lib/customer-tier';
import type { Translate } from '@/i18n/translator';
import type { Messages } from '@/i18n/messages/types-client';

/**
 * The small tag beside a customer's name (Admin → Schedule, Users): VIP 1,
 * VIP 2 or Close. Nothing for NONE or an unknown value. Monochrome: a filled
 * tag for close customers, an outlined one for VIPs. No hooks and no 'use
 * client': callers pass their `tiers` translator, so it renders in server and
 * client components alike.
 */
export function TierBadge({ tier, t, className = '' }: { tier: CustomerTier | string | null | undefined; t: Translate<Messages['tiers']>; className?: string }) {
  if (tier !== 'VIP1' && tier !== 'VIP2' && tier !== 'CLOSE') return null;
  const tone = tier === 'CLOSE' ? 'bg-zinc-900 text-white border-zinc-900' : 'bg-white text-zinc-900 border-zinc-400';
  return (
    <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-semibold leading-none ${tone} ${className}`} title={t(`label.${tier}`)}>
      {t(`badge.${tier}`)}
    </span>
  );
}
