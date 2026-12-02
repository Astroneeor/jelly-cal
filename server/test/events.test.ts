import { beforeEach, describe, expect, it } from 'vitest';
import { calendarApiId, eventApiId, parseCalendarApiId, parseEventApiId } from '../src/google/mapping';
import { harness, timed, USER_A, USER_B, type Harness } from './support';

let h: Harness;
const P = calendarApiId('primary@x');
const RO = calendarApiId('holidays#x');
type Ev = { id: string; calendarId: string; title: string; start: string; end: string; allDay: boolean; etag: string; recurringEventId?: string; readOnly?: boolean; googleId: string; source: string; tz: string };
const list = async (from = '2026-11-30T00:00:00Z', to = '2026-12-31T00:00:00Z', user = USER_A): Promise<Ev[]> => (await h.req('GET', `/api/events?from=${from}&to=${to}`, { user })).json();
const byGid = async (gid: string) => (await list()).find((e) => e.googleId === gid)!;
const series = async (master: string) => (await list()).filter((e) => e.recurringEventId === master).sort((a, b) => a.start.localeCompare(b.start));

beforeEach(async () => {
  h = harness();
  h.google.addCalendar({ id: 'primary@x', primary: true, timeZone: 'UTC' });
  h.google.addCalendar({ id: 'other@x', selected: true, timeZone: 'UTC' });
  h.google.addCalendar({ id: 'holidays#x', accessRole: 'reader', selected: true });
  h.google.put('primary@x', { id: 'a', ...timed('2026-12-02T10:00:00Z', '2026-12-02T11:00:00Z', { summary: 'Dentist', location: 'Main St' }) });
  h.google.put('primary@x', { id: 'yoga', recurrence: ['RRULE:FREQ=DAILY;COUNT=5'], ...timed('2026-12-03T07:00:00Z', '2026-12-03T08:00:00Z', { summary: 'Yoga' }) });
  h.google.put('holidays#x', { id: 'h1', summary: 'Holiday', start: { date: '2026-12-25' }, end: { date: '2026-12-26' } });
  await h.connect(USER_A);
  await h.worker.run(USER_A, { kind: 'all' });
  h.google.calls.length = 0;
});

describe('ids', () => {
  it('are opaque, URL-safe and round-trip', () => {
    const c = calendarApiId('en.usa#holiday@group.v.calendar.google.com');
    expect(c).toMatch(/^gc_[A-Za-z0-9_-]+$/);
    expect(parseCalendarApiId(c)).toBe('en.usa#holiday@group.v.calendar.google.com');
    const e = eventApiId('a/b@x', 'ev_20261201T100000Z');
    expect(e).toMatch(/^ge_[A-Za-z0-9_-]+$/);
    expect(parseEventApiId(e)).toEqual({ calendarId: 'a/b@x', eventId: 'ev_20261201T100000Z' });
    for (const bad of ['', 'ge_', 'ge_!!', 'gc_abc', 'x_abc', 'ge_YWJj']) expect(parseEventApiId(bad)).toBeNull();
  });
});

describe('GET /api/events', () => {
  it('returns CalEvent instances of selected calendars in range, with etag and readOnly', async () => {
    const evs = await list();
    const a = evs.find((e) => e.googleId === 'a')!;
    expect(a).toEqual({
      id: eventApiId('primary@x', 'a'), calendarId: P, source: 'google', title: 'Dentist', allDay: false, start: '2026-12-02T10:00:00.000Z', end: '2026-12-02T11:00:00.000Z',
      tz: 'UTC', location: 'Main St', googleId: 'a', htmlLink: expect.any(String), etag: expect.stringMatching(/^"e\d+"$/),
    });
    expect(evs.filter((e) => e.recurringEventId === 'yoga')).toHaveLength(5);
    const hol = evs.find((e) => e.googleId === 'h1')!;
    expect(hol).toMatchObject({ allDay: true, start: '2026-12-25', end: '2026-12-26', readOnly: true });
    expect(await list('2026-12-02T12:00:00Z', '2026-12-02T13:00:00Z')).toEqual([]);
    expect(await list(undefined, undefined, USER_B)).toEqual([]);
  });
  it('validates the range', async () => {
    expect((await h.req('GET', '/api/events?from=x&to=y', { user: USER_A })).status).toBe(400);
    expect((await h.req('GET', '/api/events?from=2026-12-02T00:00:00Z&to=2026-12-01T00:00:00Z', { user: USER_A })).status).toBe(400);
    expect((await h.req('GET', '/api/events?from=2020-01-01T00:00:00Z&to=2026-12-01T00:00:00Z', { user: USER_A })).status).toBe(400);
  });
});

