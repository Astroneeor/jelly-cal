/**
 * Google connection per user: the OAuth authorization-code flow (state + PKCE + browser binding, stored server-side,
 * 10 minutes), encrypted refresh tokens, in-memory access tokens refreshed on demand, revoke on disconnect.
 */
import { randomBytes } from 'node:crypto';
import { open, pkceChallenge, randomToken, safeEqual, seal, sha256 } from '../crypto';
import { ApiError } from '../http/errors';
import type { Hub } from '../http/hub';
import type { Logger } from '../log';
import type { Store } from '../db/types';
import { GoogleApi, GoogleOAuthClient, OAUTH_AUTHORIZE, idTokenClaims, type ClientDeps } from './client';
import { GoogleError, SCOPES } from './types';

export const STATE_TTL_MS = 10 * 60_000;
const KEY_ID = 'v1';

export interface GoogleStatus {
  readonly connected: boolean;
  readonly email?: string;
  readonly scopes: string[];
  readonly status: 'ok' | 'needs_reconnect' | 'none';
}

export interface ConnectionDeps {
  readonly store: Store;
  readonly hub: Hub;
  readonly log: Logger;
  readonly fetch: typeof fetch;
  readonly clientId: string;
  readonly clientSecret: string;
  readonly publicOrigin: string;
  readonly tokenKey: Buffer;
  readonly now?: () => number;
  readonly sleep?: ClientDeps['sleep'];
}

/** Only same-origin paths; anything else falls back to /settings. */
export function safeReturnTo(v: unknown): string {
  if (typeof v !== 'string' || v.length > 200) return '/settings';
  if (!/^\/(?![/\\])[A-Za-z0-9/_\-.~]*$/.test(v) || v.includes('..')) return '/settings';
  return v;
}

export class GoogleConnections {
  readonly oauth: GoogleOAuthClient;
  private readonly access = new Map<string, { token: string; expMs: number }>();
  private readonly inflight = new Map<string, Promise<string>>();
  private readonly now: () => number;
  readonly redirectUri: string;

  constructor(private readonly d: ConnectionDeps) {
    this.oauth = new GoogleOAuthClient(d.fetch, d.clientId, d.clientSecret);
    this.now = d.now ?? Date.now;
    this.redirectUri = `${d.publicOrigin}/api/google/callback`;
  }

  /** A client for one user's Google APIs. */
  api(owner: string): GoogleApi {
    return new GoogleApi({ fetch: this.d.fetch, ...(this.d.sleep ? { sleep: this.d.sleep } : {}) }, (force) => this.accessToken(owner, force));
  }

  async status(owner: string): Promise<GoogleStatus> {
    const c = await this.d.store.server((tx) => tx.connection(owner));
    if (!c) return { connected: false, scopes: [], status: 'none' };
    return { connected: c.status === 'ok', ...(c.googleEmail ? { email: c.googleEmail } : {}), scopes: [...c.scopes], status: c.status };
  }

  /** True when the connection is usable and every given scope was granted. */
  async hasScope(owner: string, ...scopes: string[]): Promise<boolean> {
    const c = await this.d.store.server((tx) => tx.connection(owner));
    return !!c && c.status === 'ok' && scopes.every((s) => c.scopes.includes(s));
  }

  async accessToken(owner: string, force = false): Promise<string> {
    const cached = this.access.get(owner);
    if (!force && cached && cached.expMs - 60_000 > this.now()) return cached.token;
    const running = this.inflight.get(owner);
    if (running) return running;
    const p = this.refresh(owner).finally(() => this.inflight.delete(owner));
    this.inflight.set(owner, p);
    return p;
  }

  private async refresh(owner: string): Promise<string> {
    const c = await this.d.store.server((tx) => tx.connection(owner));
    if (!c) throw new ApiError('google_not_connected', 'Google is not connected.');
    if (c.status !== 'ok') throw new ApiError('google_reconnect_required', 'Google needs to be reconnected.');
    let refreshToken: string;
    try {
      refreshToken = open(this.d.tokenKey, { ciphertext: c.refreshTokenEnc, iv: c.refreshTokenIv }, owner);
    } catch {
      this.d.log.error('google token could not be decrypted', { user: owner });
      await this.markNeedsReconnect(owner);
      throw new ApiError('google_reconnect_required', 'Google needs to be reconnected.');
    }
    try {
      const t = await this.oauth.refresh(refreshToken);
      this.access.set(owner, { token: t.access_token, expMs: this.now() + t.expires_in * 1000 });
      return t.access_token;
    } catch (e) {
      if (e instanceof GoogleError && e.kind === 'invalid_grant') {
        this.d.log.warn('google grant revoked or expired', { user: owner });
        await this.markNeedsReconnect(owner);
        throw new ApiError('google_reconnect_required', 'Google needs to be reconnected.');
      }
      throw new ApiError('upstream', 'Could not reach Google.');
    }
  }

