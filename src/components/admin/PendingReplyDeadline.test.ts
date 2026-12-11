import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translator } from '../../i18n/messages';
import { PendingReplyDeadline } from './PendingReplyDeadline';

type Element = { type: unknown; props: Record<string, unknown> };
const now = new Date('2026-12-14T09:00:00Z');
const render = (replyBy: string | null, locale: 'en-GB' | 'zh-HK' = 'en-GB', lapsesAt: string | null = replyBy) =>
  PendingReplyDeadline({ replyBy, lapsesAt, t: translator(locale, 'adminSchedule'), now }) as Element | null;

test('a pending online request shows the hours left to reply, rounded up', () => {
  assert.equal(render('2026-12-15T02:30:00Z')?.props.children, 'Reply within 18 hours');
  assert.equal(render('2026-12-14T09:20:00Z')?.props.children, 'Reply within 1 hour');
  assert.equal(render('2026-12-15T02:30:00Z', 'zh-HK')?.props.children, '18 小時內要回覆');
  // The exact deadline, in salon time, on hover.
  assert.match(String(render('2026-12-15T02:30:00Z')?.props.title), /02:30/);
});

test('past the deadline it says the request lapses at the next check and can still be confirmed', () => {
  assert.match(String(render('2026-12-14T08:59:00Z')?.props.children), /lapses at the next check .*still confirm/);
  assert.match(String(render('2026-12-14T08:59:00Z', 'zh-HK')?.props.children), /下次檢查時會失效/);
});

test('a staff pencil-in has no deadline and shows nothing', () => {
  assert.equal(render(null), null);
});

// Review 2026-12-11 #7: a request whose start comes before its reply deadline
// must be answered by its start, but lapses only at the end of the visit; the
// hover text names the real lapse time, in London time.
test('the hover text names when the request really lapses, in salon time', () => {
  // Answer by 14:00 UTC (its start); lapses at 15:30 UTC, the end of the visit.
  const shown = render('2026-12-14T14:00:00Z', 'en-GB', '2026-12-14T15:30:00Z');
  assert.equal(shown?.props.children, 'Reply within 5 hours');
  assert.match(String(shown?.props.title), /15:30/);
  assert.doesNotMatch(String(shown?.props.title), /14:00/);
  // Summer: London is UTC+1.
  const summer = PendingReplyDeadline({ replyBy: '2027-07-01T10:00:00Z', lapsesAt: '2027-07-01T11:30:00Z', t: translator('en-GB', 'adminSchedule'), now: new Date('2027-07-01T08:00:00Z') }) as Element;
  assert.match(String(summer.props.title), /12:30/);
});
