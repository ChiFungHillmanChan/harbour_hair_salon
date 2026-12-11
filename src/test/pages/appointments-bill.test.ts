import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../load-server-module';
import { translator, type Namespace } from '../../i18n/messages';
import type { Locale } from '../../i18n/config';
import { publicGateStub } from '../booking-gate-stub';
import { customerBillView } from '../../app/lib/customer-bill-view';

// My Bookings shows a bill the salon changed (plan §3, owner decision
// 2026-12-10 Q3.2): the lines and the new total, worked out by computeBill.
// Staff reasons, removed lines and who changed what never reach the page.

type Card = { id: string; bill: unknown } & Record<string, unknown>;
type Element = { type: unknown; props: Record<string, unknown> };

const REMOVED = new Date('2099-09-02T00:00:00Z');
const line = (id: string, kind: string, label: string, pricePence: number, extra: Record<string, unknown> = {}) => ({
  id, kind, label, labelZh: null, pricePence, durationMin: 0, removedAt: null, ...extra,
});

async function cards(rows: Record<string, unknown>[], locale: Locale = 'en-GB') {
  const card = () => null;
  const selects: Record<string, unknown>[] = [];
  const page = loadServerModule<typeof import('../../app/[locale]/appointments/page')>('src/app/[locale]/appointments/page.tsx', {
    '@/components/admin/Pagination': { Pagination: () => null },
    '@/app/lib/prisma': {
      user: { findUnique: async () => ({ email: 'customer@example.com', emailVerifiedAt: new Date('2026-01-01T00:00:00Z'), oauthAccounts: [] }) },
      appointment: { findMany: async ({ where, select }: { where: { OR?: unknown }; select: Record<string, unknown> }) => { selects.push(select); return where.OR ? [] : rows; } },
      contentTranslation: { findMany: async () => [{ entityId: 'service-1', fieldsJson: JSON.stringify({ name: '剪髮' }) }] },
    },
    '@/app/lib/session': { verifySession: async () => ({ userId: 'user-1' }) },
    '@/app/lib/booking-maintenance': publicGateStub({ isBookingEnabled: async () => true }),
    '@/components/appointments/AppointmentCard': { AppointmentCard: card },
    '@/components/auth/VerifyEmailResendForm': { VerifyEmailResendForm: () => null },
    '@/i18n/ClientMessages': { ClientMessages: ({ children }: { children: unknown }) => children },
    '@/i18n/server': { getLocale: async () => locale, getT: async (namespace: Namespace) => translator(locale, namespace) },
  });
  const found: Card[] = [];
  const visit = (node: unknown) => {
    if (Array.isArray(node)) { node.forEach(visit); return; }
    if (!node || typeof node !== 'object' || !('props' in node)) return;
    const element = node as { type: unknown; props: { appointment?: Card; children?: unknown } };
    if (element.type === card && element.props.appointment) found.push(element.props.appointment);
    visit(element.props.children);
  };
  visit(await page.default({}));
  return { cards: found, selects };
}

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id, status: 'CONFIRMED', date: new Date('2099-09-14T12:00:00Z'), stylistId: 'stylist-1', stylist: { name: 'Ivan' }, serviceId: 'service-1',
  service: { name: 'Haircut', duration: 45 }, review: null, priceAtBooking: '45.00', quoteJson: null, durationAtBooking: 75,
  rescheduleRequestedDate: null, rescheduleRequestedAt: null, notificationVersion: 1, consultationCreditPence: null,
  tierDiscountPercent: null, items: [], payments: [], paymentAttempt: null, ...extra,
});

