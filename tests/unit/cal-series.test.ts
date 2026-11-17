import { describe, expect, it } from 'vitest';
import { localDateOf } from '../../src/cal/dates';
import { draftFromOccurrence } from '../../src/cal/editing';
import type { CalEvent } from '../../src/cal/model';
import { expandAll } from '../../src/cal/recurrence';
import { applyOp, inSeries, planDelete, planEdit, type SeriesOp } from '../../src/cal/series';

const TZ = 'America/Toronto';
const DAY = (d: string) => Date.parse(`${d}T00:00:00Z`);
let seq = 0;
const newId = () => `n${++seq}`;
const ctx = { zone: TZ, newId, source: 'local' as const };

// Mon 2026-03-02 09:00 Toronto (EST, 14:00Z), daily-ish series on Mon/Wed/Fri
const master = (over: Partial<CalEvent> = {}): CalEvent => ({
  id: 'm', calendarId: 'local:personal', source: 'local', title: 'Standup', allDay: false,
  start: '2026-03-02T14:00:00.000Z', end: '2026-03-02T14:30:00.000Z', tz: TZ,
  recurrence: { freq: 'WEEKLY', interval: 1, byDay: [1, 3, 5] }, ...over,
});
const plain = (e: CalEvent, over: Partial<CalEvent> = {}): CalEvent => { const { recurrence: _r, ...rest } = e; return { ...rest, ...over }; };
const show = (list: readonly CalEvent[], a = '2026-03-01', b = '2026-03-22') =>
  expandAll(list, DAY(a), DAY(b), TZ).map((o) => `${localDateOf(o.startMs, TZ)} ${o.event.title}`);
const occOf = (list: readonly CalEvent[], date: string) => expandAll(list, DAY('2026-03-01'), DAY('2026-04-30'), TZ).find((o) => localDateOf(o.startMs, TZ) === date)!;
const apply = (list: readonly CalEvent[], op: SeriesOp) => applyOp(list, op).list;
const draftOf = (list: readonly CalEvent[], date: string, patch: object) => ({ ...draftFromOccurrence(occOf(list, date), TZ), ...patch });

