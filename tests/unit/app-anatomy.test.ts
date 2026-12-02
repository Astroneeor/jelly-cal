import { describe, expect, it } from 'vitest';
import { anatomy } from '../../src/app/ui/anatomy';

const ppm = 1; // 60 px per hour
const at = (min: number, meta = false) => anatomy(min * ppm - 1, min, meta);

describe('event anatomy: how much text fits', () => {
  it('15 and 20 minute blocks: one 11.5 px line with title and start time', () => {
    expect(at(15)).toMatchObject({ mode: 'row', xs: true, clamp: 1 });
    expect(at(20)).toMatchObject({ mode: 'row', xs: true, clamp: 1 });
  });
  it('30 minutes: one 13 px line, time inline', () => {
    expect(at(30)).toMatchObject({ mode: 'row', xs: false, clamp: 1 });
  });
  it('45 minutes: the title wraps to two lines and the time follows it inline', () => {
    expect(at(45)).toMatchObject({ mode: 'flow', clamp: 2 });
  });
  it('an hour: two title lines and the time on its own line', () => {
    expect(at(60)).toMatchObject({ mode: 'stack', clamp: 2, meta: false });
  });
  it('long events get a location line and up to four title lines', () => {
    const a = at(120, true);
    expect(a).toMatchObject({ mode: 'stack', meta: true });
    expect(a.clamp).toBeGreaterThanOrEqual(3);
    expect(a.clamp).toBeLessThanOrEqual(4);
    expect(at(120, false).meta).toBe(false);
  });
  it('never gives the time its own line before the title has two', () => {
    for (let m = 21; m <= 240; m++) {
      const a = at(m, true);
      if (a.mode === 'stack') expect(a.clamp).toBeGreaterThanOrEqual(2);
      expect(a.clamp).toBeGreaterThanOrEqual(1);
    }
  });
  it('fits the visible part when a cascading event covers the rest', () => {
    // a two-hour event covered after 30 minutes behaves like a 30-minute one
    expect(anatomy(30 * ppm - 1, 30)).toMatchObject({ mode: 'row' });
  });
});
