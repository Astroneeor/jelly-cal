import { describe, expect, it, vi } from 'vitest';
import { FakeAuth, FakeGoogleApi } from '../../src/cal/google/fake';
import { fromGoogle, toGoogle } from '../../src/cal/google/mapping';
import { RestGoogleApi } from '../../src/cal/google/rest';
import { GoogleSync } from '../../src/cal/google/sync';
import { GoogleApiError, type GoogleCalendarInfo } from '../../src/cal/google/types';
import { readClientId } from '../../src/cal/google/auth';
import type { CalEvent } from '../../src/cal/model';

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const cal: GoogleCalendarInfo = { id: 'me@example.com', name: 'Me', color: '#123456', primary: true, accessRole: 'owner', timeZone: 'America/Toronto' };

function rest(responses: (Response | Error)[], over: Partial<ConstructorParameters<typeof RestGoogleApi>[0]> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const queue = [...responses];
  const fetchMock = vi.fn((url: string, init: RequestInit) => {
    calls.push({ url, init });
    const next = queue.shift();
    if (!next) throw new Error('unexpected request');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  const tokens = ['tok-1', 'tok-2', 'tok-3'];
  const getToken = vi.fn((force?: boolean) => Promise.resolve(force ? tokens[1]! : tokens[0]!));
  const sleeps: number[] = [];
  const api = new RestGoogleApi({ fetch: fetchMock as unknown as typeof fetch, getToken, sleep: (ms) => { sleeps.push(ms); return Promise.resolve(); }, fallbackTz: 'America/Toronto', isOnline: () => true, ...over });
  return { api, calls, getToken, sleeps };
}

describe('Google mapping', () => {
  it('maps timed, all-day and cancelled events', () => {
    const t = fromGoogle({ id: 'a', summary: 'Lunch', start: { dateTime: '2026-11-12T12:00:00-05:00', timeZone: 'America/Toronto' }, end: { dateTime: '2026-11-12T13:00:00-05:00' } }, cal, 'UTC')!;
    expect(t).toMatchObject({ title: 'Lunch', allDay: false, start: '2026-11-12T17:00:00.000Z', end: '2026-11-12T18:00:00.000Z', tz: 'America/Toronto', source: 'google', calendarId: 'google:me@example.com', googleId: 'a' });
    const d = fromGoogle({ id: 'b', start: { date: '2026-11-13' }, end: { date: '2026-11-14' } }, cal, 'UTC')!;
    expect(d).toMatchObject({ allDay: true, start: '2026-11-13', end: '2026-11-14', title: '(No title)' });
    expect(fromGoogle({ id: 'c', status: 'cancelled', start: { date: '2026-11-13' }, end: { date: '2026-11-14' } }, cal, 'UTC')).toBeNull();
  });
  it('marks read-only calendars', () => {
    const e = fromGoogle({ id: 'a', start: { date: '2026-11-13' }, end: { date: '2026-11-14' } }, { ...cal, accessRole: 'reader' }, 'UTC')!;
    expect(e.readOnly).toBe(true);
  });
  it('writes bodies for timed and all-day events, with recurrence only when asked', () => {
    const ev: CalEvent = { id: 'x', calendarId: 'google:me', source: 'google', title: 'T', allDay: false, start: '2026-11-12T17:00:00.000Z', end: '2026-11-12T18:00:00.000Z', tz: 'America/Toronto', recurrence: { freq: 'WEEKLY', interval: 1, byDay: [4] } };
    expect(toGoogle(ev, true)).toMatchObject({ summary: 'T', start: { dateTime: '2026-11-12T17:00:00.000Z', timeZone: 'America/Toronto' }, recurrence: ['RRULE:FREQ=WEEKLY;BYDAY=TH'] });
    expect(toGoogle(ev, false).recurrence).toBeUndefined();
    expect(toGoogle({ ...ev, allDay: true, start: '2026-11-12', end: '2026-11-12' }, false)).toMatchObject({ start: { date: '2026-11-12' }, end: { date: '2026-11-13' } });
  });
});

describe('RestGoogleApi', () => {
  it('lists calendars with bearer auth and pagination', async () => {
    const { api, calls } = rest([
      json({ items: [{ id: 'a', summary: 'A', backgroundColor: '#111111', accessRole: 'owner', primary: true }], nextPageToken: 'p2' }),
      json({ items: [{ id: 'b', summary: 'B', summaryOverride: 'Bee', accessRole: 'reader' }] }),
    ]);
    const list = await api.listCalendars();
    expect(list.map((c) => [c.id, c.name, c.accessRole])).toEqual([['a', 'A', 'owner'], ['b', 'Bee', 'reader']]);
    expect(calls[0]!.url).toContain('https://www.googleapis.com/calendar/v3/users/me/calendarList');
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer tok-1');
    expect(calls[1]!.url).toContain('pageToken=p2');
  });
  it('requests single events for the visible range and maps them', async () => {
    const { api, calls } = rest([json({ items: [{ id: 'e1', summary: 'Standup', start: { dateTime: '2026-11-12T09:00:00-05:00' }, end: { dateTime: '2026-11-12T09:15:00-05:00' }, recurringEventId: 'r1' }] })]);
    const evs = await api.listEvents('me@example.com', { timeMin: '2026-11-09T00:00:00Z', timeMax: '2026-11-16T00:00:00Z' });
    expect(evs).toHaveLength(1);
    expect(evs[0]!.recurringEventId).toBe('r1');
    expect(calls[0]!.url).toContain('singleEvents=true');
    expect(calls[0]!.url).toContain('calendars/me%40example.com/events');
  });
  it('creates, patches and deletes', async () => {
    const ev: CalEvent = { id: 'n', calendarId: 'google:me', source: 'google', title: 'New', allDay: false, start: '2026-11-12T17:00:00.000Z', end: '2026-11-12T18:00:00.000Z', tz: 'UTC' };
    const gev = { id: 'g1', summary: 'New', start: { dateTime: ev.start }, end: { dateTime: ev.end } };
    const { api, calls } = rest([json(gev), json({ ...gev, summary: 'Renamed' }), new Response(null, { status: 204 })]);
    const made = await api.createEvent('me', ev);
    expect(made.googleId).toBe('g1');
    expect(calls[0]!.init.method).toBe('POST');
    expect(JSON.parse(calls[0]!.init.body as string)).toMatchObject({ summary: 'New' });
    const upd = await api.updateEvent('me', 'g1', { ...ev, title: 'Renamed' });
    expect(upd.title).toBe('Renamed');
    expect(calls[1]!.init.method).toBe('PATCH');
    await api.deleteEvent('me', 'g1');
    expect(calls[2]!.init.method).toBe('DELETE');
  });
  it('treats deleting an already deleted event as success', async () => {
    const { api } = rest([json({ error: { message: 'Not Found' } }, 404)]);
    await expect(api.deleteEvent('me', 'gone')).resolves.toBeUndefined();
  });
  it('refreshes the token once on 401 and retries', async () => {
    const { api, calls, getToken } = rest([json({ error: { message: 'Invalid Credentials' } }, 401), json({ items: [] })]);
    await api.listCalendars();
    expect(getToken).toHaveBeenNthCalledWith(1, false);
    expect(getToken).toHaveBeenNthCalledWith(2, true);
    expect((calls[1]!.init.headers as Record<string, string>).Authorization).toBe('Bearer tok-2');
  });
  it('gives up with an auth error when the refreshed token is also rejected', async () => {
    const { api } = rest([json({}, 401), json({}, 401)]);
    await expect(api.listCalendars()).rejects.toMatchObject({ kind: 'auth' });
  });
  it('backs off on 429 using Retry-After, then succeeds, and tells the UI', async () => {
    const seen: string[] = [];
    const { api, sleeps } = rest([json({ error: { message: 'slow' } }, 429, { 'Retry-After': '3' }), json({ items: [] })], { onRetry: (i) => seen.push(`${i.attempt}:${i.waitMs}`) });
    await api.listCalendars();
    expect(sleeps).toEqual([3000]);
    expect(seen).toEqual(['1:3000']);
  });
  it('retries rate-limit 403s and 5xx with exponential backoff, then reports rate-limit', async () => {
    const rl = () => json({ error: { message: 'x', errors: [{ reason: 'userRateLimitExceeded' }] } }, 403);
    const { api, sleeps } = rest([rl(), rl(), rl(), rl()]);
    await expect(api.listCalendars()).rejects.toMatchObject({ kind: 'rate-limit' });
    expect(sleeps).toEqual([500, 1000, 2000]);
    const s = rest([json({}, 503), json({ items: [] })]);
    await s.api.listCalendars();
    expect(s.sleeps).toEqual([500]);
  });
  it('classifies permission, conflict and network failures', async () => {
    await expect(rest([json({ error: { message: 'Forbidden' } }, 403)]).api.listCalendars()).rejects.toMatchObject({ kind: 'forbidden' });
    await expect(rest([json({}, 412)]).api.listCalendars()).rejects.toMatchObject({ kind: 'conflict' });
    await expect(rest([new TypeError('Failed to fetch')]).api.listCalendars()).rejects.toMatchObject({ kind: 'offline' });
    await expect(rest([], { isOnline: () => false }).api.listCalendars()).rejects.toMatchObject({ kind: 'offline' });
  });
});

const T0 = Date.parse('2026-11-09T00:00:00Z');
const RANGE = { startMs: T0, endMs: T0 + 7 * 86_400_000 };
const gEvent = (id: string, title: string): CalEvent => ({ id: `google:me/${id}`, googleId: id, calendarId: 'google:me', source: 'google', title, allDay: false, start: '2026-11-10T15:00:00.000Z', end: '2026-11-10T16:00:00.000Z', tz: 'UTC' });

async function connected(seed: CalEvent[] = []) {
  const auth = new FakeAuth('signed-out');
  const api = new FakeGoogleApi([{ ...cal, id: 'me' }], { me: seed });
  const sync = new GoogleSync(auth, api, () => 1000);
  sync.setRange(RANGE);
  await sync.connect();
  return { auth, api, sync };
}

describe('GoogleSync with a mocked API', () => {
  it('connects, lists calendars and loads visible events', async () => {
    const { sync } = await connected([gEvent('a', 'Review')]);
    const s = sync.getSnapshot();
    expect(s.status).toBe('connected');
    expect(s.calendars.map((c) => c.id)).toEqual(['me']);
    expect(s.events.map((e) => e.title)).toEqual(['Review']);
    expect(s.lastSync).toBe(1000);
  });
  it('does not refetch while the range stays inside the loaded window, and refetches outside it', async () => {
    const { sync, api } = await connected();
    const n = () => api.calls.filter((c) => c === 'listEvents').length;
    const before = n();
    sync.setRange({ startMs: T0 + 86_400_000, endMs: T0 + 8 * 86_400_000 });
    await sync.refresh();
    expect(n()).toBe(before);
    sync.setRange({ startMs: T0 + 60 * 86_400_000, endMs: T0 + 67 * 86_400_000 });
    await sync.refresh();
    expect(n()).toBe(before + 1);
  });
  it('skips hidden calendars', async () => {
    const { sync, api } = await connected([gEvent('a', 'Review')]);
    sync.setHidden(['google:me']);
    await sync.refresh();
    expect(sync.getSnapshot().events).toHaveLength(0);
    expect(api.calls).toContain('listEvents');
  });
  it('creates, updates and deletes two-way', async () => {
    const { sync, api } = await connected();
    const made = await sync.create({ ...gEvent('x', 'Draft'), id: 'local-tmp', googleId: undefined } as unknown as CalEvent);
    expect(api.events.get('me')!.map((e) => e.title)).toEqual(['Draft']);
    expect(sync.getSnapshot().events.map((e) => e.id)).toEqual([made.id]);
    await sync.update({ ...made, title: 'Final' });
    expect(api.events.get('me')![0]!.title).toBe('Final');
    expect(sync.getSnapshot().events[0]!.title).toBe('Final');
    await sync.remove(made);
    expect(api.events.get('me')).toHaveLength(0);
    expect(sync.getSnapshot().events).toHaveLength(0);
  });
  it('rolls back an optimistic edit and shows an error when the API fails', async () => {
    const { sync, api } = await connected([gEvent('a', 'Review')]);
    const ev = sync.getSnapshot().events[0]!;
    api.failNext = new GoogleApiError('rate-limit', 'Google is rate limiting requests.', 429);
    await expect(sync.update({ ...ev, title: 'Changed' })).rejects.toMatchObject({ kind: 'rate-limit' });
    expect(sync.getSnapshot().events[0]!.title).toBe('Review');
    expect(sync.getSnapshot().notice).toMatchObject({ kind: 'error', action: 'retry' });
    api.failNext = new GoogleApiError('server', 'boom', 500);
    await expect(sync.remove(ev)).rejects.toBeInstanceOf(GoogleApiError);
    expect(sync.getSnapshot().events).toHaveLength(1);
  });
  it('removes a failed create instead of leaving a phantom event', async () => {
    const { sync, api } = await connected();
    api.failNext = new GoogleApiError('forbidden', 'no', 403);
    await expect(sync.create(gEvent('n', 'Nope'))).rejects.toBeInstanceOf(GoogleApiError);
    expect(sync.getSnapshot().events).toHaveLength(0);
  });
  it('flags an expired sign-in with a reconnect action', async () => {
    const { sync, api } = await connected([gEvent('a', 'Review')]);
    api.failNext = new GoogleApiError('auth', 'Google sign-in expired. Reconnect to continue.', 401);
    await sync.refresh(true);
    expect(sync.getSnapshot().status).toBe('expired');
    expect(sync.getSnapshot().notice).toMatchObject({ action: 'reconnect' });
    expect(sync.getSnapshot().events).toHaveLength(1); // last synced events stay visible
  });
  it('goes offline without losing cached events and recovers on retry', async () => {
    const { sync, api } = await connected([gEvent('a', 'Review')]);
    api.failNext = new GoogleApiError('offline', 'You are offline.');
    await sync.refresh(true);
    expect(sync.getSnapshot().offline).toBe(true);
    expect(sync.getSnapshot().events).toHaveLength(1);
    await sync.refresh(true);
    expect(sync.getSnapshot().offline).toBe(false);
    expect(sync.getSnapshot().notice).toBeNull();
  });
  it('disconnect clears Google data', async () => {
    const { sync } = await connected([gEvent('a', 'Review')]);
    await sync.disconnect();
    expect(sync.getSnapshot()).toMatchObject({ status: 'signed-out', events: [], calendars: [] });
  });
});

describe('client id configuration', () => {
  it('accepts only the Google client id shape and never invents one', () => {
    expect(readClientId('123456-abc.apps.googleusercontent.com')).toBe('123456-abc.apps.googleusercontent.com');
    expect(readClientId('')).toBe('');
    expect(readClientId(undefined)).toBe('');
    expect(readClientId('GOCSPX-secret')).toBe('');
    expect(readClientId('  123-x.apps.googleusercontent.com ')).toBe('123-x.apps.googleusercontent.com');
  });
});

describe('every Google calendar is listed and loaded', () => {
  it('asks calendarList for hidden calendars too and follows every page token', async () => {
    const page = (n: number, next?: string) => json({ items: [{ id: `c${n}`, summary: `C${n}`, accessRole: n === 2 ? 'reader' : 'owner', hidden: n === 2 }], ...(next ? { nextPageToken: next } : {}) });
    const { api, calls } = rest([page(1, 'p2'), page(2, 'p3'), page(3)]);
    const list = await api.listCalendars();
    expect(list.map((c) => c.id)).toEqual(['c1', 'c2', 'c3']);
    expect(calls).toHaveLength(3);
    expect(calls[0]!.url).toContain('showHidden=true');
    expect(calls[1]!.url).toContain('pageToken=p2');
    expect(calls[2]!.url).toContain('pageToken=p3');
  });
  it('the mock exposes owned, shared and read-only subscribed calendars', async () => {
    const api = new FakeGoogleApi([
      { ...cal, id: 'a' }, { ...cal, id: 'b', primary: false, accessRole: 'writer' }, { ...cal, id: 'holidays', primary: false, accessRole: 'reader' },
    ], { a: [{ ...gEvent('e1', 'A1'), calendarId: 'google:a', id: 'google:a/e1' }], b: [{ ...gEvent('e2', 'B1'), calendarId: 'google:b', id: 'google:b/e2' }], holidays: [{ ...gEvent('e3', 'Hol'), calendarId: 'google:holidays', id: 'google:holidays/e3' }] });
    const sync = new GoogleSync(new FakeAuth('signed-out'), api, () => 1);
    sync.setRange(RANGE);
    await sync.connect();
    const s = sync.getSnapshot();
    expect(s.calendars.map((c) => c.id)).toEqual(['a', 'b', 'holidays']);
    expect(s.events.map((e) => e.title).sort()).toEqual(['A1', 'B1', 'Hol']);
    // hiding one stops its events from showing
    sync.setHidden(['google:holidays']);
    await sync.refresh();
    expect(sync.getSnapshot().events.map((e) => e.title).sort()).toEqual(['A1', 'B1']);
  });
  it('one unreadable calendar does not hide the others', async () => {
    const api = new FakeGoogleApi([{ ...cal, id: 'a' }, { ...cal, id: 'bad', primary: false }], { a: [{ ...gEvent('e1', 'A1'), calendarId: 'google:a', id: 'google:a/e1' }] });
    const real = api.listEvents.bind(api);
    api.listEvents = (id: string, r: { timeMin: string; timeMax: string }) => (id === 'bad' ? Promise.reject(new GoogleApiError('forbidden', 'no access', 403)) : real(id, r));
    const sync = new GoogleSync(new FakeAuth('signed-out'), api, () => 1);
    sync.setRange(RANGE);
    await sync.connect();
    expect(sync.getSnapshot().events.map((e) => e.title)).toEqual(['A1']);
    expect(sync.getSnapshot().notice?.text).toMatch(/Could not load/);
  });
});
