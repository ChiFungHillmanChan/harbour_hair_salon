import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translator } from '../../i18n/messages';
import enTiers from '../../i18n/messages/en/tiers';
import zhTiers from '../../i18n/messages/zh/tiers';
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

test('a close customer is never told a service is free: no discount rows, only no deposit (owner 2026-12-11)', () => {
  const t = translator('en-GB', 'tiers');
  // A consultation keeps its price: nothing to show beside the total.
  assert.equal(TierPriceRows({ t, formatPrice, preview: preview({ tier: 'CLOSE', payablePence: 2000, amountPence: 2000 }) }), null);
  assert.equal(TierPriceRows({ t, formatPrice, preview: preview({ tier: 'CLOSE' }) }), null);
  // No sentence in either language calls anything free for a close customer.
  assert.doesNotMatch(JSON.stringify(enTiers), /free/i);
  assert.doesNotMatch(JSON.stringify(zhTiers), /免費/);
  const notice = text(TierNoDepositNotice({ t }));
  assert.match(notice, /No deposit needed/);
  assert.match(notice, /paid in the salon/);
  assert.match(text(TierNoDepositNotice({ t: translator('zh-HK', 'tiers') })), /店內/);
});

test('no tier shows nothing; a VIP on an NHS price is told which of the two prices applies, never both (owner 2026-12-10/11)', () => {
  const t = translator('en-GB', 'tiers');
  assert.equal(TierPriceRows({ t, formatPrice, preview: preview({}) }), null);
  // The NHS/student price is the cheaper one: it stands, nothing off.
  assert.match(text(TierPriceRows({ t, formatPrice, preview: preview({ tier: 'VIP2', amountPence: 3000, payablePence: 3000 }), priceType: 'NHS' })), /VIP 2 discount is not combined with an NHS or student price\. You pay whichever is lower: here, the NHS or student price\./);
  // The standard price less VIP 2 is cheaper: that is what they pay, said plainly.
  const vipWins = text(TierPriceRows({ t, formatPrice, preview: preview({ tier: 'VIP2', tierDiscountPence: 400, payablePence: 3200, amountPence: 3600 }), priceType: 'NHS' }));
  assert.match(vipWins, /VIP 2 discount/);
  assert.match(vipWins, /£32\.00/);
  assert.match(vipWins, /whichever is lower: here, the standard price less your VIP 2 discount/);
  const zh = text(TierPriceRows({ t: translator('zh-HK', 'tiers'), formatPrice, preview: preview({ tier: 'VIP2', tierDiscountPence: 400, payablePence: 3200, amountPence: 3600 }), priceType: 'NHS' }));
  assert.match(zh, /標準價/);
});
