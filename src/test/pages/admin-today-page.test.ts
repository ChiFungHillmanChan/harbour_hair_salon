import test from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../load-server-module';
import { translator, type Namespace } from '../../i18n/messages';
import type { Locale } from '../../i18n/config';
import { computeBill, type BillInput } from '../../app/services/appointment-bill';
import type { AdminTodayData, TodayBooking } from '../../app/services/admin-today';

// Admin → Today (plan §2): each booking's bill as computeBill worked it out,
// the other platforms' bookings as grey rows without money, the pending
// requests apart, and the day's totals, in both languages.

function billOf(overrides: Partial<BillInput>) {
  return computeBill({
    priceAtBookingPence: 4500, bookedLabel: 'Haircut', items: [], tierDiscountPercent: null, consultationCreditPence: null,
    depositCapturedPence: 0, depositRefundedPence: 0, salonPayments: [], ...overrides,
  });
}

function booking(overrides: Partial<TodayBooking> & Pick<TodayBooking, 'id' | 'start' | 'bill'>): TodayBooking {
  return {
    durationMin: 45, status: 'CONFIRMED', arrived: false,
    customer: { id: `user-${overrides.id}`, name: 'Mei Chan', phone: '07700 900000', tier: 'NONE' },
    stylist: 'Ivan', service: 'Haircut', payments: [], ...overrides,
  };
}

const DATA = {
  dateStr: '2026-12-10', previous: '2026-12-09', next: '2026-12-11',
  bookings: [
    // VIP 1: £45 − £4.50, £20 deposit, £10 cash → £10.50 left.
    booking({
      id: 'appt-vip', start: '2026-12-10T10:00:00.000Z', arrived: true,
      customer: { id: 'u1', name: 'Mei Chan', phone: '07700 900000', tier: 'VIP1' },
      bill: billOf({ tierDiscountPercent: 10, depositCapturedPence: 2000, salonPayments: [{ amountPence: 1000, voidedAt: null }] }),
      payments: [{ id: 'pay-1', amountPence: 1000, method: 'CASH', note: null, createdAt: '2026-12-10T10:50:00.000Z', voidedAt: null, voidReason: null }],
    }),
    // Paid £50 on a £45 bill: overpaid £5.
    booking({
      id: 'appt-over', start: '2026-12-10T12:00:00.000Z', status: 'COMPLETED',
      customer: { id: 'u2', name: 'Ann Lee', phone: null, tier: 'NONE' },
      bill: billOf({ salonPayments: [{ amountPence: 5000, voidedAt: null }] }),
    }),
    // No recorded price.
    booking({ id: 'appt-unknown', start: '2026-12-10T14:00:00.000Z', customer: { id: 'u3', name: 'Bo', phone: null, tier: 'CLOSE' }, bill: billOf({ priceAtBookingPence: null }) }),
  ],
  totals: { expectedPence: 8550, takenPence: 8000, outstandingPence: 1050, depositsPence: 2000, byMethod: { CASH: 1000, CARD_TERMINAL: 5000, BANK_TRANSFER: 0, OTHER: 0 }, unknownCount: 1 },
  pending: [{ id: 'req-1', start: '2026-12-10T16:00:00.000Z', customer: 'Kit Wong', tier: 'VIP2' as const, stylist: 'Lox', service: 'Colour' }],
  otherPlatforms: [{ id: 'busy-1', start: '2026-12-10T11:00:00.000Z', end: '2026-12-10T12:00:00.000Z', stylist: 'Funky', source: 'FRESHA', title: null }],
} satisfies AdminTodayData;

async function render(locale: Locale) {
  const requests: unknown[] = [];
  let admins = 0;
  const page = loadServerModule<typeof import('../../app/[locale]/admin/today/page')>('src/app/[locale]/admin/today/page.tsx', {
    '@/app/lib/session': { requireAdmin: async () => { admins++; return { userId: 'admin-1', role: 'ADMIN' }; } },
    '@/app/services/admin-today': { getAdminTodayData: async (date: unknown) => { requests.push(date); return DATA; } },
    '@/components/admin/AdminStatsBoxes': { AdminStatsBoxes: function AdminStatsBoxes() { return null; } },
    '@/components/admin/TodayPaymentControls': { TodayPaymentControls: () => null },
    '@/i18n/link': { default: () => null },
    '@/i18n/server': { getLocale: async () => locale, getT: async (namespace: Namespace) => translator(locale, namespace) },
  });
  const tree = await page.default({ searchParams: Promise.resolve({ date: '2026-12-10' }) });
  const text = (node: unknown): string => {
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    if (Array.isArray(node)) return node.map(text).join('');
    if (!node || typeof node !== 'object' || !('props' in node)) return '';
    return text((node as { props: { children?: unknown } }).props.children);
  };
  const rows: { key: string; booking?: string; other: boolean; text: string }[] = [];
  const sections: Record<string, string> = {};
  const elements: { type: unknown; props: Record<string, unknown> }[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) { node.forEach(walk); return; }
    if (!node || typeof node !== 'object' || !('props' in node)) return;
    const element = node as { type: unknown; key: string | null; props: Record<string, unknown> & { children?: unknown } };
    elements.push(element);
    if (element.type === 'tr' && (element.props['data-booking'] || element.props['data-other-platform'])) {
      rows.push({ key: String(element.key), booking: element.props['data-booking'] as string | undefined, other: Boolean(element.props['data-other-platform']), text: text(element) });
    }
    if (element.type === 'section' && typeof element.props['aria-labelledby'] === 'string') sections[element.props['aria-labelledby']] = text(element);
    walk(element.props.children);
  };
  walk(tree);
  return { rows, sections, requests, admins, elements };
}

