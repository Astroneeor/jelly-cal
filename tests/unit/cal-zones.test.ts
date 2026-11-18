import { describe, expect, it } from 'vitest';
import { FALLBACK_ZONES, gutterLabel, listZones, offsetLabel, offsetMin, rangeInZones, searchZones, zoneCity, zoneShort } from '../../src/cal/zones';
import { normalizeJelly } from '../../src/cal/jelly';

describe('time zones', () => {
  it('lists IANA zones, with UTC and a fallback list', () => {
    expect(listZones()).toContain('Europe/London');
    expect(listZones()).toContain('UTC');
    expect(FALLBACK_ZONES).toContain('Asia/Tokyo');
  });
  it('searches by city, region or part of the name, best matches first, excluding chosen ones', () => {
    const all = ['Europe/London', 'America/Toronto', 'Asia/Tokyo', 'America/Argentina/Buenos_Aires', 'Europe/Lisbon'];
    expect(searchZones('lon', all)).toEqual(['Europe/London']);
    expect(searchZones('buenos aires', all)).toEqual(['America/Argentina/Buenos_Aires']);
    expect(searchZones('europe', all)).toEqual(['Europe/London', 'Europe/Lisbon']);
    expect(searchZones('to', all, ['Asia/Tokyo']).sort()).toEqual(['America/Toronto']);
    expect(searchZones('zzz', all)).toEqual([]);
    expect(zoneCity('America/Argentina/Buenos_Aires')).toBe('Buenos Aires');
  });
  it('computes offsets, including half-hour zones and daylight saving', () => {
    const winter = Date.parse('2026-01-15T12:00:00Z');
    const summer = Date.parse('2026-07-15T12:00:00Z');
    expect(offsetMin('America/Toronto', winter)).toBe(-300);
    expect(offsetMin('America/Toronto', summer)).toBe(-240);
    expect(offsetLabel('Asia/Kolkata', winter)).toBe('UTC+5:30');
    expect(offsetLabel('America/Toronto', winter)).toBe('UTC-5');
    expect(zoneShort('UTC', winter)).toBe('UTC');
  });
  it('labels a gutter hour with the other zone clock and a day shift', () => {
    // 10:00 Toronto (EST) is 15:00 London and 00:00 next day in Tokyo
    expect(gutterLabel('2026-01-15', 600, 'America/Toronto', 'Europe/London', false)).toEqual({ text: '15:00', dayShift: 0 });
    expect(gutterLabel('2026-01-15', 600, 'America/Toronto', 'Asia/Tokyo', false)).toEqual({ text: '00:00', dayShift: 1 });
    expect(gutterLabel('2026-01-15', 60, 'America/Toronto', 'Pacific/Honolulu', true)).toEqual({ text: '8 PM', dayShift: -1 });
  });
  it('writes the event time in each zone for the hover title', () => {
    const s = Date.parse('2026-01-15T15:00:00Z');
    const t = rangeInZones(s, s + 3_600_000, ['America/Toronto', 'Europe/London', 'Not/AZone'], false);
    expect(t.split('\n')).toHaveLength(2);
    expect(t).toContain('10:00 – 11:00');
    expect(t).toContain('15:00 – 16:00');
    expect(t).toContain('UTC+0');
  });
  it('stored jelly blocks without the new fields still load', () => {
    expect(normalizeJelly([{ id: 'a', title: 'x', date: '2026-01-01', targetMin: 20, minMin: 5, maxMin: 60, done: false }])[0]!.durationMin).toBe(20);
  });
});
