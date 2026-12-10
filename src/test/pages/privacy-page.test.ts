import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadServerModule } from '../load-server-module';
import { translator, type Namespace } from '../../i18n/messages';
import { LOCALE_COOKIE, type Locale } from '../../i18n/config';
import { SESSION_HINT_COOKIE } from '../../app/lib/session-hint';
import { LOGIN_DEVICE_COOKIE } from '../../app/lib/login-device';
import { GOOGLE_OAUTH_STATE_COOKIE } from '../../app/lib/google-oauth';
import { ADMIN_SESSION_SECONDS, CUSTOMER_SESSION_SECONDS } from '../../app/lib/session-policy';
import { EMAIL_VERIFICATION_TTL_HOURS } from '../../app/lib/email-verification';
import { RESET_TOKEN_TTL_MS } from '../../app/lib/password-reset';
import { UNSUBSCRIBE_TOKEN_TTL_DAYS } from '../../app/lib/unsubscribe-token';
import { EMAIL_SEND_DAILY_POLICY } from '../../app/lib/rate-limit';
import { LATE_ARRIVAL_CANCEL_MINUTES } from '../../app/lib/booking-constants';
import { GOOGLE_RETENTION_MONTHS } from '../../app/services/google-calendar-push';
import { GOOGLE_DIARY_RETENTION_DAYS } from '../../app/services/google-diary-classify';
import { TREATMENT_MEDIA_RETENTION_MONTHS } from '../../app/services/treatment-media-purge';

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

async function privacyPage(locale: Locale) {
  const page = loadServerModule<typeof import('../../app/[locale]/privacy/page')>('src/app/[locale]/privacy/page.tsx', {
    '@/app/services/site-settings-service': { getSiteSettings: async () => ({ phone: '0113 496 0000' }) },
    '@/i18n/server': { getLocale: async () => locale, getT: async (namespace: Namespace) => translator(locale, namespace) },
    '@/i18n/link': (props: Record<string, unknown>) => ({ type: 'a', props }),
  });
  const tree = render(await page.default());
  return { nodes: elements(tree), text: text(tree), metadata: await page.generateMetadata() };
}

for (const locale of ['en-GB', 'zh-HK'] as const) {
  test(`the ${locale} privacy notice renders every section, with nothing missing`, async () => {
    const t = translator(locale, 'legal');
    const page = await privacyPage(locale);
    assert.doesNotMatch(page.text, /privacy\.[a-zA-Z]+\./, 'no message key shows instead of its text');
    assert.doesNotMatch(page.text, /<\/?\w+>/, 'no rich-text tag shows as text');
    for (const section of ['who', 'collect', 'use', 'share', 'transfers', 'retention', 'rights', 'contact', 'cookies', 'automated', 'changes'] as const) {
      assert.ok(page.text.includes(t(`privacy.${section}.title`)), `${section} section`);
    }
    assert.ok(page.text.includes('0113 496 0000'), 'the salon phone from settings');
    assert.equal(page.metadata.title, t('privacy.meta.title'));

    const links = page.nodes.filter((node) => node.type === 'a').map((node) => node.props.href);
    assert.ok(links.includes('/contact'));
    assert.ok(links.includes('/unsubscribe'));
    assert.ok(links.includes('/booking-terms'));
    assert.ok(links.includes('https://ico.org.uk/make-a-complaint/'));
    assert.ok(page.text.includes('0303 123 1113'), 'the ICO helpline');
    assert.ok(!page.nodes.some((node) => node.props.id === 'contact'), 'the site footer already uses id="contact"');
  });
}

test('online deposits are covered: what is kept, why, who processes the card and for how long', async () => {
  for (const locale of ['en-GB', 'zh-HK'] as const) {
    const t = translator(locale, 'legal');
    const { text: body } = await privacyPage(locale);
    const plain = (key: Parameters<typeof t>[0]) => t(key).replace(/<\/?\w+>/g, '');
    for (const key of ['privacy.collect.payments', 'privacy.use.payments', 'privacy.share.square', 'privacy.retention.payments', 'privacy.cookies.square'] as const) {
      assert.ok(body.includes(plain(key)), `${locale}: ${key}`);
    }
    assert.ok(plain('privacy.transfers.body').includes('Square'), `${locale}: Square among the international transfers`);
  }
  const en = (await privacyPage('en-GB')).text;
  assert.ok(en.includes('we never see or store your card number'));
  assert.ok(en.includes('up to 6 years after the payment'));
});

test('Square is described as an independent controller, not a processor acting for the salon', async () => {
  const en = (await privacyPage('en-GB')).text;
  assert.ok(en.includes('Square handles card payments and its fraud checks as an independent controller, under its own privacy notice — not on our behalf.'));
  // The other providers still act for the salon.
  assert.ok(en.includes('We share it only with these service providers. Unless we say otherwise below, they handle it on our behalf and under our instructions:'));
  const zh = (await privacyPage('zh-HK')).text;
  assert.ok(zh.includes('Square 以獨立控制者（independent controller）身分') && zh.includes('並非代表本店處理'));
  assert.ok(zh.includes('除下文另有說明外，他們代表我們並按我們的指示處理'));
});

