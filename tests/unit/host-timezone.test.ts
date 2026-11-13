import { describe, expect, it } from 'vitest';

/**
 * Host capability probes the solver will depend on (SPEC: IANA zones, 23/25-hour DST days).
 * These verify the runtime's tz database, not product code.
 */
function offsetMinutes(instant: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(instant);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - instant.getTime()) / 60000);
}

/** UTC instant of local midnight for a calendar date in a zone (two-pass offset resolution). */
function localMidnight(y: number, m: number, d: number, timeZone: string): Date {
  const guess = Date.UTC(y, m - 1, d);
  let t = guess - offsetMinutes(new Date(guess), timeZone) * 60000;
  t = guess - offsetMinutes(new Date(t), timeZone) * 60000;
  return new Date(t);
}

const dayHours = (y: number, m: number, d: number, tz: string) =>
  (localMidnight(y, m, d + 1, tz).getTime() - localMidnight(y, m, d, tz).getTime()) / 3600000;

describe('host Intl/tz capability', () => {
  it('resolves IANA zones', () => {
    expect(Intl.supportedValuesOf('timeZone')).toEqual(
      expect.arrayContaining(['America/Edmonton', 'Europe/London', 'Australia/Lord_Howe']),
    );
    expect(() => new Intl.DateTimeFormat('en', { timeZone: 'Not/AZone' })).toThrow(RangeError);
  });

  it('accepts alias zones by construction even when the enumerated list omits them', () => {
    // Finding (Node 22 / ICU 78): supportedValuesOf lists 'Asia/Calcutta' but not 'Asia/Kolkata' or 'UTC'.
    // Zone validation must therefore construct a DateTimeFormat, never test list membership.
    for (const tz of ['Asia/Kolkata', 'UTC', 'Asia/Calcutta']) {
      expect(() => new Intl.DateTimeFormat('en', { timeZone: tz })).not.toThrow();
    }
    expect(offsetMinutes(new Date('2026-06-15T12:00:00Z'), 'Asia/Kolkata')).toBe(
      offsetMinutes(new Date('2026-06-15T12:00:00Z'), 'Asia/Calcutta'),
    );
  });

  it('sees 23-hour and 25-hour DST days', () => {
    expect(dayHours(2026, 3, 8, 'America/New_York')).toBe(23);
    expect(dayHours(2026, 11, 1, 'America/New_York')).toBe(25);
    expect(dayHours(2026, 3, 29, 'Europe/London')).toBe(23);
    expect(dayHours(2026, 10, 25, 'Europe/London')).toBe(25);
    expect(dayHours(2026, 6, 15, 'America/New_York')).toBe(24);
  });

  it('handles non-hour offsets and half-hour DST', () => {
    expect(offsetMinutes(new Date('2026-06-15T12:00:00Z'), 'Asia/Kolkata')).toBe(330);
    expect(dayHours(2026, 10, 4, 'Australia/Lord_Howe')).toBe(23.5);
  });

  it('is independent of the host zone setting', () => {
    expect(offsetMinutes(new Date('2026-01-15T12:00:00Z'), 'UTC')).toBe(0);
  });
});
