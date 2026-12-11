import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadServerModule } from '../../test/load-server-module';
import { translator } from '../../i18n/messages';
import type { Namespace } from '../../i18n/messages';
import type { Locale } from '../../i18n/config';
import type { AdminBillView } from '../../app/actions/admin-appointment-items';
import type { DialogService } from './AppointmentDialog';
import { EMPTY_ADD_FORM, buildAddInput, buildUpdateInput, lineName, parseSignedPounds } from './appointment-items-form';

// The bill editor in the booking dialog (plan §3): staff add, reprice and remove lines.

type Element = { type: unknown; props: Record<string, unknown> };
function elements(node: unknown): Element[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!node || typeof node !== 'object' || !('props' in node)) return [];
  const element = node as Element;
  // Function components (BillRow) are expanded so their text is visible.
  if (typeof element.type === 'function' && element.type.name === 'BillRow') {
    return [element, ...elements((element.type as (props: unknown) => unknown)(element.props))];
  }
  return [element, ...elements(element.props.children)];
}
function text(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join('');
  if (!node || typeof node !== 'object' || !('props' in node)) return '';
  const element = node as Element;
  if (typeof element.type === 'function' && element.type.name === 'BillRow') return text((element.type as (props: unknown) => unknown)(element.props));
  return text(element.props.children);
}

const guard = { appointmentId: 'appt-1', expectedUpdatedAt: '2099-09-01T00:00:00.000Z' };

test('signed pounds: an adjustment may be negative, typed with a hyphen or a phone\'s minus', () => {
  assert.equal(parseSignedPounds('45'), 4500);
  assert.equal(parseSignedPounds('-5'), -500);
  assert.equal(parseSignedPounds('−5.50'), -550);
  assert.equal(parseSignedPounds('abc'), null);
  assert.equal(parseSignedPounds(''), null);
});

test('the add form becomes the action input for each kind of line, or names what is missing', () => {
  assert.deepEqual(buildAddInput({ ...EMPTY_ADD_FORM, price: '45' }, guard, false), { ok: false, problem: 'chooseService' });
  assert.deepEqual(buildAddInput({ ...EMPTY_ADD_FORM, serviceId: 'colour', price: '60', minutes: '60' }, guard, false), {
    ok: true,
    input: { ...guard, source: 'SERVICE', serviceId: 'colour', pricePence: 6000, durationMin: 60, reason: undefined, overrideClashes: false },
  });
  assert.deepEqual(buildAddInput({ ...EMPTY_ADD_FORM, serviceId: 'colour', listedPence: 6000, price: '55', minutes: '60' }, guard, false), { ok: false, problem: 'errors.REASON_REQUIRED' });
  assert.equal(buildAddInput({ ...EMPTY_ADD_FORM, serviceId: 'colour', listedPence: 6000, price: '60', minutes: '60' }, guard, false).ok, true);
  assert.deepEqual(buildAddInput({ ...EMPTY_ADD_FORM, mode: 'CUSTOM', label: ' Add colour ', labelZh: '加染', price: '45', minutes: '' }, guard, true), {
    ok: true,
    input: { ...guard, source: 'CUSTOM', label: 'Add colour', labelZh: '加染', pricePence: 4500, durationMin: 0, reason: undefined, overrideClashes: true },
  });
  assert.deepEqual(buildAddInput({ ...EMPTY_ADD_FORM, mode: 'CUSTOM', label: '', price: '45' }, guard, false), { ok: false, problem: 'errors.LABEL_REQUIRED' });
  assert.deepEqual(buildAddInput({ ...EMPTY_ADD_FORM, mode: 'CUSTOM', label: 'x', price: '-5' }, guard, false), { ok: false, problem: 'errors.PRICE_INVALID' });
  assert.deepEqual(buildAddInput({ ...EMPTY_ADD_FORM, mode: 'CUSTOM', label: 'x', price: '5', minutes: '1000' }, guard, false), { ok: false, problem: 'errors.MINUTES_INVALID' });
  assert.deepEqual(buildAddInput({ ...EMPTY_ADD_FORM, mode: 'ADJUSTMENT', label: 'Regular', price: '-5' }, guard, false), { ok: false, problem: 'errors.REASON_REQUIRED' });
  assert.deepEqual(buildAddInput({ ...EMPTY_ADD_FORM, mode: 'ADJUSTMENT', label: 'Regular', price: '-5', reason: 'Regular customer' }, guard, false), {
    ok: true,
    input: { ...guard, source: 'ADJUSTMENT', label: 'Regular', labelZh: '', pricePence: -500, reason: 'Regular customer' },
  });
});

