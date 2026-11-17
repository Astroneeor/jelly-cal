import { describe, expect, it } from 'vitest';
import { clip, layoutMonthWeek } from '../../src/cal/layout';
import type { CalEvent } from '../../src/cal/model';
import { expandAll } from '../../src/cal/recurrence';
import { dayStartMs, instantAt } from '../../src/cal/dates';

const TZ = 'America/Toronto';
const ev = (id: string, over: Partial<CalEvent>): CalEvent => ({ id, calendarId: 'local:personal', source: 'local', title: id, allDay: false, start: '', end: '', tz: TZ, ...over });
const timed = (id: string, d1: string, m1: number, d2: string, m2: number) => ev(id, { start: new Date(instantAt(d1, m1, TZ)).toISOString(), end: new Date(instantAt(d2, m2, TZ)).toISOString() });
const week = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-21', '2026-11-22'];
const occs = (events: CalEvent[]) => expandAll(events, dayStartMs('2026-11-09', TZ), dayStartMs('2026-11-30', TZ), TZ);

describe('clip: a timed event across midnight', () => {
  const s = instantAt('2026-11-17', 22 * 60, TZ);
  const e = instantAt('2026-11-18', 2 * 60, TZ);
  it('covers the end of the first day and the start of the second', () => {
    expect(clip(s, e, '2026-11-17', TZ)).toEqual({ startMin: 1320, endMin: 1440, first: true, last: false });
    expect(clip(s, e, '2026-11-18', TZ)).toEqual({ startMin: 0, endMin: 120, first: false, last: true });
    expect(clip(s, e, '2026-11-16', TZ)).toBeNull();
    expect(clip(s, e, '2026-11-19', TZ)).toBeNull();
  });
  it('a three-day event fills the middle day completely', () => {
    const mid = clip(instantAt('2026-11-17', 600, TZ), instantAt('2026-11-19', 600, TZ), '2026-11-18', TZ);
    expect(mid).toEqual({ startMin: 0, endMin: 1440, first: false, last: false });
  });
  it('an event ending exactly at midnight does not leak onto the next day', () => {
    expect(clip(instantAt('2026-11-17', 1200, TZ), instantAt('2026-11-18', 0, TZ), '2026-11-18', TZ)).toBeNull();
    expect(clip(instantAt('2026-11-17', 1200, TZ), instantAt('2026-11-18', 0, TZ), '2026-11-17', TZ)).toMatchObject({ endMin: 1440, last: true });
  });
  it('the DST fall-back day is clipped by wall time (25 hours)', () => {
    const s2 = instantAt('2026-11-01', 23 * 60, TZ);
    const e2 = instantAt('2026-11-02', 60, TZ);
    expect(clip(s2, e2, '2026-11-01', TZ)).toMatchObject({ startMin: 1380, endMin: 1440 });
    expect(clip(s2, e2, '2026-11-02', TZ)).toMatchObject({ startMin: 0, endMin: 60 });
  });
});

describe('layoutMonthWeek', () => {
  it('gives a multi-day event the same lane in every day it crosses, with connected ends', () => {
    const days = layoutMonthWeek(occs([timed('Overnight', '2026-11-17', 22 * 60, '2026-11-19', 2 * 60)]), week);
    const lane = (i: number) => days[i]!.lanes[0];
    expect(lane(0)).toBeNull();
    expect(lane(1)).toMatchObject({ l: false, r: true, label: true });
    expect(lane(2)).toMatchObject({ l: true, r: true, label: false });
    expect(lane(3)).toMatchObject({ l: true, r: false, label: false });
    expect(lane(4)).toBeNull();
  });

  it('puts all-day events in lanes above timed single-day events, and packs lanes', () => {
    const e = [
      ev('Trip', { allDay: true, start: '2026-11-17', end: '2026-11-20' }),
      ev('Offsite', { allDay: true, start: '2026-11-19', end: '2026-11-21' }),
      ev('Holiday', { allDay: true, start: '2026-11-16', end: '2026-11-17' }),
      timed('Lunch', '2026-11-17', 12 * 60, '2026-11-17', 13 * 60),
    ];
    const days = layoutMonthWeek(occs(e), week);
    expect(days[1]!.lanes.map((l) => l?.occ.event.title ?? null)).toEqual(['Trip', null]);
    expect(days[1]!.singles.map((o) => o.event.title)).toEqual(['Lunch']);
    // Holiday (Mon) and Trip (Tue-Thu) share lane 0; Offsite (Thu-Fri) overlaps Trip on Thursday so it takes lane 1.
    expect(days[3]!.lanes.map((l) => l?.occ.event.title ?? null).sort()).toEqual(['Offsite', 'Trip']);
    const offsiteLane = days[3]!.lanes.findIndex((l) => l?.occ.event.title === 'Offsite');
    expect(days[4]!.lanes[offsiteLane]?.occ.event.title).toBe('Offsite');
    expect(days[3]!.lanes.length).toBe(days[0]!.lanes.length);
  });

  it('shows the title again at the start of the next week row for an event that wraps', () => {
    const e = [ev('Long', { allDay: true, start: '2026-11-20', end: '2026-11-25' })];
    const nextWeek = ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'];
    const first = layoutMonthWeek(occs(e), week);
    const second = layoutMonthWeek(occs(e), nextWeek);
    expect(first[6]!.lanes[0]).toMatchObject({ l: true, r: true, label: false }); // Sunday, continues into next row
    expect(first[4]!.lanes[0]).toMatchObject({ l: false, r: true, label: true });
    expect(second[0]!.lanes[0]).toMatchObject({ l: true, label: true });
    expect(second[1]!.lanes[0]).toMatchObject({ l: true, r: false });
    expect(second[2]!.lanes[0]).toBeNull();
  });
});
