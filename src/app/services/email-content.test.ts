import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translator } from '../../i18n/messages';
import { appointmentCalendarFile, appointmentEmailContent, calendarMethodFor, describeEmailPrice, emailVerificationContent, isSalonEmailKind, marketingUnsubscribeContent, passwordResetContent, renderPlainText, toEmailAppointment, type EmailAppointment } from './email-content';

const appointment: EmailAppointment = {
  id: 'appointment-ABCDEFGH',
  date: new Date('2026-08-01T09:30:00.000Z'), // 10:30 London (BST)
  user: { email: 'chan@example.com', name: '陳大文', phone: '07000 000000' },
  stylist: { name: 'Ivan' },
  service: { name: '長髮洗剪吹', duration: 85 },
  price: { known: true, amountPence: 4500, priceType: 'NHS', vatDisplay: 'EXCLUDED', priceNature: 'LISTED' },
  notes: 'Please use the quiet chair',
};

test('Chinese customer mail: subject, date, price wording and a /zh-hk link', () => {
  const content = appointmentEmailContent('CONFIRMATION', appointment, 'zh-HK');
  assert.match(content.subject, /預約已確認/);
  assert.equal(content.greeting, '陳大文你好：');
  const text = renderPlainText(content);
  assert.match(text, /2026年8月1日/);
  assert.match(text, /10:30/, 'salon time in Europe/London, whatever the language');
  assert.match(text, /£45\.00 · NHS 價 · 未含 VAT/);
  assert.match(content.cta!.href, /\/zh-hk\/appointments$/);
});

test('English mail keeps English wording and the unprefixed link', () => {
  const content = appointmentEmailContent('REQUEST_RECEIVED', { ...appointment, user: { email: 'a@example.com', name: 'Ada' } }, 'en-GB', { salonPhone: '07831 830898' });
  assert.equal(content.subject, 'We’ve received your booking request — Harbour Hair Salon');
  assert.match(content.cta!.href, /\.co\.uk\/appointments$|\/appointments$/);
  assert.doesNotMatch(content.cta!.href, /zh-hk/);
  assert.match(renderPlainText(content), /Call the salon on 07831 830898/);
});

test('an unknown historical price is never shown as an amount', () => {
  assert.equal(describeEmailPrice({ known: false }, 'en-GB'), 'Not recorded — please ask the salon');
  assert.equal(describeEmailPrice({ known: false }, 'zh-HK'), '未有記錄——請向本店查詢');
  // Legacy callers that pass a plain number keep that amount and gain no NHS/VAT claim.
  const legacy = toEmailAppointment({ ...appointment, price: undefined, service: { name: 'Cut', duration: 30, price: 48 } });
  assert.equal(describeEmailPrice(legacy.price, 'en-GB'), '£48.00');
});

test('the salon alert is Cantonese by default copy and keeps customer data raw', () => {
  const content = appointmentEmailContent('SALON_ALERT', appointment, 'zh-HK');
  const text = renderPlainText(content);
  assert.match(content.subject, /新預約申請/);
  assert.match(text, /陳大文/);
  assert.match(text, /chan@example\.com/);
  assert.match(text, /Please use the quiet chair/, 'notes are never translated or rewritten');
  assert.match(content.cta!.href, /\/zh-hk\/admin$/);
});

test('password reset mail links to the reset page in the requesting language', () => {
  const zh = passwordResetContent('tok en', 60, 'zh-HK');
  assert.match(zh.cta!.href, /\/zh-hk\/auth\/reset-password\?token=tok%20en$/);
  assert.match(renderPlainText(zh), /60 分鐘/);
  const en = passwordResetContent('abc', 60, 'en-GB');
  assert.match(en.cta!.href, /\/auth\/reset-password\?token=abc$/);
  assert.doesNotMatch(en.cta!.href, /zh-hk/);
});

// Anyone can register an address they do not own and type a "name" such as
// "Your account is locked, call 0900…". The verification and reset emails go
// to that address from our domain, so they must not carry the name at all.
test('account emails greet neutrally and never take the account name', () => {
  const neutral = { 'en-GB': 'Hi there,', 'zh-HK': '你好：' } as const;
  for (const locale of ['en-GB', 'zh-HK'] as const) {
    const verify = emailVerificationContent('tok', 24, locale);
    assert.equal(verify.greeting, neutral[locale]);
    // Straight to the confirm page, in the mail's language: opening it changes nothing.
    assert.match(verify.cta!.href, /\/auth\/verify-email\/confirm\?token=tok$/);
    assert.equal(verify.cta!.href.includes('/zh-hk/'), locale === 'zh-HK');
    assert.equal(passwordResetContent('tok', 60, locale).greeting, neutral[locale]);
  }
  assert.equal(emailVerificationContent.length, 3, 'no user/name parameter');
  assert.equal(passwordResetContent.length, 3, 'no user/name parameter');
});

test('the unsubscribe confirmation carries its link and says nothing changes without it', () => {
  const href = 'https://www.harbourhair.co.uk/zh-hk/unsubscribe?token=abc.def';
  const zh = marketingUnsubscribeContent(href, 30, 'zh-HK');
  assert.equal(zh.cta?.href, href);
  assert.match(renderPlainText(zh), /30 日內有效/);
  const en = marketingUnsubscribeContent('https://example.test/unsubscribe?token=x', 30, 'en-GB');
  assert.match(en.subject, /unsubscribe/i);
  assert.match(renderPlainText(en), /ignore this email — nothing will change/);
});

const requestAppointment = {
  id: 'appointment-abcdefgh', date: new Date('2099-09-14T12:00:00Z'), notes: null,
  user: { name: 'Amy', email: 'amy@example.test', phone: '07000 000000' },
  stylist: { name: 'Ivan' },
  service: { name: 'Cut & Blow-dry', duration: 60 },
  price: { known: false } as const,
};
const requestedDate = new Date('2099-09-15T09:00:00Z');

for (const locale of ['en-GB', 'zh-HK'] as const) {
  test(`reschedule-request emails show the current and requested times (${locale})`, () => {
    for (const kind of ['RESCHEDULE_REQUEST_RECEIVED', 'SALON_RESCHEDULE_ALERT', 'RESCHEDULE_DECLINED', 'RESCHEDULE_LAPSED'] as const) {
      const content = appointmentEmailContent(kind, requestAppointment, locale, { requestedDate });
      const text = JSON.stringify(content);
      assert.ok(content.subject.length > 0, kind);
      assert.match(text, /14/, `${kind} names the current date`);
      assert.match(text, /15/, `${kind} names the requested date`);
      assert.equal(content.greeting === null, kind === 'SALON_RESCHEDULE_ALERT', `${kind}: only staff mail has no greeting`);
    }
  });
}

test('the salon reschedule alert carries the customer contact details and links to the admin board', () => {
  const content = appointmentEmailContent('SALON_RESCHEDULE_ALERT', requestAppointment, 'en-GB', { requestedDate });
  const values = content.details.map((detail) => detail.value);
  assert.ok(values.includes('Amy'));
  assert.ok(values.includes('amy@example.test'));
  assert.ok(values.includes('07000 000000'));
  assert.match(content.cta?.href ?? '', /\/admin$/);
});

