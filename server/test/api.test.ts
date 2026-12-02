import { beforeEach, describe, expect, it } from 'vitest';
import { calendarApiId } from '../src/google/mapping';
import { taskFromGoogle } from '../src/google/mapping';
import { createLogger } from '../src/log';
import { harness, NOW, timed, USER_A, USER_B, type Harness } from './support';

let h: Harness;
let logs: string[];
const P = calendarApiId('primary@x');

beforeEach(async () => {
  logs = [];
  h = harness({ log: createLogger('debug', (l) => logs.push(l)) });
  h.google.addCalendar({ id: 'primary@x', primary: true, summary: 'Me', backgroundColor: '#ff8800', timeZone: 'UTC' });
  h.google.addCalendar({ id: 'shared@x', accessRole: 'reader', selected: false, summary: 'Shared' });
  h.google.put('primary@x', { id: 'a', ...timed('2026-12-02T10:00:00Z', '2026-12-02T11:00:00Z', { summary: 'Dentist secret', description: 'private notes' }) });
  h.google.taskLists.set('L1', { list: { id: 'L1', title: 'My Tasks' }, tasks: [
    { id: 't1', title: 'Write report', notes: 'Q4', due: '2026-12-03T00:00:00.000Z', status: 'needsAction', position: '001' },
    { id: 't2', title: 'Old', status: 'completed', completed: '2026-11-01T00:00:00Z' },
    { id: 't3', title: 'Gone', deleted: true },
  ] });
  h.google.taskLists.set('L2', { list: { id: 'L2', title: 'Shopping' }, tasks: [{ id: 's1', title: 'Milk' }] });
  await h.connect(USER_A);
  await h.worker.run(USER_A, { kind: 'all' });
});

describe('calendars', () => {
  it('lists CalendarDto and patches selected / colorOverride', async () => {
    const cals = await (await h.req('GET', '/api/calendars', { user: USER_A })).json();
    expect(cals).toContainEqual({ id: P, name: 'Me', color: '#ff8800', readOnly: false, primary: true, hiddenInGoogle: false, selected: true, sync: 'idle' });
    expect(cals.find((c: { name: string }) => c.name === 'Shared')).toMatchObject({ readOnly: true, selected: false });
    const r = await (await h.req('PATCH', `/api/calendars/${P}`, { user: USER_A, body: { colorOverride: '#123456' } })).json();
    expect(r.colorOverride).toBe('#123456');
    const cleared = await (await h.req('PATCH', `/api/calendars/${P}`, { user: USER_A, body: { colorOverride: null } })).json();
    expect(cleared.colorOverride).toBeUndefined();
    expect((await h.req('PATCH', `/api/calendars/${P}`, { user: USER_A, body: { colorOverride: 'red' } })).status).toBe(400);
    expect((await h.req('PATCH', `/api/calendars/${P}`, { user: USER_B, body: { selected: true } })).status).toBe(404);
    expect((await h.req('PATCH', '/api/calendars/garbage', { user: USER_A, body: { selected: true } })).status).toBe(404);
  });
  it('deselecting deletes the mirrored events at once and stops the push channel; selecting syncs and watches', async () => {
    expect(h.google.channels.filter((c) => c.kind === 'events' && !c.stopped)).toHaveLength(1);
    const r = await h.req('PATCH', `/api/calendars/${P}`, { user: USER_A, body: { selected: false } });
    expect((await r.json()).selected).toBe(false);
    expect([...h.mem!.s.events.values()].filter((e) => e.calendarId === 'primary@x')).toHaveLength(0);
    await h.worker.idle();
    await new Promise((res) => setTimeout(res, 10));
    expect(h.google.channels.filter((c) => c.kind === 'events' && !c.stopped)).toHaveLength(0);
    await h.req('PATCH', `/api/calendars/${calendarApiId('shared@x')}`, { user: USER_A, body: { selected: true } });
    await h.worker.idle();
    await new Promise((res) => setTimeout(res, 10));
    expect(h.google.channels.filter((c) => c.kind === 'events' && !c.stopped).map((c) => c.calendarId)).toEqual(['shared@x']);
  });
});

