/**
 * Google REST clients (Calendar v3, Tasks v1, OAuth 2). Plain fetch, injectable for tests (test/fakeGoogle.ts serves
 * the same URLs in memory). Access tokens are passed in per call by the token manager and never logged.
 */
import { GoogleError, type GCalendarListEntry, type GChannel, type GEvent, type GTask, type GTaskList, type TokenResponse } from './types';

export const CAL = 'https://www.googleapis.com/calendar/v3';
export const TASKS = 'https://tasks.googleapis.com/tasks/v1';
export const OAUTH_TOKEN = 'https://oauth2.googleapis.com/token';
export const OAUTH_REVOKE = 'https://oauth2.googleapis.com/revoke';
export const OAUTH_AUTHORIZE = 'https://accounts.google.com/o/oauth2/v2/auth';

const RATE_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded']);
const MAX_PAGES = 100;

export interface ClientDeps {
  readonly fetch: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly maxRetries?: number;
}

async function errorOf(res: Response): Promise<GoogleError> {
  let reason = '';
  let message = '';
  let oauthError = '';
  try {
    const j = (await res.json()) as { error?: string | { message?: string; errors?: { reason?: string }[] }; error_description?: string };
    if (typeof j.error === 'string') { oauthError = j.error; message = j.error_description ?? j.error; }
    else { reason = j.error?.errors?.[0]?.reason ?? ''; message = j.error?.message ?? ''; }
  } catch { /* not json */ }
  const s = res.status;
  if (oauthError === 'invalid_grant') return new GoogleError('invalid_grant', s, 'Google refused the stored grant');
  if (s === 401) return new GoogleError('auth', s, 'Google access token rejected');
  if (s === 410) return new GoogleError('gone', s, message || 'Gone');
  if (s === 412) return new GoogleError('precondition', s, 'Precondition failed');
  if (s === 404) return new GoogleError('not_found', s, 'Not found in Google');
  if (s === 429 || (s === 403 && RATE_REASONS.has(reason))) return new GoogleError('rate', s, 'Google rate limit');
  if (s === 403) return new GoogleError('forbidden', s, message || 'Forbidden by Google', reason);
  if (s >= 500) return new GoogleError('server', s, 'Google server error');
  return new GoogleError('bad_request', s, message || `Google returned ${s}`, reason);
}

/** Calls one user's Google APIs. `token(force)` returns a valid access token; force=true after a 401. */
export class GoogleApi {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly maxRetries: number;
  constructor(private readonly deps: ClientDeps, private readonly token: (force: boolean) => Promise<string>) {
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.maxRetries = deps.maxRetries ?? 3;
  }

