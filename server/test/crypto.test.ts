import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { deriveKey, open, pkceChallenge, seal, signValue, verifySigned } from '../src/crypto';
import { decodeKey, loadConfig } from '../src/config';
import { createLogger, scrub } from '../src/log';

const key = randomBytes(32);

describe('AES-256-GCM sealing', () => {
  it('round-trips and uses a fresh IV each time', () => {
    const a = seal(key, '1//refresh-token', 'owner-a');
    const b = seal(key, '1//refresh-token', 'owner-a');
    expect(a.iv).toHaveLength(12);
    expect(a.ciphertext.equals(b.ciphertext)).toBe(false);
    expect(a.ciphertext.toString('utf8')).not.toContain('refresh-token');
    expect(open(key, a, 'owner-a')).toBe('1//refresh-token');
  });
  it('fails for another owner (AAD), another key, or a flipped bit', () => {
    const s = seal(key, 'secret', 'owner-a');
    expect(() => open(key, s, 'owner-b')).toThrow();
    expect(() => open(randomBytes(32), s, 'owner-a')).toThrow();
    const bad = Buffer.from(s.ciphertext); bad[0] = bad[0]! ^ 1;
    expect(() => open(key, { ciphertext: bad, iv: s.iv }, 'owner-a')).toThrow();
    expect(() => open(key, { ciphertext: Buffer.alloc(3), iv: s.iv }, 'owner-a')).toThrow(/malformed/);
  });
});

describe('signed values', () => {
  it('verifies its own signature only', () => {
    const k = deriveKey(key, 'cookie');
    const v = signValue(k, 'abc');
    expect(verifySigned(k, v)).toBe('abc');
    expect(verifySigned(deriveKey(key, 'other'), v)).toBeNull();
    expect(verifySigned(k, 'abc.xyz')).toBeNull();
    expect(verifySigned(k, undefined)).toBeNull();
    expect(verifySigned(k, 'nodot')).toBeNull();
  });
  it('derives distinct keys per purpose', () => {
    expect(deriveKey(key, 'a').equals(deriveKey(key, 'b'))).toBe(false);
  });
});

describe('PKCE', () => {
  it('matches the RFC 7636 example', () => {
    expect(pkceChallenge('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk')).toBe('E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
  });
});

describe('config', () => {
  const base = {
    GOTRUE_URL: 'http://auth:9999', DATABASE_URL: 'postgres://x', PUBLIC_ORIGIN: 'https://jelly.test',
    GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 's', TOKEN_ENC_KEY: randomBytes(32).toString('base64'), COOKIE_SECRET: randomBytes(32).toString('base64'), TURNSTILE_SECRET: 't',
  };
  it('loads a complete environment', () => {
    const c = loadConfig({ ...base, NODE_ENV: 'production' });
    expect(c.port).toBe(8080);
    expect(c.tokenEncKey).toHaveLength(32);
    expect(c.staticDir).toBe('../dist');
    expect(c.jwtIssuer).toBe('https://jelly.test/auth/v1');
    expect(c.jwksUrl).toBe('http://auth:9999/.well-known/jwks.json');
    expect(c.cookieSecret).toHaveLength(32);
  });
  it('requires COOKIE_SECRET (32 bytes, different from TOKEN_ENC_KEY)', () => {
    expect(() => loadConfig({ ...base, COOKIE_SECRET: '' })).toThrow(/COOKIE_SECRET/);
    expect(() => loadConfig({ ...base, COOKIE_SECRET: base.TOKEN_ENC_KEY })).toThrow(/differ/);
  });
  it('refuses TURNSTILE_DISABLED in production', () => {
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', TURNSTILE_DISABLED: '1' })).toThrow(/TURNSTILE_DISABLED/);
    expect(loadConfig({ ...base, NODE_ENV: 'development', TURNSTILE_DISABLED: '1', TURNSTILE_SECRET: '' }).turnstileDisabled).toBe(true);
  });
  it('rejects a short key, missing values and a non-https origin in production', () => {
    expect(() => loadConfig({ ...base, TOKEN_ENC_KEY: Buffer.alloc(16).toString('base64') })).toThrow(/TOKEN_ENC_KEY/);
    expect(() => loadConfig({ ...base, DATABASE_URL: '' })).toThrow(/DATABASE_URL/);
    expect(() => loadConfig({ ...base, NODE_ENV: 'production', PUBLIC_ORIGIN: 'http://jelly.test' })).toThrow(/https/);
    expect(decodeKey('not base64 at all')).toBeNull();
  });
  it('never echoes secret values in errors', () => {
    try { loadConfig({ ...base, TOKEN_ENC_KEY: 'c2hvcnQ=', DATABASE_URL: '' }); } catch (e) { expect(String(e)).not.toContain('c2hvcnQ='); }
  });
});

describe('logger', () => {
  it('redacts secret-looking keys and token-looking strings', () => {
    const lines: string[] = [];
    const log = createLogger('debug', (l) => lines.push(l));
    log.info('x', { path: '/api/google/callback', token: 'abc', summary: 'Dentist', msg2: 'got ya29.a0AfH6SMBx and eyJhbGciOi.eyJzdWIi.sig', status: 200 });
    const j = JSON.parse(lines[0]!);
    expect(j.token).toBe('[redacted]');
    expect(j.summary).toBe('[redacted]');
    expect(j.msg2).not.toContain('ya29');
    expect(j.msg2).not.toContain('eyJ');
    expect(j.status).toBe(200);
    expect(scrub({ nested: { a: 1 } }).nested).toBe('[object]');
  });
  it('respects the level', () => {
    const lines: string[] = [];
    createLogger('warn', (l) => lines.push(l)).info('hidden');
    expect(lines).toHaveLength(0);
  });
});
