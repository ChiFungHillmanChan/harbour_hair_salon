import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../load-server-module';
import { translator, type Namespace } from '../../i18n/messages';
import type { Locale } from '../../i18n/config';
import { CONSULTATION_CREDIT_MONTHS, DEPOSIT_REFUND_NOTICE_HOURS, LATE_ARRIVAL_CANCEL_MINUTES, MIN_BOOKING_NOTICE_MINUTES, ONLINE_CANCEL_NOTICE_HOURS } from '../../app/lib/booking-constants';
import { PATCH_TEST_MIN_LEAD_HOURS } from '../../app/services/patch-test-eligibility';

type Element = { type: unknown; props: Record<string, unknown> };

/** Render the server tree, calling the page's own (hook-free) components. */
function render(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(render);
  if (!node || typeof node !== 'object' || !('props' in node)) return node;
  const element = node as Element;
  if (typeof element.type === 'function') return render((element.type as (props: unknown) => unknown)(element.props));
  return { ...element, props: { ...element.props, children: render(element.props.children) } };
}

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

const i18n = (locale: Locale) => ({
  getLocale: async () => locale,
  getT: async (namespace: Namespace) => translator(locale, namespace),
});
const link = (props: Record<string, unknown>) => ({ type: 'a', props });

function loadPage(locale: Locale) {
  return loadServerModule<typeof import('../../app/[locale]/booking-terms/page')>('src/app/[locale]/booking-terms/page.tsx', {
    '@/app/services/site-settings-service': { getSiteSettings: async () => ({ phone: '0113 496 0000' }) },
    '@/i18n/server': i18n(locale),
    '@/i18n/link': link,
  });
}

async function termsPage(locale: Locale) {
  const page = loadPage(locale);
  const tree = render(await page.default());
  return { nodes: elements(tree), text: text(tree), metadata: await page.generateMetadata() };
}

for (const locale of ['en-GB', 'zh-HK'] as const) {
  test(`the ${locale} booking terms render every section, with nothing missing`, async () => {
    const t = translator(locale, 'legal');
    const page = await termsPage(locale);
    assert.doesNotMatch(page.text, /bookingTerms\.[a-zA-Z]+/, 'no message key shows instead of its text');
    assert.doesNotMatch(page.text, /<\/?\w+>/, 'no rich-text tag shows as text');
    assert.doesNotMatch(page.text, /\{\w+\}/, 'no placeholder is left unfilled');
    for (const section of ['requests', 'deposits', 'notConfirmed', 'cancelling', 'refunds', 'changes', 'offers', 'patchTests', 'rights', 'contact'] as const) {
      assert.ok(page.text.includes(t(`bookingTerms.${section}.title`)), `${section} section`);
    }
    // The owner's late-cancellation / no-show policy line, with its hours from the one constant.
    assert.ok(page.text.includes(t('bookingTerms.cancelling.lateOrNoShow', { hours: DEPOSIT_REFUND_NOTICE_HOURS })));
    assert.ok(page.text.includes(t('bookingTerms.cancelling.confirmed', { cancelHours: ONLINE_CANCEL_NOTICE_HOURS, hours: DEPOSIT_REFUND_NOTICE_HOURS }).replace(/<\/?\w+>/g, '')));
    assert.ok(page.text.includes(t('bookingTerms.cancelling.late', { cancelHours: ONLINE_CANCEL_NOTICE_HOURS })));
    // The late-arrival rule, with its minutes from the one constant.
    assert.ok(page.text.includes(t('bookingTerms.cancelling.lateArrival', { minutes: LATE_ARRIVAL_CANCEL_MINUTES })));
    assert.ok(page.text.includes(t('bookingTerms.rights.body', { cancelHours: ONLINE_CANCEL_NOTICE_HOURS, hours: DEPOSIT_REFUND_NOTICE_HOURS, minutes: LATE_ARRIVAL_CANCEL_MINUTES })), 'your rights agrees with it');
    assert.ok(page.text.includes('0113 496 0000'), 'the salon phone from settings');
    // The offer, discount-code and NHS/student-price terms, five items under their own anchor.
    for (const item of ['oneCode', 'noCombine', 'noCashValue', 'proof', 'withdraw'] as const) {
      assert.ok(page.text.includes(t(`bookingTerms.offers.${item}`)), `offers: ${item}`);
    }
    assert.ok(page.nodes.some((node) => node.type === 'section' && node.props.id === 'offers'), 'the offers section has id="offers"');
    assert.ok(page.text.indexOf(t('bookingTerms.changes.title')) < page.text.indexOf(t('bookingTerms.offers.title')));
    assert.ok(page.text.indexOf(t('bookingTerms.offers.title')) < page.text.indexOf(t('bookingTerms.patchTests.title')), 'between changes and patch tests');
    // The consultation credit rule follows the patch-test paragraph, with its months from the one constant.
    const credit = t('bookingTerms.patchTests.credit', { months: CONSULTATION_CREDIT_MONTHS });
    assert.ok(page.text.includes(credit), 'the consultation credit rule');
    assert.ok(page.text.indexOf(t('bookingTerms.patchTests.body', { hours: PATCH_TEST_MIN_LEAD_HOURS })) < page.text.indexOf(credit), 'after the patch-test paragraph');
    assert.equal(page.metadata.title, t('bookingTerms.meta.title'));

    const links = page.nodes.filter((node) => node.type === 'a').map((node) => node.props.href);
    assert.ok(links.includes('tel:+441134960000'), 'the phone is a tap-to-call link');
    for (const href of ['/appointments', '/contact', '/privacy']) assert.ok(links.includes(href), href);
    assert.ok(!page.nodes.some((node) => node.props.id === 'contact'), 'the site footer already uses id="contact"');
  });
}