// Late-arrival final review M8: arrival times are recorded, and the rule can cancel a booking.
test('the bookings line says arrivals are recorded and a booking can be cancelled for lateness', async () => {
  const en = (await privacyPage('en-GB')).text;
  assert.ok(en.includes(`We also record when you arrive for your appointment: if you are more than ${LATE_ARRIVAL_CANCEL_MINUTES} minutes late without letting us know, your booking can be cancelled automatically, as our booking terms explain.`));
  const zh = (await privacyPage('zh-HK')).text;
  assert.ok(zh.includes(`我們亦會記錄你到達本店的時間：如你遲到超過 ${LATE_ARRIVAL_CANCEL_MINUTES} 分鐘而沒有通知本店，你的預約可能會被自動取消`));
  for (const body of [en, zh]) assert.doesNotMatch(body, /\{minutes\}/);
});

// The late-arrival rule is the one automated decision the notice must own up to.
test('the automated-decisions section describes the late-arrival cancellation', async () => {
  const en = (await privacyPage('en-GB')).text;
  assert.ok(en.includes('We do not profile you. One booking decision can be made automatically: while our late-arrival rule is switched on'));
  assert.ok(en.includes(`if you have not been marked as arrived ${LATE_ARRIVAL_CANCEL_MINUTES} minutes after your appointment starts`));
  assert.ok(en.includes('keeps your deposit. Our staff record arrivals, can reverse such a cancellation within 24 hours'));
  assert.doesNotMatch(en, /do not make decisions about you by automated means alone/);
  const zh = (await privacyPage('zh-HK')).text;
  assert.ok(zh.includes(`預約開始 ${LATE_ARRIVAL_CANCEL_MINUTES} 分鐘後，你仍未被記錄為已到達`));
  assert.ok(zh.includes('員工可在 24 小時內撤銷這類取消'));
  assert.doesNotMatch(zh, /不會只靠自動化方式/);
  for (const body of [en, zh]) assert.doesNotMatch(body, /\{minutes\}/);
});

test('the notice names every cookie the code sets for visitors', async () => {
  for (const locale of ['en-GB', 'zh-HK'] as const) {
    const { text: body } = await privacyPage(locale);
    for (const name of ['session', SESSION_HINT_COOKIE, LOGIN_DEVICE_COOKIE, GOOGLE_OAUTH_STATE_COOKIE, LOCALE_COOKIE]) {
      assert.ok(body.includes(name), `${locale}: ${name}`);
    }
  }
});

test('the periods the notice states are the ones the code enforces', async () => {
  const en = (await privacyPage('en-GB')).text;
  assert.ok(en.includes('Last updated: 10 December 2026'));
  assert.ok(en.includes(`email confirmation after ${EMAIL_VERIFICATION_TTL_HOURS} hours`));
  assert.ok(en.includes(`password reset after ${RESET_TOKEN_TTL_MS / 3_600_000} hour`));
  assert.ok(en.includes(`unsubscribe after ${UNSUBSCRIBE_TOKEN_TTL_DAYS} days`));
  assert.ok(en.includes(`Up to ${CUSTOMER_SESSION_SECONDS / 86_400} days (${ADMIN_SESSION_SECONDS / 3_600} hours for staff)`));
  // Upstash keeps a sliding-window key for up to twice its window: the longest
  // client-address window (the daily email budget) is gone within 2 days.
  assert.ok(en.includes(`within ${(EMAIL_SEND_DAILY_POLICY.windowSeconds * 2) / 86_400} days`));

  const zh = (await privacyPage('zh-HK')).text;
  assert.ok(zh.includes('最後更新：2026年12月10日'));
  assert.ok(zh.includes(`電郵確認連結為 ${EMAIL_VERIFICATION_TTL_HOURS} 小時`));
  assert.ok(zh.includes(`重設密碼連結為 ${RESET_TOKEN_TTL_MS / 3_600_000} 小時`));
  assert.ok(zh.includes(`取消訂閱連結為 ${UNSUBSCRIBE_TOKEN_TTL_DAYS} 日`));
  assert.ok(zh.includes(`最長 ${CUSTOMER_SESSION_SECONDS / 86_400} 日（員工為 ${ADMIN_SESSION_SECONDS / 3_600} 小時）`));
  assert.ok(zh.includes(`於 ${(EMAIL_SEND_DAILY_POLICY.windowSeconds * 2) / 86_400} 日內自動刪除`));
});

