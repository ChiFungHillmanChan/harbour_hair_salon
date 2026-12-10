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
  if (typeof node === 'string') return node;
  if (Array.isArray(node)) return node.map(text).join('');
  if (!node || typeof node !== 'object' || !('props' in node)) return '';
  return text((node as Element).props.children);
}

function render(locale: Locale) {
  const chart = loadServerModule<typeof import('./HairLengthChart')>('src/components/pricing/HairLengthChart.tsx', {
    '@/i18n/client': { useT: (namespace: Namespace) => translator(locale, namespace), useLocale: () => locale },
  });
  return elements(chart.HairLengthChart());
}

const EXPECTED: Record<Locale, { title: string; bands: string[] }> = {
  'en-GB': { title: 'Hair length guide', bands: ['Short hair', 'Medium hair', 'Long hair', 'Extra long hair'] },
  'zh-HK': { title: '頭髮長度參考', bands: ['短髮', '中髮', '長髮', '特長髮'] },
};

for (const locale of ['en-GB', 'zh-HK'] as const) {
  test(`the hair length chart shows all four bands, shortest first, with a title and a text alternative (${locale})`, () => {
    const nodes = render(locale);
    const [details] = nodes;
    assert.equal(details.type, 'details');
    assert.equal(details.props.open, true, 'open by default');
    assert.equal(text(nodes.find((node) => node.type === 'summary')), EXPECTED[locale].title);
    const svg = nodes.find((node) => node.type === 'svg');
    assert.equal(svg?.props.role, 'img');
    assert.equal(svg?.props['aria-label'], translator(locale, 'pricing')('lengthChart.alt'));
    assert.ok(String(svg?.props['aria-label']).length > 20);
    assert.deepEqual(nodes.filter((node) => node.type === 'text').map(text), EXPECTED[locale].bands);
    assert.equal(nodes.filter((node) => node.type === 'line').length, 3, 'three lines divide four bands');
  });
}