  private async markNeedsReconnect(owner: string) {
    this.access.delete(owner);
    await this.d.store.server((tx) => tx.setConnectionStatus(owner, 'needs_reconnect'));
    this.d.hub.publish(owner, { type: 'google-status' });
  }

  /** Step 1: returns Google's consent URL and the browser-binding nonce to set as an HttpOnly cookie. */
  async startConnect(owner: string, returnTo: unknown, loginHint?: string): Promise<{ url: string; browserNonce: string }> {
    const state = randomToken(32);
    const verifier = randomBytes(48).toString('base64url');
    const browserNonce = randomToken(24);
    await this.d.store.server(async (tx) => {
      await tx.purgeExpired(new Date(this.now()).toISOString());
      await tx.insertOAuthState({
        stateHash: sha256(state), ownerId: owner, browserHash: sha256(browserNonce), codeVerifier: verifier,
        returnTo: safeReturnTo(returnTo), expiresAt: new Date(this.now() + STATE_TTL_MS).toISOString(),
      });
    });
    const q = new URLSearchParams({
      client_id: this.d.clientId,
      redirect_uri: this.redirectUri,
      response_type: 'code',
      scope: SCOPES.join(' '),
      access_type: 'offline',
      include_granted_scopes: 'true',
      prompt: 'consent',
      state,
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: 'S256',
      ...(loginHint ? { login_hint: loginHint } : {}),
    });
    return { url: `${OAUTH_AUTHORIZE}?${q}`, browserNonce };
  }

  /**
   * Step 2 (GET /api/google/callback): the state must exist, be unexpired, unused, and belong to this browser.
   * Returns the owner and where to send the browser.
   */
  async finishConnect(stateParam: string, code: string, browserNonce: string | undefined): Promise<{ owner: string; returnTo: string }> {
    const row = await this.d.store.server((tx) => tx.takeOAuthState(sha256(stateParam), new Date(this.now()).toISOString()));
    if (!row) throw new ApiError('invalid', 'The Google connection request expired. Try again.');
    if (!browserNonce || !safeEqual(sha256(browserNonce), row.browserHash)) throw new ApiError('forbidden', 'This Google connection was started in another browser.');
    let t;
    try {
      t = await this.oauth.exchangeCode(code, row.codeVerifier, this.redirectUri);
    } catch (e) {
      if (e instanceof GoogleError && (e.kind === 'invalid_grant' || e.kind === 'bad_request')) throw new ApiError('invalid', 'Google did not accept the connection. Try again.');
      throw new ApiError('upstream', 'Could not reach Google.');
    }
    const owner = row.ownerId;
    const scopes = (t.scope ?? '').split(/\s+/).filter(Boolean);
    const who = idTokenClaims(t.id_token);
    await this.d.store.server(async (tx) => {
      const prev = await tx.connection(owner);
      let refresh = t.refresh_token;
      if (!refresh && prev && prev.googleSub && prev.googleSub === who.sub) {
        try { refresh = open(this.d.tokenKey, { ciphertext: prev.refreshTokenEnc, iv: prev.refreshTokenIv }, owner); } catch { /* fall through */ }
      }
      if (!refresh) throw new ApiError('invalid', 'Google did not grant offline access. Try again.');
      // A different Google account replaces everything mirrored from the old one.
      if (prev && prev.googleSub && who.sub && prev.googleSub !== who.sub) await tx.deleteGoogleData(owner);
      const sealed = seal(this.d.tokenKey, refresh, owner);
      await tx.upsertConnection({
        ownerId: owner, googleSub: who.sub ?? null, googleEmail: who.email ?? null, refreshTokenEnc: sealed.ciphertext, refreshTokenIv: sealed.iv,
        keyId: KEY_ID, scopes, status: 'ok',
      });
    });
    this.access.set(owner, { token: t.access_token, expMs: this.now() + t.expires_in * 1000 });
    this.d.hub.publish(owner, { type: 'google-status' });
    this.d.log.info('google connected', { user: owner, scopeCount: scopes.length });
    return { owner, returnTo: row.returnTo };
  }

  /** Revokes the grant at Google (best effort) and forgets the connection. Mirror cleanup is the caller's job. */
  async revoke(owner: string): Promise<void> {
    const c = await this.d.store.server((tx) => tx.connection(owner));
    this.access.delete(owner);
    if (!c) return;
    try {
      const token = open(this.d.tokenKey, { ciphertext: c.refreshTokenEnc, iv: c.refreshTokenIv }, owner);
      await this.oauth.revoke(token);
    } catch (e) {
      this.d.log.warn('google revoke failed', { user: owner, err: e instanceof Error ? e.name : 'unknown' });
    }
  }

  forget(owner: string) { this.access.delete(owner); }
}
