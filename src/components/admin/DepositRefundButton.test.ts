import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadServerModule } from '../../test/load-server-module';
import { translator } from '../../i18n/messages';
import type { Locale } from '../../i18n/config';
import type { DepositView } from '../../app/lib/deposit-display';

// "Refund deposit" in the booking dialog (plan §7b, 2026-12-10): staff refund
// all or part of a taken deposit without cancelling the booking. The amount is
// prefilled to everything still refundable, a reason is required, and
// "email the customer" starts ticked.

type Element = { type: unknown; props: Record<string, unknown> };
function elements(node: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as Element;
  return [element, ...elements(element.props.children)];
}
function text(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  if (!node || typeof node !== 'object' || !('props' in node)) return '';
  return text((node as Element).props.children);
}

const PAID: DepositView = { state: 'PAID', amountPence: 2000, refundablePence: 2000 };

/** The component with React's state kept between renders, as React would. */
function mount(answer: () => Promise<unknown>, options: { locale?: Locale; status?: string; deposit?: DepositView } = {}) {
  const state: unknown[] = [];
  const refs: { current: unknown }[] = [];
  let cursor = 0;
  let refCursor = 0;
  const asked: unknown[] = [];
  let refreshes = 0;
  const locale = options.locale ?? 'en-GB';
  const { DepositRefundButton, parsePounds } = loadServerModule<typeof import('./DepositRefundButton')>('src/components/admin/DepositRefundButton.tsx', {
    react: {
      useState: (initial: unknown) => {
        const slot = cursor++;
        if (!(slot in state)) state[slot] = typeof initial === 'function' ? (initial as () => unknown)() : initial;
        return [state[slot], (next: unknown) => { state[slot] = next; }];
      },
      useRef: (initial: unknown) => {
        const slot = refCursor++;
        refs[slot] ??= { current: initial };
        return refs[slot];
      },
    },
    'next/navigation': { useRouter: () => ({ refresh: () => { refreshes++; } }) },
    '@/i18n/client': { useT: () => translator(locale, 'depositRefund') },
    '@/app/actions/admin-deposit-refund': { refundDepositByAdmin: async (input: unknown) => { asked.push(input); return answer(); } },
  });
  let deposit = options.deposit ?? PAID;
  const render = () => {
    cursor = 0;
    refCursor = 0;
    return elements(DepositRefundButton({ appointmentId: 'appt-1', customerName: 'Mei', bookingStatus: options.status ?? 'CONFIRMED', deposit }));
  };
  const button = (label: RegExp) => render().find((node) => node.type === 'button' && label.test(text(node)))!;
  const field = (id: string) => render().find((node) => node.props.id === id)!;
  const type = (id: string, value: string) => (field(id).props.onChange as (event: unknown) => void)({ target: { value } });
  return { render, button, field, type, asked, refreshes: () => refreshes, parsePounds, setDeposit: (next: DepositView) => { deposit = next; } };
}

test('pounds typed by staff become whole pence, never floating point', () => {
  const { parsePounds } = mount(async () => null);
  assert.deepEqual(['20', '20.00', '£12.5', ' 0.07 ', '19.99'].map(parsePounds), [2000, 2000, 1250, 7, 1999]);
  assert.deepEqual(['', '0', '0.00', '1.234', '-5', 'abc', '1,000'].map(parsePounds), [null, null, null, null, null, null, null]);
});

test('opens a panel prefilled to the whole refundable amount, email ticked; needs a reason; refunds and refreshes the board', async () => {
  const m = mount(async () => ({ success: true, refunded: true, message: 'Refunded £20.00. The booking is unchanged.' }));
  let nodes = m.render();
  assert.equal(nodes.filter((node) => node.type === 'button').length, 1);
  await (m.button(/^Refund deposit$/).props.onClick as () => void)();
  nodes = m.render();
  assert.equal(m.field('deposit-refund-amount').props.value, '20.00', 'prefilled to the full deposit');
  assert.equal(nodes.find((node) => node.type === 'input' && node.props.type === 'checkbox')!.props.checked, true, 'email the customer, ticked');
  assert.match(text(nodes), /Refund £20\.00 to Mei\? The booking is not cancelled\./);
  assert.equal(m.button(/^Refund £20\.00$/).props.disabled, true, 'no reason yet');
  m.type('deposit-refund-note', 'deposit taken by mistake');
  assert.equal(m.button(/^Refund £20\.00$/).props.disabled, false);
  await (m.button(/^Refund £20\.00$/).props.onClick as () => Promise<void>)();
  assert.deepEqual(m.asked, [{ appointmentId: 'appt-1', amountPence: 2000, note: 'deposit taken by mistake', notifyCustomer: true, expectedRefundablePence: 2000 }]);
  assert.equal(m.refreshes(), 1);
  // The panel closes; the answer stays, even once the refreshed deposit offers nothing more.
  m.setDeposit({ state: 'REFUNDED', amountPence: 2000, inTransit: true });
  nodes = m.render();
  assert.equal(nodes.find((node) => node.props.id === 'deposit-refund-amount'), undefined);
  assert.match(text(nodes), /Refunded £20\.00\. The booking is unchanged\./);
  assert.match(text(nodes), /Customers usually see the refund within 2–3 working days/, 'the working-day sentence while Square reports it pending');
  assert.equal(nodes.filter((node) => node.type === 'button').length, 0, 'nothing left to refund');
});