describe('POST /api/events', () => {
  it('creates in Google first, then mirrors', async () => {
    const r = await h.req('POST', '/api/events', { user: USER_A, body: { calendarId: P, title: 'Lunch', allDay: false, start: '2026-12-04T12:00:00Z', end: '2026-12-04T13:00:00Z', tz: 'Europe/Berlin', location: 'Cafe' } });
    expect(r.status).toBe(201);
    const ev = await r.json();
    expect(ev).toMatchObject({ title: 'Lunch', calendarId: P, tz: 'Europe/Berlin', location: 'Cafe', start: '2026-12-04T12:00:00.000Z' });
    expect(h.google.calls[0]).toMatch(/^POST www.googleapis.com\/calendar\/v3\/calendars\/primary%40x\/events$/);
    const stored = h.google.cals.get('primary@x')!.events.get(ev.googleId)!;
    expect(stored.start).toEqual({ dateTime: '2026-12-04T12:00:00Z', timeZone: 'Europe/Berlin' });
    expect((await list()).some((e) => e.id === ev.id)).toBe(true);
  });
  it('creates all-day and repeating events (instances come from Google)', async () => {
    const ad = await (await h.req('POST', '/api/events', { user: USER_A, body: { calendarId: P, title: 'Off', allDay: true, start: '2026-12-07', end: '2026-12-08', tz: 'UTC' } })).json();
    expect(ad).toMatchObject({ allDay: true, start: '2026-12-07', end: '2026-12-08' });
    const rep = await (await h.req('POST', '/api/events', { user: USER_A, body: { calendarId: P, title: 'Gym', allDay: false, start: '2026-12-08T18:00:00Z', end: '2026-12-08T19:00:00Z', tz: 'UTC', recurrence: { freq: 'WEEKLY', interval: 1, count: 3 } } })).json();
    expect(rep.recurringEventId).toBeTruthy();
    expect(h.google.calls.some((c) => c.includes('/instances'))).toBe(true);
    expect((await series(rep.recurringEventId)).length).toBe(3);
  });
  it('validates input and refuses read-only and unknown calendars', async () => {
    const base = { calendarId: P, title: 'x', allDay: false, start: '2026-12-04T12:00:00Z', end: '2026-12-04T13:00:00Z', tz: 'UTC' };
    expect((await h.req('POST', '/api/events', { user: USER_A, body: { ...base, end: '2026-12-04T11:00:00Z' } })).status).toBe(400);
    expect((await h.req('POST', '/api/events', { user: USER_A, body: { ...base, tz: 'Mars/Base' } })).status).toBe(400);
    expect((await h.req('POST', '/api/events', { user: USER_A, body: { ...base, allDay: true } })).status).toBe(400);
    expect((await h.req('POST', '/api/events', { user: USER_A, body: { ...base, title: 5 } })).status).toBe(400);
    const ro = await h.req('POST', '/api/events', { user: USER_A, body: { ...base, calendarId: RO } });
    expect(ro.status).toBe(403);
    expect((await ro.json()).error.code).toBe('forbidden');
    expect((await h.req('POST', '/api/events', { user: USER_A, body: { ...base, calendarId: calendarApiId('nope@x') } })).status).toBe(404);
    expect((await h.req('POST', '/api/events', { user: USER_B, body: base })).status).toBe(404);
    expect(h.google.calls.filter((c) => c.startsWith('POST'))).toEqual([]);
  });
});

