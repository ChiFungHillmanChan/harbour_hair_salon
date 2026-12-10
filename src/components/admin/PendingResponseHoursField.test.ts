import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../../test/load-server-module';
import { translator, type Namespace } from '../../i18n/messages';
import type { Locale } from '../../i18n/config';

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

function load(locale: Locale) {
  return loadServerModule<typeof import('./PendingResponseHoursField')>('src/components/admin/PendingResponseHoursField.tsx', {
    '@/i18n/client': { useT: (namespace: Namespace) => translator(locale, namespace) },
  });
}

test('the reply-deadline box shows the saved hours, the 2–168 range, and explains what lapsing does', () => {
  const nodes = elements(load('en-GB').PendingResponseHoursField({ defaultValue: 36 }));
  const input = nodes.find((node) => node.type === 'input')!;
  assert.deepEqual([input.props.name, input.props.defaultValue, input.props.min, input.props.max, input.props.step], ['pendingResponseHours', 36, 2, 168, 1]);
  assert.equal(text(nodes.find((node) => node.type === 'label')), 'Reply to booking requests within (hours)');
  const help = text(nodes.find((node) => node.props.id === 'settings-pending-response-hours-help'));
  assert.match(help, /2–168/);
  assert.match(help, /card hold is released/);
  assert.match(help, /overnight lapses at the next check/);
  assert.match(help, /pencil in yourself never lapse/);
});

test('the reply-deadline box reads in Chinese on the Chinese admin', () => {
  const nodes = elements(load('zh-HK').PendingResponseHoursField({ defaultValue: 24 }));
  assert.equal(text(nodes.find((node) => node.type === 'label')), '回覆預約申請期限（小時）');
  assert.match(text(nodes.find((node) => node.props.id === 'settings-pending-response-hours-help')), /2–168/);
});
