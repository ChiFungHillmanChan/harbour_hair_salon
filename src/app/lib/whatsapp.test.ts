import { test } from 'node:test';
import assert from 'node:assert/strict';
import { whatsAppHref, whatsAppNumber } from './whatsapp';

test('a UK number becomes the international digits wa.me wants', () => {
  assert.equal(whatsAppNumber('07831 830898'), '447831830898');
  assert.equal(whatsAppNumber('+44 7831 830898'), '447831830898');
  assert.equal(whatsAppNumber('0044 (0)7831-830898'.replace('(0)', '')), '447831830898');
  assert.equal(whatsAppNumber('0113 496 0000'), '441134960000');
  assert.equal(whatsAppNumber('+852 9123 4567'), '85291234567', 'other countries keep their own code');
});

test('anything that is not a number gives no link', () => {
  for (const junk of ['', '   ', 'call us', '+0 123', '12', '+44 7831 830898 ext 2', '07831 830898 / 07000']) {
    assert.equal(whatsAppNumber(junk), null, junk);
    assert.equal(whatsAppHref(junk, 'hi'), null, junk);
  }
});

test('the link carries the message, encoded, and nothing else (no tracking parameters)', () => {
  assert.equal(whatsAppHref('07831 830898', "I'd like to book"), "https://wa.me/447831830898?text=I'd%20like%20to%20book");
  assert.equal(whatsAppHref('07831 830898', '我想預約'), 'https://wa.me/447831830898?text=%E6%88%91%E6%83%B3%E9%A0%90%E7%B4%84');
  assert.doesNotMatch(whatsAppHref('07831 830898', 'x')!, /utm_/);
});
