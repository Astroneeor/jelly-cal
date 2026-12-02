import { describe, expect, it } from 'vitest';
import { shiftMaster, splitRecurrence } from '../../src/cal/google/series';
import type { CalEvent } from '../../src/cal/model';

// Kept because the server bundles src/cal/google/series.ts. Mon 2026-03-02 09:00 Toronto, every Mon/Wed/Fri.
const TZ = 'America/Toronto';
const master: CalEvent = {
  id: 'm1', googleId: 'm1', calendarId: 'work', source: 'google', title: 'Standup', allDay: false,
  start: '2026-03-02T14:00:00.000Z', end: '2026-03-02T14:30:00.000Z', tz: TZ, recurrence: { freq: 'WEEKLY', interval: 1, byDay: [1, 3, 5] }, rawRecurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR'],
};

describe('Google series helpers', () => {
  it('shiftMaster applies an instance edit to the whole series', () => {
    const original: CalEvent = { ...master, id: 'm1_0304', start: '2026-03-04T14:00:00.000Z', end: '2026-03-04T14:30:00.000Z' };
    const edited: CalEvent = { ...original, title: 'Stand-up', start: '2026-03-04T15:00:00.000Z', end: '2026-03-04T15:30:00.000Z' };
    const m = shiftMaster(master, original, edited);
    expect(m.title).toBe('Stand-up');
    expect(m.start).toBe('2026-03-02T15:00:00.000Z');
    expect(m.end).toBe('2026-03-02T15:30:00.000Z');
  });
  it('splitRecurrence ends the head before the cut and keeps the rule for the tail', () => {
    const r = splitRecurrence(master, master.rawRecurrence!, { allDay: false, date: '2026-03-09', startMs: Date.parse('2026-03-09T13:00:00Z') });
    expect(r).not.toBeNull();
    expect(r!.head[0]).toMatch(/UNTIL=20260309T125959Z/);
    expect(r!.tail[0]).toMatch(/^RRULE:FREQ=WEEKLY/);
    expect(r!.tail[0]).not.toMatch(/UNTIL/);
  });
});