test('each language is canonical to itself, with hreflang alternates', async () => {
  const en = (await termsPage('en-GB')).metadata.alternates;
  const zh = (await termsPage('zh-HK')).metadata.alternates;
  assert.equal(en?.canonical, '/booking-terms');
  assert.equal(zh?.canonical, '/zh-hk/booking-terms');
  assert.deepEqual(zh?.languages, { 'en-GB': '/booking-terms', 'zh-HK': '/zh-hk/booking-terms', 'x-default': '/booking-terms' });
});

test('the page is served from the ISR cache, never rendered per request', () => {
  const page = loadPage('en-GB');
  assert.equal(typeof page.revalidate, 'number');
  assert.ok(page.revalidate >= 3600);
  assert.ok(!('dynamic' in page), 'no force-dynamic: crawlers must not reach Neon through this page');
});

test('the periods the terms state are the ones the code enforces', async () => {
  const en = (await termsPage('en-GB')).text;
  assert.ok(en.includes('Last updated: 10 December 2026'));
  assert.ok(en.includes(`at least ${MIN_BOOKING_NOTICE_MINUTES / 60} hours’ notice`));
  assert.ok(en.includes(`at least ${PATCH_TEST_MIN_LEAD_HOURS} hours before your colour appointment`));
  assert.ok(en.includes(`up to ${ONLINE_CANCEL_NOTICE_HOURS} hours before your appointment`));
  assert.ok(en.includes(`If you cancel at least ${DEPOSIT_REFUND_NOTICE_HOURS} hours before it, we refund your deposit in full.`));
  assert.ok(en.includes(`If you cancel less than ${DEPOSIT_REFUND_NOTICE_HOURS} hours before your appointment, or don’t come to it, we keep your deposit.`));
  assert.ok(en.includes('A hold lasts up to 7 days'));
  assert.ok(en.includes(`if you go ahead within ${CONSULTATION_CREDIT_MONTHS} months, we take it off the treatment’s price, once. It isn’t refunded if you decide not to go ahead or miss the consultation.`));

  const zh = (await termsPage('zh-HK')).text;
  assert.ok(zh.includes(`最少提前 ${MIN_BOOKING_NOTICE_MINUTES / 60} 小時`));
  assert.ok(zh.includes(`如你在預約前最少 ${DEPOSIT_REFUND_NOTICE_HOURS} 小時取消，我們會全數退還訂金。`));
  assert.ok(zh.includes('最後更新：2026年12月10日'));
  assert.ok(zh.includes(`最少 ${PATCH_TEST_MIN_LEAD_HOURS} 小時前`));
  assert.ok(zh.includes('最長 7 日'));
  assert.ok(zh.includes(`如你在 ${CONSULTATION_CREDIT_MONTHS} 個月內進行療程，本店會在療程價錢中扣除一次。`));
});

