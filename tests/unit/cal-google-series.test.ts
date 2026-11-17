import { describe, expect, it } from 'vitest';
import { FakeAuth, FakeGoogleApi } from '../../src/cal/google/fake';
import { shiftMaster, splitRecurrence } from '../../src/cal/google/series';
import { GoogleSync } from '../../src/cal/google/sync';
import type { GoogleCalendarInfo } from '../../src/cal/google/types';
import type { CalEvent } from '../../src/cal/model';
import { RestGoogleApi } from '../../src/cal/google/rest';
import { toGoogle } from '../../src/cal/google/mapping';

const TZ = 'America/Toronto';
const work: GoogleCalendarInfo = { id: 'work', name: 'Work', color: '#111111', primary: true, accessRole: 'owner', timeZone: TZ };
const home: GoogleCalendarInfo = { id: 'home', name: 'Home', color: '#222222', primary: false, accessRole: 'owner', timeZone: TZ };
// Mon 2026-03-02 09:00 Toronto (14:00Z), every Mon/Wed/Fri
const master = (over: Partial<CalEvent> = {}): CalEvent => ({
  id: 'google:work/m1', googleId: 'm1', calendarId: 'google:work', source: 'google', title: 'Standup', allDay: false,
  start: '2026-03-02T14:00:00.000Z', end: '2026-03-02T14:30:00.000Z', tz: TZ, recurrence: { freq: 'WEEKLY', interval: 1, byDay: [1, 3, 5] }, rawRecurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR'], ...over,
});
const setup = async (seed: CalEvent[] = [master()]) => {
  const api = new FakeGoogleApi([work, home], { work: seed });
  const auth = new FakeAuth('connected');
  const sync = new GoogleSync(auth, api);
  const lo = Date.parse('2026-03-01T00:00:00Z');
  sync.setRange({ startMs: lo, endMs: lo + 21 * 86_400_000 });
  await sync.refresh(true);
  const list = () => sync.getSnapshot().events.map((e) => `${e.start.slice(0, 16)} ${e.title}`).sort();
  const inst = (day: string) => sync.getSnapshot().events.find((e) => e.start.startsWith(day))!;
  return { api, sync, list, inst };
};

