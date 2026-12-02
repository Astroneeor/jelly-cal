/**
 * Postgres integration: the real PgStore (connected as jellytime_server, user requests as `authenticated` + claims)
 * behind the full app and sync worker, on the migrated database from scripts/pgtest-v2.sh.
 */
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { sha256 } from '../src/crypto';
import { PgStore } from '../src/db/pg';
import { calendarApiId } from '../src/google/mapping';
import { harness, NOW, timed, USER_A, USER_B, type Harness } from './support';

const url = process.env.PGTEST_URL!;
const adminUrl = process.env.PGTEST_ADMIN_URL!;
let admin: pg.Pool;
let store: PgStore;
let h: Harness;
const P = calendarApiId('primary@x');

beforeAll(async () => {
  admin = new pg.Pool({ connectionString: adminUrl, max: 2 });
  store = new PgStore(url, { max: 4 });
  await admin.query("insert into auth.users (id) values ($1), ($2) on conflict do nothing", [USER_A, USER_B]);
});
afterAll(async () => {
  await admin.query('delete from auth.users where id = any($1)', [[USER_A, USER_B]]);
  await store.close();
  await admin.end();
});
beforeEach(async () => {
  await admin.query('delete from auth.users where id = any($1)', [[USER_A, USER_B]]);
  await admin.query('delete from jellytime_private.turnstile_passes');
  await admin.query("insert into auth.users (id) values ($1), ($2)", [USER_A, USER_B]);
  h = harness({ store });
  h.google.addCalendar({ id: 'primary@x', primary: true, timeZone: 'UTC' });
  h.google.addCalendar({ id: 'other@x', selected: true, timeZone: 'UTC' });
  h.google.put('primary@x', { id: 'a', ...timed('2026-12-02T10:00:00Z', '2026-12-02T11:00:00Z', { summary: 'Dentist' }) });
  h.google.put('primary@x', { id: 'trip', summary: 'Trip', start: { date: '2026-12-10' }, end: { date: '2026-12-12' } });
  h.google.put('primary@x', { id: 'yoga', recurrence: ['RRULE:FREQ=DAILY;COUNT=5'], ...timed('2026-12-03T07:00:00Z', '2026-12-03T08:00:00Z', { summary: 'Yoga' }) });
  h.google.taskLists.set('L1', { list: { id: 'L1', title: 'Inbox' }, tasks: [{ id: 't1', title: 'Write report', due: '2026-12-03T00:00:00.000Z' }] });
  h.google.taskLists.set('L2', { list: { id: 'L2', title: 'Shopping' }, tasks: [{ id: 's1', title: 'Milk' }] });
});

const list = async (user = USER_A) => (await h.req('GET', '/api/events?from=2026-11-30T00:00:00Z&to=2026-12-31T00:00:00Z', { user })).json();