test('a part refund, unticked email; an amount over what is left or not money is refused before anything is sent', async () => {
  const m = mount(async () => ({ success: true, refunded: true, message: 'ok' }), { locale: 'zh-HK', status: 'COMPLETED' });
  await (m.button(/^退還訂金$/).props.onClick as () => void)();
  m.type('deposit-refund-note', '客人要求');
  for (const [typed, warning] of [['20.01', /最多/], ['abc', /請輸入金額/]] as const) {
    m.type('deposit-refund-amount', typed);
    assert.match(text(m.render().find((node) => node.props.role === 'alert')), warning);
    assert.equal(m.render().filter((node) => node.type === 'button')[0].props.disabled, true);
  }
  m.type('deposit-refund-amount', '5');
  (m.render().find((node) => node.type === 'input' && node.props.type === 'checkbox')!.props.onChange as (event: unknown) => void)({ target: { checked: false } });
  await (m.render().filter((node) => node.type === 'button')[0].props.onClick as () => Promise<void>)();
  assert.deepEqual(m.asked, [{ appointmentId: 'appt-1', amountPence: 500, note: '客人要求', notifyCustomer: false, expectedRefundablePence: 2000 }]);
});

test('a refusal is shown and the board refreshed when the server asks; a throw never escapes', async () => {
  const refused = mount(async () => ({ success: false, refresh: true, error: 'This deposit has already been refunded in full.' }));
  await (refused.button(/^Refund deposit$/).props.onClick as () => void)();
  refused.type('deposit-refund-note', 'x');
  await (refused.button(/^Refund £20\.00$/).props.onClick as () => Promise<void>)();
  assert.match(text(refused.render()), /already been refunded in full/);
  assert.equal(refused.refreshes(), 1);

  const broken = mount(async () => { throw new Error('network'); });
  await (broken.button(/^Refund deposit$/).props.onClick as () => void)();
  broken.type('deposit-refund-note', 'x');
  await (broken.button(/^Refund £20\.00$/).props.onClick as () => Promise<void>)();
  assert.match(text(broken.render()), /The refund could not be started/);
  assert.equal(broken.refreshes(), 0);
});

test('offered whatever the booking status while money is left to refund, never for a hold or a deposit refunded in full', () => {
  for (const status of ['PENDING', 'CONFIRMED', 'COMPLETED', 'CANCELLED']) {
    assert.equal(mount(async () => null, { status }).render().filter((node) => node.type === 'button').length, 1, status);
  }
  assert.deepEqual(mount(async () => null, { deposit: { state: 'HELD', amountPence: 2000 } }).render(), []);
  assert.deepEqual(mount(async () => null, { deposit: { state: 'REFUNDED', amountPence: 2000 } }).render(), []);
});

test('a cancelled booking whose deposit was kept: the panel says it is goodwill and the booking stays cancelled, in both languages', async () => {
  const KEPT: DepositView = { state: 'KEPT', amountPence: 2000, refundablePence: 2000 };
  for (const [locale, open, help, confirm] of [
    ['en-GB', /^Refund deposit$/, /kept when this booking was cancelled/, /Refund £20\.00 to Mei\? The booking stays cancelled\./],
    ['zh-HK', /^退還訂金$/, /取消時保留/, /預約仍然取消/],
  ] as const) {
    const m = mount(async () => ({ success: true, refunded: true, message: 'ok' }), { locale, status: 'CANCELLED', deposit: KEPT });
    await (m.button(open).props.onClick as () => void)();
    const shown = text(m.render());
    assert.match(shown, help, locale);
    assert.match(shown, confirm, locale);
    m.type('deposit-refund-note', 'goodwill');
    await (m.render().filter((node) => node.type === 'button')[0].props.onClick as () => Promise<void>)();
    assert.deepEqual(m.asked, [{ appointmentId: 'appt-1', amountPence: 2000, note: 'goodwill', notifyCustomer: true, expectedRefundablePence: 2000 }], locale);
  }
});