test('reschedule-request emails refuse to render without the requested date', () => {
  assert.throws(() => appointmentEmailContent('RESCHEDULE_DECLINED', requestAppointment, 'en-GB', {}), /requested date/);
});

test('both salon alert kinds are staff mail', () => {
  assert.equal(isSalonEmailKind('SALON_ALERT'), true);
  assert.equal(isSalonEmailKind('SALON_RESCHEDULE_ALERT'), true);
  assert.equal(isSalonEmailKind('RESCHEDULE_DECLINED'), false);
});

// A declined or lapsed request is about finding ANOTHER time, not an earlier
// one, so it must not reuse the new-booking "Need it sooner?" callout.
const anotherTimeCallout = {
  'en-GB': { title: 'Want a different time?', body: 'Call the salon on 07831 830898 and we’ll find one with you.' },
  'zh-HK': { title: '想另約時間？', body: '請致電本店 07831 830898，我們會與你另約時間。' },
} as const;

for (const locale of ['en-GB', 'zh-HK'] as const) {
  test(`declined and lapsed request emails give the salon phone when it is known (${locale})`, () => {
    for (const kind of ['RESCHEDULE_DECLINED', 'RESCHEDULE_LAPSED'] as const) {
      const withPhone = appointmentEmailContent(kind, requestAppointment, locale, { requestedDate, salonPhone: '07831 830898' });
      assert.deepEqual(withPhone.callout, anotherTimeCallout[locale], kind);
      assert.match(renderPlainText(withPhone), /07831 830898/, `${kind} plain text carries the phone`);
      assert.equal(appointmentEmailContent(kind, requestAppointment, locale, { requestedDate }).callout, undefined, `${kind}: no phone, no callout`);
    }
  });
}

test('a staff move that closed an open request says what happened to the request', () => {
  const moved = { ...requestAppointment, date: new Date('2099-09-12T13:00:00Z') };
  const other = new Date('2099-09-20T09:00:00Z');
  const replaced = appointmentEmailContent('RESCHEDULE', moved, 'en-GB', { oldDate: requestedDate, requestedDate: other });
  assert.match(replaced.footnotes[0], /^Your request to move to .+ is now closed: the salon has arranged the time above instead\.$/);
  assert.match(renderPlainText(replaced), /Your request to move to/);
  const matched = appointmentEmailContent('RESCHEDULE', moved, 'en-GB', { oldDate: requestedDate, requestedDate: moved.date });
  assert.equal(matched.footnotes[0], 'This is the new time you asked for.');
  const zh = appointmentEmailContent('RESCHEDULE', moved, 'zh-HK', { oldDate: requestedDate, requestedDate: other });
  assert.match(zh.footnotes[0], /^你改至.+的申請已經結束：本店已為你安排以上時間。$/);
  assert.equal(appointmentEmailContent('RESCHEDULE', moved, 'zh-HK', { oldDate: requestedDate, requestedDate: moved.date }).footnotes[0], '這是你申請的新時間。');
});

test('booking emails offer a new-time request, not a direct reschedule, from My Bookings', () => {
  const en = { reschedule: 'You can cancel, or request a new time, from My Bookings up to 24 hours before your appointment.' };
  const zh = { reschedule: '你可於預約前 24 小時或之前，在「我的預約」取消或申請改期。' };
  // The booking footnote comes first; the calendar notes follow it.
  assert.equal(appointmentEmailContent('RESCHEDULE', requestAppointment, 'en-GB', { oldDate: requestedDate }).footnotes[0], en.reschedule);
  assert.equal(appointmentEmailContent('RESCHEDULE', requestAppointment, 'zh-HK', { oldDate: requestedDate }).footnotes[0], zh.reschedule);
  for (const kind of ['CONFIRMATION', 'REMINDER'] as const) {
    const english = appointmentEmailContent(kind, requestAppointment, 'en-GB').footnotes.join(' ');
    assert.match(english, /You can cancel, or request a new time, from My Bookings up to 24 hours before your appointment\./, kind);
    assert.doesNotMatch(english, /reschedule|Changes are possible/, kind);
    const chinese = appointmentEmailContent(kind, requestAppointment, 'zh-HK').footnotes.join(' ');
    assert.match(chinese, /你可於預約前 24 小時或之前，在「我的預約」取消或申請改期。/, kind);
  }
});

test('every customer mail, the confirmation included, uses the monochrome palette', () => {
  for (const kind of ['CONFIRMATION', 'REQUEST_RECEIVED', 'REMINDER', 'CANCELLATION'] as const) {
    assert.equal(appointmentEmailContent(kind, appointment, 'en-GB', { salonPhone: '07831 830898' }).palette, 'ink', kind);
  }
});

// "Add to Google Calendar" + an attached .ics, for confirmed times only. The
// request appointment is 13:00 BST (12:00Z) on 14 Sep 2099, for 60 minutes.
const calendarText = {
  'en-GB': {
    label: 'Add to Google Calendar',
    title: 'Cut & Blow-dry at Harbour Hair Salon',
    details: 'Stylist: Ivan\nView or change your booking: https://www.harbourhair.co.uk/appointments',
    attached: 'A calendar file (.ics) is attached: open it to add this appointment to Apple Calendar, Outlook or another calendar app.',
    moved: 'If you saved the previous time in your calendar, please delete it and add the new time.',
    cancelled: 'If you added this appointment to your calendar, please delete it — opening the attached file (.ics) may do this for you.',
  },
  'zh-HK': {
    label: '加入 Google 日曆',
    title: 'Cut & Blow-dry｜Harbour Hair Salon',
    details: '髮型師：Ivan\n查看或更改預約：https://www.harbourhair.co.uk/zh-hk/appointments',
    attached: '此電郵附有日曆檔案（.ics），開啟後即可將預約加入 Apple 日曆、Outlook 或其他日曆應用程式。',
    moved: '如你已將原定時間加入日曆，請刪除該項目，再加入新的時間。',
    cancelled: '如你已將此預約加入日曆，請將其刪除——開啟附上的檔案（.ics）或可自動為你刪除。',
  },
} as const;