describe('PgStore under the app', () => {
  it('connects as the dedicated role (no superuser, no bypassrls)', async () => {
    const r = await store.pool.query("select current_user as u, (select rolsuper or rolbypassrls from pg_roles where rolname = current_user) as strong");
    expect(r.rows[0]).toEqual({ u: 'jellytime_server', strong: false });
  });

  it('sync → mirror → GET /api/events; another user sees nothing (RLS)', async () => {
    await h.connect(USER_A);
    await h.worker.run(USER_A, { kind: 'all' });
    const evs = await list();
    expect(evs.find((e: { googleId: string }) => e.googleId === 'a')).toMatchObject({ title: 'Dentist', start: '2026-12-02T10:00:00.000Z', calendarId: P });
    expect(evs.find((e: { googleId: string }) => e.googleId === 'trip')).toMatchObject({ allDay: true, start: '2026-12-10', end: '2026-12-12' });
    expect(evs.filter((e: { recurringEventId?: string }) => e.recurringEventId === 'yoga')).toHaveLength(5);
    expect(await list(USER_B)).toEqual([]);
    expect(await (await h.req('GET', '/api/calendars', { user: USER_B })).json()).toEqual([]);
    // the user transaction cannot see B's rows even when asked by key
    await h.connect(USER_B);
    await h.worker.run(USER_B, { kind: 'all' });
    const peek = await store.user({ userId: USER_A, claims: {} }, (tx) => tx.calendars());
    expect(peek.every((c) => c.ownerId === USER_A)).toBe(true);
    const count = await admin.query('select count(*)::int as n from jellytime.events');
    expect(count.rows[0].n).toBeGreaterThan(evs.length);
  });

  it('incremental sync, 410 resync and series refresh work against Postgres', async () => {
    await h.connect(USER_A);
    await h.worker.run(USER_A, { kind: 'all' });
    h.google.put('primary@x', { id: 'a', summary: 'Dentist v2' });
    h.google.put('primary@x', { id: 'yoga', summary: 'Yoga v2', recurrence: ['RRULE:FREQ=DAILY;COUNT=2'] });
    await h.calendars.syncCalendar(USER_A, 'primary@x');
    let evs = await list();
    expect(evs.find((e: { googleId: string }) => e.googleId === 'a').title).toBe('Dentist v2');
    expect(evs.filter((e: { recurringEventId?: string }) => e.recurringEventId === 'yoga')).toHaveLength(2);
    h.google.tokensValidFrom = h.google.seq + 1;
    expect((await h.calendars.syncCalendar(USER_A, 'primary@x')).mode).toBe('full');
    evs = await list();
    expect(evs).toHaveLength(4);
  });

  it('writes: patch with etag, 412 conflict, split a series, delete', async () => {
    await h.connect(USER_A);
    await h.worker.run(USER_A, { kind: 'all' });
    let a = (await list()).find((e: { googleId: string }) => e.googleId === 'a');
    const ok = await h.req('PATCH', `/api/events/${a.id}`, { user: USER_A, body: { patch: { title: 'Mine' }, etag: a.etag } });
    expect(ok.status).toBe(200);
    a = await ok.json();
    h.google.put('primary@x', { id: 'a', summary: 'Theirs' });
    const c = await h.req('PATCH', `/api/events/${a.id}`, { user: USER_A, body: { patch: { title: 'Mine again' }, etag: a.etag } });
    expect(c.status).toBe(412);
    expect((await c.json()).error.current.title).toBe('Theirs');
    const yoga = (await list()).filter((e: { recurringEventId?: string }) => e.recurringEventId === 'yoga').sort((x: { start: string }, y: { start: string }) => x.start.localeCompare(y.start));
    const tail = await (await h.req('PATCH', `/api/events/${yoga[2].id}`, { user: USER_A, body: { patch: { title: 'Later yoga' }, etag: yoga[2].etag, scope: 'following' } })).json();
    const evs = await list();
    expect(evs.filter((e: { recurringEventId?: string }) => e.recurringEventId === 'yoga')).toHaveLength(2);
    expect(evs.filter((e: { recurringEventId?: string }) => e.recurringEventId === tail.recurringEventId)).toHaveLength(3);
    const fresh = (await list()).find((e: { googleId: string }) => e.googleId === 'a');
    expect((await h.req('DELETE', `/api/events/${fresh.id}?etag=${encodeURIComponent(fresh.etag)}`, { user: USER_A })).status).toBe(204);
    expect((await list()).some((e: { googleId: string }) => e.googleId === 'a')).toBe(false);
  });

  it('tasks, jelly meta, jelly tasks, commit, prefs, calendar + list deselection', async () => {
    await h.connect(USER_A);
    await h.worker.run(USER_A, { kind: 'all' });
    let tasks = await (await h.req('GET', '/api/tasks', { user: USER_A })).json();
    expect(tasks.tasks.find((t: { id: string }) => t.id === 't1')).toMatchObject({ due: '2026-12-03', jelly: { durationMin: 30, done: false } });
    const put = await (await h.req('PUT', '/api/tasks/t1/jelly', { user: USER_A, body: { durationMin: 60, window: { kind: 'anytime' }, date: '2026-12-04', pinMin: 600 } })).json();
    expect(put.jelly).toEqual({ durationMin: 60, window: { kind: 'anytime' }, date: '2026-12-04', pinMin: 600, done: false });
    expect((await h.req('PUT', '/api/tasks/t1/jelly', { user: USER_B, body: { durationMin: 60 } })).status).toBe(404);
    const j = await (await h.req('POST', '/api/jelly', { user: USER_A, body: { id: 'j1', title: 'Focus', durationMin: 90, date: '2026-12-02', window: { kind: 'custom', from: '13:00', to: '18:00' } } })).json();
    expect(j).toEqual({ id: 'j1', title: 'Focus', date: '2026-12-02', durationMin: 90, done: false, window: { kind: 'custom', from: '13:00', to: '18:00' } });
    expect((await h.req('POST', '/api/jelly', { user: USER_B, body: { id: 'j1', title: 'Same id, other user', durationMin: 30 } })).status).toBe(201);
    expect((await (await h.req('PATCH', '/api/jelly/j1', { user: USER_A, body: { pinMin: 780, date: null } })).json())).toMatchObject({ pinMin: 780 });
    const ev = await (await h.req('POST', '/api/jelly/own/j1/commit', { user: USER_A, body: { calendarId: P, start: '2026-12-02T13:00:00Z', end: '2026-12-02T14:30:00Z' } })).json();
    expect(ev.title).toBe('Focus');
    expect((await (await h.req('GET', '/api/jelly', { user: USER_A })).json())[0].done).toBe(true);
    await h.req('POST', '/api/jelly/task/t1/commit', { user: USER_A, body: { calendarId: P, start: '2026-12-03T09:00:00Z', end: '2026-12-03T10:00:00Z' } });
    tasks = await (await h.req('GET', '/api/tasks', { user: USER_A })).json();
    expect(tasks.tasks.find((t: { id: string }) => t.id === 't1').jelly.done).toBe(true);
    const prefs = await (await h.req('PUT', '/api/prefs', { user: USER_A, body: { theme: 'dark', extraZones: ['Asia/Tokyo'] } })).json();
    expect(prefs).toMatchObject({ theme: 'dark', extraZones: ['Asia/Tokyo'], view: 'week' });
    expect((await (await h.req('GET', '/api/prefs', { user: USER_B })).json()).theme).toBe('system');
    // deselection deletes mirrored copies right away
    await h.req('PATCH', '/api/tasklists/L2', { user: USER_A, body: { selected: false } });
    expect((await admin.query("select count(*)::int as n from jellytime.tasks where owner_id = $1 and list_id = 'L2'", [USER_A])).rows[0].n).toBe(0);
    await h.req('PATCH', `/api/calendars/${P}`, { user: USER_A, body: { selected: false, colorOverride: '#aabbcc' } });
    expect((await admin.query("select count(*)::int as n from jellytime.events where owner_id = $1 and calendar_id = 'primary@x'", [USER_A])).rows[0].n).toBe(0);
    const cal = (await (await h.req('GET', '/api/calendars', { user: USER_A })).json()).find((x: { id: string }) => x.id === P);
    expect(cal).toMatchObject({ selected: false, colorOverride: '#aabbcc' });
    await h.worker.idle();
  });

  it('OAuth state and Turnstile passes are single-use and expire (server-only tables)', async () => {
    const r = await h.req('POST', '/api/google/connect', { user: USER_A, body: {} });
    const { url: consent } = await r.json();
    const cookie = r.headers.getSetCookie()[0]!.split(';')[0]!;
    const cb = h.google.consent(consent);
    expect((await h.req('GET', cb, { headers: { cookie } })).headers.get('location')).toBe('/settings?google=connected');
    expect((await h.req('GET', cb, { headers: { cookie } })).headers.get('location')).toContain('expired');
    const enc = (await admin.query('select refresh_token_enc, scopes from jellytime_private.google_connections where owner_id = $1', [USER_A])).rows[0];
    expect(Buffer.from(enc.refresh_token_enc).toString('utf8')).not.toContain('refresh');
    expect(enc.scopes).toContain('https://www.googleapis.com/auth/calendar.events');
    await store.server((tx) => tx.insertTurnstilePass(sha256('p1'), new Date(NOW + 600_000).toISOString()));
    expect(await store.server((tx) => tx.takeTurnstilePass(sha256('p1'), new Date(NOW).toISOString()))).toBe(true);
    expect(await store.server((tx) => tx.takeTurnstilePass(sha256('p1'), new Date(NOW).toISOString()))).toBe(false);
    await store.server((tx) => tx.insertTurnstilePass(sha256('p2'), new Date(NOW + 600_000).toISOString()));
    expect(await store.server((tx) => tx.takeTurnstilePass(sha256('p2'), new Date(NOW + 601_000).toISOString()))).toBe(false);
    const ts = await h.req('POST', '/api/turnstile', { body: { token: 't' } });
    const pass = ts.headers.getSetCookie()[0]!.split(';')[0]!;
    expect((await h.req('GET', '/auth/v1/authorize', { headers: { cookie: pass } })).status).toBe(302);
    expect((await h.req('GET', '/auth/v1/authorize', { headers: { cookie: pass } })).status).toBe(403);
    await h.worker.idle();
  });

  it('a failing statement rolls the whole transaction back', async () => {
    await expect(store.user({ userId: USER_A, claims: {} }, async (tx) => {
      await tx.putPrefs({ theme: 'dark' });
      await tx.insertJellyTask({ id: 'bad id', title: 'x', date: null, durationMin: 30, done: false, window: null, pinMin: null });
    })).rejects.toThrow();
    expect(await store.user({ userId: USER_A, claims: {} }, (tx) => tx.prefs())).toBeNull();
  });

  it('disconnect and account deletion remove every row of the user (and only theirs)', async () => {
    await h.connect(USER_A);
    await h.connect(USER_B);
    await h.worker.run(USER_A, { kind: 'all' });
    await h.worker.run(USER_B, { kind: 'all' });
    await h.req('POST', '/api/jelly', { user: USER_A, body: { title: 'Own', durationMin: 30 } });
    await h.req('PUT', '/api/prefs', { user: USER_A, body: { theme: 'dark' } });
    const counts = async (u: string) => {
      const out: Record<string, number> = {};
      for (const t of ['jellytime.calendars', 'jellytime.events', 'jellytime.task_lists', 'jellytime.tasks', 'jellytime.jelly_tasks', 'jellytime.prefs', 'jellytime.profiles',
        'jellytime_private.google_connections', 'jellytime_private.sync_state', 'jellytime_private.watch_channels']) {
        out[t] = (await admin.query(`select count(*)::int as n from ${t} where owner_id = $1`, [u])).rows[0].n;
      }
      return out;
    };
    expect((await h.req('POST', '/api/google/disconnect', { user: USER_A })).status).toBe(204);
    let a = await counts(USER_A);
    for (const t of ['jellytime.calendars', 'jellytime.events', 'jellytime.task_lists', 'jellytime.tasks', 'jellytime_private.google_connections', 'jellytime_private.sync_state', 'jellytime_private.watch_channels']) expect(a[t], t).toBe(0);
    expect(a['jellytime.jelly_tasks']).toBe(1);
    expect((await h.req('DELETE', '/api/account', { user: USER_A })).status).toBe(204);
    a = await counts(USER_A);
    expect(Object.values(a).every((n) => n === 0)).toBe(true);
    const b = await counts(USER_B);
    expect(b['jellytime.events']).toBeGreaterThan(0);
    expect(b['jellytime_private.google_connections']).toBe(1);
    expect(h.gotrue.deleted).toEqual([USER_A]);
  });
});
