import { describe, expect, it } from 'vitest';
import { createHmac, generateKeyPairSync } from 'node:crypto';
import { JwksCache, JwtError, verifyJwt } from '../src/auth/jwt';
import { FakeGotrue, ISSUER, NOW, newKey, signEs256 } from './support';

const SUB = '11111111-1111-4111-8111-111111111111';
const nowSec = Math.floor(NOW / 1000);
const setup = () => {
  const g = new FakeGotrue();
  const clock = { t: NOW };
  const keys = new JwksCache('http://gotrue/.well-known/jwks.json', g.fetch as typeof fetch, () => clock.t);
  const claims = (over: Record<string, unknown> = {}) => ({ sub: SUB, aud: 'authenticated', role: 'authenticated', exp: nowSec + 600, iss: ISSUER, ...over });
  const v = (t: string, extra: Record<string, unknown> = {}) => verifyJwt(t, { keys, issuer: ISSUER, nowSec, ...extra });
  return { g, keys, clock, claims, v };
};

describe('verifyJwt (ES256 via JWKS)', () => {
  it('accepts a valid GoTrue ES256 access token', async () => {
    const { g, claims, v } = setup();
    const c = await v(signEs256(claims({ email: 'a@b.c' }), g.keys[0]!));
    expect(c.sub).toBe(SUB);
    expect(c.email).toBe('a@b.c');
  });

  it('caches the JWKS and refetches on an unknown kid (key rotation)', async () => {
    const { g, claims, v } = setup();
    await v(signEs256(claims(), g.keys[0]!));
    await v(signEs256(claims(), g.keys[0]!));
    expect(g.jwksFetches).toBe(1);
    const k2 = newKey('k2');
    g.keys = [g.keys[0]!, k2];
    expect((await v(signEs256(claims(), k2))).sub).toBe(SUB);
    expect(g.jwksFetches).toBe(2);
    // the old key is retired: tokens signed with it now fail once the JWKS is refreshed
    g.keys = [k2];
  });

  it('rate-limits refetches for unknown kids and rejects them', async () => {
    const { g, claims, v } = setup();
    await v(signEs256(claims(), g.keys[0]!));
    const stranger = newKey('nope');
    await expect(v(signEs256(claims(), stranger))).rejects.toThrow(/unknown signing key/);
    await expect(v(signEs256(claims(), stranger))).rejects.toThrow(/unknown signing key/);
    expect(g.jwksFetches).toBe(2); // one refresh, then throttled
  });

  it('refreshes the cache after its TTL', async () => {
    const { g, clock, claims, v } = setup();
    await v(signEs256(claims(), g.keys[0]!));
    clock.t += 11 * 60_000;
    await v(signEs256(claims(), g.keys[0]!));
    expect(g.jwksFetches).toBe(2);
  });

  it('rejects a signature from a key with the right kid but wrong material', async () => {
    const { g, claims, v } = setup();
    const forged = { ...newKey('k1') };
    await expect(v(signEs256(claims(), forged))).rejects.toThrow(/signature/);
    expect(g.jwksFetches).toBe(1);
  });

  it('rejects a tampered payload', async () => {
    const { g, claims, v } = setup();
    const [h, , s] = signEs256(claims(), g.keys[0]!).split('.');
    const p = Buffer.from(JSON.stringify(claims({ sub: '22222222-2222-4222-8222-222222222222' }))).toString('base64url');
    await expect(v(`${h}.${p}.${s}`)).rejects.toThrow(JwtError);
  });

  it('rejects HS256 (even signed with a guessable secret), alg none and alg confusion', async () => {
    const { g, claims, v } = setup();
    const p = Buffer.from(JSON.stringify(claims())).toString('base64url');
    const hs = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT', kid: 'k1' })).toString('base64url');
    const pubPem = JSON.stringify(g.keys[0]!.jwk);
    const sig = createHmac('sha256', pubPem).update(`${hs}.${p}`).digest('base64url');
    await expect(v(`${hs}.${p}.${sig}`)).rejects.toThrow(/algorithm/);
    const none = Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url');
    await expect(v(`${none}.${p}.`)).rejects.toThrow(/algorithm/);
    // RS256 header against an EC key: no candidate key
    const rs = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'k1' })).toString('base64url');
    await expect(v(`${rs}.${p}.AAAA`)).rejects.toThrow(/unknown signing key/);
  });

  it('accepts RS256 keys from the JWKS too', async () => {
    const g = new FakeGotrue();
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    g.keys = [{ kid: 'r1', priv: privateKey, jwk: { ...(publicKey.export({ format: 'jwk' }) as Record<string, unknown>), kid: 'r1', alg: 'RS256' } }];
    const keys = new JwksCache('http://gotrue/.well-known/jwks.json', g.fetch as typeof fetch, () => NOW);
    const { createSign } = await import('node:crypto');
    const h = Buffer.from(JSON.stringify({ alg: 'RS256', kid: 'r1' })).toString('base64url');
    const p = Buffer.from(JSON.stringify({ sub: SUB, aud: 'authenticated', exp: nowSec + 60, iss: ISSUER })).toString('base64url');
    const s = createSign('sha256').update(`${h}.${p}`).sign(privateKey).toString('base64url');
    expect((await verifyJwt(`${h}.${p}.${s}`, { keys, issuer: ISSUER, nowSec })).sub).toBe(SUB);
  });

  it('checks exp (with leeway) and nbf', async () => {
    const { g, claims, v } = setup();
    await expect(v(signEs256(claims({ exp: nowSec - 31 }), g.keys[0]!))).rejects.toThrow(/expired/);
    expect((await v(signEs256(claims({ exp: nowSec - 10 }), g.keys[0]!))).sub).toBe(SUB);
    await expect(v(signEs256(claims({ nbf: nowSec + 120 }), g.keys[0]!))).rejects.toThrow(/not yet/);
    await expect(v(signEs256(claims({ exp: undefined }), g.keys[0]!))).rejects.toThrow(/expired/);
  });

  it('requires aud=authenticated, the issuer, a uuid sub and role=authenticated', async () => {
    const { g, claims, v } = setup();
    const k = g.keys[0]!;
    await expect(v(signEs256(claims({ aud: 'anon' }), k))).rejects.toThrow(/audience/);
    expect((await v(signEs256(claims({ aud: ['x', 'authenticated'] }), k))).sub).toBe(SUB);
    await expect(v(signEs256(claims({ iss: 'https://evil.test/auth/v1' }), k))).rejects.toThrow(/issuer/);
    await expect(v(signEs256(claims({ sub: 'nope' }), k))).rejects.toThrow(/subject/);
    await expect(v(signEs256(claims({ role: 'service_role' }), k))).rejects.toThrow(/role/);
  });

  it('rejects malformed input', async () => {
    const { v } = setup();
    for (const t of ['', 'a.b', 'a.b.c.d', '!!!.###.$$$', `${'a'.repeat(9000)}.b.c`]) await expect(v(t)).rejects.toThrow(JwtError);
  });

  it('ignores symmetric keys published in a JWKS', async () => {
    const g = new FakeGotrue();
    g.keys = [{ kid: 'oct', priv: g.keys[0]!.priv, jwk: { kty: 'oct', k: Buffer.from('secret').toString('base64url'), kid: 'oct' } }];
    const keys = new JwksCache('http://gotrue/.well-known/jwks.json', g.fetch as typeof fetch, () => NOW);
    expect(await keys.keys(false)).toHaveLength(0);
  });

  it('keeps serving cached keys when GoTrue is briefly down, and reports jwks errors when it never answered', async () => {
    const { g, clock, claims, v, keys } = setup();
    await v(signEs256(claims(), g.keys[0]!));
    g.down = true;
    clock.t += 11 * 60_000;
    expect((await v(signEs256(claims(), g.keys[0]!))).sub).toBe(SUB);
    const cold = new JwksCache('http://gotrue/.well-known/jwks.json', (async () => new Response('x', { status: 503 })) as unknown as typeof fetch);
    await expect(verifyJwt(signEs256(claims(), g.keys[0]!), { keys: cold, nowSec })).rejects.toThrow(/jwks unavailable/);
    expect(keys).toBeTruthy();
  });
});
