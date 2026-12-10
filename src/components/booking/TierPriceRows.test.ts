import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translator } from '../../i18n/messages';
import { TierNoDepositNotice, TierPriceRows, type TierPreview } from './TierPriceRows';

type Element = { type: unknown; props: Record<string, unknown> };
function text(node: unknown): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(text).join(' ');
  if (!node || typeof node !== 'object' || !('props' in node)) return '';
  return text((node as Element).props.children);
}

const formatPrice = (pence: number) => `£${(pence / 100).toFixed(2)}`;
const preview = (overrides: Partial<TierPreview>): TierPreview => ({ tier: 'NONE', tierDiscountPence: 0, payablePence: 4500, amountPence: 4500, ...overrides });

test('a VIP sees "VIP 1 discount −£4.50" and their price, in both languages', () => {
  const vip = preview({ tier: 'VIP1', tierDiscountPence: 450, payablePence: 4050 });
  const en = text(TierPriceRows({ t: translator('en-GB', 'tiers'), formatPrice, preview: vip }));
  assert.match(en, /VIP 1 discount/);
  assert.match(en, /−£4\.50/);
  assert.match(en, /Your price/);
  assert.match(en, /£40\.50/);
  const zh = text(TierPriceRows({ t: translator('zh-HK', 'tiers'), formatPrice, preview: vip }));
  assert.match(zh, /VIP 1 折扣/);
  assert.match(zh, /你的價錢/);
});

test('a close customer’s consultation reads as free; their treatment shows no discount rows', () => {
  const t = translator('en-GB', 'tiers');
  assert.match(text(TierPriceRows({ t, formatPrice, preview: preview({ tier: 'CLOSE', tierDiscountPence: 2000, payablePence: 0, amountPence: 2000 }) })), /Free for close customers/);
  assert.equal(TierPriceRows({ t, formatPrice, preview: preview({ tier: 'CLOSE' }) }), null);
  assert.match(text(TierNoDepositNotice({ t })), /No deposit needed/);
});

test('no tier shows nothing; a VIP on an NHS price is told the discount does not apply there', () => {
  const t = translator('en-GB', 'tiers');
  assert.equal(TierPriceRows({ t, formatPrice, preview: preview({}) }), null);
  assert.match(text(TierPriceRows({ t, formatPrice, preview: preview({ tier: 'VIP2' }), priceType: 'NHS' })), /does not apply to NHS or student prices/);
});
