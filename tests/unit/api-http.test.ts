import { describe, expect, it, vi } from 'vitest';
import { HttpApi } from '../../src/api/http';
import { ApiError } from '../../src/api/types';

type Call = { url: string; init: RequestInit };

function fake(res: () => Response | Promise<Response>) {
  const calls: Call[] = [];
  const f = (async (input: RequestInfo | URL, init?: RequestInit) => { calls.push({ url: String(input), init: init ?? {} }); return res(); }) as typeof fetch;
  return { calls, f };
}
const json = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
const api = (f: typeof fetch, extra: Partial<ConstructorParameters<typeof HttpApi>[0]> = {}) => new HttpApi({ getToken: async () => 'tok', fetch: f, ...extra });

async function err(p: Promise<unknown>): Promise<ApiError> {
  try { await p; } catch (e) { expect(e).toBeInstanceOf(ApiError); return e as ApiError; }
  throw new Error('expected a rejection');
}

describe('HttpApi', () => {
  it('sends the bearer token, JSON body and same-origin credentials', async () => {
    const { calls, f } = fake(() => json(200, { id: 'c1' }));
    await api(f).patchCalendar('c/1', { selected: true });
    const c = calls[0]!;
    expect(c.url).toBe('/api/calendars/c%2F1');
    expect(c.init.method).toBe('PATCH');
    expect(c.init.credentials).toBe('same-origin');
    const h = c.init.headers as Record<string, string>;
    expect(h.Authorization).toBe('Bearer tok');
    expect(h['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(c.init.body))).toEqual({ selected: true });
  });

  it('omits Authorization without a session', async () => {
    const { calls, f } = fake(() => json(200, {}));
    await api(f, { getToken: async () => null }).me();
    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBeUndefined();
  });

  it('encodes the events range and delete params, only when present', async () => {
    const { calls, f } = fake(() => new Response(null, { status: 204 }));
    const a = api(f);
    await a.listEvents('2026-12-01T05:00:00.000Z', '2026-12-08T05:00:00+00:00').catch(() => undefined);
    expect(calls[0]!.url).toBe('/api/events?from=2026-12-01T05%3A00%3A00.000Z&to=2026-12-08T05%3A00%3A00%2B00%3A00');
    await a.deleteEvent('e1');
    expect(calls[1]!.url).toBe('/api/events/e1');
    await a.deleteEvent('e1', { scope: 'following', etag: '"e3"' });
    expect(calls[2]!.url).toBe('/api/events/e1?scope=following&etag=%22e3%22');
    expect(calls[2]!.init.method).toBe('DELETE');
  });

  it('uses the contract paths', async () => {
    const { calls, f } = fake(() => json(200, {}));
    const a = api(f, { baseUrl: 'https://x.test' });
    await a.turnstile('t');
    await a.googleConnect('/settings');
    await a.googleDisconnect();
    await a.listCalendars();
    await a.createEvent({ calendarId: 'c', title: 't', allDay: false, start: 's', end: 'e', tz: 'UTC' });
    await a.patchEvent('e', { patch: { title: 'x' }, etag: '1', scope: 'all' });
    await a.getTasks();
    await a.patchTaskList('l', { selected: false });
    await a.putTaskJelly('t1', { durationMin: 30 });
    await a.listJelly();
    await a.createJelly({ title: 'x', date: '2026-12-01', durationMin: 30 });
    await a.patchJelly('j', { done: true });
    await a.deleteJelly('j');
    await a.commitJelly('task', 't1', { calendarId: 'c', start: 's', end: 'e' });
    await a.getPrefs();
    await a.putPrefs({ theme: 'dark' });
    await a.deleteAccount();
    expect(calls.map((c) => `${c.init.method} ${c.url.replace('https://x.test', '')}`)).toEqual([
      'POST /api/turnstile', 'POST /api/google/connect', 'POST /api/google/disconnect', 'GET /api/calendars', 'POST /api/events',
      'PATCH /api/events/e', 'GET /api/tasks', 'PATCH /api/tasklists/l', 'PUT /api/tasks/t1/jelly', 'GET /api/jelly', 'POST /api/jelly',
      'PATCH /api/jelly/j', 'DELETE /api/jelly/j', 'POST /api/jelly/task/t1/commit', 'GET /api/prefs', 'PUT /api/prefs', 'DELETE /api/account',
    ]);
    expect(JSON.parse(String(calls[1]!.init.body))).toEqual({ returnTo: '/settings' });
  });

  it('returns undefined for 204 and parses JSON otherwise', async () => {
    expect(await api(fake(() => new Response(null, { status: 204 })).f).googleDisconnect()).toBeUndefined();
    expect(await api(fake(() => json(200, [{ id: 'a' }])).f).listJelly()).toEqual([{ id: 'a' }]);
  });

  it.each([
    ['unauthenticated', 401], ['forbidden', 403], ['not_found', 404], ['conflict', 412], ['rate_limited', 429],
    ['google_reconnect_required', 409], ['google_not_connected', 409], ['upstream', 502], ['invalid', 400],
  ] as const)('keeps the server code %s', async (code, status) => {
    const e = await err(api(fake(() => json(status, { error: { code, message: 'm' } })).f).me());
    expect(e.code).toBe(code);
    expect(e.status).toBe(status);
    expect(e.message).toBe('m');
  });

  it.each([
    [401, 'unauthenticated'], [403, 'forbidden'], [404, 'not_found'], [412, 'conflict'], [429, 'rate_limited'],
    [409, 'google_reconnect_required'], [400, 'invalid'], [500, 'unknown'], [502, 'upstream'], [503, 'upstream'], [418, 'unknown'],
  ] as const)('maps status %i without a known code to %s', async (status, code) => {
    const body = status === 500 ? 'oops not json' : JSON.stringify({ error: { code: 'something_new', message: '' } });
    const e = await err(api(fake(() => new Response(body, { status })).f).me());
    expect(e.code).toBe(code);
    expect(e.message).toBe(`Request failed (${status})`);
  });

  it('keeps the current version on conflict', async () => {
    const current = { id: 'e1', title: 'Moved', etag: '"e9"' };
    const e = await err(api(fake(() => json(412, { error: { code: 'conflict', message: 'changed', current } })).f).patchEvent('e1', { patch: {}, etag: '"e1"' }));
    expect(e.code).toBe('conflict');
    expect(e.current).toEqual(current);
  });

  it('reads Retry-After on rate limits', async () => {
    const e = await err(api(fake(() => json(429, { error: { code: 'rate_limited', message: 'slow' } }, { 'Retry-After': '17' })).f).me());
    expect(e.retryAfter).toBe(17);
  });

  it('maps network failures to offline', async () => {
    const f = (async () => { throw new TypeError('Failed to fetch'); }) as typeof fetch;
    const e = await err(api(f).listCalendars());
    expect(e.code).toBe('offline');
    expect(e.status).toBe(0);
  });

  it('calls onUnauthenticated on 401 only', async () => {
    const onUnauthenticated = vi.fn();
    await err(api(fake(() => json(401, { error: { code: 'unauthenticated', message: 'x' } })).f, { onUnauthenticated }).me());
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
    await err(api(fake(() => json(403, { error: { code: 'forbidden', message: 'x' } })).f, { onUnauthenticated }).me());
    expect(onUnauthenticated).toHaveBeenCalledTimes(1);
  });

  it('reports an unreadable success body as unknown', async () => {
    const e = await err(api(fake(() => new Response('<html>', { status: 200 })).f).me());
    expect(e.code).toBe('unknown');
  });
});

describe('HttpApi and the real server', () => {
  it('maps the server bug reply (500 internal) to a generic error', async () => {
    const api = new HttpApi({ getToken: async () => 't', fetch: (async () => new Response(JSON.stringify({ error: { code: 'internal', message: 'boom' } }), { status: 500 })) as typeof fetch });
    await expect(api.me()).rejects.toMatchObject({ code: 'unknown', status: 500 });
  });
  it('accepts 201 Created for creates', async () => {
    const created = { id: 'ge_abc', calendarId: 'gc_x', source: 'google', title: 'T', allDay: false, start: '2026-12-01T15:00:00Z', end: '2026-12-01T16:00:00Z', tz: 'UTC', etag: '"1"' };
    const api = new HttpApi({ getToken: async () => 't', fetch: (async () => new Response(JSON.stringify(created), { status: 201 })) as typeof fetch });
    await expect(api.createEvent({ calendarId: 'gc_x', title: 'T', allDay: false, start: created.start, end: created.end, tz: 'UTC' })).resolves.toMatchObject({ id: 'ge_abc' });
  });
});
