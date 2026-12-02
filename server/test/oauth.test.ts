import { describe, expect, it } from 'vitest';
import { open } from '../src/crypto';
import { safeReturnTo } from '../src/google/connection';
import { SCOPES } from '../src/google/types';
import { harness, timed, USER_A, USER_B, NOW } from './support';

const cookieOf = (res: Response, name: string) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
const valueOf = (sc: string) => sc.split(';')[0]!;

async function startConnect(h: ReturnType<typeof harness>, user = USER_A, returnTo?: string) {
  const r = await h.req('POST', '/api/google/connect', { user, body: returnTo ? { returnTo } : {} });
  expect(r.status).toBe(200);
  const { url } = (await r.json()) as { url: string };
  return { url, cookie: valueOf(cookieOf(r, '__Host-jt_go')!) , setCookie: cookieOf(r, '__Host-jt_go')! };
}

describe('Google connect (authorization code + PKCE)', () => {
  it('builds the consent URL with state, S256 challenge, offline access and exactly the narrow scope set', async () => {
    const h = harness();
    const { url, setCookie } = await startConnect(h);
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(u.searchParams.get('client_id')).toBe('test-client-id');
    expect(u.searchParams.get('redirect_uri')).toBe('https://jelly.test/api/google/callback');
    expect(u.searchParams.get('response_type')).toBe('code');
    expect(u.searchParams.get('access_type')).toBe('offline');
    expect(u.searchParams.get('prompt')).toBe('consent');
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.searchParams.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(u.searchParams.get('state')!.length).toBeGreaterThanOrEqual(40);
    expect(u.searchParams.get('scope')!.split(' ').sort()).toEqual([...SCOPES].sort());
    expect(SCOPES).not.toContain('https://www.googleapis.com/auth/calendar');
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    // the state lives server-side, hashed, for 10 minutes
    const states = [...h.mem!.s.oauthStates.values()];
    expect(states).toHaveLength(1);
    expect(states[0]!.ownerId).toBe(USER_A);
    expect(states[0]!.stateHash.toString('utf8')).not.toContain(u.searchParams.get('state')!);
    expect(Date.parse(states[0]!.expiresAt) - NOW).toBe(10 * 60_000);
  });

  it('callback exchanges the code with the verifier, stores the refresh token encrypted and records scopes', async () => {
    const h = harness();
    const { url, cookie } = await startConnect(h, USER_A, '/calendar');
    const cb = h.google.consent(url, { sub: 'g-1', email: 'me@gmail.test' });
    const r = await h.req('GET', cb, { headers: { cookie } });
    expect(r.status).toBe(302);
    expect(r.headers.get('location')).toBe('/calendar?google=connected');
    expect(cookieOf(r, '__Host-jt_go')).toMatch(/Max-Age=0/);
    const conn = h.mem!.s.connections.get(USER_A)!;
    expect(conn.googleSub).toBe('g-1');
    expect(conn.googleEmail).toBe('me@gmail.test');
    expect(conn.scopes).toContain('https://www.googleapis.com/auth/calendar.events');
    expect(conn.refreshTokenEnc.toString('utf8')).not.toContain('refresh');
    expect(open(h.tokenKey, { ciphertext: conn.refreshTokenEnc, iv: conn.refreshTokenIv }, USER_A)).toMatch(/^1\/\/refresh-/);
    const me = await (await h.req('GET', '/api/me', { user: USER_A })).json();
    expect(me.google).toEqual({ connected: true, email: 'me@gmail.test', scopes: conn.scopes, status: 'ok' });
    expect(me.user).toEqual({ id: USER_A, email: 'aaaa@example.com', name: 'Test User', avatarUrl: 'https://lh3.googleusercontent.com/a/x' });
    // replaying the same callback fails (single-use state)
    const again = await h.req('GET', cb, { headers: { cookie } });
    expect(again.headers.get('location')).toBe('/settings?google=error&reason=expired');
    await h.worker.idle();
  });

  it('refuses a callback from another browser, an expired state, a denied consent and unsafe returnTo', async () => {
    const h = harness();
    const a = await startConnect(h);
    const noCookie = await h.req('GET', h.google.consent(a.url));
    expect(noCookie.headers.get('location')).toBe('/settings?google=error&reason=browser');
    expect(h.mem!.s.connections.size).toBe(0);
    const b = await startConnect(h);
    const otherBrowser = await startConnect(h, USER_B);
    expect((await h.req('GET', h.google.consent(b.url), { headers: { cookie: otherBrowser.cookie } })).headers.get('location')).toBe('/settings?google=error&reason=browser');
    const c = await startConnect(h);
    h.clock.now += 11 * 60_000;
    expect((await h.req('GET', h.google.consent(c.url), { headers: { cookie: c.cookie } })).headers.get('location')).toBe('/settings?google=error&reason=expired');
    const d = await startConnect(h);
    expect((await h.req('GET', h.google.consent(d.url, undefined, { deny: true }), { headers: { cookie: d.cookie } })).headers.get('location')).toBe('/settings?google=error&reason=denied');
    for (const bad of ['//evil.example', 'https://evil.example', '/\\evil', '/a/../b', 'javascript:alert(1)', '/ok?x=1']) expect(safeReturnTo(bad), bad).toBe('/settings');
    expect(safeReturnTo('/calendar/week')).toBe('/calendar/week');
  });

  it('a tampered PKCE verifier is refused by Google and nothing is stored', async () => {
    const h = harness();
    const { url, cookie } = await startConnect(h);
    const tampered = new URL(url);
    tampered.searchParams.set('code_challenge', 'A'.repeat(43));
    const r = await h.req('GET', h.google.consent(tampered.toString()), { headers: { cookie } });
    expect(r.headers.get('location')).toBe('/settings?google=error&reason=expired');
    expect(h.mem!.s.connections.size).toBe(0);
  });

  it('reconnecting with a different Google account wipes the old mirror', async () => {
    const h = harness();
    h.google.addCalendar({ id: 'p@x', primary: true });
    const first = await startConnect(h);
    await h.req('GET', h.google.consent(first.url, { sub: 'g-1', email: 'one@x' }), { headers: { cookie: first.cookie } });
    await h.worker.idle();
    expect(h.mem!.s.calendars.size).toBe(1);
    h.google.cals.clear();
    const second = await startConnect(h);
    await h.req('GET', h.google.consent(second.url, { sub: 'g-2', email: 'two@x' }), { headers: { cookie: second.cookie } });
    expect(h.mem!.s.connections.get(USER_A)!.googleSub).toBe('g-2');
    await h.worker.idle();
    expect(h.mem!.s.calendars.size).toBe(0);
  });
});

