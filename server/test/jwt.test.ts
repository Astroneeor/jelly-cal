import { describe, expect, it } from 'vitest';
import { createHmac } from 'node:crypto';
import { JwtError, signJwt, verifyJwt } from '../src/auth/jwt';

const SECRET = 'test-secret-test-secret-test-secret-123';
const SUB = '11111111-1111-4111-8111-111111111111';
const now = 1_800_000_000;
const good = (over: Record<string, unknown> = {}) => signJwt({ sub: SUB, aud: 'authenticated', role: 'authenticated', exp: now + 600, iss: 'https://jelly.test/auth/v1', ...over }, SECRET);

describe('verifyJwt', () => {
  it('accepts a valid Supabase access token', () => {
    const c = verifyJwt(good({ email: 'a@b.c' }), { secret: SECRET, nowSec: now });
    expect(c.sub).toBe(SUB);
    expect(c.email).toBe('a@b.c');
  });
  it('accepts an audience array that contains authenticated', () => {
    expect(verifyJwt(good({ aud: ['x', 'authenticated'] }), { secret: SECRET, nowSec: now }).sub).toBe(SUB);
  });
  it('rejects a wrong signature', () => {
    expect(() => verifyJwt(signJwt({ sub: SUB, aud: 'authenticated', exp: now + 60 }, 'other-secret-other-secret-other-secret'), { secret: SECRET, nowSec: now })).toThrow(/signature/);
  });
  it('rejects a tampered payload', () => {
    const [h, , s] = good().split('.');
    const p = Buffer.from(JSON.stringify({ sub: '22222222-2222-4222-8222-222222222222', aud: 'authenticated', exp: now + 600 })).toString('base64url');
    expect(() => verifyJwt(`${h}.${p}.${s}`, { secret: SECRET, nowSec: now })).toThrow(JwtError);
  });
  it('rejects alg none and other algorithms', () => {
    const h = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
    const p = Buffer.from(JSON.stringify({ sub: SUB, aud: 'authenticated', exp: now + 60 })).toString('base64url');
    expect(() => verifyJwt(`${h}.${p}.`, { secret: SECRET, nowSec: now })).toThrow(/algorithm/);
    const h2 = Buffer.from(JSON.stringify({ alg: 'HS512' })).toString('base64url');
    const s2 = createHmac('sha512', SECRET).update(`${h2}.${p}`).digest('base64url');
    expect(() => verifyJwt(`${h2}.${p}.${s2}`, { secret: SECRET, nowSec: now })).toThrow(/algorithm/);
  });
  it('rejects expired tokens (with leeway) and not-yet-valid ones', () => {
    expect(() => verifyJwt(good({ exp: now - 31 }), { secret: SECRET, nowSec: now })).toThrow(/expired/);
    expect(verifyJwt(good({ exp: now - 10 }), { secret: SECRET, nowSec: now }).sub).toBe(SUB);
    expect(() => verifyJwt(good({ nbf: now + 120 }), { secret: SECRET, nowSec: now })).toThrow(/not yet/);
    expect(() => verifyJwt(good({ exp: undefined }), { secret: SECRET, nowSec: now })).toThrow(/expired/);
  });
  it('requires aud=authenticated', () => {
    expect(() => verifyJwt(good({ aud: 'anon' }), { secret: SECRET, nowSec: now })).toThrow(/audience/);
    expect(() => verifyJwt(good({ aud: undefined }), { secret: SECRET, nowSec: now })).toThrow(/audience/);
  });
  it('rejects anon / service_role role claims', () => {
    expect(() => verifyJwt(good({ role: 'service_role' }), { secret: SECRET, nowSec: now })).toThrow(/role/);
  });
  it('checks the issuer when configured', () => {
    expect(verifyJwt(good(), { secret: SECRET, nowSec: now, issuer: 'https://jelly.test/auth/v1' }).sub).toBe(SUB);
    expect(() => verifyJwt(good(), { secret: SECRET, nowSec: now, issuer: 'https://evil.test/auth/v1' })).toThrow(/issuer/);
  });
  it('requires a uuid subject', () => {
    expect(() => verifyJwt(good({ sub: 'not-a-uuid' }), { secret: SECRET, nowSec: now })).toThrow(/subject/);
  });
  it('rejects malformed input', () => {
    for (const t of ['', 'a.b', 'a.b.c.d', '!!!.###.$$$', `${'a'.repeat(9000)}.b.c`]) expect(() => verifyJwt(t, { secret: SECRET, nowSec: now })).toThrow(JwtError);
  });
});