for (const locale of ['en-GB', 'zh-HK'] as const) {
  const words = calendarText[locale];

  test(`confirmed-time emails offer Add to Google Calendar and mention the attached file (${locale})`, () => {
    for (const kind of ['CONFIRMATION', 'RESCHEDULE', 'REMINDER'] as const) {
      const content = appointmentEmailContent(kind, requestAppointment, locale, { oldDate: requestedDate, sequence: 2 });
      assert.equal(content.links?.length, 1, kind);
      assert.equal(content.links![0].label, words.label);
      const link = new URL(content.links![0].href);
      assert.equal(`${link.origin}${link.pathname}`, 'https://calendar.google.com/calendar/render');
      assert.equal(link.searchParams.get('action'), 'TEMPLATE');
      assert.equal(link.searchParams.get('text'), words.title);
      assert.equal(link.searchParams.get('dates'), '20990914T120000Z/20990914T130000Z');
      assert.equal(link.searchParams.get('details'), words.details);
      assert.equal(link.searchParams.get('location'), 'Upper Floor, Unit 15 Central Arcade, Central Rd, Leeds LS1 6DX');
      assert.equal(content.footnotes.at(-1), words.attached, kind);
      assert.match(renderPlainText(content), new RegExp(`${words.label}: https://calendar\\.google\\.com/calendar/render\\?action=TEMPLATE&`), `${kind} plain text`);
    }
    assert.ok(appointmentEmailContent('RESCHEDULE', requestAppointment, locale, { oldDate: requestedDate }).footnotes.includes(words.moved), 'a moved booking asks to replace the old entry');
    assert.ok(!appointmentEmailContent('CONFIRMATION', requestAppointment, locale).footnotes.includes(words.moved));
  });

  test(`a cancellation asks the customer to remove the entry, with no add link (${locale})`, () => {
    const content = appointmentEmailContent('CANCELLATION', requestAppointment, locale, { sequence: 3 });
    assert.equal(content.links, undefined);
    assert.ok(content.footnotes.includes(words.cancelled));
  });
}

// A request nobody confirmed was never offered to the customer's calendar, so
// cancelling it (a staff decline, or the customer withdrawing it) has no entry
// to remove: no CANCEL file, no "remove it from your calendar" note.
test('cancelling a request that was never confirmed carries no calendar file and no calendar note', () => {
  for (const locale of ['en-GB', 'zh-HK'] as const) {
    const content = appointmentEmailContent('CANCELLATION', requestAppointment, locale, { sequence: 1, wasConfirmed: false });
    assert.ok(!content.footnotes.includes(calendarText[locale].cancelled), locale);
    assert.ok(!content.footnotes.some((note) => /\.ics/.test(note)), locale);
    assert.equal(content.links, undefined);
    assert.equal(content.footnotes.length, 1, 'only the cancellation footnote');
    assert.equal(appointmentCalendarFile('CANCELLATION', requestAppointment, locale, { sequence: 1, wasConfirmed: false }), null, locale);
  }
  assert.equal(calendarMethodFor('CANCELLATION', { wasConfirmed: false }), null);
});

// Mail queued before `wasConfirmed` was recorded has none: it was a confirmed
// booking's cancellation in the common case, so it keeps its file and note.
test('a confirmed booking’s cancellation, or one queued before the flag existed, still removes the calendar entry', () => {
  for (const wasConfirmed of [true, undefined]) {
    assert.equal(calendarMethodFor('CANCELLATION', { wasConfirmed }), 'CANCEL', String(wasConfirmed));
    assert.equal(appointmentCalendarFile('CANCELLATION', requestAppointment, 'en-GB', { sequence: 3, wasConfirmed })?.method, 'CANCEL');
    assert.ok(appointmentEmailContent('CANCELLATION', requestAppointment, 'en-GB', { sequence: 3, wasConfirmed }).footnotes.includes(calendarText['en-GB'].cancelled));
  }
  assert.equal(calendarMethodFor('CANCELLATION'), 'CANCEL');
  assert.equal(calendarMethodFor('CONFIRMATION', { wasConfirmed: false }), 'PUBLISH', 'the flag is about cancellations only');
});

test('the attached file names the organizer it is given, and none otherwise', () => {
  const organizer = { name: 'Harbour Hair Salon', email: 'hello@harbourhair.co.uk' };
  for (const kind of ['CONFIRMATION', 'RESCHEDULE', 'REMINDER', 'CANCELLATION', 'LATE_CANCELLED'] as const) {
    const file = appointmentCalendarFile(kind, requestAppointment, 'en-GB', { oldDate: requestedDate, sequence: 2 }, organizer)!;
    assert.match(file.ics.replace(/\r\n /g, ''), /\r\nORGANIZER;CN="Harbour Hair Salon":mailto:hello@harbourhair\.co\.uk\r\n/, kind);
    assert.doesNotMatch(appointmentCalendarFile(kind, requestAppointment, 'en-GB', { oldDate: requestedDate, sequence: 2 })!.ics, /ORGANIZER/, kind);
  }
});

test('requests, staff alerts and the review request never offer a calendar entry', () => {
  for (const kind of ['REQUEST_RECEIVED', 'SALON_ALERT', 'RESCHEDULE_REQUEST_RECEIVED', 'SALON_RESCHEDULE_ALERT', 'RESCHEDULE_DECLINED', 'RESCHEDULE_LAPSED', 'REVIEW_REQUEST'] as const) {
    const content = appointmentEmailContent(kind, requestAppointment, 'en-GB', { requestedDate, salonPhone: '07831 830898', sequence: 1 });
    assert.equal(content.links, undefined, kind);
    assert.ok(!JSON.stringify(content).includes('calendar.google.com'), kind);
    assert.ok(!content.footnotes.some((note) => /\.ics/.test(note)), kind);
    assert.equal(appointmentCalendarFile(kind, requestAppointment, 'en-GB', { requestedDate }), null, kind);
  }
});

test('the attached file: PUBLISH with the queued SEQUENCE for confirmed times, CANCEL with the same UID for a cancellation', () => {
  const now = new Date('2099-09-10T08:00:00Z');
  for (const kind of ['CONFIRMATION', 'RESCHEDULE', 'REMINDER'] as const) {
    const file = appointmentCalendarFile(kind, requestAppointment, 'en-GB', { oldDate: requestedDate, sequence: 2, now })!;
    assert.equal(file.method, 'PUBLISH', kind);
    assert.equal(file.filename, 'harbour-hair-2099-09-14.ics');
    const ics = file.ics.replace(/\r\n /g, '');
    assert.match(ics, /\r\nMETHOD:PUBLISH\r\n/);
    assert.match(ics, /\r\nSTATUS:CONFIRMED\r\n/);
    assert.match(ics, /\r\nSEQUENCE:2\r\n/);
    assert.match(ics, /\r\nUID:appointment-appointment-abcdefgh@harbourhair\.co\.uk\r\n/);
    assert.match(ics, /\r\nDTSTAMP:20990910T080000Z\r\n/);
    assert.match(ics, /\r\nDTSTART:20990914T120000Z\r\nDTEND:20990914T130000Z\r\n/);
    assert.match(ics, /\r\nSUMMARY:Cut & Blow-dry at Harbour Hair Salon\r\n/);
  }
  const cancel = appointmentCalendarFile('CANCELLATION', requestAppointment, 'zh-HK', { sequence: 3, now })!;
  assert.equal(cancel.method, 'CANCEL');
  const ics = cancel.ics.replace(/\r\n /g, '');
  assert.match(ics, /\r\nMETHOD:CANCEL\r\n/);
  assert.match(ics, /\r\nSTATUS:CANCELLED\r\n/);
  assert.match(ics, /\r\nSEQUENCE:3\r\n/);
  assert.match(ics, /\r\nUID:appointment-appointment-abcdefgh@harbourhair\.co\.uk\r\n/);
  assert.match(ics, /\r\nSUMMARY:Cut & Blow-dry｜Harbour Hair Salon\r\n/, 'in the language of the email');
});

