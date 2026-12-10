import test from 'node:test';
import assert from 'node:assert/strict';
import {
  isReplyWindowOver, isValidPendingResponseHours, PENDING_RESPONSE_HOURS_DEFAULT, PENDING_RESPONSE_HOURS_MAX, PENDING_RESPONSE_HOURS_MIN,
  replyDeadline, replyHoursLeft, replyReminderAt,
} from './pending-reply';

const made = new Date('2026-12-12T20:00:00Z');
const hours = (count: number) => new Date(made.getTime() + count * 3_600_000);

test('the default is the owner’s 24 hours, inside the range Admin → Settings accepts', () => {
  assert.equal(PENDING_RESPONSE_HOURS_DEFAULT, 24);
  assert.ok(isValidPendingResponseHours(PENDING_RESPONSE_HOURS_DEFAULT));
  assert.deepEqual([PENDING_RESPONSE_HOURS_MIN, PENDING_RESPONSE_HOURS_MAX], [2, 168]);
  for (const bad of [1, 169, 0, -24, 24.5, Number.NaN, '24', null, undefined]) assert.equal(isValidPendingResponseHours(bad), false, String(bad));
  for (const good of [2, 24, 48, 168]) assert.equal(isValidPendingResponseHours(good), true, String(good));
});

test('the deadline is the set hours after the request was made, or its start if that is sooner', () => {
  // Saturday 20:00 → Sunday 20:00: real hours, not opening hours.
  assert.equal(replyDeadline({ createdAt: made, date: hours(72) }, 24).toISOString(), '2026-12-13T20:00:00.000Z');
  assert.equal(replyDeadline({ createdAt: made, date: hours(5) }, 24).toISOString(), hours(5).toISOString());
  assert.equal(replyDeadline({ createdAt: made.toISOString(), date: hours(72).toISOString() }, 48).toISOString(), hours(48).toISOString());
});

test('the reply window is over at exactly the set hours, never once the start has come', () => {
  const request = { createdAt: made, date: hours(72) };
  assert.equal(isReplyWindowOver(request, 24, new Date(hours(24).getTime() - 1)), false);
  assert.equal(isReplyWindowOver(request, 24, hours(24)), true);
  // The start came first: left to the end-of-visit rule.
  assert.equal(isReplyWindowOver({ createdAt: made, date: hours(5) }, 24, hours(30)), false);
  assert.equal(isReplyWindowOver({ createdAt: made, date: hours(24) }, 24, hours(24)), false);
});

test('the staff reminder comes halfway to the deadline', () => {
  assert.equal(replyReminderAt({ createdAt: made, date: hours(72) }, 24).toISOString(), hours(12).toISOString());
  assert.equal(replyReminderAt({ createdAt: made, date: hours(6) }, 24).toISOString(), hours(3).toISOString());
});

test('hours left round up and stop at zero', () => {
  assert.equal(replyHoursLeft(hours(24), made), 24);
  assert.equal(replyHoursLeft(hours(24), hours(5.5)), 19);
  assert.equal(replyHoursLeft(hours(24), hours(23.99)), 1);
  assert.equal(replyHoursLeft(hours(24), hours(25)), 0);
});
