/**
 * Google Identity Services, token model, browser only. No client secret, no server: the access token
 * lives in memory and is never written to storage. Only a "was connected" hint is kept so the app can
 * try a silent re-connect on the next load.
 */
import { GoogleApiError, type AuthStatus, type GoogleAuth } from './types';

export const GOOGLE_SCOPE = 'https://www.googleapis.com/auth/calendar';
const GSI_SRC = 'https://accounts.google.com/gsi/client';
const HINT_KEY = 'jelly.google.connected';

interface TokenResponse { access_token?: string; expires_in?: number; error?: string; error_description?: string }
interface TokenClient { requestAccessToken(overrides?: { prompt?: string }): void }
interface GisGlobal {
  accounts: { oauth2: {
    initTokenClient(cfg: { client_id: string; scope: string; callback: (r: TokenResponse) => void; error_callback?: (e: { type?: string; message?: string }) => void }): TokenClient;
    revoke(token: string, done?: () => void): void;
  } };
}

export function loadGsi(doc: Document = document): Promise<GisGlobal> {
  const w = window as unknown as { google?: GisGlobal };
  if (w.google?.accounts?.oauth2) return Promise.resolve(w.google);
  return new Promise((resolve, reject) => {
    const s = doc.createElement('script');
    s.src = GSI_SRC;
    s.async = true;
    s.onload = () => (w.google?.accounts?.oauth2 ? resolve(w.google) : reject(new Error('Google sign-in library did not initialise')));
    s.onerror = () => reject(new Error('Could not load the Google sign-in library. Check your connection or content blockers.'));
    doc.head.append(s);
  });
}

export class GisAuth implements GoogleAuth {
  readonly configured: boolean;
  private state: AuthStatus;
  private token: string | null = null;
  private expiresAt = 0;
  private client: TokenClient | null = null;
  private pending: { resolve: () => void; reject: (e: Error) => void } | null = null;
  private readonly subs = new Set<() => void>();

  constructor(private readonly clientId: string) {
    this.configured = clientId !== '';
    this.state = this.configured ? 'signed-out' : 'unconfigured';
  }

  status(): AuthStatus { return this.state; }
  /** True when the last session ended while connected, so a silent reconnect is worth trying. */
  hadSession(): boolean { try { return localStorage.getItem(HINT_KEY) === '1'; } catch { return false; } }
  subscribe(fn: () => void): () => void { this.subs.add(fn); return () => { this.subs.delete(fn); }; }
  private set(s: AuthStatus) { this.state = s; this.subs.forEach((f) => f()); }

  private async ensureClient(): Promise<TokenClient> {
    if (this.client) return this.client;
    const g = await loadGsi();
    this.client = g.accounts.oauth2.initTokenClient({
      client_id: this.clientId,
      scope: GOOGLE_SCOPE,
      callback: (r) => {
        const p = this.pending;
        this.pending = null;
        if (r.error || !r.access_token) {
          this.token = null;
          this.set(r.error === 'access_denied' ? 'signed-out' : 'error');
          p?.reject(new GoogleApiError('auth', r.error_description || r.error || 'Google sign-in failed.'));
          return;
        }
        this.token = r.access_token;
        this.expiresAt = Date.now() + (r.expires_in ?? 3600) * 1000;
        try { localStorage.setItem(HINT_KEY, '1'); } catch { /* storage blocked: the hint is optional */ }
        this.set('connected');
        p?.resolve();
      },
      error_callback: (e) => {
        const p = this.pending;
        this.pending = null;
        // popup_closed / popup_failed_to_open / unknown
        this.set(this.token ? 'connected' : 'signed-out');
        p?.reject(new GoogleApiError('auth', e.type === 'popup_closed' ? 'Sign-in was cancelled.' : e.type === 'popup_failed_to_open' ? 'The sign-in popup was blocked. Allow popups for this site and try again.' : e.message || 'Google sign-in failed.'));
      },
    });
    return this.client;
  }

  private async request(prompt: string): Promise<void> {
    const client = await this.ensureClient();
    return new Promise<void>((resolve, reject) => {
      this.pending = { resolve, reject };
      client.requestAccessToken({ prompt });
    });
  }

  async signIn(): Promise<void> {
    this.set('connecting');
    try { await this.request(this.hadSession() ? '' : 'consent'); } catch (e) { if (this.state === 'connecting') this.set('signed-out'); throw e; }
  }

  async silent(): Promise<void> {
    this.set('connecting');
    try { await this.request('none'); } catch (e) { this.set('expired'); throw e; }
  }

  async signOut(): Promise<void> {
    const t = this.token;
    this.token = null;
    this.expiresAt = 0;
    try { localStorage.removeItem(HINT_KEY); } catch { /* ignore */ }
    if (t) { try { (await loadGsi()).accounts.oauth2.revoke(t); } catch { /* revoke is best effort */ } }
    this.set('signed-out');
  }

  async getToken(force = false): Promise<string> {
    if (this.token && !force && Date.now() < this.expiresAt - 60_000) return this.token;
    if (!this.token && this.state !== 'expired') throw new GoogleApiError('auth', 'Not connected to Google.');
    try { await this.silent(); } catch { throw new GoogleApiError('auth', 'Google sign-in expired. Reconnect to continue.'); }
    if (!this.token) throw new GoogleApiError('auth', 'Google sign-in expired. Reconnect to continue.');
    return this.token;
  }
}

/** Client id from build configuration only; never hardcoded. Accepts only the Google client id shape. */
export function readClientId(raw: unknown): string {
  const v = typeof raw === 'string' ? raw.trim() : '';
  return /^[0-9]+-[a-z0-9]+\.apps\.googleusercontent\.com$/i.test(v) ? v : '';
}