// A request that holds a card deposit (services/payment-attempts.ts): the
// receipt says how much is held, that it is only taken if the salon confirms,
// and that the rest — not the whole price — is paid in the salon.
const depositWording = {
  'en-GB': {
    row: { label: 'Deposit', value: '£12.50 held on your card — not taken yet' },
    hold: 'We’ve placed a £12.50 hold on your card. It is only taken if we confirm your booking; if we can’t, the hold is released.',
    rest: 'You can withdraw this request at any time from My Bookings. The rest of the price is due at the salon; cash and card are accepted.',
    whole: 'You can withdraw this request at any time from My Bookings. Payment is due at the salon; cash and card are accepted.',
  },
  'zh-HK': {
    row: { label: '訂金', value: '已在你的信用卡預留 £12.50，尚未扣款' },
    hold: '我們已在你的信用卡預留 £12.50 訂金。只有在本店確認你的預約後才會扣款；如未能確認，預留款項會被解除。',
    rest: '你可隨時在「我的預約」撤回此申請。餘款於店內繳付，接受現金及信用卡。',
    whole: '你可隨時在「我的預約」撤回此申請。費用於店內繳付，接受現金及信用卡。',
  },
} as const;

for (const locale of ['en-GB', 'zh-HK'] as const) {
  test(`the request receipt mentions a held deposit (${locale})`, () => {
    const words = depositWording[locale];
    const content = appointmentEmailContent('REQUEST_RECEIVED', { ...requestAppointment, deposit: { amountPence: 1250, status: 'AUTHORIZED' } }, locale, { salonPhone: '07831 830898' });
    assert.deepEqual(content.details.at(-1), words.row);
    assert.deepEqual(content.footnotes, [words.hold, words.rest]);
    const text = renderPlainText(content);
    assert.ok(text.includes(words.hold), 'the plain-text part says it too');
    assert.ok(text.includes(`${words.row.label}: ${words.row.value}`));
  });

  test(`without a held deposit the receipt is unchanged (${locale})`, () => {
    const words = depositWording[locale];
    const plain = appointmentEmailContent('REQUEST_RECEIVED', requestAppointment, locale);
    for (const deposit of [undefined, null, { amountPence: 1250, status: 'VOIDED' }, { amountPence: 0, status: 'AUTHORIZED' }]) {
      const content = appointmentEmailContent('REQUEST_RECEIVED', { ...requestAppointment, deposit }, locale);
      assert.deepEqual(content, plain, JSON.stringify(deposit));
      assert.deepEqual(content.footnotes, [words.whole]);
      assert.ok(!content.details.some((detail) => detail.label === words.row.label));
    }
  });
}

test('a hold alone changes no other mail: only a taken deposit or a queued outcome does', () => {
  const held = { ...requestAppointment, deposit: { amountPence: 1250, status: 'AUTHORIZED' } };
  for (const kind of ['SALON_ALERT', 'CONFIRMATION', 'REMINDER', 'CANCELLATION', 'REQUEST_LAPSED'] as const) {
    assert.deepEqual(appointmentEmailContent(kind, held, 'en-GB'), appointmentEmailContent(kind, requestAppointment, 'en-GB'), kind);
  }
});

// Phase S3 (services/deposit-lifecycle.ts): the confirmation says what was
// paid and what is left; a cancellation or a lapsed request says what became
// of the deposit — refunded, released or kept. The amount is the queued
// snapshot's; the outcome is a queued option (no database read at send time).
const priced = { ...requestAppointment, price: { known: true, amountPence: 10000, priceType: null, vatDisplay: null, priceNature: null } as const };
const taken = { ...priced, deposit: { amountPence: 2000, status: 'CAPTURED' } };

const s3Wording = {
  'en-GB': {
    paidRow: { label: 'Deposit', value: '£20.00 paid' },
    paid: 'Your £20.00 deposit is paid; £80.00 is left to pay in the salon. Cash and card are accepted.',
    paidNoTotal: 'Your £20.00 deposit is paid; the rest is due at the salon. Cash and card are accepted.',
    paidInFull: 'Your £100.00 deposit covers the full price: there is nothing left to pay in the salon.',
    // Owner decision 2026-10-18: refunded in full only 48 hours or more ahead.
    change: 'Need to make a change? You can cancel, or request a new time, from My Bookings up to 24 hours before your appointment. If you cancel at least 48 hours before it, your deposit is refunded in full; after that, it is kept.',
    refunding: ['£20.00 — being refunded', 'Your £20.00 deposit is being refunded. You should usually see the refund within 2–3 working days; depending on your bank it can take up to 7–10 working days.'],
    released: ['£20.00 hold released — nothing taken', 'The £20.00 hold on your card has been released — nothing was taken. Your bank may take a few days to remove it.'],
    kept: ['£20.00 kept', 'The £20.00 deposit is kept under our booking terms (a cancellation less than 48 hours before the appointment, or a missed appointment).'],
    holdExpired: /couldn’t confirm your booking request for .+ while the hold on your card was still valid/,
  },
  'zh-HK': {
    paidRow: { label: '訂金', value: '已付 £20.00' },
    paid: '你已繳付 £20.00 訂金；餘下 £80.00 於店內繳付，接受現金及信用卡。',
    paidNoTotal: '你已繳付 £20.00 訂金；餘款於店內繳付，接受現金及信用卡。',
    paidInFull: '你已繳付的 £100.00 訂金已包括全部費用，到店時無須再付款。',
    change: '需要更改？你可於預約前 24 小時或之前，在「我的預約」取消或申請改期。如你在預約前最少 48 小時取消，訂金會全數退還；其後取消，訂金不予退還。',
    refunding: ['£20.00——正在退款', '你的 £20.00 訂金正在退還。你一般會在 2–3 個工作天內收到退款；視乎銀行，最長可能需要 7–10 個工作天。'],
    released: ['已解除 £20.00 預留款項——沒有扣款', '你信用卡上 £20.00 的預留款項已經解除——並沒有扣款。銀行或需數天才會更新紀錄。'],
    kept: ['£20.00——不予退還', '根據我們的預約條款（預約前不足 48 小時取消，或缺席預約），£20.00 訂金不予退還。'],
    holdExpired: /未能在你信用卡的預留款項仍然有效時確認你/,
  },
} as const;