describe('PATCH /api/events/:id', () => {
  it('patches with If-Match and mirrors the result', async () => {
    const a = await byGid('a');
    const r = await h.req('PATCH', `/api/events/${a.id}`, { user: USER_A, body: { patch: { title: 'Dentist (moved)', start: '2026-12-02T14:00:00Z', end: '2026-12-02T15:00:00Z' }, etag: a.etag } });
    expect(r.status).toBe(200);
    const ev = await r.json();
    expect(ev).toMatchObject({ title: 'Dentist (moved)', start: '2026-12-02T14:00:00.000Z', location: 'Main St' });
    expect(ev.etag).not.toBe(a.etag);
    expect((await byGid('a')).title).toBe('Dentist (moved)');
    const stored = h.google.cals.get('primary@x')!.events.get('a')!;
    expect(stored.start).toEqual({ dateTime: '2026-12-02T14:00:00Z', timeZone: 'UTC' });
  });
  it('a stale etag gives 412 conflict carrying the current event; nothing is overwritten', async () => {
    const a = await byGid('a');
    h.google.put('primary@x', { id: 'a', summary: 'Changed on phone' });
    const r = await h.req('PATCH', `/api/events/${a.id}`, { user: USER_A, body: { patch: { title: 'Mine' }, etag: a.etag } });
    expect(r.status).toBe(412);
    const body = await r.json();
    expect(body.error.code).toBe('conflict');
    expect(body.error.current).toMatchObject({ id: a.id, title: 'Changed on phone' });
    expect(body.error.current.etag).not.toBe(a.etag);
    expect(h.google.cals.get('primary@x')!.events.get('a')!.summary).toBe('Changed on phone');
    expect((await byGid('a')).title).toBe('Changed on phone'); // mirror refreshed too
    const retry = await h.req('PATCH', `/api/events/${a.id}`, { user: USER_A, body: { patch: { title: 'Mine' }, etag: body.error.current.etag } });
    expect(retry.status).toBe(200);
  });
  it('an event deleted elsewhere answers not_found', async () => {
    const a = await byGid('a');
    h.google.remove('primary@x', 'a');
    const r = await h.req('PATCH', `/api/events/${a.id}`, { user: USER_A, body: { patch: { title: 'x' }, etag: a.etag } });
    expect(r.status).toBe(404);
  });
  it('switches all-day <-> timed', async () => {
    const a = await byGid('a');
    const r = await (await h.req('PATCH', `/api/events/${a.id}`, { user: USER_A, body: { patch: { allDay: true, start: '2026-12-02', end: '2026-12-03' }, etag: a.etag } })).json();
    expect(r).toMatchObject({ allDay: true, start: '2026-12-02', end: '2026-12-03' });
    expect(h.google.cals.get('primary@x')!.events.get('a')!.start).toEqual({ date: '2026-12-02' });
  });
  it('requires an etag and refuses read-only calendars', async () => {
    const a = await byGid('a');
    expect((await h.req('PATCH', `/api/events/${a.id}`, { user: USER_A, body: { patch: { title: 'x' } } })).status).toBe(400);
    const hol = await byGid('h1');
    expect((await h.req('PATCH', `/api/events/${hol.id}`, { user: USER_A, body: { patch: { title: 'x' }, etag: hol.etag } })).status).toBe(403);
    expect((await h.req('PATCH', `/api/events/${a.id}`, { user: USER_B, body: { patch: { title: 'x' }, etag: a.etag } })).status).toBe(404);
  });
  it('moves an event to another calendar', async () => {
    const a = await byGid('a');
    const r = await h.req('PATCH', `/api/events/${a.id}`, { user: USER_A, body: { patch: { calendarId: calendarApiId('other@x') }, etag: a.etag } });
    expect(r.status).toBe(200);
    const ev = await r.json();
    expect(ev.calendarId).toBe(calendarApiId('other@x'));
    expect(h.google.calls.some((c) => c.includes('/events/a/move?destination=other%40x'))).toBe(true);
    const evs = await list();
    expect(evs.filter((e) => e.googleId === 'a').map((e) => e.calendarId)).toEqual([calendarApiId('other@x')]);
  });
});

