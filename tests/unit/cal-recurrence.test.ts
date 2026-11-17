import { describe, expect, it } from 'vitest';
import type { CalEvent } from '../../src/cal/model';
import { expandEvent, formatRRule, parseRRule } from '../../src/cal/recurrence';
import { localDateOf, wallMinutes } from '../../src/cal/dates';

const TZ = 'America/Toronto';
const ev = (over: Partial<CalEvent>): CalEvent => ({
  id: 'e1', calendarId: 'local:personal', source: 'local', title: 'Standup', allDay: false,
  start: '2026-03-02T14:00:00.000Z', end: '2026-03-02T14:30:00.000Z', tz: TZ, ...over,
});
const range = (a: string, b: string) => [Date.parse(`${a}T00:00:00Z`), Date.parse(`${b}T00:00:00Z`)] as const;
const dates = (e: CalEvent, a: string, b: string, zone = TZ) => expandEvent(e, ...range(a, b), zone).map((o) => localDateOf(o.startMs, zone));

describe('recurrence expansion', () => {
  it('returns a single event inside the range and nothing outside', () => {
    expect(dates(ev({}), '2026-03-01', '2026-03-08')).toEqual(['2026-03-02']);
    expect(dates(ev({}), '2026-03-03', '2026-03-08')).toEqual([]);
  });
  it('expands daily with interval', () => {
    const e = ev({ recurrence: { freq: 'DAILY', interval: 2 } });
    expect(dates(e, '2026-03-02', '2026-03-10')).toEqual(['2026-03-02', '2026-03-04', '2026-03-06', '2026-03-08']);
  });
  it('expands weekly on chosen days, starting at the first occurrence', () => {
    const e = ev({ recurrence: { freq: 'WEEKLY', interval: 1, byDay: [1, 3, 5] } }); // Mon Wed Fri, base Monday
    expect(dates(e, '2026-03-02', '2026-03-14')).toEqual(['2026-03-02', '2026-03-04', '2026-03-06', '2026-03-09', '2026-03-11', '2026-03-13']);
  });
  it('does not emit weekly days before the base date', () => {
    const e = ev({ start: '2026-03-04T14:00:00.000Z', end: '2026-03-04T15:00:00.000Z', recurrence: { freq: 'WEEKLY', interval: 1, byDay: [1, 3] } });
    expect(dates(e, '2026-03-01', '2026-03-12')).toEqual(['2026-03-04', '2026-03-09', '2026-03-11']);
  });
  it('honours biweekly intervals', () => {
    const e = ev({ recurrence: { freq: 'WEEKLY', interval: 2 } });
    expect(dates(e, '2026-03-01', '2026-04-10')).toEqual(['2026-03-02', '2026-03-16', '2026-03-30']);
  });
  it('stops at COUNT even when the range starts later', () => {
    const e = ev({ recurrence: { freq: 'DAILY', interval: 1, count: 3 } });
    expect(dates(e, '2026-03-01', '2026-03-30')).toEqual(['2026-03-02', '2026-03-03', '2026-03-04']);
    expect(dates(e, '2026-03-04', '2026-03-30')).toEqual(['2026-03-04']);
  });
  it('stops at UNTIL inclusive', () => {
    const e = ev({ recurrence: { freq: 'DAILY', interval: 1, until: '2026-03-04' } });
    expect(dates(e, '2026-03-01', '2026-03-30')).toEqual(['2026-03-02', '2026-03-03', '2026-03-04']);
  });
  it('skips months too short for the day (31st) and leap days', () => {
    const e = ev({ start: '2026-01-31T15:00:00.000Z', end: '2026-01-31T16:00:00.000Z', recurrence: { freq: 'MONTHLY', interval: 1 } });
    expect(dates(e, '2026-01-01', '2026-06-30')).toEqual(['2026-01-31', '2026-03-31', '2026-05-31']);
    const y = ev({ start: '2024-02-29T15:00:00.000Z', end: '2024-02-29T16:00:00.000Z', recurrence: { freq: 'YEARLY', interval: 1 } });
    expect(dates(y, '2024-01-01', '2029-01-01')).toEqual(['2024-02-29', '2028-02-29']);
  });
  it('jumps ahead cheaply for series that started long ago', () => {
    const e = ev({ start: '2015-03-02T14:00:00.000Z', end: '2015-03-02T15:00:00.000Z', recurrence: { freq: 'WEEKLY', interval: 1 } });
    expect(dates(e, '2026-03-02', '2026-03-09')).toEqual(['2026-03-02']);
    const m = ev({ start: '2010-05-12T14:00:00.000Z', end: '2010-05-12T15:00:00.000Z', recurrence: { freq: 'MONTHLY', interval: 1 } });
    expect(dates(m, '2026-11-01', '2026-12-01')).toEqual(['2026-11-12']);
  });
  it('removes excluded dates', () => {
    const e = ev({ recurrence: { freq: 'DAILY', interval: 1 }, exdates: ['2026-03-03'] });
    expect(dates(e, '2026-03-02', '2026-03-05')).toEqual(['2026-03-02', '2026-03-04']);
  });
  it('keeps the creation zone wall time across the March DST change', () => {
    // 09:00 Toronto: 14:00Z before DST (EST), 13:00Z after (EDT) from 2026-03-08.
    const e = ev({ recurrence: { freq: 'DAILY', interval: 1 } });
    const occ = expandEvent(e, ...range('2026-03-06', '2026-03-12'), TZ);
    expect(occ.map((o) => wallMinutes(o.startMs, TZ))).toEqual(Array(occ.length).fill(9 * 60));
    expect(new Date(occ[0]!.startMs).toISOString()).toBe('2026-03-06T14:00:00.000Z');
    expect(new Date(occ[3]!.startMs).toISOString()).toBe('2026-03-09T13:00:00.000Z');
  });
  it('shows the series in another display zone at the shifted wall time', () => {
    const e = ev({ recurrence: { freq: 'DAILY', interval: 1 } });
    const occ = expandEvent(e, ...range('2026-03-02', '2026-03-03'), 'Europe/London');
    expect(wallMinutes(occ[0]!.startMs, 'Europe/London')).toBe(14 * 60);
  });
  it('expands all-day recurring events and keeps their span', () => {
    const e = ev({ allDay: true, start: '2026-03-02', end: '2026-03-04', recurrence: { freq: 'WEEKLY', interval: 1 } });
    const occ = expandEvent(e, ...range('2026-03-01', '2026-03-16'), TZ);
    expect(occ.map((o) => [o.startDate, o.endDate])).toEqual([['2026-03-02', '2026-03-04'], ['2026-03-09', '2026-03-11'], ['2026-03-16', '2026-03-18']].slice(0, occ.length));
    expect(occ.length).toBeGreaterThanOrEqual(2);
  });
  it('includes an occurrence that began before the range but still overlaps it', () => {
    const e = ev({ start: '2026-03-02T22:00:00.000Z', end: '2026-03-03T04:00:00.000Z' });
    expect(expandEvent(e, ...range('2026-03-03', '2026-03-04'), 'UTC')).toHaveLength(1);
  });
});

describe('RRULE text', () => {
  it('round-trips the supported subset', () => {
    for (const r of ['RRULE:FREQ=DAILY', 'RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE', 'RRULE:FREQ=MONTHLY;COUNT=6', 'RRULE:FREQ=YEARLY;UNTIL=20271231']) {
      const p = parseRRule(r)!;
      expect(formatRRule(p)).toBe(r);
    }
  });
  it('rejects rules it cannot show faithfully', () => {
    expect(parseRRule('RRULE:FREQ=MONTHLY;BYDAY=2TU')).toBeNull();
    expect(parseRRule('RRULE:FREQ=MONTHLY;BYSETPOS=-1;BYDAY=FR')).toBeNull();
    expect(parseRRule('RRULE:FREQ=HOURLY')).toBeNull();
  });
});
