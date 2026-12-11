import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../load-server-module';
import { translator, type Namespace } from '../../i18n/messages';
import type { Locale } from '../../i18n/config';
import { TierDiscountLine as RealLine } from '../../components/appointments/TierDiscountLine';

// My Bookings and customer tiers (owner decisions 2026-12-10): the card shows
// the discount frozen on the booking, and what is left to pay comes off the
// price after it.

type Element = { type: unknown; props: Record<string, unknown> };
function elements(node: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  return [node as Element, ...elements((node as Element).props.children)];
}
function text(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  if (!node || typeof node !== 'object' || !('props' in node)) return '';
  return text((node as Element).props.children);
}

const common = (locale: Locale) => ({
  '@/i18n/client': { useT: (namespace: Namespace) => translator(locale, namespace), useLocale: () => locale },
  '@/components/pricing/PriceParts': { useFormatPrice: () => (pence: number) => `£${(pence / 100).toFixed(2)}` },
});

const TierDiscountLine = (props: unknown) => props;
function card(locale: Locale, extra: Record<string, unknown>) {
  const loaded = loadServerModule<typeof import('../../components/appointments/AppointmentCard')>('src/components/appointments/AppointmentCard.tsx', {
    ...common(locale),
    react: { useState: (value: unknown) => [typeof value === 'function' ? (value as () => unknown)() : value, () => undefined] },
    'next/navigation': { useRouter: () => ({ refresh: () => undefined }) },
    '@/app/actions/booking': { cancelAppointment: async () => ({}), withdrawRescheduleRequest: async () => ({}) },
    '@/i18n/link': { __esModule: true, default: (props: Record<string, unknown>) => ({ type: 'a', props }) },
    '@/i18n/draft-store': { useDraftState: (_key: string, value: unknown) => [value, () => undefined] },
    './RescheduleModal': { RescheduleModal: () => null },
    './TierDiscountLine': { TierDiscountLine },
  });
  const appointment = {
    id: 'a1', date: '2099-09-14T12:00:00.000Z', status: 'CONFIRMED', stylist: { name: 'Ivan' }, stylistId: 's1',
    service: { name: 'Cut', duration: 60 }, serviceId: 'svc', price: { known: true, amountPence: 10000, priceType: null, vatDisplay: null, priceNature: null },
    request: { state: 'none' }, ...extra,
  };
  return loaded.AppointmentCard({ appointment: appointment as never, isUpcoming: true, bookingEnabled: true });
}

test('a VIP booking: the discount line is mounted, and what is left to pay comes off the discounted price', () => {
  // leftToPayPence is computeBill's, worked out by the page (appointments-bill.test.ts).
  const vip = card('en-GB', { tierDiscount: { tier: 'VIP2', pence: 2000 }, deposit: { state: 'PAID', amountPence: 4000 }, leftToPayPence: 4000 });
  assert.deepEqual(elements(vip).find((node) => node.type === TierDiscountLine)?.props.discount, { tier: 'VIP2', pence: 2000 });
  // £100 − £20 VIP 2 − £40 deposit.
  assert.ok(text(vip).includes('To pay in the salon: £40.00'), text(vip));
  // With a consultation credit too: £100 − £20 − £15.
  assert.ok(text(card('en-GB', { tierDiscount: { tier: 'VIP2', pence: 2000 }, consultationCreditPence: 1500, leftToPayPence: 6500 })).includes('To pay in the salon: £65.00'));
  // No tier, no credit: no remainder line, as before.
  assert.ok(!text(card('en-GB', { leftToPayPence: 10000 })).includes('To pay in the salon'));
});

test('the discount line reads "VIP 1 discount: −£4.50" in both languages, and nothing for NONE or zero', () => {
  for (const [locale, expected] of [['en-GB', 'VIP 1 discount: −£4.50'], ['zh-HK', 'VIP 1 折扣: −£4.50']] as const) {
    const props = { t: translator(locale, 'tiers'), formatPrice: (pence: number) => `£${(pence / 100).toFixed(2)}` };
    assert.equal(text(RealLine({ ...props, discount: { tier: 'VIP1', pence: 450 } })), expected);
    assert.equal(RealLine({ ...props, discount: { tier: 'NONE', pence: 450 } }), null);
    assert.equal(RealLine({ ...props, discount: { tier: 'VIP1', pence: 0 } }), null);
    assert.equal(RealLine({ ...props, discount: null }), null);
  }
});
