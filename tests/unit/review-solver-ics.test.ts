import { describe, expect, it } from 'vitest';
import { icsCalendar } from '../../src/adapters/calendar-ics';
import { exportDoc, importDoc } from '../../src/adapters/json-io';
import type { ScheduleDoc } from '../../src/domain/types';
import { buildHorizon } from '../../src/time/zone';

const horizon = (date: string, zone: string, startWall = '00:00', endWall = '00:00') => {
  const r = buildHorizon({ date, zone, startWall, endWall });
  if (!r.ok) throw new Error('bad horizon');
  return r.value;
};
const cal = (...events: string[][]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flatMap((e) => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');

describe('review: ICS import', () => {
  it('gives distinct anchor ids to two distinct UID-less events that start at the same time', async () => {
    const day = horizon('2026-11-13', 'UTC');
    const src = cal(
      ['DTSTART:20261113T090000Z', 'DTEND:20261113T100000Z', 'SUMMARY:Standup'],
      ['DTSTART:20261113T090000Z', 'DTEND:20261113T093000Z', 'SUMMARY:Dentist'],
    );
    const r = await icsCalendar.importAnchors(src, day);
    expect(r.anchors).toHaveLength(2);
    const ids = r.anchors.map((a) => a.id);
    // Duplicate anchor ids: App.importIcs adds both, and the resulting doc can no longer round-trip
    // through JSON import ("anchors[1].id ... is duplicated").
    expect(new Set(ids).size).toBe(2);
  });

  it('a doc holding those imported anchors survives JSON export/import', async () => {
    const day = horizon('2026-11-13', 'UTC');
    const src = cal(
      ['DTSTART:20261113T090000Z', 'DTEND:20261113T100000Z', 'SUMMARY:Standup'],
      ['DTSTART:20261113T090000Z', 'DTEND:20261113T093000Z', 'SUMMARY:Dentist'],
    );
    const r = await icsCalendar.importAnchors(src, day);
    const doc: ScheduleDoc = { schemaVersion: 1, id: 'd', revision: 1, horizon: day, mode: 'proportional', breakFloorMin: 0, anchors: r.anchors, tasks: [], allocations: [] };
    expect(importDoc(exportDoc(doc)).ok).toBe(true);
  });

  it('DURATION:P1D is a nominal day (RFC 5545 3.3.6): across spring-forward it ends at the same wall time', async () => {
    // 2026-03-08 is the US spring-forward day: noon Mar 7 -> noon Mar 8 is 23 elapsed hours.
    const day = horizon('2026-03-07', 'America/New_York', '00:00', '00:00');
    const longDay = { ...day, endInstant: '2026-03-09T09:00:00Z', lengthMin: 3000 }; // reach well into Mar 8 so nothing is clipped
    const src = cal(['UID:x', 'DTSTART;TZID=America/New_York:20260307T120000', 'DURATION:P1D', 'SUMMARY:Retreat']);
    const r = await icsCalendar.importAnchors(src, longDay);
    expect(r.anchors).toHaveLength(1);
    const a = r.anchors[0]!;
    // Expected end: 2026-03-08 12:00 EDT = 16:00Z, i.e. 23 h after 12:00 EST start.
    expect(a.endMin - a.startMin).toBe(23 * 60);
  });

  it('does not import cancelled events as fixed points', async () => {
    const day = horizon('2026-11-13', 'UTC');
    const src = cal(['UID:c1', 'DTSTART:20261113T090000Z', 'DTEND:20261113T100000Z', 'SUMMARY:Cancelled sync', 'STATUS:CANCELLED']);
    const r = await icsCalendar.importAnchors(src, day);
    expect(r.anchors).toHaveLength(0);
  });

  it('bounds the issue list for a hostile file (one issue per junk event is unbounded)', async () => {
    const day = horizon('2026-11-13', 'UTC');
    const junk = 'BEGIN:VEVENT\r\nEND:VEVENT\r\n'.repeat(70_000); // ~1.75 MB, under the 2 MB cap
    const r = await icsCalendar.importAnchors(`BEGIN:VCALENDAR\r\n${junk}END:VCALENDAR`, day);
    // Every issue becomes a rendered line in App's import report.
    expect(r.issues.length).toBeLessThanOrEqual(1000);
  });
});
