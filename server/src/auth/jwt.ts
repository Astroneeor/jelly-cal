/** Verifies Supabase (GoTrue) access tokens: HS256 only, signature, exp/nbf, aud=authenticated, optional issuer. */
import { createHmac } from 'node:crypto';
import { safeEqual } from '../crypto';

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

export interface VerifyOptions {
  readonly secret: string;
  readonly issuer?: string | undefined;
  readonly audience?: string;
  readonly nowSec?: number;
  /** Seconds of clock skew allowed on exp/nbf. */
  readonly leewaySec?: number;
}

export function verifyJwt(token: string, o: VerifyOptions): Claims {
  if (token.length > 8192) throw new JwtError('token too large');
  const parts = token.split('.');
  if (parts.length !== 3) throw new JwtError('malformed token');
  const [h, p, s] = parts as [string, string, string];
  const header = part(h);
  if (header.alg !== 'HS256') throw new JwtError('unsupported algorithm');
  if (header.typ !== undefined && header.typ !== 'JWT') throw new JwtError('unsupported token type');
  const expected = createHmac('sha256', o.secret).update(`${h}.${p}`).digest('base64url');
  if (!B64URL.test(s) || !safeEqual(expected, s)) throw new JwtError('bad signature');
  const c = part(p);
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

/** Test helper and dev tool: signs claims with HS256. */
export function signJwt(claims: Record<string, unknown>, secret: string): string {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify(claims)).toString('base64url');
  const s = createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}
