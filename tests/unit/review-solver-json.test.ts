import { afterEach, describe, expect, it } from 'vitest';
import { icsCalendar } from '../../src/adapters/calendar-ics';
import { validateDoc } from '../../src/adapters/json-io';

const doc = (over: Record<string, unknown> = {}, horizon: Record<string, unknown> = {}) => ({
  schemaVersion: 1, id: 'd', revision: 1,
  horizon: { date: '2026-11-13', zone: 'UTC', startInstant: '2026-11-13T00:00:00Z', endInstant: '2026-11-14T00:00:00Z', lengthMin: 1440, ...horizon },
  mode: 'proportional', breakFloorMin: 0, anchors: [], tasks: [], allocations: [], ...over,
});

const savedTz = process.env.TZ;
afterEach(() => {
  if (savedTz === undefined) delete process.env.TZ;
  else process.env.TZ = savedTz;
});

describe('review: JSON import validation', () => {
  it('rejects horizon instants that are not UTC ISO-8601 with a trailing Z (types.ts InstantISO contract)', () => {
    for (const s of ['2026-11-13T00:00:00', 'Fri, 13 Nov 2026 00:00:00 GMT', '2026-11-13T00:00:00+00:00']) {
      expect(validateDoc(doc({}, { startInstant: s })).ok, s).toBe(false);
    }
  });

  it('verdict does not depend on the host time zone', () => {
    // Zone-less ISO date-times are parsed as HOST local time by Date.parse.
    const d = doc({}, { date: '2026-03-08', startInstant: '2026-03-08T00:00:00', endInstant: '2026-03-09T00:00:00', lengthMin: 1440 });
    process.env.TZ = 'UTC';
    const inUtc = validateDoc(d).ok;
    process.env.TZ = 'America/New_York';
    const inNy = validateDoc(d).ok;
    expect(inNy).toBe(inUtc);
  });

  it('an accepted offset-form instant produces a malformed ICS DTSTAMP on export', async () => {
    const r = validateDoc(doc({}, { startInstant: '2026-11-13T00:00:00+00:00' }));
    if (!r.ok) return; // rejecting it is the fix
    const ics = await icsCalendar.exportDay({ ...r.value, anchors: [{ id: 'a', title: 'A', startMin: 60, endMin: 120, source: 'manual' }] });
    const stamp = ics.split('\r\n').find((l) => l.startsWith('DTSTAMP:'))!;
    expect(stamp).toMatch(/^DTSTAMP:\d{8}T\d{6}Z$/);
  });

  it('rejects a revision beyond Number.MAX_SAFE_INTEGER (revision + 1 === revision breaks optimistic checks)', () => {
    const r = validateDoc(doc({ revision: 2 ** 53 }));
    expect(r.ok).toBe(false);
  });
});