  async request<T>(method: string, url: string, opts: { query?: Record<string, string | undefined>; body?: unknown; ifMatch?: string } = {}): Promise<T> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(opts.query ?? {})) if (v !== undefined) q.set(k, v);
    const full = q.size ? `${url}?${q}` : url;
    let force = false;
    let refreshed = false;
    for (let attempt = 0; ; attempt += 1) {
      const token = await this.token(force);
      force = false;
      let res: Response;
      try {
        res = await this.deps.fetch(full, {
          method,
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/json',
            ...(opts.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
            ...(opts.ifMatch ? { 'If-Match': opts.ifMatch } : {}),
          },
          ...(opts.body !== undefined ? { body: JSON.stringify(opts.body) } : {}),
        });
      } catch {
        if (attempt < this.maxRetries) { await this.sleep(300 * 2 ** attempt); continue; }
        throw new GoogleError('network', 0, 'Could not reach Google');
      }
      if (res.ok) {
        if (res.status === 204) return undefined as T;
        const text = await res.text();
        return (text ? JSON.parse(text) : undefined) as T;
      }
      const err = await errorOf(res);
      if (err.kind === 'auth' && !refreshed) { refreshed = true; force = true; continue; }
      if ((err.kind === 'rate' || err.kind === 'server') && attempt < this.maxRetries) {
        const ra = Number(res.headers.get('Retry-After'));
        await this.sleep(Number.isFinite(ra) && ra > 0 ? Math.min(ra, 30) * 1000 : 500 * 2 ** attempt);
        continue;
      }
      throw err;
    }
  }

  private async pages<T>(url: string, query: Record<string, string | undefined>): Promise<{ items: T[]; nextSyncToken?: string }> {
    const items: T[] = [];
    let pageToken: string | undefined;
    for (let i = 0; i < MAX_PAGES; i += 1) {
      const r = await this.request<{ items?: T[]; nextPageToken?: string; nextSyncToken?: string }>('GET', url, { query: { ...query, pageToken } });
      items.push(...(r.items ?? []));
      if (r.nextPageToken) { pageToken = r.nextPageToken; continue; }
      return r.nextSyncToken ? { items, nextSyncToken: r.nextSyncToken } : { items };
    }
    throw new GoogleError('server', 0, 'Too many pages');
  }

  // ---- Calendar ----
  async listCalendarList(): Promise<GCalendarListEntry[]> {
    return (await this.pages<GCalendarListEntry>(`${CAL}/users/me/calendarList`, { maxResults: '250', showHidden: 'true' })).items;
  }

  /** events.list. With `syncToken`: incremental (a 410 means the token expired). Without: a full listing. */
  listEvents(calendarId: string, p: { syncToken?: string; singleEvents: boolean; timeMin?: string; timeMax?: string; showDeleted?: boolean }) {
    return this.pages<GEvent>(`${CAL}/calendars/${encodeURIComponent(calendarId)}/events`, {
      maxResults: '2500',
      singleEvents: String(p.singleEvents),
      syncToken: p.syncToken,
      timeMin: p.timeMin,
      timeMax: p.timeMax,
      showDeleted: p.showDeleted === undefined ? undefined : String(p.showDeleted),
    });
  }

  async listInstances(calendarId: string, eventId: string, timeMin: string, timeMax: string): Promise<GEvent[]> {
    return (await this.pages<GEvent>(`${CAL}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}/instances`, { maxResults: '2500', timeMin, timeMax })).items;
  }

  getEvent(calendarId: string, eventId: string) {
    return this.request<GEvent>('GET', `${CAL}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`);
  }
  insertEvent(calendarId: string, body: GEvent) {
    return this.request<GEvent>('POST', `${CAL}/calendars/${encodeURIComponent(calendarId)}/events`, { body });
  }
  patchEvent(calendarId: string, eventId: string, body: GEvent, etag?: string) {
    return this.request<GEvent>('PATCH', `${CAL}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, { body, ...(etag ? { ifMatch: etag } : {}) });
  }
  async deleteEvent(calendarId: string, eventId: string, etag?: string): Promise<void> {
    await this.request<void>('DELETE', `${CAL}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`, etag ? { ifMatch: etag } : {});
  }
  moveEvent(calendarId: string, eventId: string, destination: string) {
    return this.request<GEvent>('POST', `${CAL}/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}/move`, { query: { destination } });
  }
  watchEvents(calendarId: string, ch: { id: string; token: string; address: string; ttlSec: number }) {
    return this.request<GChannel>('POST', `${CAL}/calendars/${encodeURIComponent(calendarId)}/events/watch`, {
      body: { id: ch.id, type: 'web_hook', address: ch.address, token: ch.token, params: { ttl: String(ch.ttlSec) } },
    });
  }
  watchCalendarList(ch: { id: string; token: string; address: string; ttlSec: number }) {
    return this.request<GChannel>('POST', `${CAL}/users/me/calendarList/watch`, {
      body: { id: ch.id, type: 'web_hook', address: ch.address, token: ch.token, params: { ttl: String(ch.ttlSec) } },
    });
  }
  async stopChannel(id: string, resourceId: string): Promise<void> {
    await this.request<void>('POST', `${CAL}/channels/stop`, { body: { id, resourceId } });
  }

  // ---- Tasks (read-only) ----
  async listTaskLists(): Promise<GTaskList[]> {
    return (await this.pages<GTaskList>(`${TASKS}/users/@me/lists`, { maxResults: '100' })).items;
  }
  async listTasks(listId: string): Promise<GTask[]> {
    return (await this.pages<GTask>(`${TASKS}/lists/${encodeURIComponent(listId)}/tasks`, { maxResults: '100', showCompleted: 'true', showHidden: 'true' })).items;
  }
}

/** OAuth 2 token endpoint calls. */
export class GoogleOAuthClient {
  constructor(private readonly f: typeof fetch, private readonly clientId: string, private readonly clientSecret: string) {}

  private async post(url: string, form: Record<string, string>): Promise<Response> {
    try {
      return await this.f(url, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString() });
    } catch {
      throw new GoogleError('network', 0, 'Could not reach Google');
    }
  }

  async exchangeCode(code: string, verifier: string, redirectUri: string): Promise<TokenResponse> {
    const res = await this.post(OAUTH_TOKEN, { code, code_verifier: verifier, client_id: this.clientId, client_secret: this.clientSecret, redirect_uri: redirectUri, grant_type: 'authorization_code' });
    if (!res.ok) throw await errorOf(res);
    return (await res.json()) as TokenResponse;
  }

  async refresh(refreshToken: string): Promise<TokenResponse> {
    const res = await this.post(OAUTH_TOKEN, { refresh_token: refreshToken, client_id: this.clientId, client_secret: this.clientSecret, grant_type: 'refresh_token' });
    // Only `invalid_grant` means the user's grant is gone; `invalid_client` etc. is our misconfiguration and must not
    // flip every user to needs_reconnect.
    if (!res.ok) throw await errorOf(res);
    return (await res.json()) as TokenResponse;
  }

  /** Best effort; Google answers 400 for an already revoked token, which counts as done. */
  async revoke(token: string): Promise<void> {
    const res = await this.post(OAUTH_REVOKE, { token });
    if (!res.ok && res.status !== 400) throw await errorOf(res);
  }
}

/** Reads the payload of an id_token received straight from Google's token endpoint over TLS (OIDC 3.1.3.7 allows skipping the signature check here). */
export function idTokenClaims(idToken: string | undefined): { sub?: string; email?: string } {
  if (!idToken) return {};
  try {
    const p = JSON.parse(Buffer.from(idToken.split('.')[1] ?? '', 'base64url').toString('utf8')) as { sub?: unknown; email?: unknown };
    return { ...(typeof p.sub === 'string' ? { sub: p.sub } : {}), ...(typeof p.email === 'string' ? { email: p.email } : {}) };
  } catch {
    return {};
  }
}
