import { describe, expect, it } from 'vitest';
import { instantAt } from '../../src/cal/dates';
import { BACKUP_FORMAT, exportBackup, exportIcs, importBackup, importIcs } from '../../src/cal/io';
import type { CalEvent } from '../../src/cal/model';
import { expandAll } from '../../src/cal/recurrence';
import { localDateOf } from '../../src/cal/dates';

const TZ = 'America/Toronto';
const ctx = { zone: TZ, calendarId: 'local:personal', calendarIds: ['local:personal', 'local:work', 'local:faith'] };
const ev = (id: string, over: Partial<CalEvent> = {}): CalEvent => ({
  id, calendarId: 'local:work', source: 'local', title: id, allDay: false,
  start: new Date(instantAt('2026-11-17', 9 * 60, TZ)).toISOString(), end: new Date(instantAt('2026-11-17', 10 * 60, TZ)).toISOString(), tz: TZ, ...over,
});
const plain = (e: CalEvent, over: Partial<CalEvent> = {}): CalEvent => { const { recurrence: _r, ...rest } = e; return { ...rest, ...over }; };
const roundTrip = (events: CalEvent[]) => importIcs(exportIcs(events, { nowMs: Date.UTC(2026, 10, 17) }), ctx);
const show = (list: readonly CalEvent[]) => expandAll(list, Date.parse('2026-11-01T00:00:00Z'), Date.parse('2026-12-31T00:00:00Z'), TZ).map((o) => `${localDateOf(o.startMs, TZ)} ${o.event.title}`);

describe('ICS export and import round trip', () => {
  it('keeps timed, all-day, text fields, calendar and ids', () => {
    const events = [
      ev('a', { title: 'Lunch; with, commas', description: 'Bring slides\\notes\nand a second line', location: 'Café 1' }),
      ev('b', { allDay: true, start: '2026-11-20', end: '2026-11-23', calendarId: 'local:faith', title: 'Trip' }),
    ];
    const r = roundTrip(events);
    expect(r.issues).toEqual([]);
    expect(r.events).toEqual(events);
  });

  it('keeps a recurring series with EXDATE and an edited occurrence', () => {
    const master = ev('m', { title: 'Standup', recurrence: { freq: 'WEEKLY', interval: 1, byDay: [1, 3, 5], until: '2026-12-18' }, exdates: ['2026-11-18', '2026-11-20'] });
    const exc = plain(ev('m~x', { title: 'Standup (moved)', start: new Date(instantAt('2026-11-19', 14 * 60, TZ)).toISOString(), end: new Date(instantAt('2026-11-19', 15 * 60, TZ)).toISOString() }), { recurringEventId: 'm', originalDate: '2026-11-18' });
    const masterWithEx = { ...master, exdates: ['2026-11-18', '2026-11-20'] };
    const text = exportIcs([masterWithEx, exc], { nowMs: 0 });
    expect(text).toContain('RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20261218');
    expect(text).toContain('EXDATE;TZID=America/Toronto:20261118T090000');
    expect(text).toContain('RECURRENCE-ID;TZID=America/Toronto:20261118T090000');
    expect(text).toMatch(/\r\n/);
    expect(text.split('\r\n').every((l) => new TextEncoder().encode(l).length <= 75)).toBe(true);
    const back = importIcs(text, ctx);
    expect(back.issues).toEqual([]);
    expect(show(back.events)).toEqual(show([masterWithEx, exc]));
    expect(back.events.find((e) => e.recurrence)!.exdates).toEqual(['2026-11-18', '2026-11-20']);
    expect(back.events.find((e) => e.originalDate)).toMatchObject({ recurringEventId: back.events.find((e) => e.recurrence)!.id, originalDate: '2026-11-18', title: 'Standup (moved)' });
  });

  it('keeps wall-clock time of a recurring event across DST', () => {
    const master = ev('d', { start: new Date(instantAt('2026-10-30', 9 * 60, TZ)).toISOString(), end: new Date(instantAt('2026-10-30', 10 * 60, TZ)).toISOString(), recurrence: { freq: 'DAILY', interval: 1, count: 5 } });
    const back = roundTrip([master]);
    const times = expandAll(back.events, Date.parse('2026-10-29T00:00:00Z'), Date.parse('2026-11-10T00:00:00Z'), TZ).map((o) => o.startMs);
    expect(times.map((t) => new Date(t).toISOString().slice(11, 16))).toEqual(['13:00', '13:00', '14:00', '14:00', '14:00']); // EDT then EST
  });

  it('importing the same file twice replaces rather than duplicates', () => {
    const text = exportIcs([ev('a'), ev('b')], { nowMs: 0 });
    const ids = (r: ReturnType<typeof importIcs>) => r.events.map((e) => e.id).sort();
    expect(ids(importIcs(text, ctx))).toEqual(['a', 'b']);
    expect(ids(importIcs(text, ctx))).toEqual(ids(importIcs(text, ctx)));
  });

  it('reads a backup made with the old target/min/max jelly model', () => {
    const r = importBackup(JSON.stringify({ format: BACKUP_FORMAT, version: 1, events: [], jelly: [{ id: 'j', title: 'Read', date: '2026-11-17', targetMin: 45, minMin: 30, maxMin: 90, done: false }] }));
    expect(r).toMatchObject({ ok: true, data: { jelly: [{ id: 'j', durationMin: 45 }] } });
  });
  it('does not export Google events', () => {
    const g: CalEvent = { ...ev('g'), source: 'google', googleId: 'g', calendarId: 'google:x' };
    expect(exportIcs([g], { nowMs: 0 })).not.toContain('BEGIN:VEVENT');
  });
});