test('the offer terms say what they say, in both languages', async () => {
  const en = (await termsPage('en-GB')).text;
  assert.ok(en.includes('Offers, discount codes and NHS or student prices'));
  for (const sentence of [
    'One discount code per booking.',
    'A discount code can’t be combined with NHS or student prices or with another offer.',
    'Discount codes have no cash value and apply to the listed price.',
    'NHS and student prices, and some offers, need proof of eligibility at your appointment, such as a valid NHS staff ID or student card. Without it, the standard price applies.',
    'We may change or withdraw an offer; a booking already confirmed keeps the price it was confirmed at, as long as any proof of eligibility it needs is shown at your appointment.',
  ]) assert.ok(en.includes(sentence), sentence);

  const zh = (await termsPage('zh-HK')).text;
  assert.ok(zh.includes('優惠、優惠碼及 NHS 或學生價'));
  for (const sentence of ['每次預約只可使用一個優惠碼。', '優惠碼沒有現金價值', '本店可更改或撤回優惠；已確認的預約會維持確認時的價錢，惟如需資格證明，須於到店時出示。']) assert.ok(zh.includes(sentence), sentence);
});

test('the terms state the customer’s rights as the site applies them, and promise nothing it cannot do', async () => {
  const en = (await termsPage('en-GB')).text;
  assert.ok(en.includes('Your rights'));
  assert.ok(en.includes('You can cancel a confirmed booking online up to 24 hours before your appointment, or contact us at any time before your appointment.'));
  // Owner decision 2026-10-18: 48 hours or more ahead, a full refund; later, kept.
  assert.ok(en.includes('If you cancel at least 48 hours before your appointment, we refund your deposit in full. If you cancel later than that, miss your appointment, or are more than 15 minutes late without letting us know, we keep your deposit. We never keep more than the deposit.'));
  assert.doesNotMatch(en, /may keep/, 'the late-cancellation rule is decided: no "may keep"');
  assert.ok(en.includes('Your statutory rights are not affected.'));
  // No claim about cooling-off exemptions (owner's legal advice first), and no
  // partial keep: staff can only refund a whole deposit or keep all of it.
  assert.doesNotMatch(en, /\bcooling|\bexempt|\bhalf\b/i);
  // An unconfirmed request does not go ahead; its hold goes when declined, at the reply deadline (2026-12-10), after its time, or at expiry.
  assert.ok(en.includes('A request we haven’t confirmed doesn’t go ahead, and its hold is released: when we decline it, when we haven’t answered it within 24 hours of you sending it, once its appointment time has passed, or when the hold expires.'));
  assert.ok(en.includes('We confirm or decline online requests within 24 hours of receiving them, nights and weekends included. If we can’t answer in time, your request lapses, we email you, and any hold on your card is released: you are not charged.'));
  assert.doesNotMatch(en, /lapses if we haven’t confirmed it before your appointment time/);

  const zh = (await termsPage('zh-HK')).text;
  assert.ok(zh.includes('你的權利') && zh.includes('你的法定權利不受影響。'));
  // Owner decisions: a no-show's deposit is kept (2026-10-16); so is a cancellation less than 48 hours ahead (2026-10-18).
  assert.ok(zh.includes('如你在預約前不足 48 小時取消，或沒有出席預約，本店會保留你的訂金。'), 'as in English');
  assert.ok(en.includes('If you cancel less than 48 hours before your appointment, or don’t come to it, we keep your deposit.'));
  assert.doesNotMatch(zh, /可能會保留/, 'no "may keep" in Chinese either');
  assert.ok(zh.includes('如你在預約前最少 48 小時取消，本店會全數退還訂金。如你在此之後取消、缺席預約，或遲到超過 15 分鐘而沒有通知本店，本店會保留訂金。'));
  // Owner decision 2026-10-16 (late arrival): more than 15 minutes late without notice is treated as a missed appointment.
  assert.ok(en.includes('If you are more than 15 minutes late and haven’t let us know, we cancel your appointment so that the time can go to another client, and we keep your deposit, as for a missed appointment.'));
  assert.ok(zh.includes('如你遲到超過 15 分鐘而沒有通知本店，本店會取消你的預約，把時段讓給其他客人，並按缺席處理，不退還訂金。如你預計會遲到，請致電本店。'));
  assert.ok(zh.includes('本店未確認的申請不會生效'));
});

