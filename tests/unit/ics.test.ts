import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { googleCalendar } from '../../src/adapters/calendar-google';
import { icsCalendar, MAX_ISSUES } from '../../src/adapters/calendar-ics';
import type { Horizon, ScheduleDoc } from '../../src/domain/types';
import { buildHorizon } from '../../src/time/zone';

type H = Omit<Horizon, 'nowMin'>;

function build(date: string, zone: string): H {
  const r = buildHorizon({ date, zone, startWall: '00:00', endWall: '00:00' });
  if (!r.ok) throw new Error('bad horizon');
  return r.value;
}
const fixture = (n: string): string => readFileSync(new URL(`../fixtures/ics/${n}.ics`, import.meta.url), 'utf8');

const toronto = build('2026-11-12', 'America/Toronto'); // starts 05:00Z, 1440 min
const shape = (r: { anchors: readonly { title: string; startMin: number; endMin: number }[] }) =>
  r.anchors.map((a) => [a.title, a.startMin, a.endMin]);

describe('ICS import: supported events', () => {
  it('imports a UTC event', async () => {
    const r = await icsCalendar.importAnchors(fixture('utc'), toronto);
    expect(shape(r)).toEqual([['Dentist', 600, 660]]);
    expect(r.anchors[0]?.source).toBe('ics');
    expect(r.anchors[0]?.id).toMatch(/^ics-[0-9a-f]{8}$/);
    expect(r.issues).toEqual([]);
    expect(r.skipped).toEqual({ outsideDay: 0, ownBlocks: 0 });
  });

  it('has deterministic ids', async () => {
    const a = await icsCalendar.importAnchors(fixture('utc'), toronto);
    const b = await icsCalendar.importAnchors(fixture('utc'), toronto);
    expect(a.anchors[0]?.id).toBe(b.anchors[0]?.id);
  });

  it('converts TZID events and sorts by start', async () => {
    const r = await icsCalendar.importAnchors(fixture('tzid'), toronto);
    expect(shape(r)).toEqual([['Standup', 540, 600], ['London call', 660, 720]]);
  });

  it('counts elapsed minutes for an event crossing the fall-back', async () => {
    const ny = build('2026-11-01', 'America/New_York'); // 1500 min
    const r = await icsCalendar.importAnchors(fixture('dst-crossing'), ny);
    // 00:30 EDT = 04:30Z (min 30); 02:30 EST = 07:30Z (min 210): 180 elapsed minutes, not 120 wall minutes.
    expect(shape(r)).toEqual([['Night shift handover', 30, 210]]);
    expect(r.issues).toEqual([]);
  });

  it('reads DURATION', async () => {
    const r = await icsCalendar.importAnchors(fixture('duration'), toronto);
    expect(shape(r)).toEqual([['Workshop', 600, 690], ['Quick sync', 780, 825]]);
  });

  it('handles folded lines, escaped text, CRLF, and ignores VTIMEZONE, VALARM and unknown properties', async () => {
    const raw = fixture('folded-escaped');
    expect(raw).toContain('\r\n');
    for (const src of [raw, raw.replace(/\r\n/g, '\n')]) {
      const r = await icsCalendar.importAnchors(src, toronto);
      expect(shape(r)).toEqual([['Review A\\B, then; ok next item that is long', 780, 840]]);
      expect(r.issues).toEqual([]);
    }
  });

  it('uses a fallback title and caps title length', async () => {
    const src = `BEGIN:VCALENDAR\nBEGIN:VEVENT\nUID:t1\nDTSTART:20261112T150000Z\nDTEND:20261112T160000Z\nEND:VEVENT\nBEGIN:VEVENT\nUID:t2\nSUMMARY:  ${'x'.repeat(200)}  \nDTSTART:20261112T170000Z\nDTEND:20261112T180000Z\nEND:VEVENT\nEND:VCALENDAR\n`;
    const r = await icsCalendar.importAnchors(src, toronto);
    expect(r.anchors.map((a) => a.title)).toEqual(['Untitled event', 'x'.repeat(120)]);
  });
});