describe('recurring scopes', () => {
  it('this: changes one occurrence (Google records an exception)', async () => {
    const s = await series('yoga');
    const r = await (await h.req('PATCH', `/api/events/${s[1]!.id}`, { user: USER_A, body: { patch: { title: 'Yoga (park)' }, etag: s[1]!.etag, scope: 'this' } })).json();
    expect(r.title).toBe('Yoga (park)');
    expect(h.google.calls.some((c) => c.startsWith('PATCH') && c.includes(`/events/${s[1]!.googleId}`))).toBe(true);
    const after = await series('yoga');
    expect(after.map((e) => e.title)).toEqual(['Yoga', 'Yoga (park)', 'Yoga', 'Yoga', 'Yoga']);
  });
  it('defaults to this when no scope is given', async () => {
    const s = await series('yoga');
    await h.req('PATCH', `/api/events/${s[2]!.id}`, { user: USER_A, body: { patch: { title: 'Only me' }, etag: s[2]!.etag } });
    expect((await series('yoga')).filter((e) => e.title === 'Only me')).toHaveLength(1);
  });
  it('all: the master gets the same shift; instances are re-read from Google', async () => {
    const s = await series('yoga');
    const r = await h.req('PATCH', `/api/events/${s[2]!.id}`, { user: USER_A, body: { patch: { title: 'Morning yoga', start: '2026-12-05T08:00:00Z', end: '2026-12-05T09:00:00Z' }, etag: s[2]!.etag, scope: 'all' } });
    expect(r.status).toBe(200);
    const picked = await r.json();
    expect(picked.start).toBe('2026-12-05T08:00:00.000Z');
    const master = h.google.cals.get('primary@x')!.events.get('yoga')!;
    expect(master.start!.dateTime).toBe('2026-12-03T08:00:00.000Z');
    expect(master.summary).toBe('Morning yoga');
    const after = await series('yoga');
    expect(after).toHaveLength(5);
    expect(after.every((e) => e.title === 'Morning yoga' && e.start.endsWith('T08:00:00.000Z'))).toBe(true);
  });
  it('following: the series is split (head UNTIL, tail new series with the remaining COUNT)', async () => {
    const s = await series('yoga');
    const r = await h.req('PATCH', `/api/events/${s[2]!.id}`, { user: USER_A, body: { patch: { title: 'Evening yoga', start: '2026-12-05T18:00:00Z', end: '2026-12-05T19:00:00Z' }, etag: s[2]!.etag, scope: 'following' } });
    expect(r.status).toBe(200);
    const tail = await r.json();
    expect(tail.start).toBe('2026-12-05T18:00:00.000Z');
    const master = h.google.cals.get('primary@x')!.events.get('yoga')!;
    expect(master.recurrence![0]).toMatch(/^RRULE:FREQ=DAILY;UNTIL=20261205T065959Z$/);
    const newMaster = h.google.cals.get('primary@x')!.events.get(tail.recurringEventId)!;
    expect(newMaster.recurrence![0]).toBe('RRULE:FREQ=DAILY;COUNT=3');
    expect((await series('yoga')).map((e) => e.start.slice(0, 10))).toEqual(['2026-12-03', '2026-12-04']);
    expect((await series(tail.recurringEventId)).map((e) => e.title)).toEqual(['Evening yoga', 'Evening yoga', 'Evening yoga']);
  });
  it('following on the first occurrence acts like all', async () => {
    const s = await series('yoga');
    await h.req('PATCH', `/api/events/${s[0]!.id}`, { user: USER_A, body: { patch: { title: 'Renamed' }, etag: s[0]!.etag, scope: 'following' } });
    expect(h.google.calls.some((c) => c.startsWith('POST'))).toBe(false);
    expect((await series('yoga')).every((e) => e.title === 'Renamed')).toBe(true);
  });
  it('series scopes check the instance etag first (412 with the current instance)', async () => {
    const s = await series('yoga');
    h.google.put('primary@x', { id: 'yoga', summary: 'Yoga!' }); // master changed elsewhere -> instance etags change
    const r = await h.req('PATCH', `/api/events/${s[1]!.id}`, { user: USER_A, body: { patch: { title: 'x' }, etag: s[1]!.etag, scope: 'all' } });
    expect(r.status).toBe(412);
    expect((await r.json()).error.current.title).toBe('Yoga!');
    expect(h.google.cals.get('primary@x')!.events.get('yoga')!.summary).toBe('Yoga!');
  });
  it('restores the series when the tail cannot be created', async () => {
    const s = await series('yoga');
    h.google.failures.push({ re: /^POST \/calendar\/v3\/calendars\/primary%40x\/events$/, status: 403, reason: 'forbidden', times: 1 });
    const r = await h.req('PATCH', `/api/events/${s[2]!.id}`, { user: USER_A, body: { patch: { title: 'x' }, etag: s[2]!.etag, scope: 'following' } });
    expect(r.status).toBe(403);
    expect(h.google.cals.get('primary@x')!.events.get('yoga')!.recurrence).toEqual(['RRULE:FREQ=DAILY;COUNT=5']);
  });
});