for (const locale of ['en-GB', 'zh-HK'] as const) {
  const words = s3Wording[locale];

  test(`the confirmation says what the deposit paid and what is left to pay in the salon (${locale})`, () => {
    const content = appointmentEmailContent('CONFIRMATION', taken, locale);
    assert.deepEqual(content.details.at(-1), words.paidRow);
    // The arrive-on-time line comes first; the calendar file note follows.
    assert.deepEqual(content.footnotes.slice(1, 3), [words.change, words.paid]);
    assert.equal(content.footnotes.length, 4, 'and the arrive-on-time line and the calendar file note');
    assert.ok(renderPlainText(content).includes(words.paid));
    // A booking whose price was never recorded: no remainder is invented.
    assert.ok(appointmentEmailContent('CONFIRMATION', { ...taken, price: { known: false } }, locale).footnotes.includes(words.paidNoTotal));
    // A deposit covering the whole price leaves nothing to pay.
    assert.ok(appointmentEmailContent('CONFIRMATION', { ...priced, deposit: { amountPence: 10000, status: 'CAPTURED' } }, locale).footnotes.includes(words.paidInFull));
  });

  test(`a cancellation says the deposit is being refunded, released or kept (${locale})`, () => {
    for (const [outcome, [row, sentence]] of [['REFUNDING', words.refunding], ['RELEASED', words.released], ['KEPT', words.kept]] as const) {
      const content = appointmentEmailContent('CANCELLATION', taken, locale, { wasConfirmed: true, depositOutcome: outcome });
      assert.equal(content.details.at(-1)?.value, row, outcome);
      assert.equal(content.footnotes[0], sentence, outcome);
      assert.ok(renderPlainText(content).includes(sentence));
    }
  });

  test(`a lapsed request mentions the released hold, and why when the hold ran out first (${locale})`, () => {
    const held = { ...priced, deposit: { amountPence: 2000, status: 'AUTHORIZED' } };
    const lapsed = appointmentEmailContent('REQUEST_LAPSED', held, locale, { depositOutcome: 'RELEASED' });
    assert.equal(lapsed.details.at(-1)?.value, words.released[0]);
    assert.equal(lapsed.footnotes[0], words.released[1]);
    assert.doesNotMatch(lapsed.intro, words.holdExpired);
    const expired = appointmentEmailContent('REQUEST_LAPSED', held, locale, { depositOutcome: 'RELEASED', holdExpired: true });
    assert.match(expired.intro, words.holdExpired);
  });
}

test('the amount left to pay carries the price’s own fine print when it is not exact', () => {
  const remainder = (locale: 'en-GB' | 'zh-HK', vatDisplay: string | null, priceNature: string | null) => appointmentEmailContent('CONFIRMATION', {
    ...taken, price: { known: true, amountPence: 10000, priceType: null, vatDisplay, priceNature } as EmailAppointment['price'],
  }, locale).footnotes[2];
  assert.equal(remainder('en-GB', 'UNSPECIFIED', 'LISTED'), 'Your £20.00 deposit is paid; £80.00 is left to pay in the salon. Cash and card are accepted.', 'an exact price: as before');
  assert.equal(remainder('en-GB', null, 'SUBJECT_TO_CONSULTATION'), 'Your £20.00 deposit is paid; £80.00 (final price confirmed at your consultation) is left to pay in the salon. Cash and card are accepted.');
  assert.equal(remainder('en-GB', 'EXCLUDED', null), 'Your £20.00 deposit is paid; £80.00 (VAT excluded) is left to pay in the salon. Cash and card are accepted.');
  assert.equal(remainder('en-GB', 'EXCLUDED', 'SUBJECT_TO_CONSULTATION'), 'Your £20.00 deposit is paid; £80.00 (VAT excluded · final price confirmed at your consultation) is left to pay in the salon. Cash and card are accepted.');
  assert.equal(remainder('zh-HK', 'EXCLUDED', 'SUBJECT_TO_CONSULTATION'), '你已繳付 £20.00 訂金；餘下 £80.00（未含 VAT · 最終價錢於諮詢時確定） 於店內繳付，接受現金及信用卡。');
});

test('mail queued before deposit outcomes existed renders exactly as it always did', () => {
  for (const kind of ['CANCELLATION', 'REQUEST_LAPSED'] as const) {
    // A deposit in the snapshot but no outcome option: no deposit wording.
    assert.deepEqual(appointmentEmailContent(kind, taken, 'en-GB', { wasConfirmed: true }), appointmentEmailContent(kind, priced, 'en-GB', { wasConfirmed: true }), kind);
    // An outcome with no deposit in the snapshot says nothing it cannot back up.
    assert.deepEqual(appointmentEmailContent(kind, priced, 'en-GB', { depositOutcome: 'REFUNDING' }), appointmentEmailContent(kind, priced, 'en-GB'), kind);
  }
  assert.deepEqual(appointmentEmailContent('CONFIRMATION', { ...priced, deposit: null }, 'zh-HK'), appointmentEmailContent('CONFIRMATION', priced, 'zh-HK'));
});

// Plan §7b: staff refunded all or part of the deposit; the booking stands.
test('DEPOSIT_REFUNDED names the amount refunded and when it should arrive, in the customer\'s language, with no calendar file', () => {
  const en = appointmentEmailContent('DEPOSIT_REFUNDED', taken, 'en-GB', { refundedPence: 500, refundId: 'refund-1' });
  assert.equal(en.subject, 'Your £5.00 deposit has been refunded — Harbour Hair Salon');
  assert.equal(en.intro, 'We’ve refunded £5.00 of your deposit to the card you paid with.');
  assert.deepEqual(en.details.at(-1), { label: 'Refunded', value: '£5.00' });
  assert.deepEqual(en.footnotes, ['You should usually see the refund within 2–3 working days; depending on your bank it can take up to 7–10 working days.', 'This refund does not change your booking.']);
  assert.match(en.cta?.href ?? '', /\/appointments$/);
  const zh = appointmentEmailContent('DEPOSIT_REFUNDED', taken, 'zh-HK', { refundedPence: 2000, refundId: 'refund-1' });
  assert.equal(zh.subject, '你的 £20.00 訂金已退還 — Harbour Hair Salon');
  assert.ok(zh.footnotes.includes('你一般會在 2–3 個工作天內收到退款；視乎銀行，最長可能需要 7–10 個工作天。'));
  assert.match(zh.cta?.href ?? '', /^.*\/zh-hk\/appointments$/);
  assert.equal(isSalonEmailKind('DEPOSIT_REFUNDED'), false);
  assert.equal(calendarMethodFor('DEPOSIT_REFUNDED'), null);
  assert.equal(appointmentCalendarFile('DEPOSIT_REFUNDED', taken, 'en-GB', { sequence: 1 }), null);
  // An old payload without the amount falls back to the deposit; none at all refuses.
  assert.equal(appointmentEmailContent('DEPOSIT_REFUNDED', taken, 'en-GB').intro, 'We’ve refunded £20.00 of your deposit to the card you paid with.');
  assert.throws(() => appointmentEmailContent('DEPOSIT_REFUNDED', { ...taken, deposit: null }, 'en-GB'), /refunded amount/);
});

