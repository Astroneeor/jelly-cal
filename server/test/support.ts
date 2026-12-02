/** Test harness: ES256 GoTrue keys + JWKS, MemStore (or a given Store), FakeGoogle, and the full app. */
import { createSign, generateKeyPairSync, randomBytes, type KeyObject } from 'node:crypto';
import { createApp } from '../src/app';
import { JwksCache } from '../src/auth/jwt';
import { TurnstileGate } from '../src/auth/turnstile';
import { seal } from '../src/crypto';
import { MemStore } from '../src/db/mem';
import type { Store } from '../src/db/types';
import { GoogleConnections } from '../src/google/connection';
import { Hub, type LiveMessage } from '../src/http/hub';
import { silentLogger, type Logger } from '../src/log';
import { CalendarSync } from '../src/sync/calendar';
import { TaskSync } from '../src/sync/tasks';
import { WatchManager } from '../src/sync/watch';
import { SyncWorker } from '../src/sync/worker';
import { FakeGoogle } from './fakeGoogle';

export const ORIGIN = 'https://jelly.test';
export const ISSUER = `${ORIGIN}/auth/v1`;
export const GOTRUE = 'http://gotrue.internal:9999';
export const USER_A = 'aaaaaaaa-0000-4000-8000-000000000001';
export const USER_B = 'bbbbbbbb-0000-4000-8000-000000000002';
export const NOW = Date.parse('2026-12-01T00:00:00Z');

export interface SigningKey { kid: string; priv: KeyObject; jwk: Record<string, unknown> }

export function newKey(kid: string): SigningKey {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
  return { kid, priv: privateKey, jwk: { ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid, alg: 'ES256', use: 'sig' } };
}

export function signEs256(claims: Record<string, unknown>, key: SigningKey, header: Record<string, unknown> = {}): string {
  const h = Buffer.from(JSON.stringify({ alg: 'ES256', typ: 'JWT', kid: key.kid, ...header })).toString('base64url');
  const p = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const s = createSign('sha256').update(`${h}.${p}`).sign({ key: key.priv, dsaEncoding: 'ieee-p1363' }).toString('base64url');
  return `${h}.${p}.${s}`;
}

