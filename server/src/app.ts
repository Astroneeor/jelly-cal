/** The HTTP app: /healthz, /readyz, /auth/v1 proxy, /api (contract v1), static SPA. */
import { Hono, type Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { bodyLimit } from 'hono/body-limit';
import { streamSSE } from 'hono/streaming';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { JwtError, verifyJwt, type Claims, type KeySource } from './auth/jwt';
import { PASS_COOKIE, PASS_TTL_SEC, type TurnstileGate } from './auth/turnstile';
import type { AuthCtx, JellyMetaRow, JellyTaskRow, Store, TaskListRow, TaskRow } from './db/types';
import type { GoogleConnections } from './google/connection';
import { STATE_TTL_MS } from './google/connection';
import { calendarDto, parseCalendarApiId } from './google/mapping';
import { ApiError, invalid, notFound } from './http/errors';
import type { Hub, LiveMessage } from './http/hub';
import { authEndpoint, forward, isSafePath } from './http/proxy';
import { RateLimiter } from './http/ratelimit';
import { serveStatic } from './http/static';
import type { Logger } from './log';
import { EventsService, type EventPatch, type Scope } from './services/events';
import { normalizePrefs, prefsPatchSchema } from './services/prefs';
import { eventsResource, type CalendarSync } from './sync/calendar';
import type { SyncWorker } from './sync/worker';
import type { WatchManager } from './sync/watch';

export const GOOGLE_BROWSER_COOKIE = '__Host-jt_go';
export const DEFAULT_DURATION_MIN = 30;

export interface AppDeps {
  readonly store: Store;
  readonly hub: Hub;
  readonly log: Logger;
  readonly conns: GoogleConnections;
  readonly calendars: CalendarSync;
  readonly watch: WatchManager;
  readonly worker: SyncWorker;
  readonly turnstile: TurnstileGate;
  readonly fetch: typeof fetch;
  /** GoTrue's ES256 public keys (JwksCache in production). */
  readonly jwtKeys: KeySource;
  readonly jwtIssuer: string;
  readonly gotrueUrl: string;
  readonly serviceRoleKey?: string | undefined;
  readonly publicOrigin: string;
  readonly staticDir: string;
  readonly clientIpHeader: string;
  readonly heartbeatMs?: number;
  readonly now?: () => number;
  readonly limits?: { userPerMin?: number; ipPerMin?: number; authPerMin?: number };
}

type Env = { Variables: { auth: AuthCtx; claims: Claims; reqId: string; ip: string } };

/** infra/deploy/SECURITY-HEADERS.md section 2, verbatim. */
export const CSP = "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; img-src 'self' data: blob: https://lh3.googleusercontent.com; font-src 'self'; connect-src 'self'; frame-src https://challenges.cloudflare.com; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";

// ---- request schemas ----
const DATE = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const windowSchema = z.union([
  z.object({ kind: z.literal('work') }),
  z.object({ kind: z.literal('anytime') }),
  z.object({ kind: z.literal('custom'), from: HHMM, to: HHMM }),
]);
const text = (max: number) => z.string().max(max);
const eventFields = {
  title: text(1024),
  allDay: z.boolean(),
  start: z.string().min(1).max(40),
  end: z.string().min(1).max(40),
  tz: z.string().min(1).max(64),
  location: text(1024).optional(),
  description: text(8192).optional(),
};
const ruleSchema = z.object({
  freq: z.enum(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']),
  interval: z.number().int().min(1).max(1000),
  byDay: z.array(z.number().int().min(0).max(6)).max(7).optional(),
  until: DATE.optional(),
  count: z.number().int().min(1).max(1000).optional(),
});
const createEventSchema = z.object({ calendarId: z.string().min(1).max(2000), ...eventFields, recurrence: ruleSchema.optional() });
const scopeSchema = z.enum(['this', 'following', 'all']);
const patchEventSchema = z.object({
  patch: z.object({ ...Object.fromEntries(Object.entries(eventFields).map(([k, v]) => [k, v.optional()])), calendarId: z.string().min(1).max(2000).optional() }),
  etag: z.string().min(1).max(200),
  scope: scopeSchema.optional(),
});
const calendarPatchSchema = z.object({ selected: z.boolean().optional(), colorOverride: z.string().regex(/^#[0-9a-fA-F]{6}$/).nullable().optional() });
const jellyMetaSchema = z.object({
  durationMin: z.number().int().min(5).max(1440).optional(),
  window: windowSchema.nullable().optional(),
  date: DATE.nullable().optional(),
  pinMin: z.number().int().min(0).max(1439).nullable().optional(),
  done: z.boolean().optional(),
});
const jellyTaskFields = {
  title: z.string().trim().min(1).max(300),
  date: DATE.nullable().optional(),
  durationMin: z.number().int().min(5).max(1440),
  done: z.boolean().optional(),
  window: windowSchema.nullable().optional(),
  pinMin: z.number().int().min(0).max(1439).nullable().optional(),
};
const jellyCreateSchema = z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).optional(), ...jellyTaskFields });
const jellyPatchSchema = z.object({
  title: jellyTaskFields.title.optional(), date: jellyTaskFields.date, durationMin: jellyTaskFields.durationMin.optional(), done: z.boolean().optional(),
  window: jellyTaskFields.window, pinMin: jellyTaskFields.pinMin,
});
const commitSchema = z.object({ calendarId: z.string().min(1).max(2000), start: z.string().min(1).max(40), end: z.string().min(1).max(40), tz: z.string().min(1).max(64).optional() });

async function body<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    const t = await c.req.text();
    if (t.length > 64 * 1024) throw invalid('Request body is too large.');
    raw = t ? JSON.parse(t) : {};
  } catch (e) {
    if (e instanceof ApiError) throw e;
    throw invalid('Request body must be JSON.');
  }
  const r = schema.safeParse(raw);
  if (!r.success) throw invalid(`Invalid request: ${r.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'body'} ${i.message}`).join('; ')}`);
  return r.data;
}

// ---- DTOs ----
export const jellyTaskDto = (t: JellyTaskRow) => ({
  id: t.id, title: t.title, ...(t.date ? { date: t.date } : {}), durationMin: t.durationMin, done: t.done,
  ...(t.window ? { window: t.window } : {}), ...(t.pinMin !== null ? { pinMin: t.pinMin } : {}),
});
export const taskDto = (t: TaskRow, m: JellyMetaRow | undefined) => ({
  id: t.googleId, listId: t.listId, title: t.title, ...(t.notes ? { notes: t.notes } : {}), ...(t.due ? { due: t.due } : {}), completed: t.completed,
  jelly: {
    durationMin: m?.durationMin ?? DEFAULT_DURATION_MIN,
    ...(m?.window ? { window: m.window } : {}),
    ...(m?.date ? { date: m.date } : {}),
    ...(m?.pinMin !== null && m?.pinMin !== undefined ? { pinMin: m.pinMin } : {}),
    done: m?.done ?? false,
  },
});
const listDto = (l: TaskListRow) => ({ id: l.googleId, title: l.title, selected: l.selected });

export function createApp(d: AppDeps) {
  const app = new Hono<Env>();
  const now = d.now ?? Date.now;
  const userLimit = new RateLimiter(d.limits?.userPerMin ?? 300, 60_000, now);
  const ipLimit = new RateLimiter(d.limits?.ipPerMin ?? 600, 60_000, now);
  const authLimit = new RateLimiter(d.limits?.authPerMin ?? 30, 60_000, now);
  const events = new EventsService({ store: d.store, conns: d.conns, calendars: d.calendars });
  const secure = true; // __Host- cookies always need Secure (browsers accept it on http://localhost too)

  // CF-Connecting-IP (set by Cloudflare on every tunnelled request), else the socket address.
  const clientIp = (c: Context): string => {
    const h = c.req.header(d.clientIpHeader);
    if (h && h.length < 100) return h.trim();
    const env = c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined;
    return env?.incoming?.socket?.remoteAddress ?? 'unknown';
  };
  const limited = (wait: number) => new ApiError('rate_limited', 'Too many requests. Slow down a little.', { retryAfterSec: wait });

  app.onError((err, c) => {
    if (err instanceof ApiError) {
      if (err.retryAfterSec) c.header('Retry-After', String(err.retryAfterSec));
      return c.json(err.toBody(), err.status);
    }
    d.log.error('unhandled error', { reqId: c.get('reqId'), path: c.req.path, err: err instanceof Error ? err.name : 'unknown' });
    return c.json({ error: { code: 'internal', message: 'Something went wrong on our side.' } }, 500);
  });

  // Request id, timing, security headers, structured access log (path only: never query strings, bodies or tokens).
  app.use('*', async (c, next) => {
    const reqId = randomUUID();
    c.set('reqId', reqId);
    c.set('ip', clientIp(c));
    const t0 = performance.now();
    await next();
    // infra/deploy/SECURITY-HEADERS.md: on every response.
    const h = c.res.headers;
    h.set('Content-Security-Policy', CSP);
    h.set('X-Content-Type-Options', 'nosniff');
    h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    h.set('X-Frame-Options', 'DENY');
    h.set('Cross-Origin-Opener-Policy', 'same-origin');
    h.set('Cross-Origin-Resource-Policy', 'same-origin');
    h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()');
    if (d.publicOrigin.startsWith('https://')) h.set('Strict-Transport-Security', 'max-age=31536000');
    h.delete('Server');
    h.delete('X-Powered-By');
    const p = c.req.path;
    const api = p === '/api' || p.startsWith('/api/') || p === '/auth' || p.startsWith('/auth/');
    if (api) h.set('X-Robots-Tag', 'noindex');
    if (api || p === '/healthz' || p === '/readyz') h.set('Cache-Control', 'no-store');
    if (p === '/api/stream') h.set('X-Accel-Buffering', 'no');
    if (c.req.path !== '/healthz' && c.req.path !== '/readyz') {
      const auth = c.get('auth');
      d.log.info('request', { reqId, method: c.req.method, path: routeOf(c.req.path), status: c.res.status, ms: Math.round(performance.now() - t0), ...(auth ? { user: auth.userId } : {}) });
    }
  });

  // Traversal and encoding tricks are refused on the raw request target, before any route matches.
  app.use('*', async (c, next) => {
    const env = c.env as { incoming?: { url?: string } } | undefined;
    const raw = env?.incoming?.url ?? new URL(c.req.url).pathname;
    if (!isSafePath(raw)) return c.json({ error: { code: 'invalid', message: 'Bad request path.' } }, 400);
    await next();
  });

  // Request bodies are small JSON everywhere; refuse big ones before reading them.
  const limitBody = bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json({ error: { code: 'invalid', message: 'Request body is too large.' } }, 400) });
  app.use('/api/*', limitBody);
  app.use('/auth/*', limitBody);

  app.get('/healthz', (c) => c.text('ok', 200, { 'Cache-Control': 'no-store' }));
  app.get('/readyz', async (c) => {
    try { await d.store.ping(); return c.text('ready', 200, { 'Cache-Control': 'no-store' }); } catch { return c.text('database unreachable', 503, { 'Cache-Control': 'no-store' }); }
  });

  // ---- /auth/v1 proxy ----
  app.all('/auth/v1/*', async (c) => {
    const ip = c.get('ip');
    const wait = authLimit.take(`ip:${ip}`);
    if (wait) throw limited(wait);
    const path = new URL(c.req.url).pathname;
    const name = authEndpoint(path, c.req.method);
    if (!name) return c.json({ error: { code: 'not_found', message: 'Not found.' } }, 404);
    const extra: string[] = [];
    if (name === 'authorize') {
      const ok = await d.turnstile.consume(getCookie(c, PASS_COOKIE));
      if (!ok) return c.json({ error: { code: 'forbidden', message: 'Complete the human check before signing in.' } }, 403);
      extra.push(`${PASS_COOKIE}=; Max-Age=0; Path=/; Secure; HttpOnly; SameSite=Lax`);
    }
    const res = await forward(c.req.raw, path, new URL(c.req.url).search, { gotrueUrl: d.gotrueUrl, fetch: d.fetch, publicOrigin: d.publicOrigin, clientIp: ip, stripCookies: [PASS_COOKIE, GOOGLE_BROWSER_COOKIE] });
    for (const x of extra) res.headers.append('set-cookie', x);
    return res;
  });

  // ---- unauthenticated API endpoints ----
  app.post('/api/turnstile', async (c) => {
    const wait = authLimit.take(`ts:${c.get('ip')}`);
    if (wait) throw limited(wait);
    const { token } = await body(c, z.object({ token: z.string().max(2048) }));
    if (!(await d.turnstile.verify(token, c.get('ip') === 'unknown' ? undefined : c.get('ip')))) throw new ApiError('forbidden', 'The human check did not pass. Try again.');
    const value = await d.turnstile.issue();
    setCookie(c, PASS_COOKIE, value, { path: '/', secure, httpOnly: true, sameSite: 'Lax', maxAge: PASS_TTL_SEC });
    return c.body(null, 204);
  });

  app.get('/api/google/callback', async (c) => {
    const wait = ipLimit.take(`ip:${c.get('ip')}`);
    if (wait) throw limited(wait);
    const q = c.req.query();
    const nonce = getCookie(c, GOOGLE_BROWSER_COOKIE);
    deleteCookie(c, GOOGLE_BROWSER_COOKIE, { path: '/', secure });
    const fail = (reason: string) => c.redirect(`/settings?google=error&reason=${encodeURIComponent(reason)}`, 302);
    if (q.error) return fail(q.error === 'access_denied' ? 'denied' : 'google');
    if (!q.state || !q.code || q.state.length > 200 || q.code.length > 2048) return fail('invalid');
    try {
      const { owner, returnTo } = await d.conns.finishConnect(q.state, q.code, nonce);
      d.worker.kick(owner, { kind: 'all' });
      return c.redirect(`${returnTo}${returnTo.includes('?') ? '&' : '?'}google=connected`, 302);
    } catch (e) {
      if (e instanceof ApiError) return fail(e.code === 'forbidden' ? 'browser' : e.code === 'upstream' ? 'upstream' : 'expired');
      throw e;
    }
  });

  app.post('/api/google/webhook', async (c) => {
    const wait = ipLimit.take(`hook:${c.get('ip')}`, 0.2);
    if (wait) throw limited(wait);
    const v = await d.watch.verify({
      channelId: c.req.header('x-goog-channel-id'), token: c.req.header('x-goog-channel-token'),
      resourceId: c.req.header('x-goog-resource-id'), state: c.req.header('x-goog-resource-state'),
    });
    if (!v.ok) return c.body(null, v.reason === 'forbidden' ? 403 : 404);
    if (v.state !== 'sync') {
      if (v.kind === 'events' && v.calendarId) d.worker.kick(v.ownerId, { kind: 'calendar', calendarId: v.calendarId });
      else d.worker.kick(v.ownerId, { kind: 'calendarList' });
    }
    return c.body(null, 204);
  });

  // ---- authenticated API ----
  app.use('/api/*', async (c, next) => {
    const ipWait = ipLimit.take(`ip:${c.get('ip')}`);
    if (ipWait) throw limited(ipWait);
    const h = c.req.header('authorization') ?? '';
    const m = /^Bearer ([A-Za-z0-9_\-.]+)$/.exec(h);
    if (!m) throw new ApiError('unauthenticated', 'Sign in first.');
    let claims: Claims;
    try {
      claims = await verifyJwt(m[1]!, { keys: d.jwtKeys, issuer: d.jwtIssuer, nowSec: Math.floor(now() / 1000) });
    } catch (e) {
      if (e instanceof JwtError && !e.message.startsWith('jwks')) throw new ApiError('unauthenticated', 'Your session expired. Sign in again.');
      d.log.warn('jwks unavailable', { err: e instanceof Error ? e.name : 'unknown' });
      throw new ApiError('upstream', 'The sign-in service is not reachable right now.');
    }
    const wait = userLimit.take(`u:${claims.sub}`);
    if (wait) throw limited(wait);
    c.set('claims', claims);
    c.set('auth', { userId: claims.sub, claims: claims as unknown as Record<string, unknown> });
    await next();
  });

  app.get('/api/me', async (c) => {
    const auth = c.get('auth');
    const claims = c.get('claims');
    const meta = (claims.user_metadata ?? {}) as Record<string, unknown>;
    const str = (v: unknown) => (typeof v === 'string' && v.length <= 2000 ? v : null);
    const name = str(meta.full_name) ?? str(meta.name);
    const avatar = str(meta.avatar_url) ?? str(meta.picture);
    const profile = await d.store.user(auth, async (tx) => {
      const p = await tx.profile();
      if (!p || (name && p.displayName === null) || (avatar && p.avatarUrl === null)) {
        await tx.upsertProfile({ displayName: p?.displayName ?? name, avatarUrl: p?.avatarUrl ?? avatar });
        return { displayName: p?.displayName ?? name, avatarUrl: p?.avatarUrl ?? avatar };
      }
      return p;
    });
    const google = await d.conns.status(auth.userId);
    return c.json({
      user: { id: auth.userId, email: claims.email ?? null, name: profile.displayName ?? null, avatarUrl: profile.avatarUrl ?? null },
      google: { connected: google.connected, ...(google.email ? { email: google.email } : {}), scopes: google.scopes, status: google.status },
    });
  });

  app.post('/api/google/connect', async (c) => {
    const auth = c.get('auth');
    const { returnTo } = await body(c, z.object({ returnTo: z.string().max(200).optional() }));
    const email = c.get('claims').email;
    const { url, browserNonce } = await d.conns.startConnect(auth.userId, returnTo, typeof email === 'string' ? email : undefined);
    setCookie(c, GOOGLE_BROWSER_COOKIE, browserNonce, { path: '/', secure, httpOnly: true, sameSite: 'Lax', maxAge: STATE_TTL_MS / 1000 });
    return c.json({ url });
  });

  app.post('/api/google/disconnect', async (c) => {
    const owner = c.get('auth').userId;
    await d.watch.stopAll(owner).catch(() => undefined);
    await d.conns.revoke(owner);
    await d.store.server((tx) => tx.deleteGoogleData(owner));
    d.conns.forget(owner);
    d.hub.publish(owner, { type: 'google-status' });
    return c.body(null, 204);
  });

  app.get('/api/calendars', async (c) => {
    const rows = await d.store.user(c.get('auth'), (tx) => tx.calendars());
    return c.json(rows.map(calendarDto));
  });

  app.patch('/api/calendars/:id', async (c) => {
    const auth = c.get('auth');
    const gid = parseCalendarApiId(c.req.param('id'));
    if (!gid) throw notFound('Unknown calendar.');
    const patch = await body(c, calendarPatchSchema);
    const before = (await d.store.user(auth, (tx) => tx.calendars())).find((x) => x.googleId === gid);
    const row = await d.store.user(auth, (tx) => tx.updateCalendar(gid, {
      ...(patch.selected !== undefined ? { selected: patch.selected } : {}),
      ...(patch.colorOverride !== undefined ? { colorOverride: patch.colorOverride } : {}),
    }));
    if (!row) throw notFound('Unknown calendar.');
    if (patch.selected === false) {
      // Deselecting deletes the mirrored copies right away (privacy policy); the push channel is stopped below.
      await d.store.server(async (tx) => { await tx.deleteCalendarEvents(auth.userId, gid); await tx.deleteSyncState(auth.userId, eventsResource(gid)); });
    }
    if (patch.selected !== undefined && before && before.selected !== patch.selected) {
      void d.worker.run(auth.userId, { kind: 'calendar', calendarId: gid }).then(() => d.watch.ensure(auth.userId)).catch(() => undefined);
    }
    return c.json(calendarDto(row));
  });

  app.get('/api/events', async (c) => {
    const from = c.req.query('from') ?? '';
    const to = c.req.query('to') ?? '';
    const f = Date.parse(from);
    const t = Date.parse(to);
    if (Number.isNaN(f) || Number.isNaN(t) || t <= f) throw invalid('from and to must be ISO instants with from < to.');
    if (t - f > 500 * 86_400_000) throw invalid('The range is limited to 500 days.');
    return c.json(await events.list(c.get('auth'), new Date(f).toISOString(), new Date(t).toISOString()));
  });

  app.post('/api/events', async (c) => {
    const input = await body(c, createEventSchema);
    const { recurrence, location, description, ...rest } = input;
    const ev = await events.create(c.get('auth'), {
      ...rest, ...(location !== undefined ? { location } : {}), ...(description !== undefined ? { description } : {}),
      ...(recurrence ? { recurrence: stripUndef(recurrence) } : {}),
    });
    return c.json(ev, 201);
  });

  app.patch('/api/events/:id', async (c) => {
    const input = await body(c, patchEventSchema);
    const ev = await events.update(c.get('auth'), c.req.param('id'), stripUndef(input.patch) as EventPatch, input.etag, input.scope);
    return c.json(ev);
  });

  app.delete('/api/events/:id', async (c) => {
    const scopeQ = c.req.query('scope');
    const etag = c.req.query('etag');
    const scope = scopeQ ? scopeSchema.safeParse(scopeQ) : null;
    if (scope && !scope.success) throw invalid('scope must be this, following or all.');
    if (!etag || etag.length > 200) throw invalid('etag is required.');
    await events.remove(c.get('auth'), c.req.param('id'), etag, (scope?.data ?? undefined) as Scope | undefined);
    return c.body(null, 204);
  });

  app.get('/api/tasks', async (c) => {
    const auth = c.get('auth');
    const { lists, tasks, meta } = await d.store.user(auth, async (tx) => ({ lists: await tx.taskLists(), tasks: await tx.tasks(), meta: await tx.jellyMeta() }));
    const byTask = new Map(meta.map((m) => [m.taskId, m]));
    // On demand: refresh from Google when the last tasks sync is more than a minute old.
    const st = await d.store.server((tx) => tx.syncState(auth.userId, 'tasks'));
    if (!st?.lastSyncAt || now() - Date.parse(st.lastSyncAt) > 60_000) d.worker.kick(auth.userId, { kind: 'tasks' });
    return c.json({ lists: lists.map(listDto), tasks: tasks.map((t) => taskDto(t, byTask.get(t.googleId))) });
  });

  app.patch('/api/tasklists/:id', async (c) => {
    const auth = c.get('auth');
    const { selected } = await body(c, z.object({ selected: z.boolean() }));
    const row = await d.store.user(auth, (tx) => tx.updateTaskList(c.req.param('id'), selected));
    if (!row) throw notFound('Unknown task list.');
    if (!selected) await d.store.server((tx) => tx.deleteListTasks(auth.userId, row.googleId)); // privacy policy: no copies of unselected lists
    d.worker.kick(auth.userId, { kind: 'tasks' });
    return c.json(listDto(row));
  });

  app.put('/api/tasks/:id/jelly', async (c) => {
    const auth = c.get('auth');
    const id = c.req.param('id');
    const p = await body(c, jellyMetaSchema);
    const out = await d.store.user(auth, async (tx) => {
      const task = await tx.task(id);
      if (!task) throw notFound('Unknown task.');
      const m = await tx.upsertJellyMeta(id, stripUndef(p));
      return taskDto(task, m);
    });
    return c.json(out);
  });

  app.get('/api/jelly', async (c) => c.json((await d.store.user(c.get('auth'), (tx) => tx.jellyTasks())).map(jellyTaskDto)));

  app.post('/api/jelly', async (c) => {
    const p = await body(c, jellyCreateSchema);
    const row = await d.store.user(c.get('auth'), (tx) => tx.insertJellyTask({
      id: p.id ?? randomUUID(), title: p.title, date: p.date ?? null, durationMin: p.durationMin, done: p.done ?? false, window: p.window ?? null, pinMin: p.pinMin ?? null,
    }));
    if (!row) throw invalid('A jelly task with this id already exists.');
    return c.json(jellyTaskDto(row), 201);
  });

  app.patch('/api/jelly/:id', async (c) => {
    const p = await body(c, jellyPatchSchema);
    const row = await d.store.user(c.get('auth'), (tx) => tx.updateJellyTask(c.req.param('id'), stripUndef(p)));
    if (!row) throw notFound('Unknown jelly task.');
    return c.json(jellyTaskDto(row));
  });

  app.delete('/api/jelly/:id', async (c) => {
    const ok = await d.store.user(c.get('auth'), (tx) => tx.deleteJellyTask(c.req.param('id')));
    if (!ok) throw notFound('Unknown jelly task.');
    return c.body(null, 204);
  });

  app.post('/api/jelly/:kind/:id/commit', async (c) => {
    const auth = c.get('auth');
    const kind = c.req.param('kind');
    const id = c.req.param('id');
    if (kind !== 'task' && kind !== 'own') throw notFound();
    const p = await body(c, commitSchema);
    const title = await d.store.user(auth, async (tx) => {
      if (kind === 'task') { const t = await tx.task(id); return t ? t.title : null; }
      const j = await tx.jellyTask(id);
      return j ? j.title : null;
    });
    if (title === null) throw notFound(kind === 'task' ? 'Unknown task.' : 'Unknown jelly task.');
    const prefs = normalizePrefs(await d.store.user(auth, (tx) => tx.prefs()));
    const ev = await events.create(auth, { calendarId: p.calendarId, title: title || 'Jelly block', allDay: false, start: p.start, end: p.end, tz: p.tz ?? prefs.zone });
    await d.store.user(auth, async (tx) => {
      if (kind === 'task') await tx.upsertJellyMeta(id, { done: true });
      else await tx.updateJellyTask(id, { done: true });
    });
    return c.json(ev, 201);
  });

  app.get('/api/prefs', async (c) => c.json(normalizePrefs(await d.store.user(c.get('auth'), (tx) => tx.prefs()))));

  app.put('/api/prefs', async (c) => {
    const patch = await body(c, prefsPatchSchema);
    const next = await d.store.user(c.get('auth'), async (tx) => {
      const merged = normalizePrefs({ ...(await tx.prefs()), ...patch });
      await tx.putPrefs(merged);
      return merged;
    });
    return c.json(next);
  });

  app.get('/api/stream', (c) => {
    const auth = c.get('auth');
    const exp = c.get('claims').exp * 1000;
    return streamSSE(c, async (stream) => {
      const queue: LiveMessage[] = [];
      let wake: (() => void) | null = null;
      const unsub = d.hub.subscribe(auth.userId, (m) => { queue.push(m); wake?.(); });
      if (!unsub) { await stream.writeSSE({ event: 'error', data: JSON.stringify({ code: 'rate_limited', message: 'Too many open streams.' }) }); return; }
      let closed = false;
      stream.onAbort(() => { closed = true; wake?.(); });
      try {
        await stream.write(': connected\n\n');
        while (!closed) {
          // Ends when the access token expires; the client reconnects with a fresh one.
          if (now() >= exp) break;
          if (queue.length === 0) {
            await new Promise<void>((r) => {
              wake = r;
              setTimeout(r, Math.min(d.heartbeatMs ?? 25_000, Math.max(0, exp - now())));
            });
            wake = null;
          }
          if (closed) break;
          if (queue.length === 0) { await stream.write(': hb\n\n'); continue; }
          while (queue.length) await stream.writeSSE({ data: JSON.stringify(queue.shift()) });
        }
      } finally {
        unsub();
      }
    }, async (err) => { d.log.debug('sse closed with error', { err: err.name }); });
  });

  app.delete('/api/account', async (c) => {
    const owner = c.get('auth').userId;
    await d.watch.stopAll(owner).catch(() => undefined);
    await d.conns.revoke(owner);
    await d.store.server((tx) => tx.deleteAllUserData(owner));
    d.conns.forget(owner);
    if (!d.serviceRoleKey) throw new ApiError('upstream', 'Account data was deleted, but the sign-in account could not be removed (server not configured).');
    let res: Response;
    try {
      res = await d.fetch(`${d.gotrueUrl}/admin/users/${owner}`, { method: 'DELETE', headers: { Authorization: `Bearer ${d.serviceRoleKey}`, apikey: d.serviceRoleKey } });
    } catch {
      throw new ApiError('upstream', 'Account data was deleted, but the sign-in service is not reachable. Try again.');
    }
    if (!res.ok && res.status !== 404) throw new ApiError('upstream', 'Account data was deleted, but the sign-in account could not be removed. Try again.');
    d.log.info('account deleted', { user: owner });
    return c.body(null, 204);
  });

  app.all('/api/*', () => { throw notFound(); });
  app.all('/auth/*', (c) => c.json({ error: { code: 'not_found', message: 'Not found.' } }, 404));

  // ---- static SPA ----
  app.all('*', async (c) => {
    const res = await serveStatic(d.staticDir, new URL(c.req.url).pathname, c.req.method);
    return res ?? c.text('Not found', 404);
  });

  return app;
}

/** Collapses ids out of paths for logs. */
function routeOf(path: string): string {
  return path
    .replace(/\/api\/(events|calendars)\/[^/]+/, '/api/$1/:id')
    .replace(/\/api\/(tasks|tasklists|jelly)\/[^/]+/, '/api/$1/:id')
    .replace(/\/api\/jelly\/:id\/[^/]+\/commit/, '/api/jelly/:kind/:id/commit')
    .slice(0, 100);
}

function stripUndef<T extends object>(o: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as { [K in keyof T]: Exclude<T[K], undefined> };
}