test('LATE_CANCELLED says why, keeps the deposit wording, and removes the calendar entry', () => {
  const zh = appointmentEmailContent('LATE_CANCELLED', taken, 'zh-HK');
  assert.match(zh.intro, /以便把時段讓給其他客人/);
  assert.equal(zh.subject, '你的預約因遲到已取消 — Harbour Hair Salon');
  assert.ok(zh.footnotes.includes('如你認為有誤，請致電本店。'), 'the salon is 本店 in customer text');
  assert.match(appointmentEmailContent('LATE_CANCELLED', taken, 'en-GB').intro, /^You hadn’t arrived within 15 minutes of your appointment on .+, so we cancelled it so that the time could go to another client, as our booking terms say\.$/);
  for (const locale of ['en-GB', 'zh-HK'] as const) {
    const words = s3Wording[locale];
    const content = appointmentEmailContent('LATE_CANCELLED', taken, locale, { depositOutcome: 'KEPT', salonPhone: '07831 830898' });
    assert.ok(content.intro.includes('15'), `names the 15 minutes (${locale})`);
    // Its own subject, so the inbox tells it apart from an ordinary cancellation (final review F3).
    assert.notEqual(content.subject, appointmentEmailContent('CANCELLATION', taken, locale).subject, `${locale} subject`);
    assert.equal(content.details.at(-1)?.value, words.kept[0], 'deposit row');
    assert.ok(content.footnotes.includes(words.kept[1]), 'deposit kept sentence');
    assert.ok(content.footnotes.includes(calendarText[locale].cancelled), 'calendar entry removed');
    assert.ok(content.callout?.body.includes('07831 830898'), 'salon phone');
    assert.equal(calendarMethodFor('LATE_CANCELLED'), 'CANCEL');
    assert.equal(appointmentCalendarFile('LATE_CANCELLED', taken, locale, { sequence: 3 })?.method, 'CANCEL');
    // Without a queued outcome (or a phone) nothing is claimed about the deposit.
    const plain = appointmentEmailContent('LATE_CANCELLED', taken, locale);
    assert.equal(plain.callout, undefined);
    assert.ok(!plain.footnotes.includes(words.kept[1]));
  }
});

test('the confirmation and the reminder ask the customer to arrive on time, first among the footnotes', () => {
  const words = {
    'en-GB': 'Please arrive on time: if you are more than 15 minutes late without letting us know, we cancel the appointment and keep any deposit.',
    'zh-HK': '請準時到達：如遲到超過 15 分鐘而沒有通知本店，本店會取消預約，如有訂金，亦不會退還。',
  } as const;
  for (const locale of ['en-GB', 'zh-HK'] as const) {
    for (const kind of ['CONFIRMATION', 'REMINDER'] as const) {
      assert.equal(appointmentEmailContent(kind, requestAppointment, locale).footnotes[0], words[locale], `${kind} ${locale}`);
    }
    // Only the mails sent to a customer with a confirmed booking carry it.
    for (const kind of ['REQUEST_RECEIVED', 'CANCELLATION', 'LATE_CANCELLED', 'REVIEW_REQUEST'] as const) {
      assert.ok(!appointmentEmailContent(kind, requestAppointment, locale).footnotes.includes(words[locale]), `${kind} ${locale}`);
    }
  }
});

test('an NHS or student price carries the proof-of-eligibility footnote on the request, confirmation and reminder mails, and nothing else does', () => {
  const nhs = { ...appointment, price: { known: true as const, amountPence: 4500, priceType: 'NHS' as const, vatDisplay: null, priceNature: null } };
  const standard = { ...appointment, price: { known: true as const, amountPence: 4500, priceType: 'STANDARD' as const, vatDisplay: null, priceNature: null } };
  const unknownType = { ...appointment, price: { known: true as const, amountPence: 4500, priceType: null, vatDisplay: null, priceNature: null } };
  const unknown = { ...appointment, price: { known: false as const } };
  const sentence = { 'en-GB': translator('en-GB', 'pricing')('eligibilityProof'), 'zh-HK': translator('zh-HK', 'pricing')('eligibilityProof') };
  for (const locale of ['en-GB', 'zh-HK'] as const) {
    for (const kind of ['CONFIRMATION', 'REQUEST_RECEIVED', 'REMINDER'] as const) {
      assert.ok(appointmentEmailContent(kind, nhs, locale).footnotes.includes(sentence[locale]), `${locale} ${kind}: NHS`);
      for (const other of [standard, unknownType, unknown]) {
        assert.ok(!appointmentEmailContent(kind, other, locale).footnotes.includes(sentence[locale]), `${locale} ${kind}: not NHS`);
      }
    }
    // The late-arrival footnote stays first on the mails that carry it.
    for (const kind of ['CONFIRMATION', 'REMINDER'] as const) {
      const notes = appointmentEmailContent(kind, nhs, locale).footnotes;
      assert.equal(notes[0], translator(locale, 'emails')('common.lateArrival', { minutes: 15 }), `${kind}: late arrival first`);
      assert.equal(notes[1], sentence[locale], `${kind}: eligibility right after it`);
    }
    // Mails that never mention the price's conditions stay as they were.
    for (const kind of ['CANCELLATION', 'REVIEW_REQUEST', 'RESCHEDULE'] as const) {
      assert.ok(!appointmentEmailContent(kind, nhs, locale, { oldDate: new Date('2026-07-30T09:30:00Z') }).footnotes.includes(sentence[locale]), kind);
    }
  }
});

// Consultation credit (B3): a treatment booking with a credit recorded shows
// the deduction and what is left to pay in the salon (never below £0); a
// consultation's own confirmation says its fee is credited; events queued
// before credit existed render exactly as they did.
const creditWording = {
  'en-GB': {
    row: { label: 'Consultation credit', value: '−£15.00' },
    toPay: 'Your £15.00 consultation credit is taken off the price: £85.00 is left to pay in the salon. Cash and card are accepted.',
    covers: 'Your £15.00 consultation credit covers the full price: there is nothing left to pay in the salon.',
    withDeposit: 'Your £20.00 deposit is paid and your £15.00 consultation credit is taken off: £65.00 is left to pay in the salon. Cash and card are accepted.',
    depositAndCredit: 'Your £90.00 deposit and your £15.00 consultation credit cover the full price: there is nothing left to pay in the salon.',
    footnote: 'If you go ahead with your treatment within 6 months, this consultation’s £15.00 is taken off its price.',
  },
  'zh-HK': {
    row: { label: '諮詢費抵扣', value: '−£15.00' },
    toPay: '你的 £15.00 諮詢費抵扣已從價錢中扣除；餘下 £85.00 於店內繳付，接受現金及信用卡。',
    covers: '你的 £15.00 諮詢費抵扣已包括全部費用，到店時無須再付款。',
    withDeposit: '你已繳付 £20.00 訂金，另有 £15.00 諮詢費抵扣已從價錢中扣除；餘下 £65.00 於店內繳付，接受現金及信用卡。',
    depositAndCredit: '你已繳付的 £90.00 訂金連同 £15.00 諮詢費抵扣已包括全部費用，到店時無須再付款。',
    footnote: '如你在 6 個月內進行療程，此諮詢的 £15.00 會在療程價錢中扣除。',
  },
} as const;