describe('ICS import: reported, not guessed', () => {
  it('flags floating time', async () => {
    const r = await icsCalendar.importAnchors(fixture('floating'), toronto);
    expect(r.anchors).toEqual([]);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ uid: 'float-1@example.invalid', reason: 'floating-time' });
    expect(r.issues[0]?.detail).toContain('Floating lunch');
  });

  it('flags unknown TZID', async () => {
    const r = await icsCalendar.importAnchors(fixture('unknown-tzid'), toronto);
    expect(r.anchors).toEqual([]);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ uid: 'win-1@example.invalid', reason: 'unknown-tzid' });
    expect(r.issues[0]?.detail).toContain('Eastern Standard Time');
  });

  it('flags both all-day forms', async () => {
    const r = await icsCalendar.importAnchors(fixture('all-day'), toronto);
    expect(r.anchors).toEqual([]);
    expect(r.issues.map((i) => [i.uid, i.reason])).toEqual([
      ['ad-1@example.invalid', 'all-day'],
      ['ad-2@example.invalid', 'all-day'],
    ]);
  });

  it('flags RRULE and RECURRENCE-ID events', async () => {
    const r = await icsCalendar.importAnchors(fixture('recurrence'), toronto);
    expect(r.anchors).toEqual([]);
    expect(r.issues.map((i) => [i.uid, i.reason])).toEqual([
      ['rec-1@example.invalid', 'recurrence'],
      ['rec-2@example.invalid', 'recurrence'],
    ]);
  });

  it('flags malformed variants and still imports the good event', async () => {
    const r = await icsCalendar.importAnchors(fixture('malformed'), toronto);
    expect(shape(r)).toEqual([['Fine one', 600, 660]]);
    expect(r.issues.map((i) => [i.uid, i.reason])).toEqual([
      ['m-1@example.invalid', 'malformed'],
      ['m-2@example.invalid', 'malformed'],
      ['m-3@example.invalid', 'malformed'],
      ['m-4@example.invalid', 'malformed'],
      ['m-5@example.invalid', 'malformed'],
    ]);
    expect(r.issues[0]?.detail).toContain('no DTSTART');
    expect(r.issues[1]?.detail).toContain('ends at or before');
    expect(r.issues[3]?.detail).toContain('neither DTEND nor DURATION');
  });

  it('flags a missing END:VEVENT', async () => {
    const r = await icsCalendar.importAnchors(fixture('unterminated'), toronto);
    expect(r.anchors).toEqual([]);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ uid: 'unt-1@example.invalid', reason: 'malformed' });
    expect(r.issues[0]?.detail).toContain('END:VEVENT');
  });

  it('flags a file that is not a calendar with one uid-less issue', async () => {
    const r = await icsCalendar.importAnchors(fixture('not-a-calendar'), toronto);
    expect(r.anchors).toEqual([]);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ uid: null, reason: 'malformed' });
    const empty = await icsCalendar.importAnchors('', toronto);
    expect(empty.issues).toHaveLength(1);
  });

  it('reports duplicate UIDs and keeps the first', async () => {
    const r = await icsCalendar.importAnchors(fixture('duplicate-uid'), toronto);
    expect(shape(r)).toEqual([['First copy', 600, 660], ['Different', 840, 900]]);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ uid: 'dup-1@example.invalid', reason: 'malformed' });
    expect(r.issues[0]?.detail).toContain('duplicate UID');
  });

  it('refuses sources over 2 MB', async () => {
    const big = `BEGIN:VCALENDAR\n${'X-PAD:' + 'a'.repeat(100)}\n`.repeat(1) + `${'X-PAD:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n'.repeat(35000)}END:VCALENDAR\n`;
    expect(big.length).toBeGreaterThan(2 * 1024 * 1024);
    const r = await icsCalendar.importAnchors(big, toronto);
    expect(r.anchors).toEqual([]);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ uid: null, reason: 'malformed' });
  });

  it('caps imports at 200 with one issue', async () => {
    const mk = (i: number): string =>
      `BEGIN:VEVENT\nUID:cap-${i}\nSUMMARY:E${i}\nDTSTART:20261112T${String(10 + Math.floor(i / 60)).padStart(2, '0')}${String(i % 60).padStart(2, '0')}00Z\nDURATION:PT1M\nEND:VEVENT\n`;
    const src = `BEGIN:VCALENDAR\n${Array.from({ length: 205 }, (_, i) => mk(i)).join('')}END:VCALENDAR\n`;
    const r = await icsCalendar.importAnchors(src, toronto);
    expect(r.anchors).toHaveLength(200);
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]?.detail).toContain('ignored');
  });
});

describe('ICS import: window', () => {
  it('clips to the window and counts events wholly outside', async () => {
    const r = await icsCalendar.importAnchors(fixture('clipping'), toronto);
    expect(shape(r)).toEqual([
      ['Starts before', 0, 60],
      ['Seconds', 540, 571],
      ['Ends after', 1380, 1440],
    ]);
    expect(r.skipped).toEqual({ outsideDay: 3, ownBlocks: 0 });
    expect(r.issues).toEqual([]);
  });
});

