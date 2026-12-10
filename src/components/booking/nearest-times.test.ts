import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nearestFreeTimes } from './nearest-times';
import type { BookingDay } from '@/app/services/booking-days';

const day = (date: string, free: string[], taken: string[] = []): BookingDay => ({
  date,
  status: free.length ? 'OPEN' : 'UNAVAILABLE',
  hours: { start: '10:00', end: '18:00' },
  slots: [...free.map((time) => ({ time, available: true })), ...taken.map((time) => ({ time, available: false }))]
    .sort((a, b) => a.time.localeCompare(b.time)),
});

test('the three closest free times on the same day, in time order', () => {
  const days = [day('2026-12-14', ['10:00', '11:00', '13:00', '14:30', '16:00'], ['12:00'])];
  // 11:00 and 13:00 are an hour away, 10:00 two hours, 14:30 two and a half.
  assert.deepEqual(nearestFreeTimes(days, '2026-12-14', '12:00'), [
    { date: '2026-12-14', time: '10:00' },
    { date: '2026-12-14', time: '11:00' },
    { date: '2026-12-14', time: '13:00' },
  ]);
});

test('equal distances prefer the earlier time', () => {
  const days = [day('2026-12-14', ['11:00', '13:00'])];
  assert.deepEqual(nearestFreeTimes(days, '2026-12-14', '12:00', 1), [{ date: '2026-12-14', time: '11:00' }]);
});

test('a full day continues on the following days, closest to the same time of day', () => {
  const days = [
    day('2026-12-13', ['12:00']),
    day('2026-12-14', [], ['12:00']),
    day('2026-12-15', ['10:00', '12:30', '17:00']),
    day('2026-12-16', ['12:00']),
  ];
  assert.deepEqual(nearestFreeTimes(days, '2026-12-14', '12:00'), [
    { date: '2026-12-15', time: '10:00' },
    { date: '2026-12-15', time: '12:30' },
    { date: '2026-12-15', time: '17:00' },
  ], 'an earlier day is never offered');
  assert.deepEqual(nearestFreeTimes(days, '2026-12-14', '12:00', 4).at(-1), { date: '2026-12-16', time: '12:00' });
});

test('nothing free anywhere: nothing to offer', () => {
  assert.deepEqual(nearestFreeTimes([day('2026-12-14', [], ['12:00'])], '2026-12-14', '12:00'), []);
  assert.deepEqual(nearestFreeTimes([], '2026-12-14', '12:00'), []);
});