for (const locale of ['en-GB', 'zh-HK'] as const) {
  const words = creditWording[locale];
  const treatment = { ...priced, consultationCreditPence: 1500 };

  test(`a treatment's confirmation, reschedule and reminder show the consultation credit row (${locale})`, () => {
    for (const kind of ['CONFIRMATION', 'REMINDER'] as const) {
      assert.ok(appointmentEmailContent(kind, treatment, locale).details.some((row) => row.label === words.row.label && row.value === words.row.value), kind);
    }
    const moved = appointmentEmailContent('RESCHEDULE', treatment, locale, { oldDate: new Date('2026-08-01T09:30:00.000Z') });
    assert.deepEqual(moved.details.at(-1), words.row);
    assert.ok(renderPlainText(appointmentEmailContent('CONFIRMATION', treatment, locale)).includes(words.row.value));
  });

  test(`the confirmation says what is left to pay after the credit, never below zero (${locale})`, () => {
    assert.ok(appointmentEmailContent('CONFIRMATION', treatment, locale).footnotes.includes(words.toPay));
    // Credit equal to the price: nothing left, not a negative amount.
    assert.ok(appointmentEmailContent('CONFIRMATION', { ...treatment, price: { ...priced.price, amountPence: 1500 } }, locale).footnotes.includes(words.covers));
    // A deposit taken as well.
    assert.ok(appointmentEmailContent('CONFIRMATION', { ...treatment, deposit: { amountPence: 2000, status: 'CAPTURED' } }, locale).footnotes.includes(words.withDeposit));
    // Deposit plus credit above the price: £0 left, in words, never −£5.
    const over = appointmentEmailContent('CONFIRMATION', { ...treatment, price: { ...priced.price, amountPence: 10000 }, deposit: { amountPence: 9000, status: 'CAPTURED' } }, locale);
    assert.ok(over.footnotes.includes(words.depositAndCredit));
    assert.doesNotMatch(renderPlainText(over), /−£5|-£5|£-/);
    // No price on record: the row shows, no remainder is invented.
    const unknown = appointmentEmailContent('CONFIRMATION', { ...treatment, price: { known: false } }, locale);
    assert.ok(unknown.details.some((row) => row.value === words.row.value));
    assert.ok(!unknown.footnotes.some((note) => note === words.toPay || note === words.covers));
  });

  test(`only a consultation's confirmation promises its fee is credited (${locale})`, () => {
    const consultation = { ...priced, price: { ...priced.price, amountPence: 1500 }, isConsultation: true };
    const confirmation = appointmentEmailContent('CONFIRMATION', consultation, locale);
    assert.ok(confirmation.footnotes.includes(words.footnote), confirmation.footnotes.join(' | '));
    // The arrive-on-time line stays first.
    assert.match(confirmation.footnotes[0], locale === 'en-GB' ? /arrive on time/ : /準時到達/);
    assert.ok(!appointmentEmailContent('CONFIRMATION', { ...consultation, isConsultation: false }, locale).footnotes.includes(words.footnote));
    assert.ok(!appointmentEmailContent('REMINDER', consultation, locale).footnotes.includes(words.footnote));
    // A free consultation has no fee to credit.
    assert.ok(!appointmentEmailContent('CONFIRMATION', { ...consultation, price: { ...priced.price, amountPence: 0 } }, locale).footnotes.includes(words.footnote.replace('£15.00', '£0.00')));
  });

  test(`mail queued before credit existed renders exactly as before (${locale})`, () => {
    for (const kind of ['CONFIRMATION', 'REMINDER'] as const) {
      const before = appointmentEmailContent(kind, priced, locale);
      assert.deepEqual(appointmentEmailContent(kind, { ...priced, consultationCreditPence: null, isConsultation: false }, locale), before, kind);
      assert.ok(!before.details.some((row) => row.label === words.row.label), kind);
    }
  });
}

// Final review I4: a credited confirmation says once how payment works. The
// credit (or deposit) sentence already does, so the change footnote drops its
// own "Payment is due at the salon; cash and card are accepted".
const paymentWords = {
  'en-GB': {
    footnote: 'Need to make a change? You can cancel, or request a new time, from My Bookings up to 24 hours before your appointment. Payment is due at the salon; cash and card are accepted.',
    footnoteNoPayment: 'Need to make a change? You can cancel, or request a new time, from My Bookings up to 24 hours before your appointment.',
    paymentDue: /Payment is due at the salon/, cashAndCard: /cash and card are accepted/gi,
  },
  'zh-HK': {
    footnote: '需要更改？你可於預約前 24 小時或之前，在「我的預約」取消或申請改期。費用於店內繳付，接受現金及信用卡。',
    footnoteNoPayment: '需要更改？你可於預約前 24 小時或之前，在「我的預約」取消或申請改期。',
    paymentDue: /費用於店內繳付/, cashAndCard: /接受現金及信用卡/g,
  },
} as const;

for (const locale of ['en-GB', 'zh-HK'] as const) {
  const words = creditWording[locale];
  const pay = paymentWords[locale];
  const treatment = { ...priced, consultationCreditPence: 1500 };
  const said = (content: ReturnType<typeof appointmentEmailContent>) => content.footnotes.join('\n');

  test(`a credited confirmation says how to pay once, never "payment is due" after "nothing to pay" (${locale})`, () => {
    // Credit, no deposit: the credit sentence covers payment.
    const credited = appointmentEmailContent('CONFIRMATION', treatment, locale);
    assert.ok(credited.footnotes.includes(words.toPay));
    assert.ok(credited.footnotes.includes(pay.footnoteNoPayment));
    assert.ok(!credited.footnotes.includes(pay.footnote));
    assert.equal(said(credited).match(pay.cashAndCard)?.length, 1, 'cash and card, once');

    // The credit covers the whole price: nothing to pay, and nothing saying otherwise.
    const covered = appointmentEmailContent('CONFIRMATION', { ...treatment, price: { ...priced.price, amountPence: 1500 } }, locale);
    assert.ok(covered.footnotes.includes(words.covers));
    assert.ok(covered.footnotes.includes(pay.footnoteNoPayment));
    assert.doesNotMatch(said(covered), pay.paymentDue);
    assert.doesNotMatch(said(covered), pay.cashAndCard);

    // A deposit and the credit: the deposit's own footnote, one payment sentence.
    const both = appointmentEmailContent('CONFIRMATION', { ...treatment, deposit: { amountPence: 2000, status: 'CAPTURED' } }, locale);
    assert.ok(both.footnotes.includes(words.withDeposit));
    assert.doesNotMatch(said(both), pay.paymentDue);
    assert.equal(said(both).match(pay.cashAndCard)?.length, 1);
    const bothCover = appointmentEmailContent('CONFIRMATION', { ...treatment, deposit: { amountPence: 9000, status: 'CAPTURED' } }, locale);
    assert.ok(bothCover.footnotes.includes(words.depositAndCredit));
    assert.doesNotMatch(said(bothCover), pay.paymentDue);
    assert.doesNotMatch(said(bothCover), pay.cashAndCard);

    // No credit, no deposit: the footnote that says it, as before.
    assert.ok(appointmentEmailContent('CONFIRMATION', priced, locale).footnotes.includes(pay.footnote));
    // A credit on a booking whose price was never recorded has no remainder sentence: the full footnote stays.
    assert.ok(appointmentEmailContent('CONFIRMATION', { ...treatment, price: { known: false } }, locale).footnotes.includes(pay.footnote));
  });

  // Final review M6 (spec §2.4): the reminder says what is left to pay, as the confirmation does.
  test(`a credited reminder says what is left to pay in the salon (${locale})`, () => {
    const reminder = appointmentEmailContent('REMINDER', treatment, locale);
    assert.ok(reminder.footnotes.includes(words.toPay), reminder.footnotes.join(' | '));
    assert.ok(appointmentEmailContent('REMINDER', { ...treatment, price: { ...priced.price, amountPence: 1500 } }, locale).footnotes.includes(words.covers));
    assert.ok(appointmentEmailContent('REMINDER', { ...treatment, deposit: { amountPence: 2000, status: 'CAPTURED' } }, locale).footnotes.includes(words.withDeposit));
    assert.ok(appointmentEmailContent('REMINDER', { ...treatment, price: { ...priced.price, amountPence: 10000 }, deposit: { amountPence: 9000, status: 'CAPTURED' } }, locale).footnotes.includes(words.depositAndCredit));
    // The arrive-on-time line stays first; the change footnote follows the payment line.
    const notes = reminder.footnotes;
    assert.match(notes[0], locale === 'en-GB' ? /arrive on time/ : /準時到達/);
    assert.ok(notes.indexOf(words.toPay) < notes.indexOf(translator(locale, 'emails')('reminder.footnote')));
    // Without a credit the reminder is unchanged: no payment line at all.
    for (const plain of [priced, taken]) {
      assert.ok(!appointmentEmailContent('REMINDER', plain, locale).footnotes.some((note) => note.match(pay.cashAndCard) || /left to pay|到店時無須/.test(note)));
    }
  });
}

