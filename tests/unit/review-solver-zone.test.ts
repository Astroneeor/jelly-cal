import { describe, expect, it } from 'vitest';
import { buildHorizon, clockLabel, nowMinFor, wallToInstant, wallToMinute } from '../../src/time/zone';

const h = (date: string, zone: string, s = '00:00', e = '00:00') => {
  const r = buildHorizon({ date, zone, startWall: s, endWall: e });
  if (!r.ok) throw new Error(JSON.stringify(r.error));
  return r.value;
};

/** Review guards: DST day lengths and wall-time resolution in zones beyond the usual US/EU pair. */
describe('review: zone handling', () => {
  it('day lengths across odd transitions', () => {
    expect(h('2026-03-08', 'America/New_York').lengthMin).toBe(1380);
    expect(h('2026-11-01', 'America/New_York').lengthMin).toBe(1500);
    expect(h('2026-04-05', 'Australia/Lord_Howe').lengthMin).toBe(1470); // 30-minute fall-back
    expect(h('2026-10-04', 'Australia/Lord_Howe').lengthMin).toBe(1410); // 30-minute spring-forward
    expect(h('2026-03-29', 'Europe/London').lengthMin).toBe(1380);
    expect(h('2026-06-15', 'Asia/Kathmandu').lengthMin).toBe(1440);
  });

  it('a zone whose midnight does not exist on the spring-forward day (America/Santiago)', () => {
    const d = h('2026-09-06', 'America/Santiago');
    expect(d.lengthMin).toBe(1380);
    expect(clockLabel(d, 0)).toBe('01:00');
    expect(clockLabel(d, d.lengthMin)).toBe('00:00');
  });

  it('overnight horizon across fall-back is 9 elapsed hours, and the repeated hour resolves to the earlier instant', () => {
    const d = h('2026-10-31', 'America/New_York', '22:00', '06:00');
    expect(d.lengthMin).toBe(540);
    expect(wallToMinute(d, '01:30')).toEqual({ min: 210, adjusted: 'fold' });
    expect(wallToMinute(d, '02:00')).toEqual({ min: 300, adjusted: 'none' });
    expect(clockLabel(d, 120)).toBe('00:00');
  });

  it('a wall time in the spring-forward gap moves forward by the gap', () => {
    const r = wallToInstant('2026-03-08', '02:30', 'America/New_York');
    expect(r.adjusted).toBe('gap');
    expect(new Date(r.epochMs).toISOString()).toBe('2026-03-08T07:30:00.000Z');
  });

  it('now boundary: null before, floor inside, clamped after', () => {
    const d = h('2026-03-08', 'America/New_York');
    const start = Date.parse(d.startInstant);
    expect(nowMinFor(d, start - 1)).toBeNull();
    expect(nowMinFor(d, start + 59_999)).toBe(0);
    expect(nowMinFor(d, start + 10 * 86_400_000)).toBe(1380);
  });
});