describe('ICS import from other apps', () => {
  const wrap = (...v: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Other//EN', ...v, 'END:VCALENDAR'].join('\r\n');
  const vevent = (...l: string[]) => ['BEGIN:VEVENT', ...l, 'END:VEVENT'].join('\r\n');

  it('reads UTC, TZID, floating and all-day times, DURATION, and folded lines', () => {
    const r = importIcs(wrap(
      vevent('UID:1@x', 'DTSTART:20261117T150000Z', 'DTEND:20261117T160000Z', 'SUMMARY:UTC meeting'),
      vevent('UID:2@x', 'DTSTART;TZID=America/Toronto:20261118T090000', 'DURATION:PT1H30M', 'SUMMARY:Zoned'),
      vevent('UID:3@x', 'DTSTART:20261119T090000', 'DTEND:20261119T100000', 'SUMMARY:Floating'),
      vevent('UID:4@x', 'DTSTART;VALUE=DATE:20261120', 'SUMMARY:All day'),
      vevent('UID:5@x', 'DTSTART;VALUE=DATE:20261121', 'DTEND;VALUE=DATE:20261123', 'SUMMARY:Two days'),
      vevent('UID:6@x', 'DTSTART:20261122T150000Z', 'DTEND:20261122T160000Z', 'SUMMARY:A very long title that is folded', ' onto the next line'),
      'BEGIN:VEVENT', 'UID:7@x', 'DTSTART:20261122T150000Z', 'DTEND:20261122T160000Z', 'SUMMARY:With alarm', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'END:VALARM', 'END:VEVENT',
    ), ctx);
    expect(r.issues).toEqual([]);
    const t = (title: string) => r.events.find((e) => e.title === title)!;
    expect(t('UTC meeting')).toMatchObject({ start: '2026-11-17T15:00:00.000Z', end: '2026-11-17T16:00:00.000Z' });
    expect(t('Zoned')).toMatchObject({ start: '2026-11-18T14:00:00.000Z', end: '2026-11-18T15:30:00.000Z', tz: TZ });
    expect(t('Floating')).toMatchObject({ start: '2026-11-19T14:00:00.000Z', tz: TZ });
    expect(t('All day')).toMatchObject({ allDay: true, start: '2026-11-20', end: '2026-11-21' });
    expect(t('Two days')).toMatchObject({ allDay: true, start: '2026-11-21', end: '2026-11-23' });
    expect(r.events.some((e) => e.title === 'A very long title that is foldedonto the next line')).toBe(true);
    expect(t('With alarm')).toBeTruthy();
  });

  it('reports what it skips instead of guessing', () => {
    const r = importIcs(wrap(
      vevent('UID:a@x', 'DTSTART:20261117T150000Z', 'DTEND:20261117T140000Z', 'SUMMARY:Backwards'),
      vevent('UID:b@x', 'DTSTART:20261117T150000Z', 'DTEND:20261117T160000Z', 'SUMMARY:Gone', 'STATUS:CANCELLED'),
      vevent('UID:c@x', 'DTSTART;TZID=Mars/Olympus:20261117T150000', 'DTEND;TZID=Mars/Olympus:20261117T160000', 'SUMMARY:Mars'),
      vevent('UID:d@x', 'DTSTART:20261117T150000Z', 'DTEND:20261117T160000Z', 'SUMMARY:Odd rule', 'RRULE:FREQ=MONTHLY;BYSETPOS=2;BYDAY=TU'),
      vevent('UID:e@x', 'DTSTART:20261317T150000Z', 'DTEND:20261117T160000Z', 'SUMMARY:Bad date'),
      vevent('UID:f@x', 'DTSTART:20261117T150000Z', 'SUMMARY:No end'),
      vevent('UID:g@x', 'DTSTART:20261117T150000Z', 'DTEND:20261117T160000Z', 'SUMMARY:Dup'),
      vevent('UID:g@x', 'DTSTART:20261118T150000Z', 'DTEND:20261118T160000Z', 'SUMMARY:Dup again'),
    ), ctx);
    expect(r.events.map((e) => e.title).sort()).toEqual(['Dup', 'No end', 'Odd rule']);
    expect(r.events.find((e) => e.title === 'Odd rule')!.recurrence).toBeUndefined();
    expect(r.issues.length).toBe(7);
    expect(r.issues.join('\n')).toMatch(/Backwards.*ends at or before/);
    expect(r.issues.join('\n')).toMatch(/Gone.*cancelled/);
    expect(r.issues.join('\n')).toMatch(/Mars\/Olympus/);
    expect(r.issues.join('\n')).toMatch(/Odd rule.*cannot represent/);
  });

  it('rejects non-calendar files and oversize input', () => {
    expect(importIcs('hello', ctx)).toEqual({ events: [], issues: ['This is not a calendar file (no BEGIN:VCALENDAR).'] });
    const big = importIcs(`BEGIN:VCALENDAR\r\n${'X-PAD:' + 'a'.repeat(100)}\r\n`.repeat(50_000), ctx);
    expect(big.events).toEqual([]);
    expect(big.issues[0]).toMatch(/larger than 4 MB/);
  });

  it('an exception whose series is missing is imported as a single event, with a note', () => {
    const r = importIcs(wrap(vevent('UID:z@x', 'RECURRENCE-ID:20261118T140000Z', 'DTSTART:20261118T150000Z', 'DTEND:20261118T160000Z', 'SUMMARY:Orphan')), ctx);
    expect(r.events).toHaveLength(1);
    expect(r.events[0]!.originalDate).toBeUndefined();
    expect(r.issues[0]).toMatch(/not in the file/);
  });

  it('a hostile title cannot become markup or a huge string', () => {
    const r = importIcs(wrap(vevent('UID:h@x', 'DTSTART:20261117T150000Z', 'DTEND:20261117T160000Z', `SUMMARY:<img src=x onerror=alert(1)>${'a'.repeat(1000)}`)), ctx);
    expect(r.events[0]!.title.length).toBeLessThanOrEqual(200);
  });
});

describe('JSON backup', () => {
  const data = { events: [ev('a'), ev('m', { recurrence: { freq: 'DAILY', interval: 1 }, exdates: ['2026-11-18'] })], calendars: [{ id: 'local:work', name: 'Work', color: '#e8b05c', source: 'local' as const }], jelly: [{ id: 'j', title: 'Read', date: '2026-11-17', durationMin: 45, done: false }], prefs: null };
  it('round trips', () => {
    const text = exportBackup(data, 0);
    expect(JSON.parse(text).format).toBe(BACKUP_FORMAT);
    const r = importBackup(text);
    expect(r).toMatchObject({ ok: true, data: { events: data.events, calendars: data.calendars, jelly: data.jelly }, issues: [] });
  });
  it('refuses other formats, bad JSON, and drops invalid events with a note', () => {
    expect(importBackup('nope')).toMatchObject({ ok: false });
    expect(importBackup('{"format":"other"}')).toMatchObject({ ok: false, error: 'This is not a Jelly Calendar backup.' });
    expect(importBackup(JSON.stringify({ format: BACKUP_FORMAT, version: 2, events: [] }))).toMatchObject({ ok: false });
    const bad = importBackup(JSON.stringify({ format: BACKUP_FORMAT, version: 1, events: [ev('ok'), { id: 1 }, { ...ev('z'), tz: 'Nope/Zone' }, { ...ev('y'), recurrence: { freq: 'HOURLY', interval: 1 } }] }));
    expect(bad).toMatchObject({ ok: true });
    if (bad.ok) { expect(bad.data.events.map((e) => e.id)).toEqual(['ok']); expect(bad.issues[0]).toMatch(/3 events/); }
  });
  it('does not export Google events', () => {
    const g = { ...ev('g'), source: 'google' as const };
    expect(JSON.parse(exportBackup({ ...data, events: [...data.events, g] }, 0)).events.map((e: CalEvent) => e.id)).toEqual(['a', 'm']);
  });
});