test('a move asked for less than 48 hours before the booking says its deposit stays non-refundable', () => {
  const moved = { ...requestAppointment, date: new Date('2099-09-12T13:00:00Z') };
  const locked = appointmentEmailContent('RESCHEDULE', moved, 'en-GB', { oldDate: requestedDate, depositLocked: true });
  assert.ok(locked.footnotes.includes('You asked to move this booking less than 48 hours before it, so your deposit stays non-refundable: if you cancel, it is kept. It still counts towards the price when you come in.'));
  assert.ok(appointmentEmailContent('RESCHEDULE', moved, 'zh-HK', { oldDate: requestedDate, depositLocked: true }).footnotes
    .includes('由於你在預約前不足 48 小時申請改期，你的訂金維持不予退還：如取消，訂金不會退還；到店時訂金仍會用作抵扣費用。'));
  const plain = appointmentEmailContent('RESCHEDULE', moved, 'en-GB', { oldDate: requestedDate });
  assert.ok(!plain.footnotes.some((line) => /non-refundable/.test(line)), 'an ordinary move says nothing about the deposit');
});

// Reply deadline (owner decision 2026-12-10).
for (const locale of ['en-GB', 'zh-HK'] as const) {
  test(`a request lapsed at the reply deadline says the salon could not confirm in time and nothing was charged (${locale})`, () => {
    const held = { ...appointment, deposit: { amountPence: 2000, status: 'AUTHORIZED' } };
    const lapsed = appointmentEmailContent('REQUEST_LAPSED', held, locale, { depositOutcome: 'RELEASED', replyDeadline: true });
    const t = translator(locale, 'emails');
    assert.match(lapsed.intro, locale === 'en-GB' ? /couldn’t confirm .* in time.*Nothing was charged.*book again/ : /未能及時確認.*並沒有扣款.*再次預約/);
    assert.equal(lapsed.footnotes[0], t('deposit.released', { amount: '£20.00' }), 'the released hold, as before');
    assert.match(lapsed.cta!.href, /\/book$/);
    // Without the flag the wording is unchanged.
    assert.notEqual(appointmentEmailContent('REQUEST_LAPSED', held, locale, { depositOutcome: 'RELEASED' }).intro, lapsed.intro);
  });

  test(`the staff reply reminder names the deadline and goes to the salon (${locale})`, () => {
    assert.equal(isSalonEmailKind('SALON_REPLY_REMINDER'), true);
    const replyBy = new Date('2026-08-01T07:30:00.000Z'); // 08:30 London
    const content = appointmentEmailContent('SALON_REPLY_REMINDER', appointment, locale, { replyBy });
    assert.equal(content.greeting, null);
    assert.match(content.subject, /08:30/);
    const text = renderPlainText(content);
    assert.match(text, /08:30/);
    assert.ok(text.includes('07000 000000'), 'the customer’s phone, to call them');
    assert.equal(content.details.at(-1)?.label, translator(locale, 'emails')('labels.replyBy'));
    assert.match(content.cta!.href, /\/admin$/);
    assert.equal(calendarMethodFor('SALON_REPLY_REMINDER'), null, 'no calendar file');
    assert.throws(() => appointmentEmailContent('SALON_REPLY_REMINDER', appointment, locale), /reply deadline/);
  });
}

// Customer tiers (owner decisions 2026-12-10): the booking's frozen discount is
// a row beside the price, and what is left to pay is worked out after it.
for (const locale of ['en-GB', 'zh-HK'] as const) {
  const row = locale === 'en-GB' ? { label: 'VIP 1 discount', value: '−£10.00' } : { label: 'VIP 1 折扣', value: '−£10.00' };
  const vip = { ...priced, price: { ...priced.price, amountPence: 10000 }, tierDiscount: { tier: 'VIP1', pence: 1000 } };

  test(`the tier discount row is on the confirmation, request, reschedule, reminder and salon alert (${locale})`, () => {
    for (const kind of ['CONFIRMATION', 'REQUEST_RECEIVED', 'REMINDER', 'SALON_ALERT'] as const) {
      assert.ok(appointmentEmailContent(kind, vip, locale).details.some((detail) => detail.label === row.label && detail.value === row.value), kind);
    }
    assert.ok(appointmentEmailContent('RESCHEDULE', vip, locale, { oldDate: new Date('2026-08-01T09:30:00.000Z') }).details.some((detail) => detail.label === row.label));
    // None before tiers, none for NONE or a zero discount.
    for (const tierDiscount of [undefined, null, { tier: 'NONE', pence: 500 }, { tier: 'VIP1', pence: 0 }, { tier: 'BOGUS', pence: 500 }]) {
      assert.ok(!appointmentEmailContent('CONFIRMATION', { ...vip, tierDiscount }, locale).details.some((detail) => detail.value.startsWith('−') && detail.label !== (locale === 'en-GB' ? 'Consultation credit' : '諮詢費抵扣')), JSON.stringify(tierDiscount));
    }
  });

  test(`what is left to pay comes off the price after the tier discount (${locale})`, () => {
    // £100 − £10 VIP − £18 deposit = £72.
    const text = renderPlainText(appointmentEmailContent('CONFIRMATION', { ...vip, deposit: { amountPence: 1800, status: 'CAPTURED' } }, locale));
    assert.match(text, /£72\.00/);
    // With a consultation credit too: £100 − £10 − £15 = £75.
    assert.match(renderPlainText(appointmentEmailContent('CONFIRMATION', { ...vip, consultationCreditPence: 1500 }, locale)), /£75\.00/);
  });

  test(`a close customer's free consultation promises no credit (${locale})`, () => {
    const free = { ...priced, price: { ...priced.price, amountPence: 2000 }, isConsultation: true, tierDiscount: { tier: 'CLOSE', pence: 2000 } };
    const notes = appointmentEmailContent('CONFIRMATION', free, locale).footnotes.join(' ');
    assert.doesNotMatch(notes, /£20\.00/);
  });
}