test('an edit sends only what changed, and a new price needs a reason', () => {
  const booked = { id: null, kind: 'BOOKED', label: 'Haircut', labelZh: '剪髮', pricePence: 4500, durationMin: 45, reason: null };
  const same = { label: 'Haircut', price: '45.00', minutes: '45', reason: '' };
  assert.deepEqual(buildUpdateInput(booked, same, guard, false), { ok: true, input: { ...guard, itemId: null, overrideClashes: false } });
  assert.deepEqual(buildUpdateInput(booked, { ...same, price: '55' }, guard, false), { ok: false, problem: 'errors.REASON_REQUIRED' });
  assert.deepEqual(buildUpdateInput(booked, { ...same, price: '55', minutes: '60', reason: 'Long hair' }, guard, false), {
    ok: true,
    input: { ...guard, itemId: null, pricePence: 5500, reason: 'Long hair', durationMin: 60, overrideClashes: false },
  });
  const adjustment = { id: 'j', kind: 'ADJUSTMENT', label: 'Regular', labelZh: null, pricePence: -500, durationMin: 0, reason: 'x' };
  assert.deepEqual(buildUpdateInput(adjustment, { label: 'Regular', price: '−10', minutes: '30', reason: 'Long-standing' }, guard, false), {
    ok: true,
    input: { ...guard, itemId: 'j', pricePence: -1000, reason: 'Long-standing', overrideClashes: false },
  });
});

test('a line is named in the page language when staff gave a Chinese name', () => {
  assert.equal(lineName({ label: 'Add colour', labelZh: '加染' }, 'zh-HK'), '加染');
  assert.equal(lineName({ label: 'Add colour', labelZh: '加染' }, 'en-GB'), 'Add colour');
  assert.equal(lineName({ label: 'Add colour', labelZh: null }, 'zh-HK'), 'Add colour');
});

const BILL: AdminBillView = {
  appointmentId: 'appt-1', status: 'CONFIRMED',
  lines: [
    { id: null, kind: 'BOOKED', label: 'Haircut', labelZh: '剪髮', pricePence: 4500, durationMin: 0, reason: null },
    { id: 'colour', kind: 'CUSTOM', label: 'Add colour', labelZh: '加染', pricePence: 4500, durationMin: 30, reason: null },
    { id: 'regular', kind: 'ADJUSTMENT', label: 'Regular', labelZh: null, pricePence: -500, durationMin: 0, reason: 'Regular customer' },
  ],
  known: true, itemsTotalPence: 8500, tierDiscountPercent: 10, tierDiscountPence: 900, creditPence: 0, dueTotalPence: 7600,
  depositNetPence: 1500, paidInSalonPence: 0, paidTotalPence: 1500, leftToPayPence: 6100,
};

const SERVICES = [
  { id: 'colour-svc', name: 'Full Colour', category: 'Colouring', duration: 60, amountPence: 6000, isBookable: true },
  { id: 'retired', name: 'Old Perm', category: 'Perms', duration: 90, amountPence: 1000, isBookable: false },
] as DialogService[];

function mount(answers: Partial<Record<'add' | 'update' | 'remove', (input: Record<string, unknown>) => Promise<unknown>>> = {}, locale: Locale = 'en-GB', bill: AdminBillView = BILL) {
  const state: unknown[] = [];
  let cursor = 0;
  const calls: { action: string; input: Record<string, unknown> }[] = [];
  let saved = 0;
  const confirms: string[] = [];
  (globalThis as { window?: unknown }).window = { confirm: (message: string) => { confirms.push(message); return true; } };
  const answer = (action: 'add' | 'update' | 'remove') => async (input: Record<string, unknown>) => {
    calls.push({ action, input });
    return (answers[action] ?? (async () => ({ success: true })))(input);
  };
  const { AppointmentItemsPanel } = loadServerModule<typeof import('./AppointmentItemsEditor')>('src/components/admin/AppointmentItemsEditor.tsx', {
    react: {
      useState: (initial: unknown) => {
        const slot = cursor++;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], (next: unknown) => { state[slot] = typeof next === 'function' ? (next as (value: unknown) => unknown)(state[slot]) : next; }];
      },
      useRef: (initial: unknown) => ({ current: initial }),
      useEffect: () => undefined,
    },
    '@/i18n/client': { useT: (namespace: Namespace) => translator(locale, namespace), useLocale: () => locale },
    '@/app/actions/admin-appointment-items': {
      addAppointmentItem: answer('add'),
      updateAppointmentItem: answer('update'),
      removeAppointmentItem: answer('remove'),
      getAppointmentBillForAdmin: async () => assert.fail('the panel never reads the bill itself'),
    },
  });
  const render = () => {
    cursor = 0;
    return elements(AppointmentItemsPanel({ bill, updatedAt: guard.expectedUpdatedAt, services: SERVICES, onSaved: () => { saved++; } }));
  };
  const button = (label: string | RegExp, nodes = render()) => {
    const found = nodes.find((node) => node.type === 'button' && (typeof label === 'string' ? text(node) === label : label.test(text(node))));
    assert.ok(found, `button ${label}`);
    return found.props.onClick as () => unknown;
  };
  const input = (id: string, value: string, nodes = render()) => {
    const found = nodes.find((node) => node.props.id === id);
    assert.ok(found, `field ${id}`);
    (found.props.onChange as (event: unknown) => void)({ target: { value } });
  };
  return { render, button, input, calls, confirms, saved: () => saved };
}

