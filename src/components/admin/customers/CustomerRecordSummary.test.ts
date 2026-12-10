import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadServerModule } from '../../../test/load-server-module';
import { translator } from '../../../i18n/messages';
import type { Locale } from '../../../i18n/config';
import type { CustomerRecordSummaryResult } from '../../../app/actions/admin-treatment-records';

// The booking dialog's "Customer record" link and last-visit line (plan §4).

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

async function mount(answer: CustomerRecordSummaryResult, locale: Locale = 'en-GB') {
  let state: unknown = null;
  const effects: (() => unknown)[] = [];
  const asked: string[] = [];
  const { CustomerRecordSummary } = loadServerModule<typeof import('./CustomerRecordSummary')>('src/components/admin/customers/CustomerRecordSummary.tsx', {
    react: {
      useState: (initial: unknown) => [state ?? initial, (next: unknown) => { state = next; }],
      useEffect: (effect: () => unknown) => { effects.push(effect); },
    },
    '@/i18n/client': { useT: (namespace: 'customerRecords') => translator(locale, namespace), useLocale: () => locale },
    '@/i18n/link': { __esModule: true, default: (props: Record<string, unknown>) => ({ type: 'a', props }) },
    '@/app/actions/admin-treatment-records': { getAppointmentRecordSummary: async (id: string) => { asked.push(id); return answer; } },
  });
  const render = () => CustomerRecordSummary({ appointmentId: 'appt-1' });
  assert.equal(render(), null, 'nothing until the server answers');
  effects[0]();
  await new Promise((resolve) => setImmediate(resolve));
  return { tree: render(), asked };
}

test('the link and one line about the last visit, with its photos', async () => {
  const { tree, asked } = await mount({ found: true, customerId: 'amy', last: { date: '2026-11-16T12:00:00.000Z', stylistName: 'Ivan', serviceName: 'Haircut', photos: 3 } });
  assert.deepEqual(asked, ['appt-1']);
  const link = elements(tree).find((node) => typeof node.props.href === 'string')!;
  assert.equal(link.props.href, '/admin/customers/amy');
  assert.equal(text(link), 'Customer record');
  assert.match(text(tree), /Last visit: 16 Nov 2026 Ivan Haircut · 3 photos/);
});

test('in Chinese: 上次 … · N 張相', async () => {
  const { tree } = await mount({ found: true, customerId: 'amy', last: { date: '2026-11-16T12:00:00.000Z', stylistName: 'Ivan', serviceName: '剪髮', photos: 3 } }, 'zh-HK');
  assert.match(text(tree), /客人紀錄/);
  assert.match(text(tree), /上次：2026年11月16日 Ivan 剪髮 · 3 張相/);
});

test('no earlier visit, no photos, or no customer to show', async () => {
  assert.match(text((await mount({ found: true, customerId: 'amy', last: null })).tree), /No earlier visit on record/);
  assert.doesNotMatch(text((await mount({ found: true, customerId: 'amy', last: { date: '2026-11-16T12:00:00.000Z', stylistName: null, serviceName: null, photos: 0 } })).tree), /photo/);
  assert.equal((await mount({ found: false })).tree, null, 'an erased customer or a failed lookup shows nothing');
});
