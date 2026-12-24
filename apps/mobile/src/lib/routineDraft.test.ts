/// <reference types="node" />
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { en, ko } from '../i18n/messages.ts';
import type { T } from '../i18n';
import {
  buildEverySchedule,
  buildOnceSchedule,
  buildRoutineInput,
  buildWeeklySchedule,
  defaultRoutineDraft,
  formatClockTime,
  localDateTimeText,
  parseClockTime,
  toggleWeekday,
} from './routineDraft.ts';

function translator(catalog: typeof en | typeof ko): T {
  return ((key: keyof typeof en, params?: Record<string, string | number>) => {
    const message = catalog[key];
    const text = typeof message === 'string' ? message : message.one;
    return text.replace(/\{(\w+)\}/g, (whole, name: string) =>
      params && name in params ? String(params[name]) : whole,
    );
  }) as T;
}

const trEn = translator(en);
const trKo = translator(ko);

test('clock times parse and format as 24-hour HH:MM', () => {
  assert.deepEqual(parseClockTime(' 8:05 '), { hour: 8, minute: 5 });
  assert.deepEqual(parseClockTime('23:59'), { hour: 23, minute: 59 });
  assert.equal(parseClockTime('24:00'), null);
  assert.equal(parseClockTime('9'), null);
  assert.equal(parseClockTime('09:60'), null);
  assert.equal(formatClockTime({ hour: 8, minute: 5 }), '08:05');
});

test('toggleWeekday adds or removes a day and keeps the list sorted', () => {
  assert.deepEqual(toggleWeekday([1, 3, 5], 4), [1, 3, 4, 5]);
  assert.deepEqual(toggleWeekday([1, 3, 5], 3), [1, 5]);
  assert.deepEqual(toggleWeekday([1, 3, 5], 9), [1, 3, 5]);
});

test('buildWeeklySchedule validates days, times, duplicates, and time zone', () => {
  assert.deepEqual(
    buildWeeklySchedule({ days: [5, 1, 3], times: ['17:00', '08:30'], tz: 'Asia/Seoul' }, trEn),
    {
      ok: true,
      value: {
        kind: 'weekly',
        days: [1, 3, 5],
        times: [{ hour: 8, minute: 30 }, { hour: 17, minute: 0 }],
        tz: 'Asia/Seoul',
      },
    },
  );
  assert.deepEqual(buildWeeklySchedule({ days: [], times: ['09:00'], tz: 'UTC' }, trKo), {
    ok: false,
    error: '요일을 하나 이상 고르세요.',
  });
  assert.deepEqual(buildWeeklySchedule({ days: [1], times: [], tz: 'UTC' }, trEn), {
    ok: false,
    error: 'Add at least one time.',
  });
  assert.deepEqual(buildWeeklySchedule({ days: [1], times: ['09:00', '9:00'], tz: 'UTC' }, trEn), {
    ok: false,
    error: 'Each time can be listed once.',
  });
  assert.deepEqual(buildWeeklySchedule({ days: [1], times: ['25:00'], tz: 'UTC' }, trEn), {
    ok: false,
    error: 'Use HH:MM for the time (25:00).',
  });
  assert.deepEqual(buildWeeklySchedule({ days: [1], times: ['09:00'], tz: 'Nowhere/Zone' }, trEn), {
    ok: false,
    error: 'Use a valid time zone.',
  });
});

test('buildEverySchedule converts hours and enforces a one-week cap', () => {
  assert.deepEqual(buildEverySchedule('2', 'hours', trEn), { ok: true, value: { kind: 'every', minutes: 120 } });
  assert.deepEqual(buildEverySchedule(' 45 ', 'minutes', trEn), { ok: true, value: { kind: 'every', minutes: 45 } });
  assert.equal(buildEverySchedule('168', 'hours', trEn).ok, true);
  assert.deepEqual(buildEverySchedule('169', 'hours', trKo), { ok: false, error: '일주일 이하의 간격을 고르세요.' });
  assert.deepEqual(buildEverySchedule('0', 'minutes', trEn), {
    ok: false,
    error: 'Enter a whole number of minutes or hours, 1 or more.',
  });
  assert.equal(buildEverySchedule('1.5', 'minutes', trEn).ok, false);
  assert.equal(buildEverySchedule('abc', 'minutes', trEn).ok, false);
});

test('buildOnceSchedule parses local time and rejects past or malformed values', () => {
  const now = Date.UTC(2026, 0, 1, 12, 0);
  const built = buildOnceSchedule('2026-01-02T09:30', now, trEn);
  assert.equal(built.ok, true);
  if (built.ok) {
    assert.equal(built.value.kind, 'once');
    assert.equal(new Date(built.value.at).getTime(), new Date(2026, 0, 2, 9, 30).getTime());
  }
  const rounded = localDateTimeText(Date.UTC(2026, 0, 1, 12, 0));
  assert.match(rounded, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
  assert.equal(buildOnceSchedule('2026-02-30T09:00', now, trEn).ok, false);
  assert.equal(buildOnceSchedule('tomorrow', now, trEn).ok, false);
  assert.deepEqual(buildOnceSchedule(localDateTimeText(now), now, trKo), {
    ok: false,
    error: '미래 시간을 고르세요.',
  });
});

test('buildRoutineInput validates name and prompt and forwards the built schedule', () => {
  const base = defaultRoutineDraft(Date.UTC(2026, 0, 1, 12, 0));
  assert.equal(base.kind, 'weekly');
  assert.deepEqual(buildRoutineInput({ ...base, name: ' ', prompt: 'hi' }, 0, trEn), {
    ok: false,
    error: 'Give the routine a name.',
  });
  assert.deepEqual(buildRoutineInput({ ...base, name: 'Morning', prompt: '  ' }, 0, trKo), {
    ok: false,
    error: '실행할 때마다 봇이 할 일을 적어 주세요.',
  });
  const built = buildRoutineInput(
    {
      ...base,
      name: '  Morning briefing ',
      prompt: ' Summarize my day. ',
      kind: 'every',
      intervalAmount: '30',
      intervalUnit: 'minutes',
    },
    0,
    trEn,
  );
  assert.deepEqual(built, {
    ok: true,
    value: {
      name: 'Morning briefing',
      prompt: 'Summarize my day.',
      schedule: { kind: 'every', minutes: 30 },
    },
  });
});