test('the footer links the booking terms next to the privacy policy', async () => {
  for (const locale of ['en-GB', 'zh-HK'] as const) {
    const { Footer } = loadServerModule<typeof import('../../components/layout/Layout')>('src/components/layout/Layout.tsx', {
      '@/i18n/server': i18n(locale),
      '@/i18n/link': link,
      '@/app/services/site-settings-service': { getSiteSettings: async () => ({ phone: '0113 496 0000' }) },
      '@/app/services/offers-service': { hasActiveOffers: async () => false },
      '@/components/layout/SocialLinks': () => null,
    });
    const anchors = elements(render(await Footer())).filter((node) => node.type === 'a');
    const hrefs = anchors.map((node) => node.props.href);
    const terms = hrefs.indexOf('/booking-terms');
    assert.ok(terms > 0, `${locale}: the footer links /booking-terms`);
    assert.equal(hrefs[terms - 1], '/privacy', `${locale}: right after the privacy link`);
    assert.equal(text(anchors[terms]), translator(locale, 'common')('footer.bookingTerms'));
  }
});

// Owner decision 2026-12-10: the reply deadline is the salon's setting, read
// from the day-cached settings (no extra query), the default when absent.
test('the booking terms state the salon’s reply deadline from its settings, in both languages', async () => {
  const load = (locale: Locale, settings: Record<string, unknown>) => loadServerModule<typeof import('../../app/[locale]/booking-terms/page')>('src/app/[locale]/booking-terms/page.tsx', {
    '@/app/services/site-settings-service': { getSiteSettings: async () => settings },
    '@/i18n/server': i18n(locale),
    '@/i18n/link': link,
  });
  const en = text(render(await load('en-GB', { phone: '0', pendingResponseHours: 36 }).default()));
  assert.ok(en.includes('within 36 hours of receiving them'));
  assert.ok(en.includes('within 36 hours of you sending it'));
  const zh = text(render(await load('zh-HK', { phone: '0', pendingResponseHours: 48 }).default()));
  assert.ok(zh.includes('48 小時內（包括晚上及週末）確認或拒絕'));
  assert.ok(zh.includes('本店未有在你提交申請後 48 小時內回覆時'));
});

// Customer tiers (owner decisions 2026-12-10): set by the salon only, not
// transferable, how the discount works, never with NHS/student prices.
for (const locale of ['en-GB', 'zh-HK'] as const) {
  test(`the ${locale} booking terms explain customer tiers under their own anchor, after offers`, async () => {
    const t = translator(locale, 'tiers');
    const legal = translator(locale, 'legal');
    const page = await termsPage(locale);
    assert.ok(page.nodes.some((node) => node.type === 'section' && node.props.id === 'tiers'));
    for (const key of ['set', 'vip', 'close', 'noCombine'] as const) assert.ok(page.text.includes(t(`terms.${key}`)), key);
    assert.ok(page.text.indexOf(legal('bookingTerms.offers.title')) < page.text.indexOf(t('terms.title')));
    assert.ok(page.text.indexOf(t('terms.title')) < page.text.indexOf(legal('bookingTerms.patchTests.title')));
  });
}
