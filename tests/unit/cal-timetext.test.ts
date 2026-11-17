import { describe, expect, it } from 'vitest';
import { parseTimeText, timeText } from '../../src/cal/dates';

describe('time text', () => {
  it('formats by the 12/24 hour setting', () => {
    expect(timeText(0, false)).toBe('00:00');
    expect(timeText(14 * 60 + 5, false)).toBe('14:05');
    expect(timeText(0, true)).toBe('12:00 AM');
    expect(timeText(12 * 60, true)).toBe('12:00 PM');
    expect(timeText(15 * 60 + 30, true)).toBe('3:30 PM');
  });
  it('parses what people type, in either mode', () => {
    const cases: [string, number | null][] = [
      ['14:30', 870], ['1430', 870], ['9', 540], ['09:05', 545], ['2pm', 840], ['2:30 pm', 870], ['2:30p', 870], ['2:30 P.M.', 870],
      ['12am', 0], ['12 AM', 0], ['12pm', 720], ['12:15a', 15], ['9.15', 555], ['930', 570], ['0', 0], ['23:59', 1439],
      ['24:00', null], ['13pm', null], ['0pm', null], ['9:60', null], ['', null], ['abc', null], ['9:5', null],
    ];
    for (const [text, want] of cases) expect([text, parseTimeText(text)]).toEqual([text, want]);
  });
  it('round-trips every quarter hour in both modes', () => {
    for (let m = 0; m < 1440; m += 15) {
      expect(parseTimeText(timeText(m, false))).toBe(m);
      expect(parseTimeText(timeText(m, true))).toBe(m);
    }
  });
});
