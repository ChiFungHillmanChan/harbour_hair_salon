import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translator } from '../../i18n/messages';
import { PendingReplyDeadline } from './PendingReplyDeadline';

type Element = { type: unknown; props: Record<string, unknown> };
const now = new Date('2026-12-14T09:00:00Z');
const render = (replyBy: string | null, locale: 'en-GB' | 'zh-HK' = 'en-GB') =>
  PendingReplyDeadline({ replyBy, t: translator(locale, 'adminSchedule'), now }) as Element | null;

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