test('My Bookings loads the bill lines, salon payments and tier discount, and shows the new total and what is left', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2099-09-01T12:00:00Z') });
  const { cards: shown, selects } = await cards([
    row('edited', {
      tierDiscountPercent: 10,
      items: [
        line('colour', 'CUSTOM', 'Add colour', 4500, { labelZh: '加染', durationMin: 30 }),
        line('gone', 'ADDED', 'Toner', 2000, { removedAt: REMOVED, reason: 'staff only' }),
        line('regular', 'ADJUSTMENT', 'Regular customer', -500, { reason: 'staff only' }),
      ],
      payments: [{ amountPence: 1000, voidedAt: null }, { amountPence: 9999, voidedAt: REMOVED }],
      paymentAttempt: { status: 'CAPTURED', amountPence: 1500, refunds: [] },
    }),
    row('untouched'),
    row('only-removed', { items: [line('gone', 'ADDED', 'Toner', 2000, { removedAt: REMOVED })] }),
  ]);
  const bills = Object.fromEntries(shown.map((card) => [card.id, card.bill]));
  assert.deepEqual(bills.edited, {
    lines: [
      { label: 'Haircut', pricePence: 4500 },
      { label: 'Add colour', pricePence: 4500 },
      { label: 'Regular customer', pricePence: -500 },
    ],
    tierDiscountPence: 900,
    creditPence: 0,
    dueTotalPence: 7600,
    paidTotalPence: 2500,
    leftToPayPence: 5100,
  });
  assert.equal(bills.untouched, null, 'a bill nobody edited adds nothing to the card');
  assert.equal(bills['only-removed'], null);
  assert.ok(!JSON.stringify(shown).includes('staff only'), 'no staff reason reaches the page');
  for (const select of selects) {
    assert.equal(select.tierDiscountPercent, true);
    assert.ok(select.items && select.payments, 'the bill lines and salon payments are read with the bookings');
  }
});

test('in Chinese the lines carry their Chinese names, and the booked service its published one', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2099-09-01T12:00:00Z') });
  const { cards: shown } = await cards([
    row('edited', { items: [line('colour', 'CUSTOM', 'Add colour', 4500, { labelZh: '加染' }), line('plain', 'CUSTOM', 'Fringe trim', 500)] }),
  ], 'zh-HK');
  assert.deepEqual((shown[0].bill as { lines: unknown[] }).lines, [
    { label: '剪髮', pricePence: 4500 },
    { label: '加染', pricePence: 4500 },
    { label: 'Fringe trim', pricePence: 500 },
  ]);
});

test('a cancelled booking, or one whose price was never recorded, shows no bill', () => {
  const base = { priceAtBooking: '45.00', quoteJson: null, tierDiscountPercent: null, tierDiscountPence: null, consultationCreditPence: null, service: { name: 'Haircut' }, items: [line('c', 'CUSTOM', 'Add colour', 4500)] };
  assert.equal(customerBillView({ ...base, status: 'CANCELLED' }, { locale: 'en-GB', bookedName: 'Haircut' }), null);
  assert.equal(customerBillView({ ...base, priceAtBooking: null, status: 'CONFIRMED' }, { locale: 'en-GB', bookedName: 'Haircut' }), null);
  assert.ok(customerBillView({ ...base, status: 'COMPLETED' }, { locale: 'en-GB', bookedName: 'Haircut' }));
});

function text(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join(' ');
  if (!node || typeof node !== 'object' || !('props' in node)) return '';
  const element = node as Element;
  // Expand function components so their own markup is read.
  if (typeof element.type === 'function') return text((element.type as (props: unknown) => unknown)(element.props));
  return text(element.props.children);
}

