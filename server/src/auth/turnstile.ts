/**
 * Turnstile gate in front of sign-in. POST /api/turnstile verifies the widget token with Cloudflare siteverify and
 * issues a pass: a random id stored (hashed) server-side for 10 minutes, sent as a signed, HttpOnly, Secure,
 * `__Host-` cookie. GET /auth/v1/authorize consumes it (single use) or is refused.
 */
import { randomUUID } from 'node:crypto';
import { randomToken, sha256, signValue, verifySigned } from '../crypto';
import type { Logger } from '../log';
import type { Store } from '../db/types';

export const PASS_COOKIE = '__Host-jt_ts';
export const PASS_TTL_SEC = 600;
const SITEVERIFY = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

export interface TurnstileDeps {
  readonly store: Store;
  readonly log: Logger;
  readonly fetch: typeof fetch;
  readonly secret: string;
  readonly disabled: boolean;
  /** HMAC key for the cookie (derived from TOKEN_ENC_KEY). */
  readonly cookieKey: Buffer;
  /** Expected hostname in the siteverify answer (the PUBLIC_ORIGIN host). */
  readonly hostname?: string;
  readonly now?: () => number;
}

export class TurnstileGate {
  private readonly now: () => number;
  constructor(private readonly d: TurnstileDeps) { this.now = d.now ?? Date.now; }

  async verify(token: string, remoteIp: string | undefined): Promise<boolean> {
    if (this.d.disabled) return true;
    if (!token || token.length > 2048) return false;
    const form = new URLSearchParams({ secret: this.d.secret, response: token, idempotency_key: randomUUID() });
    if (remoteIp) form.set('remoteip', remoteIp);
    try {
      const res = await this.d.fetch(SITEVERIFY, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: form.toString() });
      if (!res.ok) { this.d.log.warn('turnstile siteverify http error', { status: res.status }); return false; }
      const j = (await res.json()) as { success?: boolean; hostname?: string; 'error-codes'?: string[] };
      if (j.success !== true) return false;
      if (this.d.hostname && j.hostname && j.hostname !== this.d.hostname) return false;
      return true;
    } catch {
      this.d.log.warn('turnstile siteverify unreachable');
      return false;
    }
  }

  /** Stores a new pass and returns the signed cookie value. */
  async issue(): Promise<string> {
    const id = randomToken(32);
    await this.d.store.server((tx) => tx.insertTurnstilePass(sha256(id), new Date(this.now() + PASS_TTL_SEC * 1000).toISOString()));
    return signValue(this.d.cookieKey, id);
  }

  /** True once per valid, unexpired pass. */
  async consume(cookie: string | undefined): Promise<boolean> {
    const id = verifySigned(this.d.cookieKey, cookie);
    if (!id) return false;
    return this.d.store.server((tx) => tx.takeTurnstilePass(sha256(id), new Date(this.now()).toISOString()));
  }
}