/** A GoTrue stand-in: JWKS, admin delete, and whatever the proxy forwards (recorded). */
export class FakeGotrue {
  keys: SigningKey[] = [newKey('k1')];
  jwksFetches = 0;
  deleted: string[] = [];
  forwarded: { method: string; url: string; headers: Record<string, string>; body: string }[] = [];
  down = false;
  fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (this.down) throw new TypeError('fetch failed');
    if (url.pathname === '/.well-known/jwks.json') {
      this.jwksFetches += 1;
      return Response.json({ keys: this.keys.map((k) => k.jwk) });
    }
    const m = /^\/admin\/users\/([0-9a-f-]+)$/.exec(url.pathname);
    if (m && init.method === 'DELETE') {
      const auth = new Headers(init.headers).get('authorization');
      if (auth !== 'Bearer service-role-test') return Response.json({ msg: 'forbidden' }, { status: 403 });
      this.deleted.push(m[1]!);
      return new Response(null, { status: 200 });
    }
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((v, k) => { headers[k] = v; });
    const body = init.body instanceof ArrayBuffer ? Buffer.from(init.body).toString('utf8') : typeof init.body === 'string' ? init.body : '';
    this.forwarded.push({ method: init.method ?? 'GET', url: url.toString(), headers, body });
    if (url.pathname === '/authorize') return new Response(null, { status: 302, headers: { location: 'https://accounts.google.com/o/oauth2/v2/auth?client_id=x', 'set-cookie': 'gotrue_state=1; Path=/; HttpOnly' } });
    return Response.json({ ok: true, path: url.pathname }, { headers: { 'x-upstream': 'gotrue', 'content-encoding': 'identity' } });
  };
  token(sub: string, over: Record<string, unknown> = {}, key = this.keys[0]!): string {
    return signEs256({ sub, aud: 'authenticated', role: 'authenticated', iss: ISSUER, exp: Math.floor(NOW / 1000) + 3600, email: `${sub.slice(0, 4)}@example.com`, user_metadata: { full_name: 'Test User', avatar_url: 'https://lh3.googleusercontent.com/a/x' }, ...over }, key);
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type JRes = Omit<Response, 'json'> & { json(): Promise<any> };

export interface Harness {
  store: Store;
  mem: MemStore | null;
  google: FakeGoogle;
  gotrue: FakeGotrue;
  hub: Hub;
  conns: GoogleConnections;
  calendars: CalendarSync;
  tasks: TaskSync;
  watch: WatchManager;
  worker: SyncWorker;
  app: ReturnType<typeof createApp>;
  clock: { now: number };
  tokenKey: Buffer;
  turnstileCalls: string[];
  turnstileOk: { value: boolean };
  /** Messages published to each user. */
  published: Map<string, LiveMessage[]>;
  req(method: string, path: string, opts?: { user?: string; token?: string; body?: unknown; headers?: Record<string, string> }): Promise<JRes>;
  /** Stores a working Google connection for a user, as if they had consented. */
  connect(user: string, scopes?: string[]): Promise<void>;
}

export function harness(opts: { store?: Store; turnstileDisabled?: boolean; staticDir?: string; log?: Logger; limits?: { userPerMin?: number; ipPerMin?: number; authPerMin?: number } } = {}): Harness {
  const log = opts.log ?? silentLogger;
  const mem = opts.store ? null : new MemStore();
  const store = opts.store ?? mem!;
  const google = new FakeGoogle();
  const gotrue = new FakeGotrue();
  const clock = { now: NOW };
  const now = () => clock.now;
  google.now = now;
  const hub = new Hub();
  const published = new Map<string, LiveMessage[]>();
  const origPublish = hub.publish.bind(hub);
  hub.publish = (u, m) => { published.set(u, [...(published.get(u) ?? []), m]); origPublish(u, m); };
  const tokenKey = randomBytes(32);
  const conns = new GoogleConnections({
    store, hub, log: log, fetch: google.fetch, clientId: 'test-client-id', clientSecret: 'test-client-secret', publicOrigin: ORIGIN, tokenKey, now, sleep: async () => {},
  });
  const api = (o: string) => conns.api(o);
  const calendars = new CalendarSync({ store, hub, log, api, now });
  const tasks = new TaskSync({ store, hub, api, now });
  const watch = new WatchManager({ store, log, api, publicOrigin: ORIGIN, now });
  const worker = new SyncWorker({ store, log, conns, calendars, tasks, watch, debounceMs: 1 });
  const turnstileCalls: string[] = [];
  const turnstileOk = { value: true };
  const turnstileFetch = async (_u: string | URL | Request, init: RequestInit = {}) => {
    turnstileCalls.push(String(init.body));
    return Response.json({ success: turnstileOk.value, hostname: 'jelly.test' });
  };
  const turnstile = new TurnstileGate({ store, log, fetch: turnstileFetch as typeof fetch, secret: 'ts-secret', disabled: !!opts.turnstileDisabled, cookieKey: randomBytes(32), hostname: 'jelly.test', now });
  const appFetch = (async (input: string | URL | Request, init?: RequestInit) => gotrue.fetch(input, init)) as typeof fetch;
  const app = createApp({
    store, hub, log, conns, calendars, watch, worker, turnstile, fetch: appFetch,
    jwtKeys: new JwksCache(`${GOTRUE}/.well-known/jwks.json`, gotrue.fetch as typeof fetch, now), jwtIssuer: ISSUER,
    gotrueUrl: GOTRUE, serviceRoleKey: 'service-role-test', publicOrigin: ORIGIN, staticDir: opts.staticDir ?? '/nonexistent', clientIpHeader: 'cf-connecting-ip',
    heartbeatMs: 50, now, ...(opts.limits ? { limits: opts.limits } : {}),
  });
  const h: Harness = {
    store, mem, google, gotrue, hub, conns, calendars, tasks, watch, worker, app, clock, tokenKey, turnstileCalls, turnstileOk, published,
    req: (method, path, o = {}) => {
      const headers: Record<string, string> = { 'cf-connecting-ip': '203.0.113.7', ...(o.headers ?? {}) };
      const token = o.token ?? (o.user ? gotrue.token(o.user) : undefined);
      if (token) headers.authorization = `Bearer ${token}`;
      if (o.body !== undefined) headers['content-type'] = 'application/json';
      return Promise.resolve(app.request(`${ORIGIN}${path}`, { method, headers, ...(o.body !== undefined ? { body: JSON.stringify(o.body) } : {}) }));
    },
    connect: async (user, scopes) => {
      const refresh = google.issueRefresh(`sub-${user}`);
      const sealed = seal(tokenKey, refresh, user);
      await store.server((tx) => tx.upsertConnection({
        ownerId: user, googleSub: `sub-${user}`, googleEmail: `${user.slice(0, 4)}@gmail.test`, refreshTokenEnc: sealed.ciphertext, refreshTokenIv: sealed.iv, keyId: 'v1',
        scopes: scopes ?? ['openid', 'https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly', 'https://www.googleapis.com/auth/tasks.readonly'], status: 'ok',
      }));
    },
  };
  return h;
}

export const timed = (start: string, end: string, extra: Record<string, unknown> = {}) => ({ summary: 'Event', start: { dateTime: start, timeZone: 'UTC' }, end: { dateTime: end, timeZone: 'UTC' }, ...extra });