describe('DELETE /api/events/:id', () => {
  it('deletes a single event with If-Match', async () => {
    const a = await byGid('a');
    const r = await h.req('DELETE', `/api/events/${a.id}?etag=${encodeURIComponent(a.etag)}`, { user: USER_A });
    expect(r.status).toBe(204);
    expect(h.google.cals.get('primary@x')!.events.get('a')!.status).toBe('cancelled');
    expect((await list()).some((e) => e.googleId === 'a')).toBe(false);
  });
  it('a stale etag gives 412 conflict and keeps the event', async () => {
    const a = await byGid('a');
    h.google.put('primary@x', { id: 'a', summary: 'Edited elsewhere' });
    const r = await h.req('DELETE', `/api/events/${a.id}?etag=${encodeURIComponent(a.etag)}`, { user: USER_A });
    expect(r.status).toBe(412);
    expect((await r.json()).error.current.title).toBe('Edited elsewhere');
    expect(h.google.cals.get('primary@x')!.events.get('a')!.status).toBe('confirmed');
  });
  it('already deleted in Google counts as done', async () => {
    const a = await byGid('a');
    h.google.cals.get('primary@x')!.events.delete('a');
    expect((await h.req('DELETE', `/api/events/${a.id}?etag=${encodeURIComponent(a.etag)}`, { user: USER_A })).status).toBe(204);
  });
  it('requires an etag', async () => {
    const a = await byGid('a');
    expect((await h.req('DELETE', `/api/events/${a.id}`, { user: USER_A })).status).toBe(400);
    expect((await h.req('DELETE', `/api/events/${a.id}?etag=x&scope=bogus`, { user: USER_A })).status).toBe(400);
  });
  it('this / following / all on a series', async () => {
    let s = await series('yoga');
    expect((await h.req('DELETE', `/api/events/${s[4]!.id}?scope=this&etag=${encodeURIComponent(s[4]!.etag)}`, { user: USER_A })).status).toBe(204);
    expect(await series('yoga')).toHaveLength(4);
    s = await series('yoga');
    expect((await h.req('DELETE', `/api/events/${s[2]!.id}?scope=following&etag=${encodeURIComponent(s[2]!.etag)}`, { user: USER_A })).status).toBe(204);
    expect((await series('yoga')).map((e) => e.start.slice(0, 10))).toEqual(['2026-12-03', '2026-12-04']);
    s = await series('yoga');
    expect((await h.req('DELETE', `/api/events/${s[1]!.id}?scope=all&etag=${encodeURIComponent(s[1]!.etag)}`, { user: USER_A })).status).toBe(204);
    expect(await series('yoga')).toEqual([]);
    expect(h.google.cals.get('primary@x')!.events.get('yoga')!.status).toBe('cancelled');
  });
});