test('English: one row per booking in time order, with the other platform as a grey row between them', async () => {
  const { rows, requests, admins, elements } = await render('en-GB');
  assert.equal(admins, 1, 'admin-only');
  assert.deepEqual(requests, ['2026-12-10']);
  assert.deepEqual(rows.map((row) => row.booking ?? (row.other ? 'other' : '?')), ['appt-vip', 'other', 'appt-over', 'appt-unknown']);

  const [vip, other, over, unknown] = rows;
  assert.match(vip.text, /10:00/);
  assert.match(vip.text, /Mei Chan/);
  assert.match(vip.text, /VIP 1/);
  assert.match(vip.text, /Ivan/);
  assert.match(vip.text, /Haircut/);
  assert.match(vip.text, /£45\.00/);
  assert.match(vip.text, /−£4\.50/);
  assert.match(vip.text, /£20\.00/);
  assert.match(vip.text, /£10\.00/);
  assert.match(vip.text, /£10\.50/, 'left to pay: 4050 − 2000 deposit − 1000 cash');
  assert.match(vip.text, /Confirmed/);
  assert.match(vip.text, /Arrived/);

  assert.match(other.text, /11:00–12:00/);
  assert.match(other.text, /Other platform/);
  assert.match(other.text, /Funky/);
  assert.match(other.text, /Booked on Fresha/);
  assert.doesNotMatch(other.text, /£/, 'no money on another platform’s booking');

  assert.match(over.text, /Overpaid £5\.00/);
  assert.match(over.text, /Completed/);
  assert.doesNotMatch(over.text, /VIP|Close/, 'no tier, no badge');
  assert.match(unknown.text, /Price not known/);
  assert.match(unknown.text, /Close/);

  // Take payment is prefilled from the server's left-to-pay; unknown is null.
  const props = elements.filter((element) => element.props && 'appointmentId' in element.props && 'leftToPayPence' in element.props).map((element) => element.props);
  assert.deepEqual(props.map((entry) => [entry.appointmentId, entry.status, entry.leftToPayPence]), [
    ['appt-vip', 'CONFIRMED', 1050],
    ['appt-over', 'COMPLETED', -500],
    ['appt-unknown', 'CONFIRMED', null],
  ]);
  assert.deepEqual((props[0].payments as unknown[]).length, 1);
});

test('English: day totals, by method, the unknown-price note and the pending requests', async () => {
  const { sections } = await render('en-GB');
  const totals = sections['today-totals'];
  assert.match(totals, /Expected£85\.50/);
  assert.match(totals, /Taken£80\.00/);
  assert.match(totals, /Outstanding£10\.50/);
  assert.match(totals, /Online deposits \(less refunds\): £20\.00/);
  assert.match(totals, /Cash: £10\.00/);
  assert.match(totals, /Card \(terminal\): £50\.00/);
  assert.match(totals, /1 booking has no known price/);
  const pending = sections['today-pending'];
  assert.match(pending, /Requests waiting for a reply/);
  assert.match(pending, /16:00/);
  assert.match(pending, /Kit Wong/);
  assert.match(pending, /VIP 2/);
  assert.doesNotMatch(sections['today-bookings'], /Kit Wong/, 'a request is not among the billed bookings');
});

test('Chinese: the same page with nothing left in English but names and brands', async () => {
  const { rows, sections } = await render('zh-HK');
  assert.match(rows[0].text, /已確認/);
  assert.match(rows[0].text, /已到達/);
  assert.match(rows[1].text, /其他平台/);
  assert.match(rows[1].text, /於 Fresha 預約/);
  assert.match(rows[2].text, /多付了 £5\.00/);
  assert.match(rows[2].text, /已完成/);
  assert.match(rows[3].text, /價格未知/);
  assert.match(rows[3].text, /熟客/);
  assert.match(sections['today-totals'], /當日合計/);
  assert.match(sections['today-totals'], /預計收入/);
  assert.match(sections['today-totals'], /現金/);
  assert.match(sections['today-totals'], /有 1 個預約價格未知/);
  assert.match(sections['today-pending'], /等待回覆的預約申請/);
  const all = Object.values(sections).join(' ');
  assert.doesNotMatch(all, /today\.|billing\.|Confirmed|Completed|Other platform|Expected|Outstanding/);
});
