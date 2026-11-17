import { describe, expect, it } from 'vitest';
import { addMonths, monthGrid, navigate, rangeTitle, startOfWeek, visibleDates, visibleRange, isoWeek, wallMinutes } from '../../src/cal/dates';

describe('date navigation', () => {
  it('finds the start of the week for both week-start settings', () => {
    expect(startOfWeek('2026-11-12', 1)).toBe('2026-11-09'); // Thursday -> Monday
    expect(startOfWeek('2026-11-12', 0)).toBe('2026-11-08'); // -> Sunday
    expect(startOfWeek('2026-11-08', 1)).toBe('2026-11-02'); // Sunday belongs to the previous Monday week
  });
  it('steps by the view unit', () => {
    expect(navigate('2026-11-12', 'day', 1)).toBe('2026-11-13');
    expect(navigate('2026-11-12', 'week', -1)).toBe('2026-11-05');
    expect(navigate('2026-01-31', 'month', 1)).toBe('2026-02-28');
    expect(navigate('2026-03-31', 'month', -1)).toBe('2026-02-28');
    expect(navigate('2026-12-15', 'month', 1)).toBe('2027-01-15');
  });
  it('clamps month arithmetic across years', () => {
    expect(addMonths('2024-01-31', 1)).toBe('2024-02-29');
    expect(addMonths('2026-01-15', -2)).toBe('2025-11-15');
  });
  it('builds a six-week month grid starting on the configured weekday', () => {
    const g = monthGrid('2026-11-12', 1);
    expect(g).toHaveLength(6);
    expect(g[0]![0]).toBe('2026-10-26');
    expect(g[5]![6]).toBe('2026-12-06');
    expect(monthGrid('2026-11-12', 0)[0]![0]).toBe('2026-11-01');
  });
  it('lists the visible dates per view', () => {
    expect(visibleDates('2026-11-12', 'day', 1)).toEqual(['2026-11-12']);
    expect(visibleDates('2026-11-12', 'week', 1)).toHaveLength(7);
    expect(visibleDates('2026-11-12', 'month', 1)).toHaveLength(42);
  });
  it('computes the visible range in the zone, including a 25 hour DST day', () => {
    const r = visibleRange('2026-11-01', 'day', 1, 'America/New_York');
    expect((r.endMs - r.startMs) / 3_600_000).toBe(25);
    const w = visibleRange('2026-11-12', 'week', 1, 'America/Toronto');
    expect(w.endMs).toBeGreaterThan(w.startMs);
  });
  it('titles the range', () => {
    expect(rangeTitle('2026-11-12', 'month', 1)).toBe('November 2026');
    expect(rangeTitle('2026-11-12', 'week', 1)).toBe('Nov 9 – 15, 2026');
    expect(rangeTitle('2026-11-12', 'day', 1)).toBe('Thursday, November 12');
    expect(rangeTitle('2026-10-29', 'week', 1)).toBe('Oct 26 – Nov 1, 2026');
  });
  it('numbers ISO weeks', () => {
    expect(isoWeek('2026-01-01')).toBe(1);
    expect(isoWeek('2026-11-12')).toBe(46);
  });
  it('reads wall minutes in a zone', () => {
    expect(wallMinutes(Date.parse('2026-11-12T13:20:00Z'), 'America/Toronto')).toBe(8 * 60 + 20);
    expect(wallMinutes(Date.parse('2026-11-12T13:20:00Z'), 'Asia/Kolkata')).toBe(18 * 60 + 50);
  });
});