describe('ICS export and round trip', () => {
  const horizon = toronto;
  const doc: ScheduleDoc = {
    schemaVersion: 1,
    id: 'doc-1',
    revision: 3,
    horizon,
    mode: 'proportional',
    breakFloorMin: 0,
    anchors: [
      { id: 'a1', title: 'Standup; team, "sync" \\ notes', startMin: 540, endMin: 570, source: 'manual' },
      { id: 'a2', title: 'Lunch with an unreasonably long description that forces folding éèê ☃ \u{1F600} past the seventy-five octet limit', startMin: 720, endMin: 780, source: 'manual' },
    ],
    tasks: [
      { id: 't1', title: 'Write report', targetMin: 90, minMin: 30, maxMin: 120, priority: 1, weight: 1, splittable: true, placement: { kind: 'auto' } },
      { id: 't2', title: 'Email', targetMin: 30, minMin: 15, maxMin: 45, priority: 2, weight: 1, splittable: false, placement: { kind: 'auto' } },
    ],
    allocations: [
      { id: 'al1', taskId: 't1', startMin: 600, endMin: 660, state: 'planned' },
      { id: 'al2', taskId: 't2', startMin: 660, endMin: 690, state: 'planned' },
      { id: 'al3', taskId: 't1', startMin: 800, endMin: 830, state: 'frozen' },
    ],
  };

  it('writes a well-formed VCALENDAR', async () => {
    const out = await icsCalendar.exportDay(doc);
    expect(out.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//Jelly Timeline//EN\r\nCALSCALE:GREGORIAN\r\n')).toBe(true);
    expect(out.endsWith('END:VCALENDAR\r\n')).toBe(true);
    expect(/(?<!\r)\n/.test(out)).toBe(false);
    const lines = out.split('\r\n');
    for (const l of lines) expect(new TextEncoder().encode(l).length).toBeLessThanOrEqual(75);
    expect(lines.some((l) => l.startsWith(' '))).toBe(true);
    expect(out).toContain('SUMMARY:Standup\\; team\\, "sync" \\\\ notes\r\n');
    expect(out).toContain('DTSTAMP:20261112T050000Z\r\n');
    expect(out).toContain('DTSTART:20261112T140000Z\r\nDTEND:20261112T143000Z\r\n');
    expect(out).toContain('UID:a1@jelly-timeline.local\r\n');
    expect(out).toContain('SUMMARY:Write report (part 1 of 2)\r\n');
    expect(out).toContain('SUMMARY:Write report (part 2 of 2)\r\n');
    expect(out).toContain('SUMMARY:Email\r\n');
    expect(out.match(/X-JELLY-KIND:anchor/g)).toHaveLength(2);
    expect(out.match(/X-JELLY-KIND:block/g)).toHaveLength(3);
    expect(out.match(/BEGIN:VEVENT/g)).toHaveLength(5);
  });

  it('is deterministic', async () => {
    expect(await icsCalendar.exportDay(doc)).toBe(await icsCalendar.exportDay(doc));
  });

  it('round-trips anchors and counts own blocks', async () => {
    const r = await icsCalendar.importAnchors(await icsCalendar.exportDay(doc), horizon);
    expect(shape(r)).toEqual(doc.anchors.map((a) => [a.title, a.startMin, a.endMin]));
    expect(r.skipped).toEqual({ outsideDay: 0, ownBlocks: doc.allocations.length });
    expect(r.issues).toEqual([]);
  });

  it('round-trips on a 25-hour day', async () => {
    const ny = build('2026-11-01', 'America/New_York');
    const d: ScheduleDoc = { ...doc, horizon: ny, anchors: [{ id: 'x', title: 'Late', startMin: 100, endMin: 1400, source: 'manual' }], allocations: [], tasks: [] };
    const r = await icsCalendar.importAnchors(await icsCalendar.exportDay(d), ny);
    expect(shape(r)).toEqual([['Late', 100, 1400]]);
  });
});

describe('Google stub', () => {
  it('is disabled and inert', async () => {
    expect(googleCalendar.id).toBe('google');
    expect(googleCalendar.enabled).toBe(false);
    expect(googleCalendar.disabledReason).toBe('Google Calendar needs OAuth to be configured on a server. Use ICS import and export instead.');
    expect(await googleCalendar.importAnchors(fixture('utc'), toronto)).toEqual({ anchors: [], issues: [], skipped: { outsideDay: 0, ownBlocks: 0 } });
    expect(await googleCalendar.exportDay({} as ScheduleDoc)).toBe('');
  });
});

describe('ICS import: event status, durations, ids and report size', () => {
  const utcDay = build('2026-11-13', 'UTC');
  const cal = (...events: string[][]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flatMap((e) => ['BEGIN:VEVENT', ...e, 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n');

  it('a transparent (free-time) event is reported, not imported as a fixed point', async () => {
    const r = await icsCalendar.importAnchors(cal(['UID:t1', 'DTSTART:20261113T090000Z', 'DTEND:20261113T100000Z', 'SUMMARY:Focus hint', 'TRANSP:TRANSPARENT']), utcDay);
    expect(r.anchors).toEqual([]);
    expect(r.issues.map((i) => i.detail)).toEqual(['"Focus hint" is marked as free time (transparent), so it is not a fixed point.']);
  });

  it('a cancelled event is reported by name; an opaque, confirmed one is imported', async () => {
    const r = await icsCalendar.importAnchors(cal(
      ['UID:c1', 'DTSTART:20261113T090000Z', 'DTEND:20261113T100000Z', 'SUMMARY:Old sync', 'STATUS:CANCELLED'],
      ['UID:c2', 'DTSTART:20261113T110000Z', 'DTEND:20261113T120000Z', 'SUMMARY:New sync', 'STATUS:CONFIRMED', 'TRANSP:OPAQUE'],
    ), utcDay);
    expect(shape(r)).toEqual([['New sync', 660, 720]]);
    expect(r.issues.map((i) => i.detail)).toEqual(['"Old sync" is cancelled, so it is not a fixed point.']);
  });

  it('DURATION: hours are exact across spring-forward, weeks are nominal', async () => {
    const ny = { ...build('2026-03-07', 'America/New_York'), lengthMin: 3000, endInstant: '2026-03-09T09:00:00Z' };
    const hours = await icsCalendar.importAnchors(cal(['UID:h', 'DTSTART;TZID=America/New_York:20260307T120000', 'DURATION:PT24H', 'SUMMARY:H']), ny);
    expect(hours.anchors[0]!.endMin - hours.anchors[0]!.startMin).toBe(24 * 60);
    const mixed = await icsCalendar.importAnchors(cal(['UID:m', 'DTSTART;TZID=America/New_York:20260307T120000', 'DURATION:P1DT1H', 'SUMMARY:M']), ny);
    expect(mixed.anchors[0]!.endMin - mixed.anchors[0]!.startMin).toBe(24 * 60); // 23 h nominal day + 1 h
    const week = { ...build('2026-03-02', 'America/New_York'), lengthMin: 2160 };
    const w = await icsCalendar.importAnchors(cal(['UID:w', 'DTSTART;TZID=America/New_York:20260302T120000', 'DURATION:P1W', 'SUMMARY:W']), week);
    expect(w.anchors[0]!.startMin).toBe(720); // clipped at the window end, but parsed without an issue
    expect(w.issues).toEqual([]);
    const utc = await icsCalendar.importAnchors(cal(['UID:u', 'DTSTART:20261113T010000Z', 'DURATION:P1D', 'SUMMARY:U']), { ...utcDay, lengthMin: 2160 });
    expect(utc.anchors[0]!.endMin - utc.anchors[0]!.startMin).toBe(1440);
  });

  it('identical UID-less copies still get distinct, stable ids', async () => {
    const ev = ['DTSTART:20261113T090000Z', 'DTEND:20261113T100000Z', 'SUMMARY:Standup'];
    const a = await icsCalendar.importAnchors(cal(ev, ev, ev), utcDay);
    const b = await icsCalendar.importAnchors(cal(ev, ev, ev), utcDay);
    expect(new Set(a.anchors.map((x) => x.id)).size).toBe(3);
    expect(a.anchors.map((x) => x.id)).toEqual(b.anchors.map((x) => x.id));
  });

  it('caps the issue list and says how many more there were', async () => {
    const junk = 'BEGIN:VEVENT\r\nEND:VEVENT\r\n'.repeat(250);
    const r = await icsCalendar.importAnchors(`BEGIN:VCALENDAR\r\n${junk}END:VCALENDAR`, utcDay);
    expect(r.issues).toHaveLength(MAX_ISSUES + 1);
    expect(r.issues[MAX_ISSUES]!.detail).toBe(`And ${250 - MAX_ISSUES} more events with problems, not listed one by one.`);
  });
});