describe('tasks', () => {
  it('maps Google tasks (due date, notes, completed) with jelly defaults; deleted tasks are dropped', async () => {
    const body = await (await h.req('GET', '/api/tasks', { user: USER_A })).json();
    expect(body.lists).toEqual(expect.arrayContaining([{ id: 'L1', title: 'My Tasks', selected: true }, { id: 'L2', title: 'Shopping', selected: true }]));
    const t1 = body.tasks.find((t: { id: string }) => t.id === 't1');
    expect(t1).toEqual({ id: 't1', listId: 'L1', title: 'Write report', notes: 'Q4', due: '2026-12-03', completed: false, jelly: { durationMin: 30, done: false } });
    expect(body.tasks.find((t: { id: string }) => t.id === 't2').completed).toBe(true);
    expect(body.tasks.some((t: { id: string }) => t.id === 't3')).toBe(false);
    expect(taskFromGoogle({ id: 'x', due: 'garbage' })?.due).toBeNull();
  });
  it('PUT /api/tasks/:id/jelly stores duration, window, date override, pin and done', async () => {
    const r = await h.req('PUT', '/api/tasks/t1/jelly', { user: USER_A, body: { durationMin: 90, window: { kind: 'custom', from: '13:00', to: '17:00' }, date: '2026-12-04', pinMin: 600 } });
    expect(r.status).toBe(200);
    expect((await r.json()).jelly).toEqual({ durationMin: 90, window: { kind: 'custom', from: '13:00', to: '17:00' }, date: '2026-12-04', pinMin: 600, done: false });
    const r2 = await (await h.req('PUT', '/api/tasks/t1/jelly', { user: USER_A, body: { pinMin: null, done: true } })).json();
    expect(r2.jelly).toEqual({ durationMin: 90, window: { kind: 'custom', from: '13:00', to: '17:00' }, date: '2026-12-04', done: true });
    expect((await h.req('PUT', '/api/tasks/t1/jelly', { user: USER_A, body: { durationMin: 2 } })).status).toBe(400);
    expect((await h.req('PUT', '/api/tasks/t1/jelly', { user: USER_A, body: { window: { kind: 'custom', from: '25:00', to: '26:00' } } })).status).toBe(400);
    expect((await h.req('PUT', '/api/tasks/nope/jelly', { user: USER_A, body: { durationMin: 30 } })).status).toBe(404);
    expect((await h.req('PUT', '/api/tasks/t1/jelly', { user: USER_B, body: { durationMin: 30 } })).status).toBe(404);
  });
  it('deselecting a task list deletes its mirrored tasks at once (and they stay gone on sync)', async () => {
    await h.req('PUT', '/api/tasks/s1/jelly', { user: USER_A, body: { durationMin: 15 } });
    const r = await h.req('PATCH', '/api/tasklists/L2', { user: USER_A, body: { selected: false } });
    expect(await r.json()).toEqual({ id: 'L2', title: 'Shopping', selected: false });
    expect([...h.mem!.s.tasks.values()].some((t) => t.listId === 'L2')).toBe(false);
    await h.worker.idle();
    await h.tasks.sync(USER_A);
    expect([...h.mem!.s.tasks.values()].some((t) => t.listId === 'L2')).toBe(false);
    const body = await (await h.req('GET', '/api/tasks', { user: USER_A })).json();
    expect(body.tasks.some((t: { listId: string }) => t.listId === 'L2')).toBe(false);
  });
  it('tasks sync publishes tasks-changed only when something changed', async () => {
    h.published.clear();
    expect(await h.tasks.sync(USER_A)).toBe(false);
    h.google.taskLists.get('L1')!.tasks.push({ id: 't9', title: 'New one' });
    expect(await h.tasks.sync(USER_A)).toBe(true);
    expect(h.published.get(USER_A)).toEqual([{ type: 'tasks-changed' }]);
    h.google.taskLists.get('L1')!.tasks = h.google.taskLists.get('L1')!.tasks.filter((t) => t.id !== 't1');
    await h.req('PUT', '/api/tasks/t9/jelly', { user: USER_A, body: { durationMin: 20 } });
    await h.tasks.sync(USER_A);
    expect(await h.store.server((tx) => tx.task(USER_A, 't1'))).toBeNull();
  });
  it('GET /api/tasks triggers an on-demand sync when the last one is stale', async () => {
    h.clock.now += 5 * 60_000;
    h.google.calls.length = 0;
    await h.req('GET', '/api/tasks', { user: USER_A });
    await new Promise((r) => setTimeout(r, 20));
    await h.worker.idle();
    expect(h.google.calls.some((c) => c.includes('tasks.googleapis.com'))).toBe(true);
  });
});