function renderCard(locale: Locale, appointment: Record<string, unknown>) {
  const loaded = loadServerModule<typeof import('../../components/appointments/AppointmentCard')>('src/components/appointments/AppointmentCard.tsx', {
    react: { useState: (value: unknown) => [typeof value === 'function' ? (value as () => unknown)() : value, () => undefined] },
    'next/navigation': { useRouter: () => ({ refresh: () => undefined }) },
    '@/app/actions/booking': { cancelAppointment: async () => ({}), withdrawRescheduleRequest: async () => ({}) },
    '@/i18n/link': { __esModule: true, default: (props: Record<string, unknown>) => ({ type: 'a', props }) },
    '@/i18n/client': { useT: (namespace: Namespace) => translator(locale, namespace), useLocale: () => locale },
    '@/i18n/draft-store': { useDraftState: (_key: string, value: unknown) => [value, () => undefined] },
    '@/components/pricing/PriceParts': { useFormatPrice: () => (pence: number) => `£${(pence / 100).toFixed(2)}` },
    './RescheduleModal': { RescheduleModal: () => null },
  });
  return text(loaded.AppointmentCard({
    appointment: {
      id: 'a1', date: '2099-09-14T12:00:00.000Z', status: 'CONFIRMED', stylist: { name: 'Ivan' }, stylistId: 's1',
      service: { name: 'Haircut', duration: 45 }, serviceId: 'svc', request: { state: 'none' },
      price: { known: true, amountPence: 4500, priceType: null, vatDisplay: null, priceNature: null },
      ...appointment,
    } as never,
    isUpcoming: true,
    bookingEnabled: true,
  }));
}

const BILL = {
  lines: [{ label: 'Haircut', pricePence: 4500 }, { label: 'Add colour', pricePence: 4500 }],
  tierDiscountPence: 900, creditPence: 1000, dueTotalPence: 7100, paidTotalPence: 1500, leftToPayPence: 5600,
};

test('the card lists the lines, the new total, what is paid and what is left, in both languages', () => {
  const en = renderCard('en-GB', { bill: BILL, consultationCreditPence: 1000 });
  for (const expected of ['Your bill', 'Updated by the salon', 'Add colour £45.00', 'VIP discount −£9.00', 'Consultation credit −£10.00', 'Total £71.00', 'Paid £15.00', 'Left to pay £56.00']) {
    assert.ok(en.includes(expected), `shows ${expected}`);
  }
  // The old one-line "to pay in the salon" (booked price only) gives way to the bill.
  assert.ok(!en.includes('To pay in the salon'));
  const zh = renderCard('zh-HK', { bill: { ...BILL, leftToPayPence: -500 } });
  assert.ok(zh.includes('你的帳單') && zh.includes('總額 £71.00') && zh.includes('多付了 £5.00'));
  assert.ok(!renderCard('en-GB', {}).includes('Your bill'), 'no bill, no section');
});

// Review 2026-12-11 #3: after a part staff refund the deposit's state is
// REFUNDED, and the card used to take a deposit off only while it was PAID, so
// a VIP booking with £20 taken and £5 given back showed £15 more to pay in the
// salon than Admin → Today. The card now shows computeBill's left to pay.
test('My Bookings shows the same left to pay as computeBill after a part refund of the deposit', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2099-09-01T12:00:00Z') });
  const { cards: shown } = await cards([
    row('part-refund', {
      priceAtBooking: '100.00', tierDiscountPercent: 10, tierAtBooking: 'VIP1', tierDiscountPence: 1000,
      paymentAttempt: { status: 'CAPTURED', amountPence: 2000, refunds: [{ status: 'COMPLETED', amountPence: 500 }] },
    }),
    row('no-price', { priceAtBooking: null }),
    row('cancelled', { status: 'CANCELLED', priceAtBooking: '100.00', tierDiscountPercent: 10, tierAtBooking: 'VIP1', tierDiscountPence: 1000 }),
  ]);
  const byId = new Map(shown.map((card) => [card.id, card]));
  // £100 − £10 VIP 1 − (£20 − £5) deposit net.
  assert.equal(byId.get('part-refund')?.leftToPayPence, 7500);
  assert.equal(byId.get('no-price')?.leftToPayPence, null, 'an unknown price has nothing to work out');
  assert.equal(byId.get('cancelled')?.leftToPayPence, null, 'a cancelled booking owes nothing');
  const card = byId.get('part-refund')!;
  for (const [locale, expected] of [['en-GB', 'To pay in the salon: £75.00'], ['zh-HK', '到店繳付：£75.00']] as const) {
    const shownText = renderCard(locale, { ...card, date: '2099-09-14T12:00:00.000Z' });
    assert.ok(shownText.includes(expected), shownText);
  }
});
