/**
 * Verifies GoTrue access tokens. supabase-jelly signs user tokens with ES256 (asymmetric); the public keys come from
 * `${GOTRUE_URL}/.well-known/jwks.json`, cached and refreshed when a token names an unknown `kid` (key rotation).
 * Checks: alg in the allowlist and matching the key, signature, exp/nbf, aud=authenticated, iss, uuid sub,
 * role=authenticated. HS256 is deliberately not accepted: the HS256 secret only signs the anon/service keys.
 */
import { createPublicKey, verify as cryptoVerify, type JsonWebKey, type KeyObject } from 'node:crypto';

export interface Claims {
  readonly sub: string;
  readonly aud: string | string[];
  readonly exp: number;
  readonly role?: string;
  readonly email?: string;
  readonly iss?: string;
  readonly user_metadata?: Record<string, unknown>;
  readonly app_metadata?: Record<string, unknown>;
  readonly [k: string]: unknown;
}

export class JwtError extends Error {}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const B64URL = /^[A-Za-z0-9_-]*$/;

/** Supported algorithms and how node:crypto verifies them. */
const ALGS: Record<string, { hash: string; kty: string; dsa?: 'ieee-p1363'; crv?: string }> = {
  ES256: { hash: 'sha256', kty: 'EC', dsa: 'ieee-p1363', crv: 'P-256' },
  RS256: { hash: 'sha256', kty: 'RSA' },
};

function part(s: string): Record<string, unknown> {
  if (!B64URL.test(s)) throw new JwtError('malformed token');
  try {
    const v = JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as unknown;
    if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error();
    return v as Record<string, unknown>;
  } catch {
    throw new JwtError('malformed token');
  }
}

interface Key { readonly kid: string | undefined; readonly kty: string; readonly crv: string | undefined; readonly alg: string | undefined; readonly key: KeyObject }

export interface KeySource {
  /** Keys for a kid; `refresh` asks for a fresh JWKS (unknown kid). */
  keys(refresh: boolean): Promise<readonly Key[]>;
}

/** JWKS fetched from GoTrue, cached for `ttlMs`, refetched on an unknown kid at most once per `minRefreshMs`. */
export class JwksCache implements KeySource {
  private cache: { keys: Key[]; at: number } | null = null;
  private inflight: Promise<Key[]> | null = null;
  /** Last refresh forced by an unknown kid; those are throttled so junk tokens cannot hammer GoTrue. */
  private lastForced = -Infinity;
  constructor(
    private readonly url: string,
    private readonly f: typeof fetch,
    private readonly now: () => number = Date.now,
    private readonly ttlMs = 10 * 60_000,
    private readonly minRefreshMs = 30_000,
  ) {}

  async keys(refresh: boolean): Promise<readonly Key[]> {
    const t = this.now();
    const fresh = this.cache && t - this.cache.at < this.ttlMs;
    if (fresh && !(refresh && t - this.lastForced >= this.minRefreshMs)) return this.cache!.keys;
    if (fresh && refresh) this.lastForced = t;
    try { return await this.load(); } catch (e) {
      if (this.cache) return this.cache.keys; // keep serving known keys while GoTrue is briefly unreachable
      throw e;
    }
  }

  private load(): Promise<Key[]> {
    if (this.inflight) return this.inflight;
    this.inflight = (async () => {
      const res = await this.f(this.url, { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new JwtError(`jwks unavailable (${res.status})`);
      const j = (await res.json()) as { keys?: (JsonWebKey & { kid?: string; alg?: string; use?: string })[] };
      const keys: Key[] = [];
      for (const k of j.keys ?? []) {
        if (k.use && k.use !== 'sig') continue;
        if (k.kty !== 'EC' && k.kty !== 'RSA') continue; // never accept symmetric (oct) keys from a JWKS
        try {
          keys.push({ kid: k.kid, kty: k.kty, crv: typeof k.crv === 'string' ? k.crv : undefined, alg: k.alg, key: createPublicKey({ key: k, format: 'jwk' }) });
        } catch { /* skip unusable key */ }
      }
      this.cache = { keys, at: this.now() };
      return keys;
    })().finally(() => { this.inflight = null; });
    return this.inflight;
  }
}

export interface VerifyOptions {
  readonly keys: KeySource;
  readonly issuer?: string | undefined;
  readonly audience?: string;
  readonly nowSec?: number;
  /** Seconds of clock skew allowed on exp/nbf. */
  readonly leewaySec?: number;
}

export async function verifyJwt(token: string, o: VerifyOptions): Promise<Claims> {
  if (token.length > 8192) throw new JwtError('token too large');
  const parts = token.split('.');
  if (parts.length !== 3) throw new JwtError('malformed token');
  const [h, p, s] = parts as [string, string, string];
  const header = part(h);
  const alg = typeof header.alg === 'string' ? header.alg : '';
  const spec = ALGS[alg];
  if (!spec) throw new JwtError('unsupported algorithm');
  if (header.typ !== undefined && header.typ !== 'JWT') throw new JwtError('unsupported token type');
  if (!B64URL.test(s) || s.length === 0) throw new JwtError('bad signature');
  const kid = typeof header.kid === 'string' ? header.kid : undefined;
  const c = part(p);

  const pickKeys = (keys: readonly Key[]) => keys.filter((k) => k.kty === spec.kty && (!spec.crv || k.crv === spec.crv) && (!k.alg || k.alg === alg) && (kid === undefined || k.kid === kid));
  let candidates = pickKeys(await o.keys.keys(false));
  if (candidates.length === 0) candidates = pickKeys(await o.keys.keys(true)); // rotation: a new kid appeared
  if (candidates.length === 0) throw new JwtError('unknown signing key');
  const data = Buffer.from(`${h}.${p}`);
  const sig = Buffer.from(s, 'base64url');
  const ok = candidates.some((k) => {
    try { return cryptoVerify(spec.hash, data, spec.dsa ? { key: k.key, dsaEncoding: spec.dsa } : k.key, sig); } catch { return false; }
  });
  if (!ok) throw new JwtError('bad signature');

  const now = o.nowSec ?? Math.floor(Date.now() / 1000);
  const leeway = o.leewaySec ?? 30;
  if (typeof c.exp !== 'number' || c.exp + leeway <= now) throw new JwtError('token expired');
  if (c.nbf !== undefined && (typeof c.nbf !== 'number' || c.nbf - leeway > now)) throw new JwtError('token not yet valid');
  const aud = o.audience ?? 'authenticated';
  const auds = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!auds.includes(aud)) throw new JwtError('wrong audience');
  if (o.issuer && c.iss !== o.issuer) throw new JwtError('wrong issuer');
  if (typeof c.sub !== 'string' || !UUID.test(c.sub)) throw new JwtError('missing subject');
  if (c.role !== undefined && c.role !== 'authenticated') throw new JwtError('wrong role');
  return c as unknown as Claims;
}