test('the bill shows every line, the VIP discount, the deposit and what is left to pay', () => {
  const nodes = mount().render();
  const all = text(nodes);
  for (const expected of ['Haircut', 'Add colour', 'Added · +30 min', 'Adjustment · Reason: Regular customer', '-£5.00',
    'Items£85.00', 'VIP discount (10%)−£9.00', 'Total£76.00', 'Deposit paid−£15.00', 'Left to pay£61.00']) {
    assert.ok(all.includes(expected), `shows ${expected}`);
  }
  // The booked line is repriced, never removed; added lines can go.
  assert.equal(nodes.filter((node) => node.type === 'button' && text(node) === 'Remove').length, 2);
  const zh = text(mount({}, 'zh-HK').render());
  assert.ok(zh.includes('剪髮') && zh.includes('加染') && zh.includes('尚欠'));
});

test('a discount that is not a percent of the lines (an NHS/student booking, a legacy close consultation) is shown without one', () => {
  const nhs = { ...BILL, tierDiscountPercent: null, tierDiscountPence: 400 };
  assert.ok(text(mount({}, 'en-GB', nhs).render()).includes('Tier discount−£4.00'));
  assert.ok(text(mount({}, 'zh-HK', nhs).render()).includes('等級折扣−£4.00'));
});

test('adding a service offers only bookable ones, prefills its price and minutes, and a saved line closes the dialog', async () => {
  const m = mount();
  m.button('＋ Add item')();
  let nodes = m.render();
  const select = nodes.find((node) => node.props.id === 'item-add-service')!;
  assert.deepEqual(elements(select).filter((node) => node.type === 'option').map((node) => node.props.value), ['', 'colour-svc']);
  assert.deepEqual(elements(select).filter((node) => node.type === 'optgroup').map((node) => node.props.label), ['Colouring']);
  assert.match(text(elements(select).find((node) => node.props.value === 'colour-svc')), /Full Colour · £60\.00 · 60 mins?/);
  m.input('item-add-service', 'colour-svc', nodes);
  nodes = m.render();
  assert.equal(nodes.find((node) => node.props.id === 'item-add-price')!.props.value, '60.00');
  assert.equal(nodes.find((node) => node.props.id === 'item-add-minutes')!.props.value, '60');
  m.input('item-add-price', '55', nodes);
  m.button('Save')();
  assert.equal(m.calls.length, 0, 'a price off the list needs a reason first');
  assert.match(text(m.render().find((node) => node.props.role === 'alert')), /Give a reason for the price change\./);
  m.input('item-add-reason', 'Short hair');
  m.button('Save')();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(m.calls, [{ action: 'add', input: { ...guard, source: 'SERVICE', serviceId: 'colour-svc', pricePence: 5500, durationMin: 60, reason: 'Short hair', overrideClashes: false } }]);
  assert.equal(m.saved(), 1);
});

test('a clash only warns: "Save anyway" sends the same line again with the override', async () => {
  const OVERLAP = { kind: 'OVERLAP', appointmentId: 'next', customerName: 'Mei L.', start: new Date('2099-09-15T10:00:00Z'), end: new Date('2099-09-15T11:00:00Z') };
  const m = mount({ add: async (input) => input.overrideClashes ? { success: true } : { success: false, clashes: [OVERLAP] } });
  m.button('＋ Add item')();
  m.button('Type an item')();
  m.input('item-add-label', 'Add colour');
  m.input('item-add-price', '45');
  m.input('item-add-minutes', '30');
  m.button('Save')();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(m.saved(), 0);
  const warning = m.render().find((node) => node.props.role === 'alert')!;
  assert.match(text(warning), /This change clashes with:.*Mei L\./);
  m.button('Save anyway')();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(m.calls.length, 2);
  assert.equal(m.calls[1].input.overrideClashes, true);
  assert.equal(m.calls[1].input.label, 'Add colour');
  assert.equal(m.saved(), 1);
});

test('a price change without a reason is stopped before the server; with one it is sent', async () => {
  const m = mount();
  const nodes = m.render();
  const edits = nodes.filter((node) => node.type === 'button' && text(node) === 'Edit');
  (edits[0].props.onClick as () => void)();
  m.input('item-price-booked-0', '55');
  m.button('Save')();
  assert.equal(m.calls.length, 0);
  assert.match(text(m.render().find((node) => node.props.role === 'alert')), /Give a reason for the price change\./);
  m.input('item-reason-booked-0', 'Long hair');
  m.button('Save')();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(m.calls, [{ action: 'update', input: { ...guard, itemId: null, pricePence: 5500, reason: 'Long hair', overrideClashes: false } }]);
  assert.equal(m.saved(), 1);
});

test('removing asks first, then sends the line; a refusal is shown and the dialog stays open', async () => {
  const m = mount({ remove: async () => ({ success: false, error: 'This appointment has changed. Please refresh and try again.' }) });
  const removes = m.render().filter((node) => node.type === 'button' && text(node) === 'Remove');
  (removes[0].props.onClick as () => void)();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(m.confirms, ['Remove “Add colour” from the bill?']);
  assert.deepEqual(m.calls, [{ action: 'remove', input: { ...guard, itemId: 'colour' } }]);
  assert.equal(m.saved(), 0);
  assert.match(text(m.render().find((node) => node.props.role === 'alert')), /refresh and try again/);
});