describe('Google series editing through the adapter (fake)', () => {
  it('lists instances with instance ids and the master id as recurringEventId', async () => {
    const { inst } = await setup();
    const i = inst('2026-03-04');
    expect(i.googleId).toBe('m1_20260304T140000Z');
    expect(i.recurringEventId).toBe('m1');
    expect(i.recurrence).toBeUndefined();
  });

  it('this event: patches the instance id only (an exception), the rest of the series is untouched', async () => {
    const { api, sync, inst, list } = await setup();
    const i = inst('2026-03-04');
    await sync.updateScoped({ ...i, title: 'Standup (late)', start: '2026-03-04T16:00:00.000Z', end: '2026-03-04T16:30:00.000Z' }, i, 'this');
    await sync.refresh(true);
    expect(api.calls).toContain('updateEvent');
    expect(api.events.get('work')!.find((e) => e.googleId === 'm1')!.rawRecurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR']);
    expect(list().filter((l) => l.includes('late'))).toEqual(['2026-03-04T16:00 Standup (late)']);
    expect(list().filter((l) => l.endsWith('Standup')).length).toBe(14);
  });

  it('all events: shifts the master by the same amount and renames every instance', async () => {
    const { sync, inst, list } = await setup();
    const i = inst('2026-03-06');
    await sync.updateScoped({ ...i, title: 'Sync', start: '2026-03-06T15:00:00.000Z', end: '2026-03-06T15:45:00.000Z' }, i, 'all');
    expect(list().every((l) => l.endsWith('Sync'))).toBe(true);
    expect(list()[0]).toBe('2026-03-02T15:00 Sync');
    expect(sync.getSnapshot().events[0]!.end).toBe('2026-03-02T15:45:00.000Z');
  });

  it('this and following: truncates the master with UNTIL and creates a new series from that day', async () => {
    const { api, sync, inst, list } = await setup();
    const i = inst('2026-03-11');
    await sync.updateScoped({ ...i, title: 'Standup v2', start: '2026-03-11T15:00:00.000Z', end: '2026-03-11T15:30:00.000Z' }, i, 'following');
    const stored = api.events.get('work')!;
    expect(stored).toHaveLength(2);
    expect(stored.find((e) => e.googleId === 'm1')!.rawRecurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20260311T125959Z']);
    expect(stored.find((e) => e.googleId !== 'm1')!.rawRecurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR']);
    const l = list();
    expect(l.filter((x) => x.endsWith('Standup')).map((x) => x.slice(0, 10))).toEqual(['2026-03-02', '2026-03-04', '2026-03-06', '2026-03-09']);
    expect(l.filter((x) => x.endsWith('v2'))[0]).toBe('2026-03-11T15:00 Standup v2');
    expect(l.filter((x) => x.endsWith('v2')).length).toBe(l.length - 4);
  });

  it('this and following on the first instance edits the whole series', async () => {
    const { api, sync, inst } = await setup();
    const i = inst('2026-03-02');
    await sync.updateScoped({ ...i, title: 'Renamed' }, i, 'following');
    expect(api.events.get('work')).toHaveLength(1);
    expect(api.events.get('work')![0]!.title).toBe('Renamed');
  });

  it('a failed new series puts the old one back', async () => {
    const { api, sync, inst } = await setup();
    const i = inst('2026-03-11');
    const orig = api.createEvent.bind(api);
    api.createEvent = () => { throw new (class extends Error {})('boom'); };
    await expect(sync.updateScoped({ ...i, title: 'X' }, i, 'following')).rejects.toBeTruthy();
    api.createEvent = orig;
    expect(api.events.get('work')![0]!.rawRecurrence).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR']);
  });

  it('delete: this cancels an instance, following ends the series, all deletes the master', async () => {
    const { api, sync, inst, list } = await setup();
    await sync.removeScoped(inst('2026-03-04'), 'this');
    expect(api.cancelled.has('m1_20260304T140000Z')).toBe(true);
    await sync.refresh(true);
    expect(list().some((l) => l.startsWith('2026-03-04'))).toBe(false);
    await sync.removeScoped(inst('2026-03-11'), 'following');
    expect(api.events.get('work')![0]!.rawRecurrence![0]).toContain('UNTIL=20260311T125959Z');
    expect(list().some((l) => l.startsWith('2026-03-13'))).toBe(false);
    await sync.removeScoped(inst('2026-03-09'), 'all');
    expect(api.events.get('work')).toEqual([]);
    expect(list()).toEqual([]);
  });

  it('COUNT is shortened for the new series when a series is split', () => {
    const m = master({ recurrence: { freq: 'WEEKLY', interval: 1, byDay: [1, 3, 5], count: 6 }, rawRecurrence: ['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=6'] });
    const s = splitRecurrence(m, m.rawRecurrence!, { allDay: false, date: '2026-03-06', startMs: Date.parse('2026-03-06T14:00:00Z') })!;
    expect(s.head).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;UNTIL=20260306T135959Z']);
    expect(s.tail).toEqual(['RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR;COUNT=4']);
    // a rule this app cannot count must not be split with a guessed COUNT
    expect(splitRecurrence(m, ['RRULE:FREQ=MONTHLY;BYSETPOS=1;BYDAY=MO;COUNT=6'], { allDay: false, date: '2026-04-06', startMs: 1 })).toBeNull();
  });

  it('all-day series use a DATE until', () => {
    const m = master({ allDay: true, start: '2026-03-02', end: '2026-03-03', rawRecurrence: ['RRULE:FREQ=DAILY', 'EXDATE;VALUE=DATE:20260305'] });
    const s = splitRecurrence(m, m.rawRecurrence!, { allDay: true, date: '2026-03-10', startMs: 0 })!;
    expect(s.head).toEqual(['RRULE:FREQ=DAILY;UNTIL=20260309', 'EXDATE;VALUE=DATE:20260305']);
  });

  it('shiftMaster keeps all-day spans and converts between all-day and timed on the same dates', () => {
    const am = master({ allDay: true, start: '2026-03-02', end: '2026-03-03' });
    const oi = { ...am, id: 'i', start: '2026-03-09', end: '2026-03-10', recurringEventId: 'm1' } as CalEvent;
    const next = shiftMaster(am, oi, { ...oi, start: '2026-03-10', end: '2026-03-12' });
    expect(next).toMatchObject({ start: '2026-03-03', end: '2026-03-05', allDay: true });
    const t = master();
    const ti = { ...t, id: 'i', start: '2026-03-04T14:00:00.000Z', end: '2026-03-04T14:30:00.000Z' };
    const toAll = shiftMaster(t, ti, { ...ti, allDay: true, start: '2026-03-04', end: '2026-03-05' });
    expect(toAll).toMatchObject({ allDay: true, start: '2026-03-02', end: '2026-03-03' });
  });

  it('move: events.move changes calendar and the event keeps its id; a series moves whole', async () => {
    const plain: CalEvent = { id: 'google:work/p1', googleId: 'p1', calendarId: 'google:work', source: 'google', title: 'Dentist', allDay: false, start: '2026-03-03T15:00:00.000Z', end: '2026-03-03T16:00:00.000Z', tz: TZ };
    const { api, sync, list, inst } = await setup([master(), plain]);
    const moved = await sync.move(plain, 'google:home');
    expect(moved).toMatchObject({ calendarId: 'google:home', googleId: 'p1' });
    expect(api.events.get('work')!.some((e) => e.googleId === 'p1')).toBe(false);
    expect(api.events.get('home')!.map((e) => e.googleId)).toEqual(['p1']);
    expect(api.calls).toContain('moveEvent');
    await sync.move(inst('2026-03-04'), 'google:home');
    expect(api.events.get('work')).toEqual([]);
    await sync.refresh(true);
    expect(list().filter((l) => l.endsWith('Standup')).length).toBe(15);
    expect(sync.getSnapshot().events.every((e) => e.calendarId === 'google:home')).toBe(true);
  });
});

describe('REST: series and move requests', () => {
  const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
  const make = () => {
    const calls: { url: string; method: string; body: unknown }[] = [];
    const fetchMock = (url: string, init: RequestInit) => { calls.push({ url, method: init.method ?? 'GET', body: init.body ? JSON.parse(init.body as string) : undefined }); return Promise.resolve(json({ id: 'x', summary: 'S', start: { dateTime: '2026-03-04T09:00:00-05:00' }, end: { dateTime: '2026-03-04T09:30:00-05:00' }, recurrence: ['RRULE:FREQ=DAILY'] })); };
    const api = new RestGoogleApi({ fetch: fetchMock as unknown as typeof fetch, getToken: () => Promise.resolve('t'), sleep: () => Promise.resolve(), fallbackTz: TZ, isOnline: () => true });
    return { api, calls };
  };
  it('patches an instance id, and sends the recurrence lines for a master', async () => {
    const { api, calls } = make();
    await api.updateEvent('work', 'm1_20260304T140000Z', master());
    expect(calls[0]).toMatchObject({ method: 'PATCH' });
    expect(calls[0]!.url).toContain('/calendars/work/events/m1_20260304T140000Z');
    expect((calls[0]!.body as { recurrence?: unknown }).recurrence).toBeUndefined();
    await api.updateEvent('work', 'm1', master(), ['RRULE:FREQ=DAILY;UNTIL=20260310T135959Z']);
    expect((calls[1]!.body as { recurrence: string[] }).recurrence).toEqual(['RRULE:FREQ=DAILY;UNTIL=20260310T135959Z']);
  });
  it('uses events.move with a destination query', async () => {
    const { api, calls } = make();
    const r = await api.moveEvent('work', 'p1', 'home@example.com');
    expect(calls[0]).toMatchObject({ method: 'POST' });
    expect(calls[0]!.url).toBe('https://www.googleapis.com/calendar/v3/calendars/work/events/p1/move?destination=home%40example.com');
    expect(r.calendarId).toBe('google:home@example.com');
  });
  it('reads a master with its raw recurrence lines', async () => {
    const { api } = make();
    expect((await api.getEvent('work', 'm1')).rawRecurrence).toEqual(['RRULE:FREQ=DAILY']);
  });
  it('a patch that turns a timed event all-day nulls the timed fields', () => {
    const body = toGoogle({ ...master(), allDay: true, start: '2026-03-04', end: '2026-03-05' }, false, undefined, true);
    expect(body.start).toEqual({ date: '2026-03-04', dateTime: null, timeZone: null });
    const back = toGoogle(master(), false, undefined, true);
    expect(back.start).toMatchObject({ dateTime: '2026-03-02T14:00:00.000Z', date: null });
  });
});
