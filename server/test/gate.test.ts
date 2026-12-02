import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serve } from '@hono/node-server';
import { request as httpRequest } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CSP } from '../src/app';
import { authEndpoint, isSafePath } from '../src/http/proxy';
import { harness, NOW, USER_A } from './support';

const cookieOf = (res: Response, name: string) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`));
const valueOf = (setCookie: string) => setCookie.split(';')[0]!;

describe('security headers', () => {
  it('sets the SECURITY-HEADERS.md set on every response (SPA, API, errors)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jt2-static-'));
    writeFileSync(join(dir, 'index.html'), '<!doctype html><title>x</title>');
    const h = harness({ staticDir: dir });
    for (const [path, user] of [['/', undefined], ['/api/me', USER_A], ['/api/me', undefined], ['/api/nope', USER_A], ['/healthz', undefined], ['/auth/v1/admin', undefined]] as const) {
      const res = await h.req('GET', path, user ? { user } : {});
      expect(res.headers.get('content-security-policy'), path).toBe(CSP);
      expect(res.headers.get('x-content-type-options')).toBe('nosniff');
      expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
      expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin');
      expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      expect(res.headers.get('permissions-policy')).toBe('camera=(), microphone=(), geolocation=(), payment=(), usb=(), browsing-topics=()');
      expect(res.headers.get('strict-transport-security')).toBe('max-age=31536000');
      expect(res.headers.get('server')).toBeNull();
      expect(res.headers.get('x-powered-by')).toBeNull();
    }
    expect(CSP).toBe("default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self'; img-src 'self' data: blob: https://lh3.googleusercontent.com; font-src 'self'; connect-src 'self'; frame-src https://challenges.cloudflare.com; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    const api = await h.req('GET', '/api/me', { user: USER_A });
    expect(api.headers.get('cache-control')).toBe('no-store');
    expect(api.headers.get('x-robots-tag')).toBe('noindex');
    const home = await h.req('GET', '/');
    expect(home.headers.get('cache-control')).toBe('no-cache');
    expect(home.headers.get('x-robots-tag')).toBeNull();
    expect((await h.req('GET', '/healthz')).headers.get('cache-control')).toBe('no-store');
  });
});

describe('static SPA', () => {
  const dir = mkdtempSync(join(tmpdir(), 'jt2-static-'));
  writeFileSync(join(dir, 'index.html'), '<!doctype html><div id=root></div>');
  writeFileSync(join(dir, 'privacy.html'), '<h1>Privacy</h1>');
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'assets', 'app-abc.js'), 'console.log(1)');
  writeFileSync(join(dir, 'assets', 'app-abc.js.map'), '{}');
  writeFileSync(join(dir, '.env'), 'SECRET=1');
  writeFileSync(join(dir, 'package.json'), '{}');
  const h = harness({ staticDir: dir });

  it('serves files, /privacy as privacy.html, hashed assets immutable, SPA fallback for routes', async () => {
    expect(await (await h.req('GET', '/privacy')).text()).toContain('Privacy');
    const asset = await h.req('GET', '/assets/app-abc.js');
    expect(asset.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(asset.headers.get('content-type')).toContain('javascript');
    const route = await h.req('GET', '/calendar/week');
    expect(route.status).toBe(200);
    expect(await route.text()).toContain('root');
  });
  it('never falls back for /api or /auth, 404s missing assets, never serves maps, dotfiles or manifests', async () => {
    expect((await h.req('GET', '/api/unknown', { user: USER_A })).status).toBe(404);
    expect((await h.req('GET', '/api/unknown', { user: USER_A })).headers.get('content-type')).toContain('json');
    expect((await h.req('GET', '/auth/v1/nope')).status).toBe(404);
    expect((await h.req('GET', '/assets/missing.js')).status).toBe(404);
    expect((await h.req('GET', '/assets/app-abc.js.map')).status).toBe(404);
    expect((await h.req('GET', '/.env')).status).toBe(404);
    expect((await h.req('GET', '/package.json')).status).toBe(404);
  });
  it('answers 404 (not the app shell) for Supabase-style API prefixes', async () => {
    for (const p of ['/rest/v1/', '/rest/v1/profiles', '/storage/v1/object', '/realtime/v1', '/functions/v1/x', '/graphql/v1', '/pg/meta']) {
      expect((await h.req('GET', p)).status, p).toBe(404);
    }
    expect((await h.req('GET', '/restaurants')).status).toBe(200);
  });
});

describe('health', () => {
  it('healthz is always ok; readyz is 503 (not a crash) when the database is down', async () => {
    const h = harness();
    expect((await h.req('GET', '/healthz')).status).toBe(200);
    expect(await (await h.req('GET', '/readyz')).text()).toBe('ready');
    h.mem!.failPing = true;
    const r = await h.req('GET', '/readyz');
    expect(r.status).toBe(503);
  });
});

describe('API auth', () => {
  it('requires a valid GoTrue access token', async () => {
    const h = harness();
    expect((await h.req('GET', '/api/me')).status).toBe(401);
    const bad = await h.req('GET', '/api/me', { token: 'x.y.z' });
    expect(bad.status).toBe(401);
    expect(await bad.json()).toEqual({ error: { code: 'unauthenticated', message: expect.any(String) } });
    expect((await h.req('GET', '/api/me', { token: h.gotrue.token(USER_A, { exp: Math.floor(NOW / 1000) - 120 }) })).status).toBe(401);
    expect((await h.req('GET', '/api/me', { token: h.gotrue.token(USER_A, { iss: 'https://other/auth/v1' }) })).status).toBe(401);
    expect((await h.req('GET', '/api/me', { user: USER_A })).status).toBe(200);
  });
  it('answers 502 upstream (not 401) when the JWKS cannot be fetched at all', async () => {
    const h = harness();
    h.gotrue.down = true;
    const r = await h.req('GET', '/api/me', { user: USER_A });
    expect(r.status).toBe(502);
  });
  it('rate limits per user and per IP with 429 + Retry-After', async () => {
    const h = harness({ limits: { userPerMin: 3, ipPerMin: 100 } });
    for (let i = 0; i < 3; i += 1) expect((await h.req('GET', '/api/prefs', { user: USER_A })).status).toBe(200);
    const r = await h.req('GET', '/api/prefs', { user: USER_A });
    expect(r.status).toBe(429);
    expect(r.headers.get('retry-after')).toBeTruthy();
    expect((await r.json()).error.code).toBe('rate_limited');
    const h2 = harness({ limits: { userPerMin: 100, ipPerMin: 2 } });
    await h2.req('GET', '/api/prefs', { user: USER_A });
    await h2.req('GET', '/api/prefs', { user: USER_A });
    expect((await h2.req('GET', '/api/prefs', { user: USER_A })).status).toBe(429);
    expect((await h2.req('GET', '/api/prefs', { user: USER_A, headers: { 'cf-connecting-ip': '198.51.100.1' } })).status).toBe(200);
  });
});

describe('Turnstile gate', () => {
  it('issues a single-use, signed, HttpOnly __Host- pass after siteverify and gates /auth/v1/authorize', async () => {
    const h = harness();
    expect((await h.req('GET', '/auth/v1/authorize?provider=google')).status).toBe(403);
    const r = await h.req('POST', '/api/turnstile', { body: { token: 'widget-token' } });
    expect(r.status).toBe(204);
    expect(h.turnstileCalls[0]).toContain('response=widget-token');
    expect(h.turnstileCalls[0]).toContain('remoteip=203.0.113.7');
    expect(h.turnstileCalls[0]).toContain('secret=ts-secret');
    const sc = cookieOf(r, '__Host-jt_ts')!;
    expect(sc).toMatch(/HttpOnly/i);
    expect(sc).toMatch(/Secure/i);
    expect(sc).toMatch(/SameSite=Lax/i);
    expect(sc).toMatch(/Path=\//);
    expect(sc).toMatch(/Max-Age=600/);
    expect(sc).not.toMatch(/Domain/i);
    const cookie = valueOf(sc);
    const ok = await h.req('GET', '/auth/v1/authorize?provider=google&redirect_to=https%3A%2F%2Fjelly.test', { headers: { cookie: `${cookie}; other=1` } });
    expect(ok.status).toBe(302);
    expect(ok.headers.get('location')).toContain('accounts.google.com');
    expect(ok.headers.getSetCookie().some((c) => c.startsWith('gotrue_state='))).toBe(true);
    expect(cookieOf(ok, '__Host-jt_ts')).toMatch(/Max-Age=0/);
    const fwd = h.gotrue.forwarded.at(-1)!;
    expect(fwd.url).toBe('http://gotrue.internal:9999/authorize?provider=google&redirect_to=https%3A%2F%2Fjelly.test');
    expect(fwd.headers.cookie).toBe('other=1'); // our pass cookie is not forwarded
    expect(fwd.headers['cf-connecting-ip']).toBe('203.0.113.7');
    // single use
    expect((await h.req('GET', '/auth/v1/authorize?provider=google', { headers: { cookie } })).status).toBe(403);
  });
  it('refuses failed siteverify, expired passes and forged cookies', async () => {
    const h = harness();
    h.turnstileOk.value = false;
    expect((await h.req('POST', '/api/turnstile', { body: { token: 'bad' } })).status).toBe(403);
    h.turnstileOk.value = true;
    const cookie = valueOf(cookieOf(await h.req('POST', '/api/turnstile', { body: { token: 't' } }), '__Host-jt_ts')!);
    const [id] = cookie.split('=')[1]!.split('.');
    expect((await h.req('GET', '/auth/v1/authorize', { headers: { cookie: `__Host-jt_ts=${id}.forgedmac` } })).status).toBe(403);
    h.clock.now += 11 * 60_000;
    expect((await h.req('GET', '/auth/v1/authorize', { headers: { cookie } })).status).toBe(403);
  });
  it('TURNSTILE_DISABLED skips siteverify but still requires the pass', async () => {
    const h = harness({ turnstileDisabled: true });
    expect((await h.req('GET', '/auth/v1/authorize')).status).toBe(403);
    const r = await h.req('POST', '/api/turnstile', { body: { token: '' } });
    expect(r.status).toBe(204);
    expect(h.turnstileCalls).toHaveLength(0);
    expect((await h.req('GET', '/auth/v1/authorize', { headers: { cookie: valueOf(cookieOf(r, '__Host-jt_ts')!) } })).status).toBe(302);
  });
  it('rate limits the gate per IP', async () => {
    const h = harness({ limits: { authPerMin: 2 } });
    await h.req('POST', '/api/turnstile', { body: { token: 't' } });
    await h.req('POST', '/api/turnstile', { body: { token: 't' } });
    expect((await h.req('POST', '/api/turnstile', { body: { token: 't' } })).status).toBe(429);
  });
});

describe('/auth/v1 proxy', () => {
  it('forwards only the allowlist, exact paths and methods', async () => {
    const h = harness();
    expect(authEndpoint('/auth/v1/token', 'POST')).toBe('token');
    expect(authEndpoint('/auth/v1/token', 'GET')).toBeNull();
    expect(authEndpoint('/auth/v1/user', 'PUT')).toBe('user');
    expect(authEndpoint('/auth/v1/settings', 'HEAD')).toBe('settings');
    for (const p of ['/auth/v1/admin/users', '/auth/v1/signup', '/auth/v1/otp', '/auth/v1/verify', '/auth/v1/recover', '/auth/v1/token/x', '/auth/v1/Token', '/auth/v1/', '/auth/v1']) {
      expect(authEndpoint(p, 'POST'), p).toBeNull();
      expect(authEndpoint(p, 'GET'), p).toBeNull();
    }
    const r = await h.req('POST', '/auth/v1/token?grant_type=pkce', { body: { auth_code: 'abc', code_verifier: 'v' }, headers: { 'x-forwarded-for': '10.0.0.1', connection: 'keep-alive' } });
    expect(r.status).toBe(200);
    expect(r.headers.get('content-encoding')).toBeNull();
    const fwd = h.gotrue.forwarded.at(-1)!;
    expect(fwd.method).toBe('POST');
    expect(fwd.url).toBe('http://gotrue.internal:9999/token?grant_type=pkce');
    expect(JSON.parse(fwd.body)).toEqual({ auth_code: 'abc', code_verifier: 'v' });
    expect(fwd.headers['x-forwarded-proto']).toBe('https');
    expect(fwd.headers['x-forwarded-host']).toBe('jelly.test');
    expect(fwd.headers['x-forwarded-for']).toBe('10.0.0.1, 203.0.113.7');
    expect(fwd.headers.apikey).toBeUndefined();
    for (const [m, p] of [['POST', '/auth/v1/signup'], ['GET', '/auth/v1/admin/users'], ['DELETE', '/auth/v1/user'], ['GET', '/auth/v1/token']] as const) {
      expect((await h.req(m, p)).status, `${m} ${p}`).toBe(404);
    }
    expect(h.gotrue.forwarded).toHaveLength(1);
  });
  it('answers 502 when GoTrue is unreachable', async () => {
    const h = harness();
    h.gotrue.down = true;
    expect((await h.req('GET', '/auth/v1/settings')).status).toBe(502);
  });
  it('isSafePath rejects traversal and encoding tricks', () => {
    for (const p of ['/auth/v1/../admin', '/auth/v1/%2e%2e/admin', '/auth/v1/%2E%2E/admin', '/auth/v1/token%2f..%2fadmin', '/auth/v1/token%2Fadmin', '/auth/v1\\..\\admin',
      '/auth/v1/token%5cadmin', '/auth//v1/token', '/auth/v1/token;/admin', '/auth/v1/token%00', '/auth/v1/%252e%252e/admin', '/auth/v1/.%2e/admin', 'auth/v1/token', '/a\u0001b']) {
      expect(isSafePath(p), p).toBe(false);
    }
    for (const p of ['/auth/v1/token?grant_type=pkce&redirect_to=https%3A%2F%2Fx%2F..', '/', '/api/events/ge_abc-_', '/assets/app.js']) expect(isSafePath(p), p).toBe(true);
  });
});

describe('raw-path traversal against a real listening server', () => {
  const h = harness();
  let port = 0;
  let server: ReturnType<typeof serve>;
  beforeAll(async () => {
    await new Promise<void>((resolve) => { server = serve({ fetch: h.app.fetch, port: 0, hostname: '127.0.0.1' }, (info) => { port = info.port; resolve(); }); });
  });
  afterAll(() => { server.close(); });
  const raw = (path: string) => new Promise<number>((resolve, reject) => {
    const r = httpRequest({ host: '127.0.0.1', port, path, method: 'GET' }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    r.on('error', reject);
    r.end();
  });
  it('refuses dot segments before the router normalises them', async () => {
    expect(await raw('/auth/v1/../../admin/users')).toBe(400);
    expect(await raw('/auth/v1/%2e%2e/admin/users')).toBe(400);
    expect(await raw('/api/../auth/v1/admin')).toBe(400);
    expect(await raw('/auth/v1/token%2F..%2Fadmin')).toBe(400);
    expect(await raw('/healthz')).toBe(200);
    expect(h.gotrue.forwarded).toHaveLength(0);
  });
});

describe('body limits', () => {
  it('refuses oversized request bodies (400 invalid)', async () => {
    const h = harness();
    const big = 'x'.repeat(70 * 1024);
    expect((await h.req('PUT', '/api/prefs', { user: USER_A, body: { note: big } })).status).toBe(400);
    expect((await h.req('POST', '/auth/v1/token', { body: { x: big } })).status).toBe(400);
    expect(h.gotrue.forwarded).toHaveLength(0);
  });
});
