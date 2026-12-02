/** Small crypto helpers on node:crypto: AES-256-GCM for refresh tokens, HMAC for signed cookies, random ids. */
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';

export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');
export const sha256 = (s: string | Buffer): Buffer => createHash('sha256').update(s).digest();
export const sha256b64url = (s: string | Buffer): string => sha256(s).toString('base64url');

export function safeEqual(a: string | Buffer, b: string | Buffer): boolean {
  const x = typeof a === 'string' ? Buffer.from(a) : a;
  const y = typeof b === 'string' ? Buffer.from(b) : b;
  if (x.length !== y.length) { timingSafeEqual(x, x); return false; }
  return timingSafeEqual(x, y);
}

/** A purpose-specific subkey so one env key never signs and encrypts with the same bytes. */
export function deriveKey(master: Buffer, purpose: string): Buffer {
  return Buffer.from(hkdfSync('sha256', master, Buffer.alloc(0), `jellytime:${purpose}`, 32));
}

export interface Sealed { readonly ciphertext: Buffer; readonly iv: Buffer }

/** AES-256-GCM. `aad` (the owner id) binds the ciphertext to its row: a copy pasted to another user fails to open. */
export function seal(key: Buffer, plaintext: string, aad: string): Sealed {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad));
  const body = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return { ciphertext: Buffer.concat([body, c.getAuthTag()]), iv };
}

export function open(key: Buffer, sealed: Sealed, aad: string): string {
  if (sealed.ciphertext.length < 17 || sealed.iv.length !== 12) throw new Error('sealed value is malformed');
  const tag = sealed.ciphertext.subarray(sealed.ciphertext.length - 16);
  const body = sealed.ciphertext.subarray(0, sealed.ciphertext.length - 16);
  const d = createDecipheriv('aes-256-gcm', key, sealed.iv);
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(body), d.final()]).toString('utf8');
}

export const hmac = (key: Buffer, data: string): string => createHmac('sha256', key).update(data).digest('base64url');

/** `<value>.<mac>`; value must not contain a dot. */
export const signValue = (key: Buffer, value: string): string => `${value}.${hmac(key, value)}`;

export function verifySigned(key: Buffer, signed: string | undefined): string | null {
  if (!signed) return null;
  const i = signed.lastIndexOf('.');
  if (i <= 0) return null;
  const value = signed.slice(0, i);
  return safeEqual(hmac(key, value), signed.slice(i + 1)) ? value : null;
}

/** PKCE S256 challenge for a verifier. */
export const pkceChallenge = (verifier: string): string => sha256b64url(verifier);