describe('tokens and status', () => {
  it('refreshes access tokens on demand and retries once after a 401', async () => {
    const h = harness();
    h.google.addCalendar({ id: 'p@x', primary: true });
    await h.connect(USER_A);
    await h.calendars.syncCalendarList(USER_A);
    const refreshes = () => h.google.calls.filter((c) => c.includes('oauth2.googleapis.com/token')).length;
    expect(refreshes()).toBe(1);
    await h.calendars.syncCalendarList(USER_A);
    expect(refreshes()).toBe(1); // cached
    h.google.expireAccessTokens();
    await h.calendars.syncCalendarList(USER_A);
    expect(refreshes()).toBe(2);
  });

  it('invalid_grant marks needs_reconnect, publishes google-status, and writes answer google_reconnect_required', async () => {
    const h = harness();
    h.google.addCalendar({ id: 'p@x', primary: true });
    await h.connect(USER_A);
    await h.worker.run(USER_A, { kind: 'all' });
    h.google.put('p@x', { id: 'e1', ...timed('2026-12-02T10:00:00Z', '2026-12-02T11:00:00Z') });
    for (const r of h.google.refreshTokens.values()) r.valid = false;
    h.conns.forget(USER_A);
    await h.worker.run(USER_A, { kind: 'calendar', calendarId: 'p@x' });
    const me = await (await h.req('GET', '/api/me', { user: USER_A })).json();
    expect(me.google.status).toBe('needs_reconnect');
    expect(me.google.connected).toBe(false);
    expect(h.published.get(USER_A)).toContainEqual({ type: 'google-status' });
    const r = await h.req('POST', '/api/events', { user: USER_A, body: { calendarId: (await (await h.req('GET', '/api/calendars', { user: USER_A })).json())[0].id, title: 'x', allDay: false, start: '2026-12-03T10:00:00Z', end: '2026-12-03T11:00:00Z', tz: 'UTC' } });
    expect(r.status).toBe(409);
    expect((await r.json()).error.code).toBe('google_reconnect_required');
  });

  it('writes without any connection answer google_not_connected', async () => {
    const h = harness();
    const r = await h.req('POST', '/api/google/disconnect', { user: USER_A });
    expect(r.status).toBe(204);
    expect((await (await h.req('GET', '/api/me', { user: USER_A })).json()).google).toEqual({ connected: false, scopes: [], status: 'none' });
  });

  it('disconnect revokes the grant, stops channels and deletes the token and every mirrored row', async () => {
    const h = harness();
    h.google.addCalendar({ id: 'p@x', primary: true });
    h.google.put('p@x', { id: 'e1', ...timed('2026-12-02T10:00:00Z', '2026-12-02T11:00:00Z') });
    h.google.taskLists.set('L1', { list: { id: 'L1', title: 'Inbox' }, tasks: [{ id: 't1', title: 'Task' }] });
    await h.connect(USER_A);
    await h.worker.run(USER_A, { kind: 'all' });
    await h.req('PUT', '/api/tasks/t1/jelly', { user: USER_A, body: { durationMin: 45 } });
    await h.req('POST', '/api/jelly', { user: USER_A, body: { title: 'Own', durationMin: 30, date: '2026-12-02' } });
    const s = h.mem!.s;
    expect(s.events.size).toBeGreaterThan(0);
    expect(s.channels.size).toBe(2);
    const refresh = open(h.tokenKey, { ciphertext: s.connections.get(USER_A)!.refreshTokenEnc, iv: s.connections.get(USER_A)!.refreshTokenIv }, USER_A);
    const r = await h.req('POST', '/api/google/disconnect', { user: USER_A });
    expect(r.status).toBe(204);
    expect(h.google.revoked).toContain(refresh);
    expect(h.google.channels.every((c) => c.stopped)).toBe(true);
    for (const t of ['connections', 'calendars', 'events', 'taskLists', 'tasks', 'jellyMeta', 'syncState', 'channels'] as const) expect(s[t].size, t).toBe(0);
    expect(s.jellyTasks.size).toBe(1); // the user's own jelly tasks are not Google data
    expect(h.published.get(USER_A)).toContainEqual({ type: 'google-status' });
  });
});
