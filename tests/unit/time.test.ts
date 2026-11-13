import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import type { Horizon } from '../../src/domain/types';
import {
  addDays, buildHorizon, clockLabel, instantToMinute, isValidZone, localDateOf, minuteToInstant, nowMinFor,
  offsetLabel, offsetMinutes, wallToInstant, wallToMinute,
} from '../../src/time/zone';

type H = Omit<Horizon, 'nowMin'>;

function build(date: string, zone: string, startWall = '00:00', endWall = '00:00'): H {
  const r = buildHorizon({ date, zone, startWall, endWall });
  if (!r.ok) throw new Error(`buildHorizon failed: ${JSON.stringify(r.error)}`);
  return r.value;
}

const NY = 'America/New_York';

describe('zone validity and offsets', () => {
  it('validates by construction', () => {
    expect(isValidZone('Asia/Kolkata')).toBe(true);
    expect(isValidZone('UTC')).toBe(true);
    expect(isValidZone('America/Edmonton')).toBe(true);
    expect(isValidZone('Not/AZone')).toBe(false);
    expect(isValidZone('')).toBe(false);
  });

  it('reports fixed offsets east of UTC', () => {
    const t = Date.parse('2026-06-15T12:00:00Z');
    expect(offsetMinutes(t, 'Asia/Kolkata')).toBe(330);
    expect(offsetMinutes(t, NY)).toBe(-240);
    expect(offsetMinutes(Date.parse('2026-01-15T12:00:00Z'), NY)).toBe(-300);
    expect(offsetMinutes(t, 'UTC')).toBe(0);
    expect(offsetMinutes(Date.parse('2026-10-03T12:00:00Z'), 'Australia/Lord_Howe')).toBe(630);
  });

  it('gives the local date in the zone', () => {
    expect(localDateOf(Date.parse('2026-11-12T03:30:00Z'), NY)).toBe('2026-11-11');
    expect(localDateOf(Date.parse('2026-11-12T03:30:00Z'), 'Asia/Tokyo')).toBe('2026-11-12');
  });

  it('adds calendar days across month, year and leap boundaries', () => {
    expect(addDays('2026-01-31', 1)).toBe('2026-02-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });
});

describe('buildHorizon day lengths', () => {
  it.each([
    [NY, '2026-03-08', 1380],
    [NY, '2026-11-01', 1500],
    ['Europe/London', '2026-03-29', 1380],
    ['Europe/London', '2026-10-25', 1500],
    ['Australia/Lord_Howe', '2026-10-04', 1410],
    [NY, '2026-06-15', 1440],
    ['Asia/Kolkata', '2026-03-08', 1440],
  ])('%s %s whole day = %i min', (zone, date, len) => {
    expect(build(date, zone).lengthMin).toBe(len);
  });

  it('emits instants with Z and no milliseconds', () => {
    const h = build('2026-11-12', 'America/Toronto');
    expect(h.startInstant).toBe('2026-11-12T05:00:00Z');
    expect(h.endInstant).toBe('2026-11-13T05:00:00Z');
    expect(h.date).toBe('2026-11-12');
  });

  it('builds the New York fall-back day instants', () => {
    const h = build('2026-11-01', NY);
    expect(h.startInstant).toBe('2026-11-01T04:00:00Z');
    expect(h.endInstant).toBe('2026-11-02T05:00:00Z');
  });

  it('handles overnight windows, filed under the start date', () => {
    const h = build('2026-06-15', NY, '22:00', '06:00');
    expect(h.lengthMin).toBe(480);
    expect(h.date).toBe('2026-06-15');
    expect(h.startInstant).toBe('2026-06-16T02:00:00Z');
    expect(h.endInstant).toBe('2026-06-16T10:00:00Z');
  });

  it('overnight across fall-back is 540 and across spring-forward is 420', () => {
    expect(build('2026-10-31', NY, '22:00', '06:00').lengthMin).toBe(540);
    expect(build('2026-03-07', NY, '22:00', '06:00').lengthMin).toBe(420);
  });

  it('supports a same-day partial window', () => {
    expect(build('2026-06-15', NY, '07:00', '23:00').lengthMin).toBe(960);
  });

  it('rejects bad input with error values and never throws', () => {
    const base = { date: '2026-06-15', zone: NY, startWall: '00:00', endWall: '00:00' };
    expect(buildHorizon({ ...base, zone: 'Not/AZone' })).toEqual({ ok: false, error: { kind: 'bad-zone' } });
    expect(buildHorizon({ ...base, date: '2026-02-30' })).toEqual({ ok: false, error: { kind: 'bad-date' } });
    expect(buildHorizon({ ...base, date: '2026-6-15' })).toEqual({ ok: false, error: { kind: 'bad-date' } });
    expect(buildHorizon({ ...base, startWall: '25:00' })).toEqual({ ok: false, error: { kind: 'bad-time' } });
    expect(buildHorizon({ ...base, endWall: '12:60' })).toEqual({ ok: false, error: { kind: 'bad-time' } });
    expect(buildHorizon({ ...base, endWall: '9:00' })).toEqual({ ok: false, error: { kind: 'bad-time' } });
  });
});

describe('wallToInstant gap and fold', () => {
  it('moves a time in the spring-forward gap forward by the gap size', () => {
    const r = wallToInstant('2026-03-08', '02:30', NY);
    expect(r.adjusted).toBe('gap');
    expect(new Date(r.epochMs).toISOString()).toBe('2026-03-08T07:30:00.000Z'); // 03:30 EDT
    expect(offsetMinutes(r.epochMs, NY)).toBe(-240);
  });

  it('moves a Lord Howe 30-minute gap forward by 30 minutes', () => {
    const r = wallToInstant('2026-10-04', '02:10', 'Australia/Lord_Howe');
    expect(r.adjusted).toBe('gap');
    expect(new Date(r.epochMs).toISOString()).toBe('2026-10-03T15:40:00.000Z'); // 02:40 at +11:00
  });

  it('picks the earlier instant in a fold', () => {
    const r = wallToInstant('2026-11-01', '01:30', NY);
    expect(r.adjusted).toBe('fold');
    expect(new Date(r.epochMs).toISOString()).toBe('2026-11-01T05:30:00.000Z'); // EDT
  });

  it('is unadjusted on ordinary times and at gap/fold edges', () => {
    expect(wallToInstant('2026-03-08', '03:00', NY).adjusted).toBe('none');
    expect(wallToInstant('2026-03-08', '01:59', NY).adjusted).toBe('none');
    expect(wallToInstant('2026-11-01', '02:00', NY).adjusted).toBe('none');
    expect(new Date(wallToInstant('2026-06-15', '12:00', 'Asia/Kolkata').epochMs).toISOString()).toBe('2026-06-15T06:30:00.000Z');
  });
});

describe('labels', () => {
  it('shows 01:xx twice with different offsets across the fall-back', () => {
    const h = build('2026-11-01', NY);
    // start 04:00Z = 00:00 EDT; 01:30 EDT at min 90; 01:30 EST at min 150
    expect(clockLabel(h, 0)).toBe('00:00');
    expect(clockLabel(h, 90)).toBe('01:30');
    expect(clockLabel(h, 150)).toBe('01:30');
    expect(offsetLabel(h, 90)).toBe('UTC−04:00');
    expect(offsetLabel(h, 150)).toBe('UTC−05:00');
    expect(clockLabel(h, 1499)).toBe('23:59');
  });

  it('skips 02:xx across the spring-forward', () => {
    const h = build('2026-03-08', NY);
    expect(clockLabel(h, 119)).toBe('01:59');
    expect(clockLabel(h, 120)).toBe('03:00');
  });

  it('formats positive and half-hour offsets', () => {
    const h = build('2026-06-15', 'Asia/Kolkata');
    expect(offsetLabel(h, 0)).toBe('UTC+05:30');
    expect(offsetLabel(build('2026-06-15', 'UTC'), 0)).toBe('UTC+00:00');
  });
});

describe('nowMinFor, minute and instant conversion', () => {
  const h = build('2026-11-12', 'America/Toronto'); // 05:00Z start, 1440
  const start = Date.parse(h.startInstant);

  it('is null before, floored inside, clamped after', () => {
    expect(nowMinFor(h, start - 1)).toBeNull();
    expect(nowMinFor(h, start)).toBe(0);
    expect(nowMinFor(h, start + 59_999)).toBe(0);
    expect(nowMinFor(h, start + 61_000)).toBe(1);
    expect(nowMinFor(h, start + 1439 * 60_000 + 59_000)).toBe(1439);
    expect(nowMinFor(h, start + 1440 * 60_000)).toBe(1440);
    expect(nowMinFor(h, start + 10 * 86_400_000)).toBe(1440);
  });

  it('round-trips minute and instant', () => {
    expect(minuteToInstant(h, 0)).toBe('2026-11-12T05:00:00Z');
    expect(minuteToInstant(h, 735)).toBe('2026-11-12T17:15:00Z');
    expect(instantToMinute(h, '2026-11-12T17:15:00Z')).toBe(735);
    expect(instantToMinute(h, start + 90_000)).toBe(1.5);
    expect(instantToMinute(h, '2026-11-12T04:00:00Z')).toBe(-60);
    expect(instantToMinute(h, '2026-11-13T06:00:00Z')).toBe(1500);
    for (const m of [0, 1, 719, 1440]) expect(instantToMinute(h, minuteToInstant(h, m))).toBe(m);
  });
});

describe('wallToMinute', () => {
  const overnight = build('2026-06-15', NY, '22:00', '06:00');

  it('finds times after midnight in an overnight horizon', () => {
    expect(wallToMinute(overnight, '22:00')).toEqual({ min: 0, adjusted: 'none' });
    expect(wallToMinute(overnight, '23:30')).toEqual({ min: 90, adjusted: 'none' });
    expect(wallToMinute(overnight, '01:00')).toEqual({ min: 180, adjusted: 'none' });
  });

  it('is end-inclusive and null outside the window', () => {
    expect(wallToMinute(overnight, '06:00')).toEqual({ min: 480, adjusted: 'none' });
    expect(wallToMinute(overnight, '12:00')).toBeNull();
    expect(wallToMinute(overnight, '06:01')).toBeNull();
    expect(wallToMinute(overnight, '21:59')).toBeNull();
  });

  it('rejects malformed input as null', () => {
    expect(wallToMinute(overnight, '25:00')).toBeNull();
    expect(wallToMinute(overnight, 'noon')).toBeNull();
  });

  it('applies gap and fold rules', () => {
    expect(wallToMinute(build('2026-03-08', NY), '02:30')).toEqual({ min: 150, adjusted: 'gap' });
    expect(wallToMinute(build('2026-11-01', NY), '01:30')).toEqual({ min: 90, adjusted: 'fold' });
    expect(wallToMinute(build('2026-11-01', NY), '03:00')).toEqual({ min: 3 * 60 + 60, adjusted: 'none' });
  });

  it('maps whole-day 00:00 to the start', () => {
    expect(wallToMinute(build('2026-06-15', NY), '00:00')).toEqual({ min: 0, adjusted: 'none' });
  });
});

describe('property: whole days', () => {
  const zones = ['America/New_York', 'Europe/London', 'Asia/Kolkata', 'Asia/Tokyo', 'Australia/Lord_Howe', 'America/Edmonton'];
  it('has a DST-shaped length and starts at 00:00', () => {
    fc.assert(
      fc.property(
        fc.integer({ min: Date.UTC(2020, 0, 1), max: Date.UTC(2030, 11, 31) }),
        fc.constantFrom(...zones),
        (ms, zone) => {
          const date = new Date(ms).toISOString().slice(0, 10);
          const h = build(date, zone);
          expect([1380, 1410, 1440, 1470, 1500]).toContain(h.lengthMin);
          expect(clockLabel(h, 0)).toBe('00:00');
          expect(localDateOf(Date.parse(h.startInstant), zone)).toBe(date);
        },
      ),
      { numRuns: 300 },
    );
  });
});
