/** Google Calendar REST v3 client. Browser fetch, bearer token from the GIS token model. Fully injectable for tests. */
import type { CalEvent } from '../model';
import { fromGoogle, toGoogle, type GEvent } from './mapping';
import { GoogleApiError, type GoogleApi, type GoogleCalendarInfo, type TimeRange } from './types';

const BASE = 'https://www.googleapis.com/calendar/v3';

export interface RestOptions {
  readonly fetch: typeof fetch;
  /** Returns an access token; `force` asks for a fresh one after a 401. */
  readonly getToken: (force?: boolean) => Promise<string>;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly maxRetries?: number;
  /** Called before each rate-limit / server-error wait so the UI can say what is happening. */
  readonly onRetry?: (info: { attempt: number; waitMs: number; reason: string }) => void;
  readonly fallbackTz: string;
  readonly isOnline?: () => boolean;
}

const RATE_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded', 'quotaExceeded', 'dailyLimitExceeded']);

export class RestGoogleApi implements GoogleApi {
  private readonly o: Required<Pick<RestOptions, 'sleep' | 'maxRetries' | 'isOnline'>> & RestOptions;
  private readonly tzByCal = new Map<string, GoogleCalendarInfo>();

  constructor(options: RestOptions) {
    this.o = {
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
      maxRetries: 3,
      isOnline: () => (typeof navigator === 'undefined' ? true : navigator.onLine),
      ...options,
    };
  }

  private async request(method: string, path: string, params?: Record<string, string>, body?: unknown): Promise<unknown> {
    const qs = params ? `?${new URLSearchParams(params).toString()}` : '';
    let refreshed = false;
    let force = false;
    let attempt = 0;
    for (;;) {
      if (!this.o.isOnline()) throw new GoogleApiError('offline', 'You are offline.');
      const token = await this.o.getToken(force);
      force = false;
      let res: Response;
      try {
        res = await this.o.fetch(`${BASE}${path}${qs}`, {
          method,
          headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        });
      } catch {
        throw new GoogleApiError('offline', 'Could not reach Google. Check your connection.');
      }
      if (res.ok) return res.status === 204 ? null : ((await res.json()) as unknown);

      const detail = await errorDetail(res);
      if (res.status === 401) {
        if (!refreshed) { refreshed = true; force = true; continue; }
        throw new GoogleApiError('auth', 'Google sign-in expired. Reconnect to continue.', 401);
      }
      const retryable = res.status === 429 || res.status >= 500 || (res.status === 403 && RATE_REASONS.has(detail.reason));
      if (retryable && attempt < this.o.maxRetries) {
        const header = Number(res.headers.get('Retry-After'));
        const waitMs = Number.isFinite(header) && header > 0 ? header * 1000 : 500 * 2 ** attempt;
        attempt += 1;
        this.o.onRetry?.({ attempt, waitMs, reason: res.status >= 500 ? 'Google had a problem' : 'Google rate limit' });
        await this.o.sleep(waitMs);
        continue;
      }
      if (res.status === 429 || (res.status === 403 && RATE_REASONS.has(detail.reason))) {
        throw new GoogleApiError('rate-limit', 'Google is rate limiting requests. Try again in a minute.', res.status);
      }
      if (res.status === 403) throw new GoogleApiError('forbidden', detail.message || 'You do not have permission to do that in Google Calendar.', 403);
      if (res.status === 404 || res.status === 410) throw new GoogleApiError('not-found', 'That event no longer exists in Google Calendar.', res.status);
      if (res.status === 409 || res.status === 412) throw new GoogleApiError('conflict', 'The event changed in Google Calendar. Refresh and try again.', res.status);
      if (res.status >= 500) throw new GoogleApiError('server', 'Google Calendar is having trouble. Try again shortly.', res.status);
      throw new GoogleApiError('unknown', detail.message || `Google Calendar returned ${res.status}.`, res.status);
    }
  }