// Google Calendar two-way sync: the salon's diary is a Google-hosted copy of customer details.
test('the notice names Google Calendar as the appointment diary and says how long its copies live', async () => {
  const en = (await privacyPage('en-GB')).text;
  assert.ok(en.includes('Google Calendar as the salon’s appointment diary'));
  assert.ok(en.includes('it holds your name, phone number, booking details and the notes our staff add to your booking'));
  assert.ok(en.includes('can also stop those times being offered for online booking'));
  // The period is the one the push enforces (services/google-calendar-push.ts deletes the copies).
  assert.ok(en.includes(`Copies in the salon’s Google Calendar: up to ${GOOGLE_RETENTION_MONTHS} months after the appointment, then deleted.`));
  const zh = (await privacyPage('zh-HK')).text;
  assert.ok(zh.includes('本店亦使用由 Google 代為託管的 Google 日曆（Google Calendar）作為預約記事簿'));
  assert.ok(zh.includes(`預約日期後最多保存 ${GOOGLE_RETENTION_MONTHS} 個月，其後刪除`));
  // Google keeps a deleted event in its bin for about 30 days: the notice must not promise less.
  assert.ok(en.includes('A deleted copy can stay in Google Calendar’s bin for up to about 30 days before Google removes it.'));
  assert.ok(zh.includes('已刪除的副本可能會在 Google 日曆的垃圾桶內保留約 30 日，之後才由 Google 移除。'));
  for (const body of [en, zh]) {
    const stated = [...body.matchAll(/(\d+) (?:months after the appointment|個月，其後刪除)/g)].map((match) => Number(match[1]));
    assert.deepEqual(stated, [GOOGLE_RETENTION_MONTHS], 'one Google retention period, the enforced one');
  }
});

// Google diary mirror: the website keeps a staff-only copy of the diary's titles for 30 days.
test('the notice says the website keeps a copy of the salon diary, for whom and how long', async () => {
  const en = (await privacyPage('en-GB')).text;
  assert.ok(en.includes('so our staff see it in one place and online booking does not clash with it'));
  assert.ok(en.includes(`deleted ${GOOGLE_DIARY_RETENTION_DAYS} days after the entry ends`));
  const zh = (await privacyPage('zh-HK')).text;
  assert.ok(zh.includes(`於記錄結束後 ${GOOGLE_DIARY_RETENTION_DAYS} 日刪除`));
});

// Owner decision 2026-10-18 ("short version"): no booking-request or
// reschedule-request acknowledgement and no review invitation is emailed
// (RETIRED_CUSTOMER_EMAIL_KINDS), so the notice no longer claims either.
test('the emails line lists only what is sent, and there is no review-invitation purpose', async () => {
  const en = (await privacyPage('en-GB')).text;
  assert.ok(en.includes('Emails we send you: booking confirmations, reminders, changes of time, cancellations, and replies when we cannot confirm a request or a change of time, and whether each one was delivered.'));
  assert.doesNotMatch(en, /review invitation|To ask how your visit went|booking requests, confirmations/);
  const zh = (await privacyPage('zh-HK')).text;
  assert.ok(zh.includes('我們發給你的電郵：預約確認、提醒、改期、取消，和本店未能確認你的預約申請或改期要求時的通知，以及每封電郵是否成功送達。'));
  assert.doesNotMatch(zh, /評價邀請|了解你對服務的意見/);
});

// Customer tiers (owner decisions 2026-12-10): what is recorded, and the basis.
for (const locale of ['en-GB', 'zh-HK'] as const) {
  test(`the ${locale} privacy notice says how a customer tier is recorded`, async () => {
    const page = await privacyPage(locale);
    const tierUse = translator(locale, 'tiers')('privacy.use').replace(/<\/?\w+>/g, '');
    assert.ok(page.text.includes(tierUse), page.text.slice(0, 200));
  });
}
// Plan §4 (owner decision 2026-12-10): treatment photos and videos, with consent, staff only.
test('the notice covers treatment records, photos and videos: consent, staff only, EU storage, 2 years after the last visit, erased on request', async () => {
  assert.equal(TREATMENT_MEDIA_RETENTION_MONTHS / 12, 2);
  const en = (await privacyPage('en-GB')).text;
  assert.ok(en.includes('With your consent, they may also take photos or short videos of your hair'));
  assert.ok(en.includes('Only our staff can see them'));
  assert.ok(en.includes('a private storage space in the European Union (R2)'));
  assert.ok(en.includes(`up to ${TREATMENT_MEDIA_RETENTION_MONTHS / 12} years after your last visit, then deleted automatically`));
  assert.ok(en.includes('If you ask us to delete your account, or to delete them sooner, we delete them straight away.'));
  const zh = (await privacyPage('zh-HK')).text;
  assert.ok(zh.includes('在你同意的情況下'));
  assert.ok(zh.includes(`最多保存至你最後一次到訪後 ${TREATMENT_MEDIA_RETENTION_MONTHS / 12} 年`));
  assert.ok(zh.includes('只有本店員工可以查看'));
});