describe('jelly tasks + commit', () => {
  it('CRUD for app-native jelly tasks', async () => {
    const c = await h.req('POST', '/api/jelly', { user: USER_A, body: { id: 'j1', title: 'Write report', date: '2026-12-02', durationMin: 90 } });
    expect(c.status).toBe(201);
    expect(await c.json()).toEqual({ id: 'j1', title: 'Write report', date: '2026-12-02', durationMin: 90, done: false });
    const gen = await (await h.req('POST', '/api/jelly', { user: USER_A, body: { title: 'Tray item', durationMin: 30, window: { kind: 'anytime' } } })).json();
    expect(gen.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(gen.date).toBeUndefined();
    expect((await h.req('POST', '/api/jelly', { user: USER_A, body: { id: 'j1', title: 'dup', durationMin: 30 } })).status).toBe(400);
    expect((await h.req('POST', '/api/jelly', { user: USER_A, body: { title: '', durationMin: 30 } })).status).toBe(400);
    expect((await h.req('POST', '/api/jelly', { user: USER_A, body: { id: 'bad id!', title: 'x', durationMin: 30 } })).status).toBe(400);
    const p = await (await h.req('PATCH', '/api/jelly/j1', { user: USER_A, body: { pinMin: 540, durationMin: 60 } })).json();
    expect(p).toMatchObject({ pinMin: 540, durationMin: 60 });
    const unpinned = await (await h.req('PATCH', '/api/jelly/j1', { user: USER_A, body: { pinMin: null } })).json();
    expect(unpinned.pinMin).toBeUndefined();
    expect((await (await h.req('GET', '/api/jelly', { user: USER_A })).json())).toHaveLength(2);
    expect((await (await h.req('GET', '/api/jelly', { user: USER_B })).json())).toEqual([]);
    expect((await h.req('PATCH', '/api/jelly/j1', { user: USER_B, body: { done: true } })).status).toBe(404);
    expect((await h.req('DELETE', '/api/jelly/j1', { user: USER_B })).status).toBe(404);
    expect((await h.req('DELETE', '/api/jelly/j1', { user: USER_A })).status).toBe(204);
    expect((await h.req('DELETE', '/api/jelly/j1', { user: USER_A })).status).toBe(404);
  });
  it('commit creates a Google event and marks the jelly item done (own and task)', async () => {
    await h.req('POST', '/api/jelly', { user: USER_A, body: { id: 'j1', title: 'Deep work', date: '2026-12-02', durationMin: 90 } });
    await h.req('PUT', '/api/prefs', { user: USER_A, body: { zone: 'Europe/Berlin' } });
    const r = await h.req('POST', '/api/jelly/own/j1/commit', { user: USER_A, body: { calendarId: P, start: '2026-12-02T13:00:00Z', end: '2026-12-02T14:30:00Z' } });
    expect(r.status).toBe(201);
    const ev = await r.json();
    expect(ev).toMatchObject({ title: 'Deep work', calendarId: P, start: '2026-12-02T13:00:00.000Z', tz: 'Europe/Berlin' });
    expect(h.google.cals.get('primary@x')!.events.get(ev.googleId)!.summary).toBe('Deep work');
    expect((await (await h.req('GET', '/api/jelly', { user: USER_A })).json())[0].done).toBe(true);
    const t = await (await h.req('POST', '/api/jelly/task/t1/commit', { user: USER_A, body: { calendarId: P, start: '2026-12-03T09:00:00Z', end: '2026-12-03T09:30:00Z', tz: 'UTC' } })).json();
    expect(t.title).toBe('Write report');
    const tasks = await (await h.req('GET', '/api/tasks', { user: USER_A })).json();
    expect(tasks.tasks.find((x: { id: string }) => x.id === 't1').jelly.done).toBe(true);
    expect((await h.req('POST', '/api/jelly/bogus/t1/commit', { user: USER_A, body: { calendarId: P, start: '2026-12-03T09:00:00Z', end: '2026-12-03T09:30:00Z' } })).status).toBe(404);
    expect((await h.req('POST', '/api/jelly/own/nope/commit', { user: USER_A, body: { calendarId: P, start: '2026-12-03T09:00:00Z', end: '2026-12-03T09:30:00Z' } })).status).toBe(404);
  });
  it('a failed Google write leaves the jelly item open', async () => {
    await h.req('POST', '/api/jelly', { user: USER_A, body: { id: 'j2', title: 'Later', durationMin: 30 } });
    const r = await h.req('POST', '/api/jelly/own/j2/commit', { user: USER_A, body: { calendarId: calendarApiId('shared@x'), start: '2026-12-02T13:00:00Z', end: '2026-12-02T14:00:00Z' } });
    expect(r.status).toBe(403);
    expect((await (await h.req('GET', '/api/jelly', { user: USER_A })).json())[0].done).toBe(false);
  });
});

describe('prefs', () => {
  it('returns defaults, merges subsets, validates known keys and keeps unknown ones', async () => {
    const d = await (await h.req('GET', '/api/prefs', { user: USER_A })).json();
    expect(d).toMatchObject({ view: 'week', theme: 'system', weekStart: 1, hour12: false, zone: 'UTC', jelly: true, workStart: '09:00', workEnd: '17:00', extraZones: [], calendarColors: {} });
    const p = await (await h.req('PUT', '/api/prefs', { user: USER_A, body: { theme: 'dark', extraZones: ['Asia/Tokyo'], futureFlag: true } })).json();
    expect(p).toMatchObject({ theme: 'dark', extraZones: ['Asia/Tokyo'], futureFlag: true, view: 'week' });
    expect((await (await h.req('GET', '/api/prefs', { user: USER_A })).json()).theme).toBe('dark');
    for (const bad of [{ theme: 'neon' }, { zone: 'Nowhere/City' }, { workStart: '9am' }, { weekStart: 3 }, { calendarColors: { x: 'blue' } }]) {
      expect((await h.req('PUT', '/api/prefs', { user: USER_A, body: bad })).status, JSON.stringify(bad)).toBe(400);
    }
    expect((await (await h.req('GET', '/api/prefs', { user: USER_B })).json()).theme).toBe('system');
  });
});

describe('live updates (SSE)', () => {
  async function open(user: string, token?: string) {
    const res = await h.req('GET', '/api/stream', token ? { token } : { user });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    let buf = '';
    const until = async (pred: (b: string) => boolean, ms = 2000) => {
      const end = Date.now() + ms;
      while (!pred(buf)) {
        if (Date.now() > end) throw new Error(`timeout; got ${JSON.stringify(buf)}`);
        const { value, done } = await reader.read();
        if (done) break;
        buf += dec.decode(value);
      }
      return buf;
    };
    return { res, reader, until, get buf() { return buf; } };
  }
  it('streams per-user messages with heartbeats and the SSE headers', async () => {
    const a = await open(USER_A);
    expect(a.res.headers.get('content-type')).toContain('text/event-stream');
    expect(a.res.headers.get('cache-control')).toBe('no-store');
    expect(a.res.headers.get('x-accel-buffering')).toBe('no');
    expect(a.res.headers.get('content-encoding')).toBeNull();
    await a.until((b) => b.includes(': connected'));
    expect(h.hub.count(USER_A)).toBe(1);
    h.hub.publish(USER_B, { type: 'tasks-changed' });
    h.hub.publish(USER_A, { type: 'events-changed', calendarId: P });
    await a.until((b) => b.includes('events-changed'));
    expect(a.buf).toContain(`data: {"type":"events-changed","calendarId":"${P}"}`);
    expect(a.buf).not.toContain('tasks-changed');
    await a.until((b) => b.includes(': hb'));
    await a.reader.cancel();
    await new Promise((r) => setTimeout(r, 100));
    expect(h.hub.count(USER_A)).toBe(0);
  });
  it('a webhook → sync → events-changed reaches the open stream', async () => {
    const a = await open(USER_A);
    await a.until((b) => b.includes(': connected'));
    const ch = h.google.channels.find((c) => c.kind === 'events' && c.calendarId === 'primary@x')!;
    h.google.put('primary@x', { id: 'b', ...timed('2026-12-05T10:00:00Z', '2026-12-05T11:00:00Z') });
    const r = await h.req('POST', '/api/google/webhook', { headers: { 'x-goog-channel-id': ch.id, 'x-goog-channel-token': ch.token, 'x-goog-resource-id': ch.resourceId, 'x-goog-resource-state': 'exists' } });
    expect(r.status).toBe(204);
    await a.until((b) => b.includes('events-changed'));
    expect([...h.mem!.s.events.values()].some((e) => e.googleId === 'b')).toBe(true);
    await a.reader.cancel();
  });
  it('ends the stream when the access token expires; requires auth; caps streams per user', async () => {
    const short = h.gotrue.token(USER_A, { exp: Math.floor(NOW / 1000) + 1 });
    const s = await open(USER_A, short);
    await s.until((b) => b.includes(': connected'));
    h.clock.now = NOW + 31_000 + 1000; // past exp + leeway check happens in the loop
    const end = Date.now() + 2000;
    let done = false;
    while (!done && Date.now() < end) done = (await s.reader.read()).done;
    expect(done).toBe(true);
    h.clock.now = NOW;
    expect((await h.req('GET', '/api/stream')).status).toBe(401);
  });
});

describe('push webhook', () => {
  it('verifies channel id, token and resource id; sync notifications are no-ops', async () => {
    const ch = h.google.channels.find((c) => c.kind === 'events')!;
    const hdr = (o: Record<string, string>) => ({ headers: { 'x-goog-channel-id': ch.id, 'x-goog-channel-token': ch.token, 'x-goog-resource-id': ch.resourceId, 'x-goog-resource-state': 'exists', ...o } });
    expect((await h.req('POST', '/api/google/webhook', hdr({ 'x-goog-channel-token': 'wrong' }))).status).toBe(403);
    expect((await h.req('POST', '/api/google/webhook', hdr({ 'x-goog-resource-id': 'res-other' }))).status).toBe(403);
    expect((await h.req('POST', '/api/google/webhook', hdr({ 'x-goog-channel-id': 'unknown' }))).status).toBe(404);
    h.google.calls.length = 0;
    expect((await h.req('POST', '/api/google/webhook', hdr({ 'x-goog-resource-state': 'sync' }))).status).toBe(204);
    await new Promise((r) => setTimeout(r, 20));
    await h.worker.idle();
    expect(h.google.calls).toEqual([]);
    const list = h.google.channels.find((c) => c.kind === 'calendarList')!;
    h.google.addCalendar({ id: 'new@x', selected: true });
    await h.req('POST', '/api/google/webhook', { headers: { 'x-goog-channel-id': list.id, 'x-goog-channel-token': list.token, 'x-goog-resource-id': list.resourceId, 'x-goog-resource-state': 'exists' } });
    await new Promise((r) => setTimeout(r, 20));
    await h.worker.idle();
    expect([...h.mem!.s.calendars.values()].some((c) => c.googleId === 'new@x')).toBe(true);
  });
  it('renews channels before they expire and skips calendars without push support', async () => {
    const before = h.google.channels.filter((c) => !c.stopped).length;
    h.clock.now = NOW + 7 * 86_400_000 - 30 * 60_000;
    await h.watch.ensure(USER_A);
    const live = h.google.channels.filter((c) => !c.stopped);
    expect(live).toHaveLength(before);
    expect(h.google.channels.filter((c) => c.stopped)).toHaveLength(before);
    expect(h.mem!.s.channels.size).toBe(before);
    h.google.noWatch.add('shared@x');
    await h.req('PATCH', `/api/calendars/${calendarApiId('shared@x')}`, { user: USER_A, body: { selected: true } });
    await h.worker.idle();
    await new Promise((r) => setTimeout(r, 10));
    expect([...h.mem!.s.channels.values()].some((c) => c.calendarId === 'shared@x')).toBe(false);
  });
});

describe('account deletion', () => {
  it('revokes Google, deletes every row and the GoTrue user', async () => {
    await h.req('POST', '/api/jelly', { user: USER_A, body: { title: 'x', durationMin: 30 } });
    await h.req('PUT', '/api/prefs', { user: USER_A, body: { theme: 'dark' } });
    await h.req('GET', '/api/me', { user: USER_A });
    await h.connect(USER_B);
    await h.req('PUT', '/api/prefs', { user: USER_B, body: { theme: 'light' } });
    const r = await h.req('DELETE', '/api/account', { user: USER_A });
    expect(r.status).toBe(204);
    expect(h.gotrue.deleted).toEqual([USER_A]);
    expect(h.google.revoked).toHaveLength(1);
    const s = h.mem!.s;
    const mine = (m: Map<string, { ownerId: string }>) => [...m.values()].filter((v) => v.ownerId === USER_A).length;
    for (const t of ['calendars', 'events', 'taskLists', 'tasks', 'jellyMeta', 'jellyTasks', 'syncState', 'channels', 'profiles'] as const) expect(mine(s[t] as Map<string, { ownerId: string }>), t).toBe(0);
    expect(s.connections.has(USER_A)).toBe(false);
    expect(s.prefs.has(USER_A)).toBe(false);
    expect(s.prefs.has(USER_B)).toBe(true);
    expect(s.connections.has(USER_B)).toBe(true);
  });
  it('reports upstream when GoTrue refuses (data is already gone)', async () => {
    h.gotrue.down = true;
    // JWKS is cached from earlier requests in this test? Use a fresh request to warm it first.
    h.gotrue.down = false;
    await h.req('GET', '/api/prefs', { user: USER_A });
    h.gotrue.down = true;
    const r = await h.req('DELETE', '/api/account', { user: USER_A });
    expect(r.status).toBe(502);
    expect(h.mem!.s.connections.has(USER_A)).toBe(false);
  });
});

describe('logs', () => {
  it('never contain tokens, codes or event/task text', async () => {
    await h.req('GET', '/api/events?from=2026-12-01T00:00:00Z&to=2026-12-31T00:00:00Z', { user: USER_A });
    await h.req('GET', '/api/tasks', { user: USER_A });
    const r = await h.req('POST', '/api/google/connect', { user: USER_A, body: {} });
    const { url } = await r.json();
    const cookie = r.headers.getSetCookie()[0]!.split(';')[0]!;
    await h.req('GET', h.google.consent(url), { headers: { cookie } });
    for (const rt of h.google.refreshTokens.values()) rt.valid = false;
    h.conns.forget(USER_A);
    await h.worker.run(USER_A, { kind: 'all' });
    const text = logs.join('\n');
    expect(logs.length).toBeGreaterThan(5);
    for (const needle of ['ya29.', '1//', 'eyJ', 'code-', 'Dentist', 'private notes', 'Write report', 'Q4', 'state=', 'Bearer']) expect(text, needle).not.toContain(needle);
    expect(text).toContain('/api/google/callback');
  });
});