  /** calendarList.list, all pages. showHidden also returns calendars the user hid in Google Calendar (subscribed, holidays, shared), so every calendar can be toggled here. */
  async listCalendars(): Promise<GoogleCalendarInfo[]> {
    const out: GoogleCalendarInfo[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 10; page += 1) {
      const data = (await this.request('GET', '/users/me/calendarList', { maxResults: '250', showHidden: 'true', ...(pageToken ? { pageToken } : {}) })) as {
        items?: { id: string; summary?: string; summaryOverride?: string; backgroundColor?: string; primary?: boolean; accessRole?: string; timeZone?: string; selected?: boolean; deleted?: boolean }[];
        nextPageToken?: string;
      };
      for (const c of data.items ?? []) {
        if (c.deleted) continue;
        const role = (['owner', 'writer', 'reader', 'freeBusyReader'] as const).find((r) => r === c.accessRole) ?? 'reader';
        const info: GoogleCalendarInfo = {
          id: c.id,
          name: c.summaryOverride || c.summary || c.id,
          color: c.backgroundColor ?? '#7c9cff',
          primary: !!c.primary,
          accessRole: role,
          ...(c.timeZone ? { timeZone: c.timeZone } : {}),
        };
        this.tzByCal.set(c.id, info);
        out.push(info);
      }
      pageToken = data.nextPageToken;
      if (!pageToken) break;
    }
    return out;
  }

  async listEvents(calendarId: string, range: TimeRange): Promise<CalEvent[]> {
    const info = this.tzByCal.get(calendarId) ?? { id: calendarId, accessRole: 'reader' as const };
    const out: CalEvent[] = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 12; page += 1) {
      const data = (await this.request('GET', `/calendars/${encodeURIComponent(calendarId)}/events`, {
        timeMin: range.timeMin,
        timeMax: range.timeMax,
        singleEvents: 'true',
        orderBy: 'startTime',
        maxResults: '250',
        ...(pageToken ? { pageToken } : {}),
      })) as { items?: GEvent[]; nextPageToken?: string };
      for (const g of data.items ?? []) {
        const ev = fromGoogle(g, info, this.o.fallbackTz);
        if (ev) out.push(ev);
      }
      pageToken = data.nextPageToken;
      if (!pageToken) break;
    }
    return out;
  }

  private mapOne(calendarId: string, g: unknown): CalEvent {
    const info = this.tzByCal.get(calendarId) ?? { id: calendarId, accessRole: 'owner' as const };
    const ev = fromGoogle(g as GEvent, info, this.o.fallbackTz);
    if (!ev) throw new GoogleApiError('unknown', 'Google returned an event this app cannot read.');
    return ev;
  }

  async getEvent(calendarId: string, googleId: string): Promise<CalEvent> {
    return this.mapOne(calendarId, await this.request('GET', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(googleId)}`));
  }

  async createEvent(calendarId: string, event: CalEvent, recurrence?: readonly string[]): Promise<CalEvent> {
    const g = await this.request('POST', `/calendars/${encodeURIComponent(calendarId)}/events`, undefined, toGoogle(event, true, recurrence));
    return this.mapOne(calendarId, g);
  }

  async updateEvent(calendarId: string, googleId: string, event: CalEvent, recurrence?: readonly string[]): Promise<CalEvent> {
    // PATCH keeps fields this app does not model (attendees, conferencing, reminders). An instance id changes that
    // occurrence only (Google records an exception); the master id changes the series.
    const g = await this.request('PATCH', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(googleId)}`, undefined, toGoogle(event, false, recurrence, true));
    return this.mapOne(calendarId, g);
  }

  async moveEvent(calendarId: string, googleId: string, destinationCalendarId: string): Promise<CalEvent> {
    const g = await this.request('POST', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(googleId)}/move`, { destination: destinationCalendarId });
    return this.mapOne(destinationCalendarId, g);
  }

  async deleteEvent(calendarId: string, googleId: string): Promise<void> {
    try {
      await this.request('DELETE', `/calendars/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(googleId)}`);
    } catch (e) {
      if (e instanceof GoogleApiError && e.kind === 'not-found') return; // already gone: the goal is met
      throw e;
    }
  }
}

async function errorDetail(res: Response): Promise<{ reason: string; message: string }> {
  try {
    const j = (await res.json()) as { error?: { message?: string; errors?: { reason?: string }[]; status?: string } };
    return { reason: j.error?.errors?.[0]?.reason ?? '', message: j.error?.message ?? '' };
  } catch {
    return { reason: '', message: '' };
  }
}