describe('recurrence exceptions and series splitting (local)', () => {
  it('this event: edits one occurrence through an exception and an EXDATE', () => {
    const list = [master()];
    const occ = occOf(list, '2026-03-04');
    const r = planEdit(list, occ, 'this', draftOf(list, '2026-03-04', { title: 'Standup (moved)', startTime: '11:00', endTime: '11:30' }), ctx);
    if (!r.ok) throw new Error(r.error);
    const next = apply(list, r.op);
    expect(next.find((e) => e.id === 'm')!.exdates).toEqual(['2026-03-04']);
    expect(r.saved).toMatchObject({ recurringEventId: 'm', originalDate: '2026-03-04', title: 'Standup (moved)' });
    expect(r.saved.recurrence).toBeUndefined();
    const days = show(next, '2026-03-02', '2026-03-07');
    expect(days).toEqual(['2026-03-02 Standup', '2026-03-04 Standup (moved)', '2026-03-06 Standup']);
    const moved = expandAll(next, DAY('2026-03-04'), DAY('2026-03-05'), TZ)[0]!;
    expect(moved.startMs).toBe(Date.parse('2026-03-04T16:00:00Z'));
    expect(moved.instanceDate).toBe('2026-03-04');
  });

  it('editing an exception again with "this event" updates it in place', () => {
    let list = [master()];
    const first = planEdit(list, occOf(list, '2026-03-04'), 'this', draftOf(list, '2026-03-04', { title: 'A' }), ctx);
    if (!first.ok) throw new Error(first.error);
    list = apply(list, first.op);
    const again = planEdit(list, occOf(list, '2026-03-04'), 'this', draftOf(list, '2026-03-04', { title: 'B' }), ctx);
    if (!again.ok) throw new Error(again.error);
    list = apply(list, again.op);
    expect(list.filter((e) => e.recurringEventId === 'm')).toHaveLength(1);
    expect(show(list, '2026-03-04', '2026-03-05')).toEqual(['2026-03-04 B']);
    expect(list.find((e) => e.id === 'm')!.exdates).toEqual(['2026-03-04']);
  });

  it('all events: shifts the whole series by what was done to the occurrence, keeping exceptions', () => {
    let list = [master()];
    const ex = planDelete(list, occOf(list, '2026-03-04'), 'this');
    list = apply(list, ex);
    const r = planEdit(list, occOf(list, '2026-03-06'), 'all', draftOf(list, '2026-03-06', { title: 'Sync', startTime: '10:00', endTime: '10:30' }), ctx);
    if (!r.ok) throw new Error(r.error);
    list = apply(list, r.op);
    expect(list).toHaveLength(1);
    expect(show(list, '2026-03-02', '2026-03-09')).toEqual(['2026-03-02 Sync', '2026-03-06 Sync']);
    expect(expandAll(list, DAY('2026-03-02'), DAY('2026-03-03'), TZ)[0]!.startMs).toBe(Date.parse('2026-03-02T15:00:00Z'));
  });

  it('this and following: ends the old series the day before and starts a new one', () => {
    const list = [master({ exdates: ['2026-03-04', '2026-03-13'] })];
    const r = planEdit(list, occOf(list, '2026-03-11'), 'following', draftOf(list, '2026-03-11', { title: 'Standup v2', startTime: '10:00', endTime: '10:30' }), ctx);
    if (!r.ok) throw new Error(r.error);
    const next = apply(list, r.op);
    expect(next).toHaveLength(2);
    const head = next.find((e) => e.id === 'm')!;
    expect(head.recurrence).toMatchObject({ freq: 'WEEKLY', until: '2026-03-10' });
    expect(head.exdates).toEqual(['2026-03-04']);
    const tail = next.find((e) => e.id !== 'm')!;
    expect(tail.exdates).toEqual(['2026-03-13']);
    expect(tail.recurrence).toMatchObject({ freq: 'WEEKLY', byDay: [1, 3, 5] });
    expect(show(next, '2026-03-09', '2026-03-16')).toEqual(['2026-03-09 Standup', '2026-03-11 Standup v2']);
    expect(show(next, '2026-03-16', '2026-03-21')).toEqual(['2026-03-16 Standup v2', '2026-03-18 Standup v2', '2026-03-20 Standup v2']);
  });

  it('this and following on the first occurrence is the same as all events', () => {
    const list = [master()];
    const r = planEdit(list, occOf(list, '2026-03-02'), 'following', draftOf(list, '2026-03-02', { title: 'Renamed' }), ctx);
    if (!r.ok) throw new Error(r.error);
    const next = apply(list, r.op);
    expect(next).toHaveLength(1);
    expect(next[0]!.title).toBe('Renamed');
  });

  it('splitting keeps a COUNT total: 6 occurrences split after 2 leave 4 in the new series', () => {
    const list = [master({ recurrence: { freq: 'WEEKLY', interval: 1, byDay: [1, 3, 5], count: 6 } })];
    const r = planEdit(list, occOf(list, '2026-03-06'), 'following', draftOf(list, '2026-03-06', { title: 'Later' }), ctx);
    if (!r.ok) throw new Error(r.error);
    const next = apply(list, r.op);
    expect(show(next, '2026-03-01', '2026-04-30').length).toBe(6);
    expect(next.find((e) => e.id === 'm')!.recurrence!.count).toBeUndefined();
    expect(r.saved.recurrence!.count).toBe(4);
  });

  it('changing the repeat pattern on a split starts a fresh series and drops later exceptions', () => {
    let list = [master()];
    const e1 = planEdit(list, occOf(list, '2026-03-13'), 'this', draftOf(list, '2026-03-13', { title: 'Odd one' }), ctx);
    if (!e1.ok) throw new Error(e1.error);
    list = apply(list, e1.op);
    const r = planEdit(list, occOf(list, '2026-03-09'), 'following', draftOf(list, '2026-03-09', { repeat: 'daily' }), ctx);
    if (!r.ok) throw new Error(r.error);
    const next = apply(list, r.op);
    expect(next.some((e) => e.originalDate)).toBe(false);
    expect(r.saved.recurrence).toEqual({ freq: 'DAILY', interval: 1 });
  });

  it('exceptions after the split follow the new series when the pattern is unchanged', () => {
    let list = [master()];
    const e1 = planEdit(list, occOf(list, '2026-03-13'), 'this', draftOf(list, '2026-03-13', { title: 'Odd one' }), ctx);
    if (!e1.ok) throw new Error(e1.error);
    list = apply(list, e1.op);
    const r = planEdit(list, occOf(list, '2026-03-09'), 'following', draftOf(list, '2026-03-09', { title: 'New name' }), ctx);
    if (!r.ok) throw new Error(r.error);
    const next = apply(list, r.op);
    expect(next.find((e) => e.originalDate)!.recurringEventId).toBe(r.saved.id);
    expect(show(next, '2026-03-13', '2026-03-14')).toEqual(['2026-03-13 Odd one']);
  });

  it('delete: this adds an EXDATE; following ends the series; all removes it and its exceptions', () => {
    const list = [master()];
    const one = apply(list, planDelete(list, occOf(list, '2026-03-04'), 'this'));
    expect(show(one, '2026-03-02', '2026-03-07')).toEqual(['2026-03-02 Standup', '2026-03-06 Standup']);
    const fol = apply(list, planDelete(list, occOf(list, '2026-03-11'), 'following'));
    expect(show(fol, '2026-03-01', '2026-04-30').at(-1)).toBe('2026-03-09 Standup');
    const withEx = apply(list, (planEdit(list, occOf(list, '2026-03-13'), 'this', draftOf(list, '2026-03-13', { title: 'X' }), ctx) as { op: SeriesOp }).op);
    expect(apply(withEx, planDelete(withEx, occOf(withEx, '2026-03-09'), 'all'))).toEqual([]);
    expect(apply(list, planDelete(list, occOf(list, '2026-03-02'), 'following'))).toEqual([]);
  });

  it('deleting an exception with "this event" leaves the EXDATE so the original does not come back', () => {
    let list = [master()];
    const e = planEdit(list, occOf(list, '2026-03-04'), 'this', draftOf(list, '2026-03-04', { title: 'X' }), ctx);
    if (!e.ok) throw new Error(e.error);
    list = apply(list, e.op);
    list = apply(list, planDelete(list, occOf(list, '2026-03-04'), 'this'));
    expect(show(list, '2026-03-02', '2026-03-07')).toEqual(['2026-03-02 Standup', '2026-03-06 Standup']);
  });

  it('applyOp returns an inverse that restores the list exactly', () => {
    const list = [master(), plain(master(), { id: 'other' })];
    const r = planEdit(list, occOf(list, '2026-03-11'), 'following', draftOf(list, '2026-03-11', { title: 'Z' }), ctx);
    if (!r.ok) throw new Error(r.error);
    const { list: next, inverse } = applyOp(list, r.op);
    expect(next.length).toBe(3);
    expect(applyOp(next, inverse).list).toEqual(list);
  });

  it('inSeries is true for series, exceptions and Google instances only', () => {
    const m = master();
    const exc = plain(m, { id: 'x', recurringEventId: 'm', originalDate: '2026-03-04' });
    expect(inSeries(m, [m])).toBe(true);
    expect(inSeries(exc, [m, exc])).toBe(true);
    expect(inSeries(exc, [exc])).toBe(false);
    expect(inSeries(plain(m), [])).toBe(false);
    expect(inSeries(plain(m, { source: 'google', recurringEventId: 'g1' }), [])).toBe(true);
  });

  it('all-day series: this and following', () => {
    const m: CalEvent = { id: 'a', calendarId: 'local:personal', source: 'local', title: 'Trash', allDay: true, start: '2026-03-02', end: '2026-03-03', tz: TZ, recurrence: { freq: 'WEEKLY', interval: 1, byDay: [1] } };
    const list = [m];
    const r = planEdit(list, occOf(list, '2026-03-16'), 'following', draftOf(list, '2026-03-16', { title: 'Recycling' }), ctx);
    if (!r.ok) throw new Error(r.error);
    const next = apply(list, r.op);
    expect(show(next, '2026-03-01', '2026-04-06')).toEqual(['2026-03-02 Trash', '2026-03-09 Trash', '2026-03-16 Recycling', '2026-03-23 Recycling', '2026-03-30 Recycling']);
  });

  it('turning a timed series into an all-day series keeps its dates', () => {
    const list = [master()];
    const r = planEdit(list, occOf(list, '2026-03-04'), 'all', draftOf(list, '2026-03-04', { allDay: true }), ctx);
    if (!r.ok) throw new Error(r.error);
    expect(r.saved).toMatchObject({ allDay: true, start: '2026-03-02', end: '2026-03-03' });
    expect(show(apply(list, r.op), '2026-03-02', '2026-03-07')).toEqual(['2026-03-02 Standup', '2026-03-04 Standup', '2026-03-06 Standup']);
  });
});
