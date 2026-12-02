/** `ApiClient` over HTTP: Bearer = Supabase access token, JSON in and out, server error bodies mapped to `ApiError`. */
import type { JellyTask } from '../cal/model';
import { openStream } from './sse';
import {
  ApiError,
  type ApiClient, type ApiEvent, type CalendarDto, type CommitBody, type ErrorCode, type EventPatch, type JellyKind, type JellyPatch,
  type MeDto, type NewEventBody, type NewJellyBody, type PrefsDto, type Scope, type StreamHandle, type StreamMessage, type TaskDto,
  type TaskJellyPatch, type TaskListDto, type TasksDto,
} from './types';

export interface HttpApiOptions {
  readonly baseUrl?: string;
  readonly getToken: () => Promise<string | null>;
  readonly fetch?: typeof fetch;
  readonly onUnauthenticated?: () => void;
}

const KNOWN: ReadonlySet<string> = new Set<ErrorCode>([
  'unauthenticated', 'forbidden', 'not_found', 'conflict', 'rate_limited', 'google_reconnect_required', 'google_not_connected', 'upstream', 'invalid',
]);

function codeFromStatus(status: number): ErrorCode | 'unknown' {
  if (status === 401) return 'unauthenticated';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 412) return 'conflict';
  if (status === 429) return 'rate_limited';
  if (status === 409) return 'google_reconnect_required';
  if (status === 400) return 'invalid';
  if (status === 502 || status === 503 || status === 504) return 'upstream';
  return 'unknown';
}

/** Builds the `ApiError` for a non-2xx response. Exported for tests and for anything else that reads raw responses. */
export async function errorFromResponse(res: Response): Promise<ApiError> {
  let body: unknown = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  const err = (body && typeof body === 'object' && 'error' in body ? (body as { error: unknown }).error : null) as
    { code?: unknown; message?: unknown; current?: unknown } | null;
  const raw = typeof err?.code === 'string' ? err.code : '';
  const code: ErrorCode | 'unknown' = KNOWN.has(raw) ? (raw as ErrorCode) : codeFromStatus(res.status);
  const message = typeof err?.message === 'string' && err.message ? err.message : `Request failed (${res.status})`;
  const extra: { current?: unknown; retryAfter?: number } = {};
  if (err && err.current !== undefined) extra.current = err.current;
  const ra = res.headers.get('Retry-After');
  if (ra !== null && ra.trim() !== '' && Number.isFinite(Number(ra))) extra.retryAfter = Number(ra);
  return new ApiError(code, message, res.status, extra);
}

const enc = encodeURIComponent;

export class HttpApi implements ApiClient {
  private readonly base: string;
  private readonly getToken: () => Promise<string | null>;
  private readonly doFetch: typeof fetch;
  private readonly onUnauthenticated: (() => void) | undefined;

  constructor(opts: HttpApiOptions) {
    this.base = opts.baseUrl ?? '';
    this.getToken = opts.getToken;
    this.doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
    this.onUnauthenticated = opts.onUnauthenticated;
  }

  private async req<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = { Accept: 'application/json' };
    const token = await this.getToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const init: RequestInit = { method, headers, credentials: 'same-origin' };
    if (body !== undefined) { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
    let res: Response;
    try {
      res = await this.doFetch(this.base + path, init);
    } catch (e) {
      throw new ApiError('offline', e instanceof Error && e.message ? e.message : 'Network unavailable', 0);
    }
    if (!res.ok) {
      const err = await errorFromResponse(res);
      if (err.code === 'unauthenticated') this.onUnauthenticated?.();
      throw err;
    }
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    if (!text) return undefined as T;
    try { return JSON.parse(text) as T; } catch { throw new ApiError('unknown', 'The server sent a reply that could not be read', res.status); }
  }

  me(): Promise<MeDto> { return this.req('GET', '/api/me'); }
  async turnstile(token: string): Promise<void> { await this.req('POST', '/api/turnstile', { token }); }
  googleConnect(returnTo?: string): Promise<{ url: string }> { return this.req('POST', '/api/google/connect', returnTo === undefined ? {} : { returnTo }); }
  async googleDisconnect(): Promise<void> { await this.req('POST', '/api/google/disconnect'); }

  listCalendars(): Promise<CalendarDto[]> { return this.req('GET', '/api/calendars'); }
  patchCalendar(id: string, body: { selected?: boolean; colorOverride?: string | null }): Promise<CalendarDto> { return this.req('PATCH', `/api/calendars/${enc(id)}`, body); }

  listEvents(from: string, to: string): Promise<ApiEvent[]> { return this.req('GET', `/api/events?from=${enc(from)}&to=${enc(to)}`); }
  createEvent(body: NewEventBody): Promise<ApiEvent> { return this.req('POST', '/api/events', body); }
  patchEvent(id: string, body: { patch: EventPatch; etag: string; scope?: Scope }): Promise<ApiEvent> { return this.req('PATCH', `/api/events/${enc(id)}`, body); }
  async deleteEvent(id: string, opts: { scope?: Scope; etag?: string } = {}): Promise<void> {
    const q = [opts.scope ? `scope=${enc(opts.scope)}` : '', opts.etag ? `etag=${enc(opts.etag)}` : ''].filter(Boolean).join('&');
    await this.req('DELETE', `/api/events/${enc(id)}${q ? `?${q}` : ''}`);
  }

  getTasks(): Promise<TasksDto> { return this.req('GET', '/api/tasks'); }
  patchTaskList(id: string, body: { selected: boolean }): Promise<TaskListDto> { return this.req('PATCH', `/api/tasklists/${enc(id)}`, body); }
  putTaskJelly(id: string, body: TaskJellyPatch): Promise<TaskDto> { return this.req('PUT', `/api/tasks/${enc(id)}/jelly`, body); }

  listJelly(): Promise<JellyTask[]> { return this.req('GET', '/api/jelly'); }
  createJelly(body: NewJellyBody): Promise<JellyTask> { return this.req('POST', '/api/jelly', body); }
  patchJelly(id: string, body: JellyPatch): Promise<JellyTask> { return this.req('PATCH', `/api/jelly/${enc(id)}`, body); }
  async deleteJelly(id: string): Promise<void> { await this.req('DELETE', `/api/jelly/${enc(id)}`); }
  commitJelly(kind: JellyKind, id: string, body: CommitBody): Promise<ApiEvent> { return this.req('POST', `/api/jelly/${enc(kind)}/${enc(id)}/commit`, body); }

  getPrefs(): Promise<PrefsDto> { return this.req('GET', '/api/prefs'); }
  putPrefs(body: Partial<PrefsDto>): Promise<PrefsDto> { return this.req('PUT', '/api/prefs', body); }

  stream(onMessage: (m: StreamMessage) => void, onStatus?: (live: boolean) => void): StreamHandle {
    return openStream({
      url: `${this.base}/api/stream`,
      getToken: this.getToken,
      fetch: this.doFetch,
      onMessage,
      ...(onStatus ? { onStatus } : {}),
      onUnauthenticated: () => this.onUnauthenticated?.(),
    });
  }

  async deleteAccount(): Promise<void> { await this.req('DELETE', '/api/account'); }
}
